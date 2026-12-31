import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../server/config.ts";
import { optionsFor } from "../server/duck/autonomy/decide.ts";
import { summarize } from "../server/duck/autonomy/snapshot.ts";
import type { CommandOutcome, DuckLink, LinkSnapshot } from "../server/duck/link.ts";
import { createValidator } from "../server/duck/schema.ts";
import { codePoints, projectorView, SHOW_OFF_TOOL, SHOW_OFF_TIMEOUT_MS, SHOW_TEXT as TEXT, SHOW_TEXT_EN, SHOW_TIMEOUT_MS, SHOW_TIMING, SHOW_TOOL, SHOW_TTL_MS, showNote, splitLines, type ShowTiming } from "../server/duck/show.ts";
import { DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { IntegrationDispatcher, type AuditEntry } from "../server/integrations/dispatcher.ts";
import { createIntegrations } from "../server/integrations/index.ts";
import { IntegrationRegistry } from "../server/integrations/registry.ts";
import { DUCK_SHOW_RULE, realtimeToolRules } from "../server/realtime.ts";
import type { AckMessage, StateMessage } from "../shared/duck-link.ts";
import type { ToolResult } from "../shared/integrations.ts";
import { FAST, rig, sleep, until, type Rig } from "./fixtures/duck-rig.ts";
import type { MockDuckOptions } from "./fixtures/mock-duck.ts";

// 投影：對 mock 鴨子與假連線，卡片是合成的字。沒有真的投影機，也沒有接真的鴨子。

const QUICK: ShowTiming = { ackMs: 250, maxWaitMs: 400, marginMs: 100, offMs: 300 };
let r: Rig | null = null;
let audit: AuditEntry[] = [];
let logs: string[] = [];
afterEach(async () => {
  await r?.close();
  r = null;
});

const setup = (link: DuckLink, show: ShowTiming | null = QUICK) => {
  audit = [];
  logs = [];
  const registry = new IntegrationRegistry({ enabled: { has: () => true } });
  registry.register(new DuckAdapter(link, { timing: FAST, log: (l) => logs.push(l), ...(show ? { show } : {}) }));
  return { registry, dispatcher: new IntegrationDispatcher(registry, { audit: (e) => audit.push(e) }) };
};
const call = (link: DuckLink, tool: string, args: unknown, over: { show?: ShowTiming | null; page?: string; signal?: AbortSignal } = {}): Promise<ToolResult> =>
  setup(link, over.show === undefined ? QUICK : over.show).dispatcher.execute({ tool, args, route: "live", actor: "agent", sessionId: "s", page: over.page ?? "duck", signal: over.signal ?? new AbortController().signal });
const show = (link: DuckLink, args: unknown = { kind: "card", title: "晚餐" }) => call(link, SHOW_TOOL, args);
const off = (link: DuckLink) => call(link, SHOW_OFF_TOOL, {});
const start = async (projector: MockDuckOptions["projector"] | null = {}, duck: Partial<MockDuckOptions> = {}) => {
  await r?.close();
  return (r = await rig({ duck: { ...(projector ? { projector } : {}), ...duck } })).hub;
};
const sent = () => r!.duck.received.filter((c) => c.action === "show" || c.action === "show_off");

const HELLO = { status: "degraded" as const, kinds: ["card", "test"], icons: ["info", "check"], card: { title_chars: 16, lines: 4, line_chars: 24 } };
const STATE = { ready: true, on: false, kind: null, request_id: null, hdmi: "connected" as const, power: "unknown" as const, mock: false };
/** 不是模擬的鴨子：只有投影機自己說是不是模擬。假連線，不是實機。 */
const snapshotOf = (hello: Partial<typeof HELLO> | { status: "mock" | "unsupported" } | null = {}, state: Partial<NonNullable<StateMessage["projector"]>> | null = {}, extra: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
  connected: true, connectedAt: 1, stateAt: Date.now(), rttMs: 1, counters: {} as never,
  hello: { role: "duck", software: "fake", ...(hello ? { projector: { ...HELLO, ...hello } } : {}) } as LinkSnapshot["hello"],
  state: { mode: "standing", control_source: "none", capabilities: {}, faults: [], ...(state ? { projector: { ...STATE, ...state } } : {}) } as unknown as StateMessage,
  ...extra,
});
const fakeLink = (snapshot: LinkSnapshot, ack: Partial<AckMessage>, wait: unknown = "timeout", outcome?: CommandOutcome): DuckLink => ({
  snapshot: () => snapshot,
  sendCommand: async (): Promise<CommandOutcome> => outcome ?? ({ kind: "ack", ack: { status: "accepted", ...ack } as AckMessage, requestId: "req_00000001", sentSeq: 0, ackSeq: 0, rttMs: 1 }),
  waitFor: async () => wait,
} as unknown as DuckLink);
const event = (name: string, body: Record<string, unknown>) => ({ seq: 1, at: 1, kind: "event", event: { event: name, event_id: "e", request_id: "req_00000001", ...body } });

