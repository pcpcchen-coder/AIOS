// 充電座插座監看（批 3，ADR-0033 §3、§6、§14.1）：每 10 s 讀一次那一台設備，分類後送 duck-link `dock_power` 給鴨子。
// 旗標預設關（NOUS_DUCK_DOCK_PLUG=on 才會建立）；關著時不建立、不輪詢，行為和加入之前一樣。
//
// 中控的權杖目前有完整管理權限（中控 README），所以這裡**只准兩個端點**，由 tests/duck-dock-plug-monitor.test.ts 固定：
//   GET  /api/v1/devices/{id}
//   POST /api/v1/devices/{id}/refresh   （請中控立刻讀一次插座；只讀，不開關插座、不改中控的設定）
// 不開關插座、不改中控的輪詢設定或排程。
//
// 什麼時候請中控多讀（refresh）：
//   - 確認窗內（鴨子停在座上後轉來 dock_confirm 事件，onDuckEvent() 開窗）：第 5 s 起每 15 s 一次，
//       區網窗 60 s、最多 4 次；雲端窗 120 s、最多 8 次。判成 drawing 不提早停，收到 dock_retry、任務結束或窗到期才停。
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

/** 中控設備 ID 的格式。不能整串都是點：「..」放進網址會被當成上一層，打到別的端點。 */
const DEVICE_ID = /^(?!\.+$)[A-Za-z0-9_.:-]{1,128}$/;
export const isPlugDeviceId = (id: string): boolean => DEVICE_ID.test(id);

