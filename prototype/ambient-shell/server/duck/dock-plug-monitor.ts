// 充電座插座監看（批 3，ADR-0033 §3、§6、§14.1）：每 10 s 讀一次那一台設備，分類後送 duck-link `dock_power` 給鴨子。
// 旗標預設關（NOUS_DUCK_DOCK_PLUG=on 才會建立）；關著時不建立、不輪詢，行為和加入之前一樣。
//
// 中控的權杖目前有完整管理權限（中控 README），所以這裡**只准兩個端點**，由 tests/duck-dock-plug-monitor.test.ts 固定：
//   GET  /api/v1/devices/{id}
//   POST /api/v1/devices/{id}/refresh   （請中控立刻讀一次插座；只讀，不開關插座、不改中控的設定）
// 不開關插座、不改中控的輪詢設定或排程。
//
// 什麼時候請中控多讀（refresh）：
//   - 確認窗內（回充倒退結束後，鴨子轉來事件時由呼叫端 beginConfirmWindow()）：
//       區網：窗 60 s，倒退結束時讀一次、第一筆 drawing 出現後 15 s 再讀一次，最多 4 次；
//       雲端：窗 120 s，每 15 s 一次。
//   - 確認在充電後：區網不另外讀（中控背景約 30～35 s 一點）；雲端每 35 s 一次。
//   - 沒在充電：不另外讀。
// 退讓：中控回 429 等 15 s；Tuya 拒絕（tuya_cloud_rejected）或連兩次讀不到就停 30 分鐘；每天最多 maxRefreshPerDay 次。
// 數字全部是設定值、暫定、未量測。

import { classify, DOCK_PLUG_DEFAULTS, INITIAL_CLASSIFIER, parsePlugDevice, pathOf, type ClassifierState, type DockPath, type DockPlugSettings, type DockPowerParams, type PlugInput, type PlugReading } from "./dock-plug.ts";

export type HubResult = { kind: "ok"; body: unknown } | { kind: "http"; status: number; body: unknown } | { kind: "unreachable" };

/** 只有兩個方法：讀設備、請中控重讀。不要在這裡加別的端點。 */
export interface DockPlugHubClient {
  getDevice(deviceId: string): Promise<HubResult>;
  refresh(deviceId: string): Promise<HubResult>;
}

export const DOCK_PLUG_HUB_TIMEOUT_MS = { get: 8_000, refresh: 15_000 } as const;

export function dockPlugHubClient(options: { url: string; token: string; fetch?: typeof fetch; timeoutsMs?: Partial<typeof DOCK_PLUG_HUB_TIMEOUT_MS> }): DockPlugHubClient {
  const doFetch = options.fetch ?? fetch;
  const base = options.url.replace(/\/+$/, "");
  const timeouts = { ...DOCK_PLUG_HUB_TIMEOUT_MS, ...options.timeoutsMs };
  const call = async (method: "GET" | "POST", path: string, timeoutMs: number): Promise<HubResult> => {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { kind: "unreachable" };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return res.ok ? { kind: "ok", body } : { kind: "http", status: res.status, body };
  };
  return {
    getDevice: (id) => call("GET", `/api/v1/devices/${encodeURIComponent(id)}`, timeouts.get),
    refresh: (id) => call("POST", `/api/v1/devices/${encodeURIComponent(id)}/refresh`, timeouts.refresh),
  };
}

export interface DockPlugRefreshSettings {
  confirmWindowS: Record<DockPath, number>;
  /** 確認窗內最多補讀幾次（區網）。 */
  lanWindowMaxRefresh: number;
  /** 補讀的最小間隔（中控自己限制至少 15 s）。 */
  minRefreshGapS: number;
  /** 確認在充電後，雲端路徑每幾秒補讀一次。 */
  cloudChargingRefreshS: number;
  /** Tuya 拒絕或連續讀不到時，停止補讀幾秒。 */
  suspendS: number;
  /** 每天最多補讀幾次（Nous 本機日期）。 */
  maxRefreshPerDay: number;
}

export const DOCK_PLUG_REFRESH_DEFAULTS: DockPlugRefreshSettings = {
  confirmWindowS: { lan: 60, cloud: 120 },
  lanWindowMaxRefresh: 4,
  minRefreshGapS: 15,
  cloudChargingRefreshS: 35,
  suspendS: 30 * 60,
  maxRefreshPerDay: 1_000,
};

