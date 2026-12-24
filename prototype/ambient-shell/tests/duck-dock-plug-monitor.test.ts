import { afterEach, describe, expect, it, vi } from "vitest";
import type { DockPowerParams } from "../server/duck/dock-plug.ts";
import { DockPlugMonitor, dockPlugHubClient, type DockPlugHubClient, type HubResult } from "../server/duck/dock-plug-monitor.ts";
import { fakePlugDevice } from "./fixtures/dock-plug-hub.ts";

// 驗證層級：單元測試＋假中控（合成 fixture）。沒有連正在跑的中控或 Nous。

/** 假中控：背景每 backgroundS 讀一次插座；refresh 立刻讀一次。時間用假時鐘（毫秒）。 */
class FakeHub implements DockPlugHubClient {
  watts = 0;
  plugOn = true;
  source = "tuya-lan";
  backgroundS = 30;
  lastReadMs = 0;
  calls: { method: "GET" | "POST"; id: string }[] = [];
  refreshAnswer: (() => HubResult) | null = null;
  constructor(private readonly clock: { readonly now: number }) {}
  private body(): unknown {
    const age = (this.clock.now - this.lastReadMs) / 1000;
    return fakePlugDevice({ watts: this.watts, plugOn: this.plugOn, source: this.source, observedAt: this.lastReadMs / 1000, ageS: age });
  }
  background(): void {
    const step = this.backgroundS * 1000;
    if (this.clock.now - this.lastReadMs >= step) this.lastReadMs = Math.floor(this.clock.now / step) * step;
  }
  async getDevice(id: string): Promise<HubResult> {
    this.calls.push({ method: "GET", id });
    this.background();
    return { kind: "ok", body: this.body() };
  }
  async refresh(id: string): Promise<HubResult> {
    this.calls.push({ method: "POST", id });
    if (this.refreshAnswer) return this.refreshAnswer();
    this.lastReadMs = this.clock.now;
    return { kind: "ok", body: this.body() };
  }
  get refreshes(): number {
    return this.calls.filter((c) => c.method === "POST").length;
  }
}

function setup(options: { deviceId?: string | null; supports?: boolean; maxRefreshPerDay?: number } = {}) {
  const clock = { now: 1_000_000 };
  const hub = new FakeHub(clock);
  hub.lastReadMs = clock.now - 5_000;
  const sent: DockPowerParams[] = [];
  const monitor = new DockPlugMonitor({
    client: hub,
    deviceId: options.deviceId === undefined ? "dock_plug" : options.deviceId,
    send: async (p) => {
      sent.push(p);
    },
    duckSupports: () => options.supports ?? true,
    now: () => clock.now,
    day: () => "2026-12-24",
    ...(options.maxRefreshPerDay !== undefined ? { refresh: { maxRefreshPerDay: options.maxRefreshPerDay } } : {}),
  });
  /** 每 10 s tick 一次，共 seconds 秒。 */
  const advance = async (seconds: number) => {
    for (let t = 0; t < seconds; t += 10) {
      clock.now += 10_000;
      await monitor.tick();
    }
  };
  return { clock, hub, monitor, sent, advance };
}

