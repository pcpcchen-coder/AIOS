import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_TIMEOUTS_MS } from "../server/live-route.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { CORE_CAP_GRACE_MS, RealtimeSessions, type RealtimeRoute, type RouteCall } from "../server/realtime-routes.ts";
import { isDuckMaxCall, nextDuckMaxCall } from "../shared/duck-terminal.ts";
import { billingLine } from "../shared/realtime-route.ts";
import type { RealtimeBaseInfo } from "../shared/types.ts";
import type { VoiceCostRecord } from "../shared/voice-cost.ts";
import { VOICE_PREFS } from "../shared/voice-prefs.ts";
import { MockDuck, type MockDuckOptions } from "./fixtures/mock-duck.ts";

// 鴨子設定頁的每通上限（hello.max_call_s）。鴨子與語音路徑都是假的（fixture），不連 OpenAI。

const MIN = 60_000;

describe("值的規則", () => {
  it("只收 600～3600、60 的倍數的整數", () => {
    for (const ok of [600, 660, 2700, 3600]) expect(isDuckMaxCall(ok)).toBe(true);
    for (const bad of [undefined, null, 0, 540, 599, 630, 600.5, 3660, "600", NaN]) expect(isDuckMaxCall(bad)).toBe(false);
  });

  it("沒帶＝照 voice.json；不合法＝維持原本的，不夾到邊界", () => {
    expect(nextDuckMaxCall(null, 1800)).toBe(1800);
    expect(nextDuckMaxCall(1800, undefined)).toBeNull();
    expect(nextDuckMaxCall(1800, 3660)).toBe(1800);
    expect(nextDuckMaxCall(null, 540)).toBeNull();
  });

  it("live 路徑自己的上限容得下 60 分鐘加核心寬限", () => {
    expect(LIVE_TIMEOUTS_MS.session).toBeGreaterThan(VOICE_PREFS.realtime_max_call_s.max * 1000 + CORE_CAP_GRACE_MS);
  });
});

function setup(route: "live" | "api_key") {
  vi.useFakeTimers();
  const fake: RealtimeRoute = {
    id: route,
    readiness: () => ({ ready: true }),
    describe: () => ({ id: route, available: true, reason: null, billing_line: billingLine(route, "m"), model: "m", voice: "cove", voices: [], tools: "", detail: "fixture" }),
    baseInfo: (): RealtimeBaseInfo => ({ available: true, model: "m", detail: "fixture" }),
    connect: async (): Promise<RouteCall> => ({ route, answerSdp: "v=0", model: "m", control: route === "live" ? { input: () => {} } : null, close: async () => {} }),
  };
  const s = { voice: 10 * MIN, duck: null as number | null, stale: 0 };
  const records: VoiceCostRecord[] = [];
  const sessions = new RealtimeSessions({
    routes: { [route]: fake },
    preference: () => route,
    tasks: () => [],
    send: () => true,
    maxCallMs: () => s.voice,
    pageCapMs: (page) => (page === "duck" ? s.duck : null),
    onPageCapStale: () => void s.stale++,
    costLog: { record: (r) => void records.push(r), amend: () => {} },
  });
  const begin = async (page: string) => {
    const d = sessions.start("sse_a", "user", "zh-TW", false, null, page);
    if (!d.ok) throw new Error(d.message);
    await sessions.call("v=0 offer", d.session_id, d.owner);
    return d;
  };
  return { s, sessions, records, begin };
}

describe.each(["live", "api_key"] as const)("核心的每通上限（%s）", (route) => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("鴨子終端用鴨子的值，其他頁面照 voice.json", async () => {
    const t = setup(route);
    t.s.duck = 45 * MIN;
    expect(t.sessions.maxCallMsFor("duck")).toBe(45 * MIN);
    expect(t.sessions.maxCallMsFor("main")).toBe(10 * MIN);
    await t.begin("main");
    await vi.advanceTimersByTimeAsync(10 * MIN + CORE_CAP_GRACE_MS);
    expect(t.records.at(-1)).toMatchObject({ end_reason: "max_duration" });
    await t.begin("duck");
    expect(t.sessions.view().active?.max_call_s).toBe(2700);
    await vi.advanceTimersByTimeAsync(45 * MIN + CORE_CAP_GRACE_MS - 1);
    expect(t.records).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.records).toHaveLength(2);
    expect(t.records[1]).toMatchObject({ end_reason: "max_duration" });
  });

  it("通話中調低、調高或不再報：這一通不變，下一通才用新值", async () => {
    const t = setup(route);
    t.s.duck = 30 * MIN;
    const d = await t.begin("duck");
    for (const next of [10 * MIN, 60 * MIN, null]) {
      t.s.duck = next;
      expect(t.sessions.maxCallMsFor("duck")).toBe(30 * MIN);
    }
    t.s.duck = 60 * MIN;
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.records).toHaveLength(0);
    expect(t.s.stale).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * MIN + CORE_CAP_GRACE_MS);
    expect(t.records).toHaveLength(1);
    expect(t.records[0]).toMatchObject({ session_id: d.session_id, end_reason: "max_duration" });
    // 結束後頁面要重拿設定，下一通才會用 60 分鐘。
    expect(t.s.stale).toBe(1);
    expect(t.sessions.maxCallMsFor("duck")).toBe(60 * MIN);
  });

  it("開始時鴨子沒報：整通照 voice.json（改了照舊立即套用），中途報的值下一通才用", async () => {
    const t = setup(route);
    const d = await t.begin("duck");
    t.s.duck = 60 * MIN;
    expect(t.sessions.maxCallMsFor("duck")).toBe(10 * MIN);
    t.s.voice = 20 * MIN;
    expect(t.sessions.maxCallMsFor("duck")).toBe(20 * MIN);
    await t.sessions.end(d.session_id, d.owner, { reason: "idle", usage: null });
    expect(t.s.stale).toBe(1);
    expect(t.sessions.maxCallMsFor("duck")).toBe(60 * MIN);
  });

  it("值沒變時結束不重推設定", async () => {
    const t = setup(route);
    t.s.duck = 30 * MIN;
    const d = await t.begin("duck");
    await t.sessions.end(d.session_id, d.owner, { reason: "idle", usage: null });
    expect(t.s.stale).toBe(0);
  });
});