export interface DockPlugMonitorOptions {
  client: DockPlugHubClient;
  /** 本機設定裡的設備 ID；沒設定時是 null，送 unknown／not_configured。不寫進 repo 與測試以外的地方。 */
  deviceId: string | null;
  /** 送 dock_power 給鴨子（通常是 hub.sendCommand("dock_power", params, …)）。 */
  send: (params: DockPowerParams) => Promise<unknown>;
  /** 鴨子的 hello 有沒有帶 dock_power: true；沒有就不送（舊的 duckd 會回 rejected invalid）。 */
  duckSupports: () => boolean;
  settings?: DockPlugSettings;
  refresh?: Partial<DockPlugRefreshSettings>;
  pollMs?: number;
  now?: () => number;
  /** 本機日期（每日上限用），測試可替換。 */
  day?: (ms: number) => string;
  log?: (line: string) => void;
}

export interface DockPlugStatus {
  last: DockPowerParams | null;
  path: DockPath | null;
  refreshesToday: number;
  suspendedUntilMs: number | null;
  /** 確認窗還開著。 */
  confirming: boolean;
  /** 補讀被退讓或到了每日上限：讀值可能比較稀疏。 */
  sparse: boolean;
}

interface Window {
  untilMs: number;
  path: DockPath;
  used: number;
  nextAtMs: number | null;
  /** 區網：第一筆 drawing 之後的那次補讀已經排過了。 */
  followUpPlanned: boolean;
}

export class DockPlugMonitor {
  private readonly o: DockPlugMonitorOptions;
  private readonly refreshSettings: DockPlugRefreshSettings;
  private readonly now: () => number;
  private readonly day: (ms: number) => string;
  private classifier: ClassifierState = INITIAL_CLASSIFIER;
  private last: DockPowerParams | null = null;
  private path: DockPath | null = null;
  private window: Window | null = null;
  private lastRefreshMs = -Infinity;
  private cooldownUntilMs = 0;
  private suspendedUntilMs = 0;
  private refreshFailures = 0;
  private refreshDay = "";
  private refreshesToday = 0;
  private sparse = false;
  private nextChargingRefreshMs = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private lastReading: PlugReading | null = null;
  private readonly listeners = new Set<(report: DockPowerParams, reading: PlugReading | null) => void>();