describe("dockPlugHubClient：只准兩個端點", () => {
  it("設備 ID 是 . 或 .. 這種會改變路徑的字：不送出任何請求", async () => {
    const seen: string[] = [];
    const client = dockPlugHubClient({ url: "http://hub.test", token: "test-token", fetch: (async (url: string | URL) => (seen.push(String(url)), new Response("{}"))) as typeof fetch });
    for (const id of [".", "..", "...", "", "a/b", "../refresh"]) {
      expect(await client.getDevice(id)).toEqual({ kind: "unreachable" });
      expect(await client.refresh(id)).toEqual({ kind: "unreachable" });
    }
    expect(seen).toEqual([]);
  });

  it("只會打 GET /api/v1/devices/{id} 與 POST /api/v1/devices/{id}/refresh，帶 Bearer 權杖", async () => {
    const seen: { url: string; method: string; auth: string | null }[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify(fakePlugDevice()), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const client = dockPlugHubClient({ url: "http://hub.test/", token: "test-token", fetch: fakeFetch });
    expect(Object.keys(client).sort()).toEqual(["getDevice", "refresh"]);
    await client.getDevice("dock_plug");
    await client.refresh("dock_plug");
    expect(seen).toEqual([
      { url: "http://hub.test/api/v1/devices/dock_plug", method: "GET", auth: "Bearer test-token" },
      { url: "http://hub.test/api/v1/devices/dock_plug/refresh", method: "POST", auth: "Bearer test-token" },
    ]);
  });

  it("連不到回 unreachable，非 2xx 回 http", async () => {
    const down = dockPlugHubClient({ url: "http://hub.test", token: "t", fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch });
    expect(await down.getDevice("dock_plug")).toEqual({ kind: "unreachable" });
    const busy = dockPlugHubClient({ url: "http://hub.test", token: "t", fetch: (async () => new Response(JSON.stringify({ detail: "wait" }), { status: 429 })) as typeof fetch });
    expect(await busy.refresh("dock_plug")).toMatchObject({ kind: "http", status: 429 });
  });

  it("整套監看跑下來，打出去的也只有這兩種", async () => {
    const { hub, monitor, advance } = setup();
    hub.source = "tuya-cloud-control";
    hub.backgroundS = 300;
    await advance(30);
    monitor.beginConfirmWindow();
    hub.watts = 13;
    await advance(200);
    hub.watts = 0;
    await advance(100);
    expect(new Set(hub.calls.map((c) => `${c.method} ${c.id}`))).toEqual(new Set(["GET dock_plug", "POST dock_plug"]));
  });
});

describe("DockPlugMonitor", () => {
  afterEach(() => void vi.useRealTimers());

  it("沒有設備 ID：送 unknown／not_configured，不碰中控", async () => {
    const { hub, sent, advance } = setup({ deviceId: null });
    await advance(10);
    expect(sent).toEqual([{ state: "unknown", watts: null, plug_on: null, reading_age_s: null, source: null, why: "not_configured" }]);
    expect(hub.calls).toEqual([]);
  });

  it("鴨子沒宣告 dock_power：照樣分類，但不送", async () => {
    const { monitor, sent, advance } = setup({ supports: false });
    await advance(20);
    expect(sent).toEqual([]);
    expect(monitor.status().last).not.toBeNull();
  });

  it("區網、沒有確認窗：只用 GET，不另外讀", async () => {
    const { hub, sent, advance } = setup();
    hub.watts = 13;
    await advance(120);
    expect(hub.refreshes).toBe(0);
    expect(sent.at(-1)).toMatchObject({ state: "drawing", source: "lan", valid_s: 90 });
  });

  /** 每 1 s 走一步，只在該醒來的時候 tick：平常每 10 s，窗開著時配合補讀時間。回傳每次 POST 是開窗後第幾秒。 */
  const refreshTimes = async (source: string, seconds: number, windowS?: number) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const clock = { get now() { return Date.now(); } };
    const hub = new FakeHub(clock);
    hub.source = source;
    hub.backgroundS = source === "tuya-lan" ? 30 : 300;
    hub.lastReadMs = clock.now - 5_000;
    const sent: { at: number; report: DockPowerParams }[] = [];
    const posts: number[] = [];
    const monitor = new DockPlugMonitor({ client: hub, deviceId: "dock_plug", send: async (report) => void sent.push({ at: clock.now, report }), duckSupports: () => true, day: () => "2026-12-24" });
    const realRefresh = hub.refresh.bind(hub);
    let openedAt = 0;
    hub.refresh = async (id) => {
      posts.push((clock.now - openedAt) / 1000);
      return realRefresh(id);
    };
    monitor.start();
    await vi.advanceTimersByTimeAsync(23_000); // 開窗時間故意不對齊 10 s 的輪詢
    posts.length = 0;
    openedAt = clock.now;
    hub.watts = 13;
    monitor.onDuckEvent("mission_progress", { phase: "dock_confirm", attempt: 1, ...(windowS === undefined ? {} : { window_s: windowS }) });
    await vi.advanceTimersByTimeAsync(seconds * 1000);
    monitor.stop();
    return { posts, sent, openedAt, monitor };
  };

  it("區網確認窗：第 5 s 起每 15 s 補讀，最多 4 次；判成 drawing 不提早停", async () => {
    const { posts, sent, openedAt } = await refreshTimes("tuya-lan", 90, 60);
    expect(posts).toEqual([5, 20, 35, 50]);
    // 導航的條件（§6.3 第 3 條）：最舊一筆也在停下 5 s 之後。合成時鐘下第 20 s 成立；不是實測。
    const ok = sent.find(({ at, report }) => report.state === "drawing" && report.evidence_age_s! <= (at - openedAt) / 1000 - 5);
    expect((ok!.at - openedAt) / 1000).toBe(20);
  });

  it("雲端確認窗：120 s 內最多 8 次", async () => {
    const { posts } = await refreshTimes("tuya-cloud-control", 120, 120);
    expect(posts).toEqual([5, 20, 35, 50, 65, 80, 95, 110]);
  });

  it("鴨子給的 window_s 決定窗長；沒給或太長就用設定值", async () => {
    expect((await refreshTimes("tuya-lan", 90, 30)).posts).toEqual([5, 20]);
    expect((await refreshTimes("tuya-lan", 90)).posts).toEqual([5, 20, 35, 50]);
    expect((await refreshTimes("tuya-lan", 90, 9_999)).posts).toEqual([5, 20, 35, 50]);
  });

  it("dock_retry、mission_done、mission_failed 停止補讀；其他事件不影響", async () => {
    const { hub, monitor, advance } = setup();
    await advance(20);
    for (const [event, data] of [["mission_progress", { phase: "dock_retry" }], ["mission_done", undefined], ["mission_failed", {}]] as const) {
      monitor.onDuckEvent("mission_progress", { phase: "dock_confirm", window_s: 60 });
      expect(monitor.status().confirming).toBe(true);
      monitor.onDuckEvent("mission_progress", { phase: "docking" });
      monitor.onDuckEvent("charging_started", {});
      expect(monitor.status().confirming).toBe(true);
      monitor.onDuckEvent(event, data);
      expect(monitor.status().confirming).toBe(false);
      await advance(60);
    }
    expect(hub.refreshes).toBe(0);
  });

  it("雲端：確認窗內每 15 s 以上讀一次；確認在充電後每 35 s 讀一次", async () => {
    const { hub, monitor, sent, advance } = setup();
    hub.source = "tuya-cloud-control";
    hub.backgroundS = 300;
    await advance(10);
    hub.watts = 13;
    monitor.beginConfirmWindow();
    await advance(60);
    expect(sent.at(-1)).toMatchObject({ state: "drawing", source: "cloud", valid_s: 360 });
    monitor.onDuckEvent("mission_done", {}); // 任務結束才關窗，之後改用平常充電中的頻率
    const posts: number[] = [];
    const before = hub.calls.length;
    await advance(350);
    hub.calls.slice(before).forEach((c, i) => c.method === "POST" && posts.push(i));
    // 350 s 內約 10 次（每 35 s），每次間隔至少 3 個 tick（30 s）。
    expect(posts.length).toBeGreaterThanOrEqual(8);
    expect(posts.length).toBeLessThanOrEqual(11);
    for (let i = 1; i < posts.length; i++) expect(posts[i]! - posts[i - 1]!).toBeGreaterThanOrEqual(3);
  });

  it("中控回 429：這次改用 GET，15 s 內不再補讀", async () => {
    const { hub, monitor, advance } = setup();
    hub.refreshAnswer = () => ({ kind: "http", status: 429, body: { detail: "雲端手動查詢至少相隔 15 秒" } });
    monitor.beginConfirmWindow();
    await advance(10);
    expect(hub.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });

  it("Tuya 拒絕：停 30 分鐘不補讀", async () => {
    const { hub, monitor, advance } = setup();
    hub.source = "tuya-cloud-control";
    hub.refreshAnswer = () => ({ kind: "ok", body: { ...fakePlugDevice({ source: "tuya-cloud-control", available: false }), state: { available: false, error: { code: "tuya_cloud_rejected" } } } });
    monitor.beginConfirmWindow();
    await advance(10);
    const status = monitor.status();
    expect(status.suspendedUntilMs).not.toBeNull();
    const n = hub.refreshes;
    await advance(600);
    monitor.beginConfirmWindow();
    await advance(60);
    expect(hub.refreshes).toBe(n);
  });

  it("每日上限到了就只用 GET", async () => {
    const { hub, monitor, advance } = setup({ maxRefreshPerDay: 2 });
    hub.source = "tuya-cloud-control";
    for (let i = 0; i < 3; i++) {
      monitor.beginConfirmWindow();
      await advance(130);
    }
    expect(hub.refreshes).toBe(2);
    expect(monitor.status().refreshesToday).toBe(2);
  });

  it("沒設定好（沒有設備 ID）時收到 dock_confirm：不開窗，照平常 10 s 一次，不連續送", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const sent: DockPowerParams[] = [];
    const never = async (): Promise<HubResult> => { throw new Error("不該連中控"); };
    const monitor = new DockPlugMonitor({ client: { getDevice: never, refresh: never }, deviceId: null, send: async (r) => void sent.push(r), duckSupports: () => true });
    monitor.start();
    await vi.advanceTimersByTimeAsync(1_000);
    sent.length = 0;
    monitor.onDuckEvent("mission_progress", { phase: "dock_confirm", attempt: 1, window_s: 60 });
    expect(monitor.status().confirming).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    monitor.stop();
    expect(sent.length).toBeGreaterThanOrEqual(11);
    expect(sent.length).toBeLessThanOrEqual(12);
    expect(sent.every((r) => r.state === "unknown" && r.why === "not_configured")).toBe(true);
  });

  it("過期的確認窗不會讓輪詢變密（最後一次補讀剛好落在窗尾之後）", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let gets = 0;
    const down = async (): Promise<HubResult> => (gets++, { kind: "unreachable" });
    const monitor = new DockPlugMonitor({ client: { getDevice: down, refresh: async () => ({ kind: "http", status: 429, body: {} }) }, deviceId: "dock_plug", send: async () => {}, duckSupports: () => true });
    monitor.start();
    monitor.onDuckEvent("mission_progress", { phase: "dock_confirm", attempt: 1, window_s: 10 });
    await vi.advanceTimersByTimeAsync(20_000);
    gets = 0;
    await vi.advanceTimersByTimeAsync(100_000);
    monitor.stop();
    expect(gets).toBeLessThanOrEqual(10);
  });

  it("同一次嘗試重送 dock_confirm 不重開窗；新的嘗試或新的任務才開", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const clock = { get now() { return Date.now(); } };
    const hub = new FakeHub(clock);
    hub.lastReadMs = clock.now - 5_000;
    const posts: number[] = [];
    const realRefresh = hub.refresh.bind(hub);
    let openedAt = clock.now;
    hub.refresh = async (id) => (posts.push((clock.now - openedAt) / 1000), realRefresh(id));
    const monitor = new DockPlugMonitor({ client: hub, deviceId: "dock_plug", send: async () => {}, duckSupports: () => true, day: () => "2026-12-24" });
    const confirm = (attempt?: number) => monitor.onDuckEvent("mission_progress", { phase: "dock_confirm", window_s: 60, ...(attempt === undefined ? {} : { attempt }) });
    monitor.start();
    confirm(1);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(3_000);
      confirm(1); // 每 3 s 重送一次
    }
    expect(posts).toEqual([5, 20, 35, 50]);
    await vi.advanceTimersByTimeAsync(10_000);
    confirm(1); // 窗已經過期，同一次嘗試也不重開
    expect(monitor.status().confirming).toBe(false);
    confirm(2);
    expect(monitor.status().confirming).toBe(true);
    monitor.onDuckEvent("mission_done", {});
    confirm(1); // 下一次任務又從 1 開始
    expect(monitor.status().confirming).toBe(true);
    monitor.onDuckEvent("mission_done", {});
    // 沒帶 attempt：窗開著時當成重送。
    posts.length = 0;
    openedAt = clock.now;
    confirm();
    await vi.advanceTimersByTimeAsync(3_000);
    confirm();
    await vi.advanceTimersByTimeAsync(20_000);
    monitor.stop();
    expect(posts).toEqual([5, 20]); // 第 3 s 那次若重開窗，第一次會變成第 8 s
  });

  it("每日上限 0：一次都不補讀，換日之後也不會", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const clock = { get now() { return Date.now(); } };
    const hub = new FakeHub(clock);
    let today = "2026-12-24";
    const monitor = new DockPlugMonitor({ client: hub, deviceId: "dock_plug", send: async () => {}, duckSupports: () => true, day: () => today, refresh: { maxRefreshPerDay: 0 } });
    monitor.start();
    for (const d of ["2026-12-24", "2026-12-25"]) {
      today = d;
      monitor.beginConfirmWindow(60);
      await vi.advanceTimersByTimeAsync(70_000);
    }
    monitor.stop();
    expect(hub.refreshes).toBe(0);
  });

  it("refresh 的回應不是完整的設備物件：不用它，補一次 GET", async () => {
    for (const body of [{}, { status: "started" }, null, { ...fakePlugDevice({ watts: 13 }), telemetry: null }]) {
      const { hub, monitor, sent, advance } = setup();
      hub.watts = 0;
      hub.refreshAnswer = () => ({ kind: "ok", body });
      monitor.beginConfirmWindow();
      await advance(10);
      expect(hub.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
      expect(sent.at(-1)).toMatchObject({ watts: 0, source: "lan" });
      expect(monitor.status().suspendedUntilMs).toBeNull();
    }
  });

  it("中控連不到：送 unknown／hub_unreachable，不是 idle", async () => {
    const { hub, sent, advance } = setup();
    hub.getDevice = async () => ({ kind: "unreachable" });
    await advance(10);
    expect(sent.at(-1)).toMatchObject({ state: "unknown", why: "hub_unreachable" });
  });
});