describe("startNous 與假鴨子", () => {
  let core: NousHandle | null = null;
  let duck: MockDuck | null = null;
  let root = "";
  afterEach(async () => {
    duck?.disconnect();
    await core?.close();
    duck = core = null;
    rmSync(root, { recursive: true, force: true });
  });
  const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 3_000, interval: 10 });
  async function boot(options: Partial<MockDuckOptions> = {}, voice?: Record<string, number>) {
    root = mkdtempSync(join(tmpdir(), "nous-duck-max-call-"));
    const dist = join(root, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>Nous</title>");
    const port = await new Promise<number>((resolve) => {
      const s = createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address() as AddressInfo;
        s.close(() => resolve(port));
      });
    });
    const logs: string[] = [];
    core = await startNous({
      envFile: null, dataDir: join(root, "data"), distDir: dist, fallbackPort: true,
      overrides: { NOUS_CONFIG_DIR: join(root, "config"), NOUS_PROVIDER: "mock", PORT: String(port), NOUS_CAMERA: "off", OPENAI_API_KEY: "", NOUS_WAKE: "off", NOUS_DUCK: "on" },
      log: (line) => logs.push(line),
    });
    const patch = (body: Record<string, number>) => fetch(`${core!.url}/api/settings/voice`, { method: "POST", headers: { "Content-Type": "application/json", Origin: core!.url }, body: JSON.stringify(body) });
    if (voice) expect((await patch(voice)).status).toBe(200);
    duck = new MockDuck({ url: `ws://127.0.0.1:${core.port}/duck-link`, stateIntervalMs: 50, ...options });
    await duck.connect();
    await until(() => expect(logs.some((l) => l.includes("鴨子已連線"))).toBe(true));
    const cap = async (terminal?: string) => {
      const res = await fetch(`${core!.url}/api/settings`, { headers: terminal ? { "X-Nous-Terminal": terminal } : {} });
      return ((await res.json()) as { voice: { realtime_max_call_s: number } }).voice.realtime_max_call_s;
    };
    return { logs, patch, cap, readback: () => duck!.nousHellos.at(-1)?.max_call_s };
  }

  it("鴨子的值只進鴨子終端的設定；改了會更新並回讀；不帶就回到 voice.json", async () => {
    const t = await boot({ maxCallS: 2700 });
    await until(() => expect(t.readback()).toBe(2700));
    expect(await t.cap("duck")).toBe(2700);
    expect(await t.cap()).toBe(1200);
    duck!.setMaxCall(3600);
    await until(() => expect(t.readback()).toBe(3600));
    expect(await t.cap("duck")).toBe(3600);
    expect(t.logs.some((l) => l.includes("max_call_s=3600"))).toBe(true);
    duck!.setMaxCall(undefined);
    await until(() => expect(t.readback()).toBe(1200));
    expect(await t.cap("duck")).toBe(1200);
  });

  it("不合法的值整則 hello 被 schema 擋下：維持原本的值，記一行", async () => {
    const t = await boot({ maxCallS: 1800 });
    await until(() => expect(t.readback()).toBe(1800));
    duck!.sendRaw(JSON.stringify({ protocol_version: "0.1", type: "hello", sent_at_ms: 1, role: "duck", software: "t", max_call_s: 630 }));
    await until(() => expect(t.logs.some((l) => l.includes("不合 schema") && l.includes("/max_call_s"))).toBe(true));
    expect(await t.cap("duck")).toBe(1800);
    expect(t.readback()).toBe(1800);
  });

  it("duck-link 斷線後記住最後報的值，不退回 voice.json", async () => {
    const t = await boot({ maxCallS: 3600 });
    await until(() => expect(t.readback()).toBe(3600));
    duck!.disconnect();
    await until(() => expect(t.logs.some((l) => l.includes("鴨子連線結束"))).toBe(true));
    expect(await t.cap("duck")).toBe(3600);
  });

  it("鴨子沒報：照 voice.json，改了重送回讀；小於 600 秒時不帶，hello 仍合法", async () => {
    const t = await boot({}, { realtime_max_call_s: 300 });
    expect(await t.cap("duck")).toBe(300);
    await until(() => expect(duck!.nousHellos.length).toBeGreaterThan(0));
    expect(t.readback()).toBeUndefined();
    await t.patch({ realtime_max_call_s: 1800 });
    await until(() => expect(t.readback()).toBe(1800));
    expect(await t.cap("duck")).toBe(1800);
  });
});