  constructor(options: DockPlugMonitorOptions) {
    this.o = options;
    this.refreshSettings = { ...DOCK_PLUG_REFRESH_DEFAULTS, ...options.refresh };
    this.now = options.now ?? Date.now;
    this.day = options.day ?? ((ms) => new Date(ms).toLocaleDateString("sv-SE"));
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.o.pollMs ?? 10_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 每次分類後通知（充電紀錄用）；reading 是這次讀到的原始值，讀不到時是 null。 */
  onReport(listener: (report: DockPowerParams, reading: PlugReading | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status(): DockPlugStatus {
    const now = this.now();
    return {
      last: this.last,
      path: this.path,
      refreshesToday: this.refreshDay === this.day(now) ? this.refreshesToday : 0,
      suspendedUntilMs: this.suspendedUntilMs > now ? this.suspendedUntilMs : null,
      confirming: !!this.window && this.window.untilMs > now,
      sparse: this.sparse,
    };
  }

  /** 回充倒退結束（鴨子轉來的導航事件）：開確認窗，下一次 tick 就請中控讀一次。 */
  beginConfirmWindow(): void {
    const now = this.now();
    const path = this.path ?? "cloud"; // 不知道路徑時用比較長的窗。
    this.window = { untilMs: now + this.refreshSettings.confirmWindowS[path] * 1000, path, used: 0, nextAtMs: now, followUpPlanned: false };
  }

  /** 一次輪詢；start() 每 pollMs 呼叫一次，測試直接呼叫。重疊的呼叫直接略過。 */
  async tick(): Promise<DockPowerParams | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const report = await this.poll();
      this.last = report;
      for (const l of this.listeners) l(report, this.lastReading);
      if (this.o.duckSupports()) {
        try {
          await this.o.send(report);
        } catch (e) {
          this.o.log?.(`dock_power 送出失敗：${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return report;
    } finally {
      this.busy = false;
    }
  }

  private async poll(): Promise<DockPowerParams> {
    const now = this.now();
    if (!this.o.deviceId) {
      this.classifier = INITIAL_CLASSIFIER;
      this.lastReading = null;
      return classify(this.classifier, { kind: "not_configured" }, now).report;
    }
    if (this.window && this.window.untilMs <= now) this.window = null;

    let result: HubResult | null = null;
    if (this.refreshDue(now)) result = await this.doRefresh(this.o.deviceId, now);
    if (!result) result = await this.o.client.getDevice(this.o.deviceId);

    const input = this.toInput(result);
    this.lastReading = input.kind === "reading" ? input.reading : null;
    if (input.kind === "reading") this.path = pathOf(input.reading.source) ?? this.path;
    const out = classify(this.classifier, input, this.now(), this.o.settings ?? DOCK_PLUG_DEFAULTS);
    this.classifier = out.state;
    this.afterClassify(out.report, now);
    return out.report;
  }

  private toInput(result: HubResult): PlugInput {
    if (result.kind === "unreachable") return { kind: "unreachable" };
    if (result.kind === "http") return { kind: "hub_error" };
    const reading = parsePlugDevice(result.body);
    return reading ? { kind: "reading", reading } : { kind: "hub_error" };
  }

  private refreshDue(now: number): boolean {
    const s = this.refreshSettings;
    if (now < this.suspendedUntilMs || now < this.cooldownUntilMs) return false;
    if (now - this.lastRefreshMs < s.minRefreshGapS * 1000) return false;
    if (this.refreshDay === this.day(now) && this.refreshesToday >= s.maxRefreshPerDay) {
      this.sparse = true;
      return false;
    }
    const w = this.window;
    if (w) {
      if (w.path === "lan") return w.used < s.lanWindowMaxRefresh && w.nextAtMs !== null && now >= w.nextAtMs;
      return w.nextAtMs !== null && now >= w.nextAtMs;
    }
    return this.last?.state === "drawing" && this.path === "cloud" && now >= this.nextChargingRefreshMs;
  }

  /** 送 refresh；沒拿到可用的回應時回 null，呼叫端改用 GET。 */
  private async doRefresh(deviceId: string, now: number): Promise<HubResult | null> {
    const s = this.refreshSettings;
    const today = this.day(now);
    if (this.refreshDay !== today) {
      this.refreshDay = today;
      this.refreshesToday = 0;
    }
    this.refreshesToday += 1;
    this.lastRefreshMs = now;
    if (this.window) {
      this.window.used += 1;
      this.window.nextAtMs = this.window.path === "cloud" ? now + s.minRefreshGapS * 1000 : null;
    } else {
      this.nextChargingRefreshMs = now + s.cloudChargingRefreshS * 1000;
    }
    const result = await this.o.client.refresh(deviceId);
    if (result.kind === "http" && result.status === 429) {
      this.cooldownUntilMs = now + s.minRefreshGapS * 1000;
      this.sparse = true;
      return null;
    }
    const rejected = result.kind === "ok" && errorCode(result.body) === "tuya_cloud_rejected";
    if (rejected || result.kind !== "ok") {
      this.refreshFailures += 1;
      if (rejected || this.refreshFailures >= 2) {
        this.suspendedUntilMs = now + s.suspendS * 1000;
        this.refreshFailures = 0;
        this.sparse = true;
        this.o.log?.(`停止請中控補讀 ${s.suspendS} 秒：${rejected ? "Tuya 拒絕" : "連續讀不到"}`);
      }
      return rejected ? result : null;
    }
    this.refreshFailures = 0;
    return result;
  }

  private afterClassify(report: DockPowerParams, now: number): void {
    const w = this.window;
    if (!w) return;
    if (report.state === "drawing") {
      // 確認了：窗的任務完成（回充流程由呼叫端看 report 決定）。
      this.window = null;
      return;
    }
    // 區網：第一筆 drawing 讀值出現（還沒連續 2 筆）→ 15 s 後再補讀一次湊第二筆。
    const latest = this.classifier.samples[this.classifier.samples.length - 1];
    if (w.path === "lan" && !w.followUpPlanned && latest?.sample === "drawing") {
      w.followUpPlanned = true;
      w.nextAtMs = Math.max(now, this.lastRefreshMs + this.refreshSettings.minRefreshGapS * 1000);
    }
  }
}

function errorCode(body: unknown): string | null {
  const state = body && typeof body === "object" ? (body as { state?: unknown }).state : null;
  const error = state && typeof state === "object" ? (state as { error?: unknown }).error : null;
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : null;
  return typeof code === "string" ? code : null;
}