export function dockPlugHubClient(options: { url: string; token: string; fetch?: typeof fetch; timeoutsMs?: Partial<typeof DOCK_PLUG_HUB_TIMEOUT_MS> }): DockPlugHubClient {
  const doFetch = options.fetch ?? fetch;
  const base = options.url.replace(/\/+$/, "");
  const timeouts = { ...DOCK_PLUG_HUB_TIMEOUT_MS, ...options.timeoutsMs };
  const call = async (method: "GET" | "POST", id: string, suffix: "" | "/refresh", timeoutMs: number): Promise<HubResult> => {
    if (!isPlugDeviceId(id)) return { kind: "unreachable" }; // 設定檔已經擋過；這裡再擋一次，網址只能是那兩個端點
    let res: Response;
    try {
      res = await doFetch(`${base}/api/v1/devices/${encodeURIComponent(id)}${suffix}`, {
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
    getDevice: (id) => call("GET", id, "", timeouts.get),
    refresh: (id) => call("POST", id, "/refresh", timeouts.refresh),
  };
}

export interface DockPlugRefreshSettings {
  confirmWindowS: Record<DockPath, number>;
  /** 一個確認窗內最多補讀幾次；0＝這條路徑不補讀。 */
  windowMaxRefresh: Record<DockPath, number>;
  /** 收到開窗通知後幾秒才第一次補讀：更早的讀值會被鴨子的 5 s 餘裕丟掉（ADR-0033 §6.4）。 */
  windowFirstRefreshS: number;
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
  windowMaxRefresh: { lan: 4, cloud: 8 },
  windowFirstRefreshS: 5,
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
  /** last 是什麼時候算出來的（它的 reading_age_s 從這時起算）。 */
  lastAtMs: number | null;
  path: DockPath | null;
  refreshesToday: number;
  suspendedUntilMs: number | null;
  /** 確認窗還開著。 */
  confirming: boolean;
}

/** reading 是這次讀到的原始值，讀不到時是 null；held＝report 只是保留前一個分類，這筆讀值還沒確認它。 */
export type ReportListener = (report: DockPowerParams, reading: PlugReading | null, held: boolean) => void;

interface Window {
  untilMs: number;
  path: DockPath;
  used: number;
  nextAtMs: number;
}

/** 鴨子給的 window_s 超過這個就不採用（暫定）；避免一則怪訊息讓 Nous 一直補讀。 */
const MAX_WINDOW_S = 300;
const MIN_DELAY_MS = 250;

export class DockPlugMonitor {
  private readonly o: DockPlugMonitorOptions;
  private readonly refreshSettings: DockPlugRefreshSettings;
  private readonly now: () => number;
  private readonly day: (ms: number) => string;
  private classifier: ClassifierState = INITIAL_CLASSIFIER;
  private last: DockPowerParams | null = null;
  private lastAtMs: number | null = null;
  private path: DockPath | null = null;
  private window: Window | null = null;
  /** 這次任務已經為哪一次嘗試開過窗；鴨子重送同一則 dock_confirm 時不重開。 */
  private confirmedAttempt: number | null = null;
  private lastRefreshMs = -Infinity;
  private cooldownUntilMs = 0;
  private suspendedUntilMs = 0;
  private refreshFailures = 0;
  private refreshDay = "";
  private refreshesToday = 0;
  private nextChargingRefreshMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private busy = false;
  private lastReading: PlugReading | null = null;
  private lastHeld = false;
  private lastHttpStatus: number | null = null;
  private readonly listeners = new Set<ReportListener>();

  constructor(options: DockPlugMonitorOptions) {
    this.o = options;
    this.refreshSettings = { ...DOCK_PLUG_REFRESH_DEFAULTS, ...options.refresh };
    this.now = options.now ?? Date.now;
    this.day = options.day ?? ((ms) => new Date(ms).toLocaleDateString("sv-SE"));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async loop(): Promise<void> {
    try {
      await this.tick();
    } catch (e) {
      this.o.log?.(`dock_plug 輪詢失敗：${e instanceof Error ? e.message : String(e)}`);
    }
    this.schedule();
  }

  /** 平常每 pollMs 一次；確認窗開著時，在下一次補讀的時間提早醒來。 */
  private schedule(): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    const now = this.now();
    let delay = this.o.pollMs ?? 10_000;
    const next = this.nextWindowRefreshMs(now);
    if (next !== null) delay = Math.min(delay, Math.max(MIN_DELAY_MS, next - now));
    this.timer = setTimeout(() => void this.loop(), delay);
  }

  /** 確認窗的下一次補讀時間；窗沒開、次數用完、暫停中或到每日上限時是 null。 */
  private nextWindowRefreshMs(now: number): number | null {
    const w = this.window;
    const s = this.refreshSettings;
    if (!this.o.deviceId || !w || now >= w.untilMs) return null;
    if (w.used >= s.windowMaxRefresh[w.path] || now < this.suspendedUntilMs || this.usedToday(now) >= s.maxRefreshPerDay) return null;
    const at = Math.max(w.nextAtMs, this.cooldownUntilMs, this.lastRefreshMs + s.minRefreshGapS * 1000);
    return at < w.untilMs ? at : null;
  }

  /** 今天補讀過幾次；換日就是 0。 */
  private usedToday(now: number): number {
    return this.refreshDay === this.day(now) ? this.refreshesToday : 0;
  }

  /** 每次分類後通知（充電紀錄用）。 */
  onReport(listener: ReportListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 最近一次輪詢中控回的 HTTP 錯誤碼；沒有錯誤或連不上時是 null。只給 log 用，不送給鴨子。 */
  get httpStatus(): number | null {
    return this.lastHttpStatus;
  }

  status(): DockPlugStatus {
    const now = this.now();
    return {
      last: this.last,
      lastAtMs: this.lastAtMs,
      path: this.path,
      refreshesToday: this.usedToday(now),
      suspendedUntilMs: this.suspendedUntilMs > now ? this.suspendedUntilMs : null,
      confirming: !!this.window && this.window.untilMs > now,
    };
  }

  /**
   * 鴨子轉來的導航事件（ADR-0033 §6.4）：`dock_confirm` 開窗，`dock_retry`、任務結束就關窗。
   * 判成 drawing **不關窗**：那幾筆可能還在鴨子停下之前，要繼續讀到停下之後的 2 筆。
   */
  onDuckEvent(event: string, data: Record<string, unknown> | undefined): void {
    if (event === "mission_done" || event === "mission_failed") return this.endConfirmWindow();
    if (event !== "mission_progress") return;
    if (data?.phase === "dock_retry") return this.endConfirmWindow();
    if (data?.phase !== "dock_confirm") return;
    // 同一次嘗試重送：不重開，不然第一次補讀會一直往後延。沒帶 attempt 時，窗還開著就當成重送。
    const attempt = typeof data.attempt === "number" ? data.attempt : null;
    const open = this.window !== null && this.window.untilMs > this.now();
    if (attempt === null ? open : attempt === this.confirmedAttempt) return;
    this.beginConfirmWindow(typeof data.window_s === "number" ? data.window_s : undefined);
    this.confirmedAttempt = attempt;
  }

  /** 開確認窗。windowS 是鴨子給的窗長；沒給或不合理時用設定值。 */
  beginConfirmWindow(windowS?: number): void {
    if (!this.o.deviceId) return; // 沒設定好：沒有插座可以補讀
    const now = this.now();
    const s = this.refreshSettings;
    const path = this.path ?? "cloud"; // 不知道路徑時用比較長的窗。
    const seconds = windowS !== undefined && windowS > 0 && windowS <= MAX_WINDOW_S ? windowS : s.confirmWindowS[path];
    this.window = { untilMs: now + seconds * 1000, path, used: 0, nextAtMs: now + s.windowFirstRefreshS * 1000 };
    if (!this.busy) this.schedule(); // 正在輪詢時，結束後自己會重排。
  }

  endConfirmWindow(): void {
    this.window = null;
    this.confirmedAttempt = null;
  }

  /** 一次輪詢；start() 每 pollMs 呼叫一次，測試直接呼叫。重疊的呼叫直接略過。 */
  async tick(): Promise<DockPowerParams | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const report = await this.poll();
      this.last = report;
      this.lastAtMs = this.now();
      for (const l of this.listeners) l(report, this.lastReading, this.lastHeld);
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
      this.lastHeld = false;
      return classify(this.classifier, { kind: "not_configured" }, now).report;
    }
    if (this.window && this.window.untilMs <= now) this.window = null;

    let result: HubResult | null = null;
    if (this.refreshDue(now)) result = await this.doRefresh(this.o.deviceId, now);
    if (!result) result = await this.o.client.getDevice(this.o.deviceId);

    this.lastHttpStatus = result.kind === "http" ? result.status : null;
    const input = this.toInput(result);
    this.lastReading = input.kind === "reading" ? input.reading : null;
    if (input.kind === "reading") this.path = pathOf(input.reading.source) ?? this.path;
    const out = classify(this.classifier, input, this.now(), this.o.settings ?? DOCK_PLUG_DEFAULTS);
    this.classifier = out.state;
    this.lastHeld = out.held ?? false;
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
    if (this.usedToday(now) >= s.maxRefreshPerDay) return false;
    const w = this.window;
    if (w) return w.used < s.windowMaxRefresh[w.path] && now >= w.nextAtMs;
    return this.last?.state === "drawing" && this.path === "cloud" && now >= this.nextChargingRefreshMs;
  }

  /**
   * 送 refresh；沒拿到可用的回應時回 null，呼叫端改用 GET。
   * 中控的程式碼裡 refresh 和 GET 回同一種設備物件，但沒有對執行中的中控驗過，所以回應不完整時不用它、補一次 GET。
   */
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
      this.window.nextAtMs = now + s.minRefreshGapS * 1000;
    } else {
      this.nextChargingRefreshMs = now + s.cloudChargingRefreshS * 1000;
    }
    const result = await this.o.client.refresh(deviceId);
    if (result.kind === "http" && result.status === 429) {
      this.cooldownUntilMs = now + s.minRefreshGapS * 1000;
      return null;
    }
    const rejected = result.kind === "ok" && errorCode(result.body) === "tuya_cloud_rejected";
    if (rejected || result.kind !== "ok") {
      this.refreshFailures += 1;
      if (rejected || this.refreshFailures >= 2) {
        this.suspendedUntilMs = now + s.suspendS * 1000;
        this.refreshFailures = 0;
        this.o.log?.(`停止請中控補讀 ${s.suspendS} 秒：${rejected ? "Tuya 拒絕" : "連續讀不到"}`);
      }
      return rejected ? result : null;
    }
    this.refreshFailures = 0;
    return isFullReading(result.body) ? result : null;
  }
}

/** 有讀值時間、年齡、功率與開關狀態，才當成完整的設備物件。 */
function isFullReading(body: unknown): boolean {
  const r = parsePlugDevice(body);
  return r !== null && r.observedAt !== null && r.ageS !== null && r.watts !== null && r.plugOn !== null;
}

function errorCode(body: unknown): string | null {
  const state = body && typeof body === "object" ? (body as { state?: unknown }).state : null;
  const error = state && typeof state === "object" ? (state as { error?: unknown }).error : null;
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : null;
  return typeof code === "string" ? code : null;
}
