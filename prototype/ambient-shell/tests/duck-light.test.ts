import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../server/config.ts";
import { LIGHT_LINE, lightFor, optionsFor, parseChoice, requestFor } from "../server/duck/autonomy/decide.ts";
import { SUMMARY_KEYS, SUMMARY_LIGHT_KEYS, summarize } from "../server/duck/autonomy/snapshot.ts";
import { LIGHT_TEXT as TEXT, LIGHT_TEXT_EN, LIGHT_TOOL, lightNote, lightView } from "../server/duck/light.ts";
import type { CommandOutcome, DuckLink, LinkSnapshot } from "../server/duck/link.ts";
import { DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { IntegrationDispatcher, type AuditEntry } from "../server/integrations/dispatcher.ts";
import { createIntegrations } from "../server/integrations/index.ts";
import { IntegrationRegistry } from "../server/integrations/registry.ts";
import { DUCK_LIGHT_RULE, realtimeToolRules } from "../server/realtime.ts";
import type { AckMessage, StateMessage } from "../shared/duck-link.ts";
import type { ToolResult } from "../shared/integrations.ts";
import { FAST, rig, type Rig } from "./fixtures/duck-rig.ts";
import type { MockDuckOptions } from "./fixtures/mock-duck.ts";

// 鴨子身上的燈：對 mock 鴨子與假連線。沒有真的燈，也沒有接真的鴨子。

let r: Rig | null = null;
let audit: AuditEntry[] = [];
afterEach(async () => {
  await r?.close();
  r = null;
});

const setup = (link: DuckLink, light = true) => {
  audit = [];
  const registry = new IntegrationRegistry({ enabled: { has: () => true } });
  registry.register(new DuckAdapter(link, { timing: FAST, light }));
  return { registry, dispatcher: new IntegrationDispatcher(registry, { audit: (e) => audit.push(e) }) };
};
const call = (link: DuckLink, on: unknown, light = true): Promise<ToolResult> =>
  setup(link, light).dispatcher.execute({ tool: LIGHT_TOOL, args: { on }, route: "live", actor: "agent", sessionId: "s", signal: new AbortController().signal });
const start = async (duck: Partial<MockDuckOptions>) => (r = await rig({ duck })).hub;
const sent = () => r!.duck.received.filter((c) => c.action === "light").map((c) => c.params);

type Light = { hello?: { status: "available" | "degraded" | "unsupported" | "mock"; reason?: string }; state?: { on: boolean | null; mock: boolean } };
/** 不是模擬的鴨子（hello、state 都沒有 mock）：只有燈自己說是不是模擬。假連線，不是實機。 */
const snapshotOf = (light: Light, extra: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
  connected: true, connectedAt: 1, stateAt: Date.now(), rttMs: 1, counters: {} as never,
  hello: { role: "duck", software: "fake", ...(light.hello ? { light: light.hello } : {}) } as LinkSnapshot["hello"],
  state: { mode: "standing", control_source: "none", capabilities: {}, faults: [], ...(light.state ? { light: light.state } : {}) } as unknown as StateMessage,
  ...extra,
});
const fakeLink = (light: Light, ack: Partial<AckMessage>, outcome?: CommandOutcome): DuckLink => ({
  snapshot: () => snapshotOf(light),
  sendCommand: async (): Promise<CommandOutcome> => outcome ?? ({ kind: "ack", ack: { status: "accepted", ...ack } as AckMessage, requestId: "req_00000001", sentSeq: 0, ackSeq: 0, rttMs: 1 }),
} as unknown as DuckLink);

