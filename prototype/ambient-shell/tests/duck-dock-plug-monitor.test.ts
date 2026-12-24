import { describe, expect, it } from "vitest";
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
  constructor(private readonly clock: { now: number }) {}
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

  it("區網確認窗：倒退結束讀一次、第一筆 drawing 後 15 s 再讀一次，60 s 內確認，最多 4 次", async () => {
    const { hub, monitor, sent, advance, clock } = setup();
    await advance(20);
    hub.watts = 13;
    const start = clock.now;
    monitor.beginConfirmWindow();
    let confirmedAt: number | null = null;
    for (let i = 0; i < 12 && confirmedAt === null; i++) {
      await advance(10);
      if (sent.at(-1)?.state === "drawing") confirmedAt = clock.now;
    }
    expect(confirmedAt).not.toBeNull();
    expect(confirmedAt! - start).toBeLessThanOrEqual(60_000);
    expect(hub.refreshes).toBeGreaterThanOrEqual(1);
    expect(hub.refreshes).toBeLessThanOrEqual(4);
    // 確認後不再另外讀（區網）。
    const after = hub.refreshes;
    await advance(300);
    expect(hub.refreshes).toBe(after);
    expect(monitor.status().confirming).toBe(false);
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