describe("旗標、工具表與規則", () => {
  it("NOUS_DUCK_SHOW 預設關，只認得 on 與 off", () => {
    const at = (v?: string) => loadConfig({ ...(v === undefined ? {} : { NOUS_DUCK_SHOW: v }) } as NodeJS.ProcessEnv).duck.show;
    expect([at(), at("off"), at("on")]).toEqual([false, false, true]);
    expect(() => at("1")).toThrow(/NOUS_DUCK_SHOW/);
  });

  it("旗標關著沒有這兩個工具，也叫不動", async () => {
    const hub = await start();
    const names = (timing: ShowTiming | null) => setup(hub, timing).registry.functionSpecs("live", "zh-TW", "duck").map((s) => s.name).filter((n) => n.includes("show"));
    expect(names(null)).toEqual([]);
    expect(names(QUICK)).toEqual(["app__duck__show", "app__duck__show_off"]);
    for (const tool of [SHOW_TOOL, SHOW_OFF_TOOL]) expect(await call(hub, tool, tool === SHOW_TOOL ? { kind: "test" } : {}, { show: null })).toMatchObject({ status: "refused", reason: "not_registered" });
    expect(sent()).toEqual([]);
  });

  it("只在鴨子終端開始的對話提供", async () => {
    const hub = await start();
    expect(setup(hub).registry.functionSpecs("live", "zh-TW", "main").map((s) => s.name)).not.toContain("app__duck__show");
    expect(await call(hub, SHOW_TOOL, { kind: "test" }, { page: "main" })).toMatchObject({ status: "refused", reason: "page_not_supported" });
    expect(sent()).toEqual([]);
  });

  it("核心接線：duckShow 有給才註冊", async () => {
    const hub = await start();
    const config = loadConfig({ NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck" } as NodeJS.ProcessEnv).ail;
    const has = (deps: { duckShow?: boolean }) => createIntegrations(config, () => {}, undefined, { duck: hub, ...deps })!.dispatcher.handles(SHOW_TOOL, "live");
    expect([has({}), has({ duckShow: true })]).toEqual([false, true]);
  });

  it("不提供圖片：參數與 kind 都沒有", async () => {
    const hub = await start();
    const defs = new DuckAdapter(hub, { show: true }).tools().filter((t) => t.id === SHOW_TOOL || t.id === SHOW_OFF_TOOL);
    expect(defs.map((d) => d.effect)).toEqual(["reversible_write", "reversible_write"]);
    expect(Object.keys(defs[0]!.inputSchema.properties)).toEqual(["kind", "title", "lines", "icon"]);
    for (const args of [{ kind: "image" }, { kind: "card", title: "字", jpeg_b64: "AAAA" }]) expect(await show(hub, args)).toMatchObject({ status: "refused", reason: "invalid_arguments" });
    expect(sent()).toEqual([]);
  });

  it("時限：等 ack 比 ttl 長，兩段加起來在工具時限內", () => {
    expect(SHOW_TIMING.ackMs).toBeGreaterThan(SHOW_TTL_MS);
    expect(SHOW_TIMING.ackMs + SHOW_TIMING.maxWaitMs).toBeLessThan(SHOW_TIMEOUT_MS);
    expect(SHOW_TIMING.ackMs + SHOW_TIMING.offMs).toBeLessThan(SHOW_OFF_TIMEOUT_MS);
  });

  it("有工具才加規則；規則不說照在地上了，也不宣稱有投影機", () => {
    const caps = (names: string[]) => ({ webSearch: false, home: false, taskWebSearch: false, mcp: [], integrations: () => names.map((name) => ({ type: "function", name, description: "", parameters: { type: "object", properties: {} } })) }) as unknown as Parameters<typeof realtimeToolRules>[0];
    expect(realtimeToolRules(caps(["app__duck__look"]))).not.toContain(DUCK_SHOW_RULE);
    expect(realtimeToolRules(caps(["app__duck__show"]))).toContain(DUCK_SHOW_RULE);
    expect(DUCK_SHOW_RULE).toContain("不能說已經照在地上了");
    expect(DUCK_SHOW_RULE).not.toMatch(/你有投影機|鴨子有投影機/);
  });

  it("不在自主行動的選項裡", () => {
    const s = snapshotOf();
    expect(optionsFor(null, summarize(s.state!, "tick", { hour: 12, minute: 0 }, 0)).filter((o) => o.startsWith("show"))).toEqual([]);
  });

  it("固定句都有英文", () => {
    const en = JSON.parse(readFileSync(new URL("../server/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const k of Object.keys(TEXT) as (keyof typeof TEXT)[]) expect(en[TEXT[k]], k).toBe(SHOW_TEXT_EN[k]);
  });
});

describe("字數與分行", () => {
  const { samples } = JSON.parse(readFileSync(new URL("./fixtures/duck-link/show-text.json", import.meta.url), "utf8")) as { samples: { text: string; code_points: number; why: string }[] };
  it.each(samples.map((s) => [s.why, s] as const))("共用範例：%s", (_why, s) => expect(codePoints(s.text)).toBe(s.code_points));

  it("各種換行都分得開；只去掉結尾的換行，中間空行與空白保留", () => {
    expect(splitLines("a\r\nb\rc\n\n d \n\n")).toEqual(["a", "b", "c", "", " d "]);
    expect(splitLines("\n")).toEqual([]);
  });

  it("上限照鴨子回報的：剛好可以，多一個字、多一行就不送，也不截斷", async () => {
    const hub = await start({ card: { title_chars: 2, lines: 2, line_chars: 3 } });
    expect(await show(hub, { kind: "card", title: "𠮷𠮷", lines: "一二三\n四" })).toMatchObject({ status: "confirmed" });
    expect(sent().map((c) => c.params)).toEqual([{ kind: "card", title: "𠮷𠮷", lines: ["一二三", "四"] }]);
    for (const [args, over] of [[{ title: "一二三" }, "title"], [{ lines: "一\n二\n三" }, "line_count"], [{ lines: "一二三四" }, "line_length"]] as const) {
      const result = await show(hub, { kind: "card", ...args });
      expect(result).toMatchObject({ status: "refused", reason: "invalid_arguments", data: { sent: false, over: [over], limits: { title_chars: 2, lines: 2, line_chars: 3 } } });
      expect(result.message).toContain(TEXT.tooLong);
    }
    expect(sent()).toHaveLength(1);
  });

  it.each([
    [{ kind: "card" }, TEXT.empty], [{ kind: "card", title: " ", lines: " \n " }, TEXT.empty],
    [{ kind: "test", title: "字" }, TEXT.testWithText], [{ kind: "card", title: "字", icon: "rocket" }, TEXT.unknownIcon],
  ] as const)("內容不對就不送：%j", async (args, text) => {
    const result = await show(await start(), args);
    expect(result).toMatchObject({ status: "refused", reason: "invalid_arguments", data: { sent: false } });
    expect(result.message).toContain(text);
    expect(sent()).toEqual([]);
  });

  it("鴨子不收這種畫面就不送", async () => {
    expect((await show(await start({ kinds: ["test"] }))).message).toContain(TEXT.kindNotOffered);
    expect(sent()).toEqual([]);
  });
});

describe("能不能投、上限與圖示只看鴨子回報", () => {
  it("沒有 hello.projector：兩個指令都不送", async () => {
    const hub = await start(null);
    for (const result of [await show(hub), await off(hub)]) {
      expect(result).toMatchObject({ ok: false, status: "refused", reason: "unavailable", data: { sent: false } });
      expect(result.message).toContain(TEXT.none);
    }
    expect(sent()).toEqual([]);
  });

  it("說明帶上限、圖示與現況", async () => {
    const spec = setup(await start()).registry.functionSpecs("live", "zh-TW", "duck").find((s) => s.name === "app__duck__show")!;
    expect(spec.description).toContain("不要用 emoji");
    expect(spec.description).toContain("title 16 個字，lines 最多 4 行、每行 24 個字");
    expect(spec.description).toContain("info、check");
    expect(showNote(snapshotOf(), "zh-TW")).not.toMatch(/模擬|投不了/);
    expect(showNote(snapshotOf({}, { ready: false, reason: "hdmi_disconnected" }), "zh-TW")).toContain("還是可以試一次");
    expect(showNote(snapshotOf({ status: "mock" }), "en")).toContain("simulated");
    expect(showNote(snapshotOf({ icons: [] }), "zh-TW")).toContain("不要帶 icon");
    expect(showNote(snapshotOf(null), "zh-TW")).toContain("沒有回報可以投影");
    expect(showNote(snapshotOf({}, {}, { connected: false }), "zh-TW")).toContain("沒有連線");
  });

  it("state 說不能投，使用者要求時照樣送，以 ack 為準", async () => {
    expect(await show(await start({ notReady: "hdmi_disconnected" }))).toMatchObject({ status: "confirmed" });
  });

  it("app.duck.status 帶投影狀態，看得到是不是這一次的；斷線前的不沿用", async () => {
    const status = async (hub: DuckLink, timing: ShowTiming | null = QUICK) => (await call(hub, "app.duck.status", {}, { show: timing })).data as Record<string, unknown>;
    const hub = await start();
    const id = ((await show(hub)).data as { request_id: string }).request_id;
    expect((await status(hub)).projector).toMatchObject({ on: true, kind: "card", request_id: id, mock: true });
    expect(await status(hub, null)).not.toHaveProperty("projector");
    expect(projectorView(snapshotOf({}, { on: true, power_off_failed: true }, { connectedAt: Date.now() + 1_000 }))).toMatchObject({ on: null, ready: null });
    expect(projectorView(snapshotOf({}, { power_off_failed: true }))).toMatchObject({ power_off_failed: true });
    expect((await status(await start(null))).projector).toBeNull();
    expect((await status(await start({ notReady: "low_battery" }))).projector).toMatchObject({ ready: false, reason: "low_battery", on: false });
  });
});

describe("app.duck.show 的結果", () => {
  it("show_result ok 才 confirmed，而且只說送到投影機", async () => {
    const result = await show(await start(), { kind: "card", title: "晚餐", lines: "六點半\n記得洗手", icon: "info" });
    expect(result).toMatchObject({ ok: true, status: "confirmed", data: { mock: true, light_on_floor: "unknown", applied: { expect_s: 1 } } });
    expect(result.message).toContain(TEXT.sent);
    expect(sent()).toMatchObject([{ action: "show", ttl_ms: SHOW_TTL_MS, params: { kind: "card", title: "晚餐", lines: ["六點半", "記得洗手"], icon: "info" } }]);
  });

  it("測試圖只帶 kind", async () => {
    expect(await show(await start(), { kind: "test" })).toMatchObject({ status: "confirmed" });
    expect(sent()[0]!.params).toEqual({ kind: "test" });
  });

  it.each([
    ["superseded", TEXT.superseded], ["cancelled", TEXT.cancelled], ["power_failed", TEXT.powerFailed], ["render_failed", TEXT.renderFailed], ["screen_unavailable", TEXT.screenUnavailable],
    ["screen_write_failed", TEXT.screenWriteFailed], ["hdmi_disconnected", TEXT.hdmiDisconnected], ["low_battery", TEXT.lowBattery], ["timeout", TEXT.resultTimeout], ["something_new", TEXT.unknownCause],
  ] as const)("show_result 失敗 %s → failed", async (reason, text) => {
    const result = await show(await start({ result: reason }));
    expect(result).toMatchObject({ ok: false, status: "failed", data: { show_reason: reason } });
    expect(result.message).toContain(text);
  });

  it("換畫面：前一個還沒顯示就是 failed，後一個 confirmed", async () => {
    const hub = await start({ delayMs: 1_000 });
    const first = show(hub, { kind: "test" });
    await until(() => sent().length === 1);
    const second = show(hub);
    expect(await first).toMatchObject({ status: "failed", data: { show_reason: "superseded" } });
    expect(await second).toMatchObject({ status: "confirmed" });
  });

  it("收下但等不到結果是 unconfirmed；暖機比上限久時不會一直等", async () => {
    const hub = await start({ result: "silent", expectS: 120 });
    const t0 = Date.now();
    const result = await show(hub);
    expect(result).toMatchObject({ ok: false, status: "unconfirmed", data: { applied: { expect_s: 120 } } });
    expect((result.data as { request_id: string }).request_id).toBe(sent()[0]!.request_id);
    expect(result.message).toContain(TEXT.pending);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("等的時間：expect_s 加餘裕，最多到上限；沒帶就等到上限", async () => {
    const waits: number[] = [];
    for (const applied of [{ expect_s: 10 }, { expect_s: 120 }, {}, { expect_s: -1 }]) {
      const link = { ...fakeLink(snapshotOf(), { applied }), waitFor: async (_m: unknown, o: { timeoutMs: number }) => (waits.push(o.timeoutMs), "timeout") } as unknown as DuckLink;
      await call(link, SHOW_TOOL, { kind: "test" }, { show: SHOW_TIMING });
    }
    expect(waits).toEqual([15_000, 53_000, 53_000, 53_000]);
  });

  it("收下後斷線或中止是 unconfirmed；沒等到 ack 是 unknown；沒連線是 failed", async () => {
    const hub = await start({ result: "silent" });
    const pending = show(hub);
    await until(() => sent().length === 1);
    await sleep(30);
    r!.duck.disconnect();
    expect(await pending).toMatchObject({ status: "unconfirmed" });
    expect(await show(hub)).toMatchObject({ status: "failed", reason: "unavailable" });
    expect(await off(hub)).toMatchObject({ status: "failed", reason: "unavailable" });
    expect(await call(fakeLink(snapshotOf(), {}, "aborted"), SHOW_TOOL, { kind: "test" })).toMatchObject({ status: "unconfirmed" });
    expect(await show(await start({}, { ackMode: () => "silent" }))).toMatchObject({ status: "unknown", reason: "timeout" });
    expect(await show(await start({}, { ackMode: () => "disconnect" }))).toMatchObject({ status: "unknown" });
  });

  it.each([
    ["unsupported", "projector_disabled", TEXT.disabled, "unavailable"], ["unsupported", "projector_closed", TEXT.closed, "unavailable"], ["unsupported", "renderer_missing", TEXT.rendererMissing, "unavailable"],
    ["unsupported", "font_missing", TEXT.fontMissing, "unavailable"], ["hardware_fault", "hdmi_disconnected", TEXT.hdmiDisconnected, "unavailable"], ["hardware_fault", "hdmi_unknown", TEXT.hdmiUnknown, "unavailable"], ["low_battery", "low_battery", TEXT.lowBattery, "unavailable"],
    ["hardware_fault", "screen_unavailable", TEXT.screenUnavailable, "unavailable"], ["invalid", "too_long", TEXT.tooLong, "invalid_arguments"], ["invalid", "unsupported_char", TEXT.unsupportedChar, "invalid_arguments"],
    ["invalid", "unknown_icon", TEXT.unknownIcon, "invalid_arguments"], ["invalid", "bad_content", TEXT.badContent, "invalid_arguments"], ["invalid", "constructor", TEXT.unknownCause, "unavailable"], ["internal", undefined, TEXT.unknownCause, "unavailable"],
  ] as const)("鴨子拒絕 %s／%s", async (reason, cause, text, aios) => {
    const result = await show(await start({}, { rejectWith: () => ({ reason, detail: "DETAIL-TEXT", ...(cause ? { cause } : {}) }) }));
    expect(result).toMatchObject({ ok: false, status: "refused", reason: aios, data: { duck_reason: reason, ...(cause ? { cause } : {}) } });
    expect(result.message).toContain(text);
    expect(JSON.stringify(result)).not.toContain("DETAIL-TEXT");
  });

  it("過期是 refused／timeout", async () => {
    expect(await show(await start({}, { rejectWith: () => ({ reason: "expired" }) }))).toMatchObject({ status: "refused", reason: "timeout" });
  });
});

describe("app.duck.show_off 的結果", () => {
  it("本來就關著：ack 帶 applied.on false 就是 confirmed", async () => {
    const result = await off(await start());
    expect(result).toMatchObject({ status: "confirmed", data: { applied: { on: false } } });
    expect(result.message).toContain(TEXT.off);
    expect(sent().map((c) => c.params)).toEqual([undefined]);
  });

  it("原本開著：等到關好才 confirmed；沒關好是 unconfirmed", async () => {
    const hub = await start();
    await show(hub);
    expect(await off(hub)).toMatchObject({ status: "confirmed" });
    await until(() => hub.snapshot().state?.projector?.on === false);
    const stuck = await start({ off: "silent" });
    await show(stuck);
    expect(await off(stuck)).toMatchObject({ ok: false, status: "unconfirmed" });
  });

  it("暖機中就叫關：show 是 failed（cancelled），show_off 靠 state 確認", async () => {
    const hub = await start({ delayMs: 3_000 });
    const pending = show(hub);
    await until(() => sent().length === 1);
    expect(await off(hub)).toMatchObject({ status: "confirmed" });
    expect(await pending).toMatchObject({ status: "failed", data: { show_reason: "cancelled" } });
  });

  it("電源沒關掉：說畫面關了但電源沒關掉；再叫一次還是照實說", async () => {
    const hub = await start({ off: "power_stuck" });
    await show(hub);
    for (let i = 0; i < 2; i++) {
      const result = await off(hub);
      expect(result).toMatchObject({ status: "confirmed", data: { power_off_failed: true } });
      expect(result.message).toContain(TEXT.offPowerStuck);
      await until(() => hub.snapshot().state?.projector?.power_off_failed === true);
    }
  });
});

describe("模擬標示與內容不外洩", () => {
  it("鴨子是真的、只有投影機是模擬：每種結果與稽核都標示；真的不標", async () => {
    const ok = event("show_result", { data: { ok: true, kind: "test", mock: false } });
    for (const link of [
      fakeLink(snapshotOf({ status: "mock" }), {}, ok), fakeLink(snapshotOf({}, { mock: true }), {}, ok), fakeLink(snapshotOf(), {}, event("show_result", { data: { ok: true, kind: "test", mock: true } })),
      fakeLink(snapshotOf({ status: "mock" }), {}, "timeout"), fakeLink(snapshotOf({ status: "mock" }), { status: "rejected", reason: "unsupported", cause: "projector_disabled" }),
      fakeLink(snapshotOf({ status: "mock" }), {}, "timeout", { kind: "no_ack", requestId: "req_00000001", sentSeq: 0 }),
    ]) {
      const result = await show(link, { kind: "test" });
      expect(result.message.startsWith("（模擬）")).toBe(true);
      expect(result.message.match(/（模擬）/g)).toHaveLength(1);
      expect(audit).toMatchObject([{ mock: true }]);
    }
    const real = await show(fakeLink(snapshotOf(), {}, ok), { kind: "test" });
    expect(real).toMatchObject({ status: "confirmed", message: TEXT.sent });
    expect(real.data).not.toHaveProperty("mock");
  });

  it("標題與內文不進 log、稽核、結果；驗證錯誤只有欄位與規則", async () => {
    const secret = { kind: "card", title: "SECRET-T", lines: "SECRET-L" };
    const seen: string[] = [];
    for (const [projector, duck] of [[{}, {}], [{ result: "render_failed" }, {}], [{ card: { title_chars: 1, lines: 1, line_chars: 1 } }, {}], [{}, { rejectWith: () => ({ reason: "invalid" as const, cause: "unsupported_char" }) }]] as [MockDuckOptions["projector"], Partial<MockDuckOptions>][]) {
      const result = await show(await start(projector, duck), secret);
      seen.push(JSON.stringify(result), ...logs, ...r!.logs, JSON.stringify(audit));
    }
    // 鴨子宣告的上限比 schema 寬時，過不了 schema 的內容不會送，錯誤也不帶值。
    const long = await show(await start({ card: { title_chars: 999, lines: 4, line_chars: 999 } }), { kind: "card", title: "SECRET".repeat(50) });
    expect(long).toMatchObject({ status: "refused", reason: "invalid_arguments", data: { sent: false } });
    expect(sent()).toEqual([]);
    seen.push(JSON.stringify(long), ...logs, ...r!.logs);
    const bad = createValidator().validate({ protocol_version: "0.1", type: "command", sent_at_ms: 1, request_id: "req_00000001", action: "show", ttl_ms: 1_000, params: { kind: "card", title: "SECRET", SECRET: "SECRET" } });
    expect(bad.ok).toBe(false);
    seen.push(JSON.stringify(bad));
    expect(seen.join("\n")).not.toContain("SECRET");
    expect(seen.join("\n")).toContain('鴨子：送出 show {\\"kind\\":\\"card\\"}'.replaceAll("\\", ""));
  });
});