describe("旗標、工具表與規則", () => {
  it("NOUS_DUCK_LIGHT 預設關，只認得 on 與 off", () => {
    const at = (v?: string) => loadConfig({ ...(v === undefined ? {} : { NOUS_DUCK_LIGHT: v }) } as NodeJS.ProcessEnv).duck.light;
    expect([at(), at("off"), at("on")]).toEqual([false, false, true]);
    expect(() => at("1")).toThrow(/NOUS_DUCK_LIGHT/);
  });

  it("旗標關著沒有這個工具，也叫不動；開著是 reversible_write", async () => {
    const hub = await start({ light: { status: "mock" } });
    const names = (light: boolean) => setup(hub, light).registry.functionSpecs("live", "zh-TW", "duck").map((s) => s.name);
    expect(names(false)).not.toContain("app__duck__light");
    expect(names(true)).toContain("app__duck__light");
    expect(await call(hub, true, false)).toMatchObject({ status: "refused", reason: "not_registered" });
    expect(sent()).toEqual([]);
    expect(new DuckAdapter(hub, { light: true }).tools().find((t) => t.id === LIGHT_TOOL)).toMatchObject({ effect: "reversible_write" });
  });

  it("核心接線：duckLight 有給才註冊", async () => {
    const hub = await start({ light: { status: "mock" } });
    const config = loadConfig({ NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck" } as NodeJS.ProcessEnv).ail;
    const has = (deps: { duckLight?: boolean }) => createIntegrations(config, () => {}, undefined, { duck: hub, ...deps })!.dispatcher.handles(LIGHT_TOOL, "live");
    expect([has({}), has({ duckLight: true })]).toEqual([false, true]);
  });

  it("有工具才加規則；規則不說鴨子有燈", () => {
    const caps = (names: string[]) => ({ webSearch: false, home: false, taskWebSearch: false, mcp: [], integrations: () => names.map((name) => ({ type: "function", name, description: "", parameters: { type: "object", properties: {} } })) }) as unknown as Parameters<typeof realtimeToolRules>[0];
    expect(realtimeToolRules(caps(["app__duck__look"]))).not.toContain(DUCK_LIGHT_RULE);
    expect(realtimeToolRules(caps(["app__duck__light"]))).toContain(DUCK_LIGHT_RULE);
    expect(DUCK_LIGHT_RULE).not.toMatch(/你有燈|鴨子有一盞/);
  });

  it("固定句都有英文", () => {
    const en = JSON.parse(readFileSync(new URL("../server/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const k of Object.keys(TEXT) as (keyof typeof TEXT)[]) expect(en[TEXT[k]], k).toBe(LIGHT_TEXT_EN[k]);
  });
});

describe("有沒有燈、開或關，只看鴨子回報", () => {
  it("沒有 hello.light：說明寫沒有燈，指令不送", async () => {
    const hub = await start({});
    const spec = setup(hub).registry.functionSpecs("live", "zh-TW", "duck").find((s) => s.name === "app__duck__light")!;
    expect(spec.description).toContain("沒有回報身上有燈");
    const result = await call(hub, true);
    expect(result).toMatchObject({ ok: false, status: "refused", reason: "unavailable", data: { sent: false } });
    expect(result.message).toContain(TEXT.none);
    expect(sent()).toEqual([]);
  });

  it("開著、關著、不知道、不能用、模擬都照實寫；斷線前的狀態不沿用", () => {
    const note = (light: Light, extra?: Partial<LinkSnapshot>) => lightNote(snapshotOf(light, extra), "zh-TW");
    const hello = { status: "degraded" as const };
    expect(note({ hello, state: { on: true, mock: false } })).toBe("現在是開著。");
    expect(note({ hello, state: { on: false, mock: false } })).toBe("現在是關著。");
    expect(note({ hello, state: { on: null, mock: false } })).toContain("不知道");
    expect(note({ hello: { status: "unsupported" }, state: { on: null, mock: false } })).toContain("不能用");
    expect(note({ hello: { status: "mock" }, state: { on: true, mock: true } })).toContain("模擬");
    expect(note({ hello, state: { on: true, mock: false } }, { connectedAt: Date.now() + 1_000 })).toContain("不知道");
    expect(note({ hello, state: { on: true, mock: false } }, { connected: false })).toBe("鴨子現在沒有連線，不知道身上有沒有燈：不要說自己有燈。");
    expect(lightView(snapshotOf({}))).toBeNull();
  });

  it("app.duck.status 帶燈的狀態；沒有燈是 null，旗標關著不帶", async () => {
    const status = async (hub: DuckLink, light: boolean) => (await setup(hub, light).dispatcher.execute({ tool: "app.duck.status", args: {}, route: "live", actor: "agent", sessionId: "s" })).data as Record<string, unknown>;
    const hub = await start({ light: { status: "mock" } });
    expect(await status(hub, true)).toMatchObject({ light: { status: "mock", on: false, mock: true } });
    expect(await status(hub, false)).not.toHaveProperty("light");
    await r!.close();
    expect((await status(await start({}), true)).light).toBeNull();
  });
});

describe("app.duck.light 的結果", () => {
  it("開和關：回讀一致才 confirmed，不說燈亮了", async () => {
    const hub = await start({ light: { status: "mock" } });
    const on = await call(hub, true);
    expect(on).toMatchObject({ ok: true, status: "confirmed", data: { applied: { on: true }, mock: true } });
    expect(on.message).toContain(TEXT.on);
    expect((await call(hub, false)).message).toContain(TEXT.off);
    expect(sent()).toEqual([{ on: true }, { on: false }]);
  });

  it.each(["yes", 1, undefined])("on 不是布林值（%s）不送", async (value) => {
    const hub = await start({ light: { status: "mock" } });
    expect(await call(hub, value)).toMatchObject({ ok: false, status: "refused" });
    expect(sent()).toEqual([]);
  });

  it("鴨子收下但沒回報是 unconfirmed；回報相反是 failed", async () => {
    expect(await call(await start({ light: { status: "mock", applied: {} } }), true)).toMatchObject({ ok: false, status: "unconfirmed" });
    await r!.close();
    expect(await call(await start({ light: { status: "mock", applied: { on: false } } }), true)).toMatchObject({ ok: false, status: "failed" });
  });

  it.each([
    ["unsupported", "light_disabled", "refused", TEXT.disabled], ["unsupported", "light_closed", "refused", TEXT.closed], ["hardware_fault", "light_open_failed", "refused", TEXT.openFailed],
    ["hardware_fault", "light_write_failed", "failed", TEXT.uncertain], ["hardware_fault", "light_readback_mismatch", "failed", TEXT.uncertain], ["hardware_fault", "light_something_new", "failed", TEXT.uncertain],
  ] as const)("%s／%s → %s", async (reason, cause, status, text) => {
    const hub = await start({ light: { status: "mock" }, rejectWith: () => ({ reason, cause }) });
    const result = await call(hub, true);
    expect(result).toMatchObject({ ok: false, status, data: { duck_reason: reason, cause } });
    expect(result.message).toContain(text);
  });

  it("不認得的拒絕原因走一般的拒絕說法", async () => {
    const hub = await start({ light: { status: "mock" }, rejectWith: () => ({ reason: "expired" }) });
    const result = await call(hub, true);
    expect(result).toMatchObject({ ok: false, status: "refused", reason: "timeout", data: { duck_reason: "expired" } });
    expect(result.message).toContain("鴨子拒絕了，沒有執行");
  });

  it.each([
    ["refused", { status: "rejected", reason: "unsupported", cause: "light_disabled" }, undefined],
    ["refused", { status: "rejected", reason: "expired" }, undefined],
    ["failed", { status: "rejected", reason: "hardware_fault", cause: "light_write_failed" }, undefined],
    ["unconfirmed", {}, undefined],
    ["unknown", {}, { kind: "no_ack", requestId: "req_00000001", sentSeq: 0 }],
    ["unknown", {}, { kind: "link_lost", requestId: "req_00000001", sentSeq: 0 }],
  ] satisfies [string, Partial<AckMessage>, CommandOutcome | undefined][])("只有燈是模擬、結果是 %s：照樣標示（%j）", async (status, ack, outcome) => {
    const result = await call(fakeLink({ hello: { status: "mock" } }, ack, outcome), true);
    expect(result).toMatchObject({ ok: false, status, data: { mock: true } });
    expect(result.message.startsWith("（模擬）")).toBe(true);
    expect(audit).toMatchObject([{ status, mock: true }]);
  });

  it("沒有回覆、送出後斷線是 unknown；沒連線是 failed", async () => {
    expect(await call(await start({ light: { status: "mock" }, ackMode: () => "silent" }), true)).toMatchObject({ status: "unknown" });
    await r!.close();
    const hub = await start({ light: { status: "mock" }, ackMode: () => "disconnect" });
    expect(await call(hub, true)).toMatchObject({ status: "unknown" });
    expect(await call(hub, true)).toMatchObject({ status: "failed", reason: "unavailable" });
  });

  it("鴨子是真的、只有燈是模擬：結果、句子與稽核都標示；真的燈不標", async () => {
    for (const light of [{ hello: { status: "mock" }, state: { on: false, mock: true } }, { hello: { status: "degraded" }, state: { on: false, mock: true } }, { hello: { status: "mock" } }] satisfies Light[]) {
      const result = await call(fakeLink(light, { applied: { on: true } }), true);
      expect(result).toMatchObject({ status: "confirmed", data: { mock: true } });
      expect(result.message.startsWith("（模擬）")).toBe(true);
      expect(audit).toMatchObject([{ status: "confirmed", mock: true }]);
    }
    const real = await call(fakeLink({ hello: { status: "degraded" }, state: { on: false, mock: false } }, { applied: { on: true } }), true);
    expect(real).toMatchObject({ status: "confirmed", message: TEXT.on });
    expect(real.data).not.toHaveProperty("mock");
    expect(audit[0]).not.toHaveProperty("mock");
  });
});

describe("自主：選項與送給模型的內容", () => {
  const lamp = snapshotOf({ hello: { status: "degraded", reason: "SECRET-REASON" }, state: { on: true, mock: false } });
  const clock = { hour: 12, minute: 0 };

  it("旗標開著而且鴨子回報有燈才有開關燈；鴨子說不能用時不列", () => {
    const options = (enabled: boolean, s: LinkSnapshot) => optionsFor(null, summarize(s.state!, "tick", clock, 0, lightFor(enabled, s))).filter((o) => o.startsWith("light"));
    expect(options(true, lamp)).toEqual(["light:on", "light:off"]);
    expect(options(false, lamp)).toEqual([]);
    expect(options(true, snapshotOf({}))).toEqual([]);
    expect(options(true, snapshotOf({ hello: { status: "unsupported" }, state: { on: null, mock: false } }))).toEqual([]);
  });

  it("只多送燈的開關與是不是模擬；沒有燈時和之前一樣", () => {
    const summary = summarize(lamp.state!, "tick", clock, 0, lightFor(true, lamp));
    expect(summary.light).toEqual({ on: true, mock: false });
    expect(Object.keys(summary).filter((k) => !(SUMMARY_KEYS as readonly string[]).includes(k))).toEqual([SUMMARY_LIGHT_KEYS[0]]);
    const request = requestFor(summary, optionsFor(null, summary), "BASE");
    expect(request.instructions).toBe(`BASE${LIGHT_LINE}`);
    expect(JSON.stringify(request)).not.toContain("SECRET");
    const without = summarize(lamp.state!, "tick", clock, 0, lightFor(false, lamp));
    expect(without).not.toHaveProperty("light");
    expect(requestFor(without, optionsFor(null, without), "BASE").instructions).toBe("BASE");
  });

  it("沒有給這個選項時，模型選了也不算", () => {
    const calls = [{ call_id: "c", name: "choose_action", arguments: JSON.stringify({ action: "light:on" }) }];
    expect(parseChoice(calls, ["none"])).toMatchObject({ error: "invalid" });
    expect(parseChoice(calls, ["none", "light:on"])).toMatchObject({ decision: "act", tool: "light", choice: "on" });
  });
});
