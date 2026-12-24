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
    await client.getDevice("a/b");
    expect(seen).toEqual([
      { url: "http://hub.test/api/v1/devices/dock_plug", method: "GET", auth: "Bearer test-token" },
      { url: "http://hub.test/api/v1/devices/dock_plug/refresh", method: "POST", auth: "Bearer test-token" },
      { url: "http://hub.test/api/v1/devices/a%2Fb", method: "GET", auth: "Bearer test-token" },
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
    expect(monitor.status().sparse).toBe(true);
  });

  it("Tuya 拒絕：停 30 分鐘不補讀，讀值標稀疏", async () => {
    const { hub, monitor, advance } = setup();
    hub.source = "tuya-cloud-control";
    hub.refreshAnswer = () => ({ kind: "ok", body: { ...fakePlugDevice({ source: "tuya-cloud-control", available: false }), state: { available: false, error: { code: "tuya_cloud_rejected" } } } });
    monitor.beginConfirmWindow();
    await advance(10);
    const status = monitor.status();
    expect(status.suspendedUntilMs).not.toBeNull();
    expect(status.sparse).toBe(true);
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
    expect(monitor.status().sparse).toBe(true);
  });

  it("中控連不到：送 unknown／hub_unreachable，不是 idle", async () => {
    const { hub, sent, advance } = setup();
    hub.getDevice = async () => ({ kind: "unreachable" });
    await advance(10);
    expect(sent.at(-1)).toMatchObject({ state: "unknown", why: "hub_unreachable" });
  });
});
