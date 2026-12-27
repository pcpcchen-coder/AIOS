import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../server/config.ts";
import { CodexError, type CodexTurn, type CodexTurnRequest } from "../server/codex-responses.ts";
import { createValidator } from "../server/duck/schema.ts";
import { DuckSee, PHOTO_WAIT_MS, SEE_TOOL, type SeeStep } from "../server/duck/see/see.ts";
import { SeeTiming } from "../server/duck/voice-timing.ts";
import { DUCK_SEE_TEXT as TEXT, DUCK_SEE_TEXT_EN } from "../server/duck/see/text.ts";
import { DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { IntegrationDispatcher } from "../server/integrations/dispatcher.ts";
import { IntegrationRegistry } from "../server/integrations/registry.ts";
import { LiveToolCaller } from "../server/live-tool-caller.ts";
import { DUCK_SEE_RULE, realtimeToolRules } from "../server/realtime.ts";
import type { CommandMessage } from "../shared/duck-link.ts";
import type { ToolResult } from "../shared/integrations.ts";
import { FAST, rig, sleep, until, type Rig } from "./fixtures/duck-rig.ts";
import type { MockDuckOptions } from "./fixtures/mock-duck.ts";

// ADR-0004：看東西的工具，對 mock 鴨子與假的看圖模型。照片是合成位元組（fixture，只有 JPEG 開頭，不是影像）。不是實機驗證。

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3_000, "PHOTO_CANARY_")]).toString("base64");
const CANARY = JPEG.slice(200, 260);
const PHOTO = { ok: true, jpeg_b64: JPEG, width: 640, height: 360, age_s: 0.05, luma: 120, chroma: 20 };

let r: Rig | null = null;
let dispatcher: IntegrationDispatcher;
let registry: IntegrationRegistry;
let turn: ReturnType<typeof vi.fn<(request: CodexTurnRequest) => Promise<CodexTurn>>>;
let audit: unknown[] = [];
let steps: SeeStep[] = [];

afterEach(async () => {
  await r?.close();
  r = null;
});

const say = (text: string): CodexTurn => ({ text, calls: [], citations: [], model: "fixture", replay: [] });

async function start(duck: Partial<MockDuckOptions>, photoMs = 300): Promise<void> {
  r = await rig({ duck });
  turn = vi.fn(async () => say("桌上有一個杯子。"));
  audit = [];
  steps = [];
  const see = new DuckSee({ link: r.hub, responses: { turn }, timing: { ackMs: 200, photoMs }, onStep: (step) => steps.push(step) });
  registry = new IntegrationRegistry({ enabled: { has: () => true } });
  registry.register(new DuckAdapter(r.hub, { timing: FAST, see, log: (l) => r!.logs.push(l) }));
  dispatcher = new IntegrationDispatcher(registry, { audit: (e) => audit.push(e) });
}

const call = (tool: string, args: Record<string, unknown> = {}, signal = new AbortController().signal, page = "duck"): Promise<ToolResult> =>
  dispatcher.execute({ tool, args, route: "live", actor: "agent", sessionId: "s", signal, page });
const raw = (body: Record<string, unknown>) => r!.duck.sendRaw(JSON.stringify({ protocol_version: "0.1", sent_at_ms: 1, ...body }));
const wants = () => r!.duck.received.filter((c) => c.action === "photo").map((c) => c.params?.want);

describe("旗標、工具表與規則", () => {
  it("NOUS_DUCK_SEE 預設關，只認得 on 與 off", () => {
    const at = (v?: string) => loadConfig({ ...(v === undefined ? {} : { NOUS_DUCK_SEE: v }) } as NodeJS.ProcessEnv).duck.see;
    expect([at(), at("off"), at("on")]).toEqual([false, false, true]);
    expect(() => at("1")).toThrow(/NOUS_DUCK_SEE/);
  });

  it("沒有給 see 時沒有這兩個工具；有給時只在鴨子終端，別的頁面也叫不動", async () => {
    await start({ photo: () => PHOTO });
    const names = (a: DuckAdapter, page: string) => {
      const registry = new IntegrationRegistry({ enabled: { has: () => true } });
      registry.register(a);
      return registry.functionSpecs("live", "zh-TW", page).map((s) => s.name).filter((n) => /see|camera/.test(n)).sort();
    };
    const see = new DuckSee({ link: r!.hub, responses: { turn } });
    expect(names(new DuckAdapter(r!.hub), "duck")).toEqual([]);
    expect(names(new DuckAdapter(r!.hub, { see }), "duck")).toEqual(["app__duck__camera", "app__duck__see"]);
    expect(names(new DuckAdapter(r!.hub, { see }), "main")).toEqual([]);
    expect(await call(SEE_TOOL.see, {}, undefined, "main")).toMatchObject({ status: "refused", reason: "page_not_supported" });
    expect(wants()).toEqual([]);
  });

  it("只有工具表有 see 時才加看東西的規則", () => {
    const caps = (names: string[]) => ({ webSearch: false, home: false, taskWebSearch: false, mcp: [], integrations: () => names.map((name) => ({ type: "function", name, description: "", parameters: { type: "object", properties: {} } })) }) as unknown as Parameters<typeof realtimeToolRules>[0];
    expect(realtimeToolRules(caps(["app__duck__look"]))).not.toContain(DUCK_SEE_RULE);
    expect(realtimeToolRules(caps(["app__duck__look", "app__duck__see"]))).toContain(DUCK_SEE_RULE);
  });

  it("固定句都有英文", () => {
    const en = JSON.parse(readFileSync(new URL("../server/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const k of Object.keys(TEXT) as (keyof typeof TEXT)[]) expect(en[TEXT[k]], k).toBe(DUCK_SEE_TEXT_EN[k]);
  });

  it("等照片的時限照協定是 15 秒", () => expect(PHOTO_WAIT_MS).toBe(15_000));
});

describe("app.duck.see", () => {
  it("拍到、看完：confirmed，只交回文字；照片不在結果、log、稽核、鴨子事件與狀態裡", async () => {
    await start({ photo: () => PHOTO });
    const seen: unknown[] = [];
    r!.hub.onEvent((e) => seen.push(e));
    r!.hub.onState((s) => seen.push(s));
    const matched = vi.fn((_: unknown) => false);
    const watching = r!.hub.waitFor(matched, { sinceSeq: 0, timeoutMs: 150 });
    const result = await call(SEE_TOOL.see, { question: "桌上有什麼？" });
    expect(result).toMatchObject({ ok: true, status: "confirmed" });
    expect(result.message).toContain(`${TEXT.saw}桌上有一個杯子。`);
    const sent = turn.mock.calls[0]![0];
    expect(sent.tools).toEqual([]);
    expect(sent.input).toEqual([{ role: "user", content: "使用者問：桌上有什麼？", jpeg_b64: JPEG }]);
    await watching;
    expect(JSON.stringify([result, r!.logs, audit, seen, matched.mock.calls, r!.hub.snapshot()])).not.toContain(CANARY);
  });

  it("每次都拍新的，不用上一張", async () => {
    await start({ photo: () => PHOTO });
    await call(SEE_TOOL.see);
    await call(SEE_TOOL.see);
    expect(wants()).toEqual(["photo", "photo"]);
    expect(turn).toHaveBeenCalledTimes(2);
  });

  it("模擬照片要說是模擬", async () => {
    await start({ photo: () => ({ ...PHOTO, mock: true }) });
    const result = await call(SEE_TOOL.see);
    expect(result).toMatchObject({ status: "confirmed", data: { mock: true } });
    expect(result.message).toContain(TEXT.mockSaw);
  });

  it.each([
    ["timeout", "failed", TEXT.timeout], ["too_large", "failed", TEXT.tooLarge], ["internal", "failed", TEXT.internal],
    ["privacy", "refused", TEXT.privacy], ["busy", "refused", TEXT.busy], ["mission", "refused", TEXT.mission], ["eyes_down", "refused", TEXT.eyesDown],
    ["ring_not_shown", "refused", TEXT.ringNotShown], ["no_camera", "refused", TEXT.noCamera], ["cancelled", "refused", TEXT.cancelled], ["moving", "refused", TEXT.moving],
    ["brand_new", "refused", TEXT.otherReason], ["constructor", "refused", TEXT.otherReason],
  ])("ok:false %s → %s，不看圖", async (reason, status, text) => {
    await start({ photo: () => ({ ok: false, reason }) });
    const result = await call(SEE_TOOL.see);
    expect(result).toMatchObject({ ok: false, status, data: { duck_reason: reason } });
    expect(result.message).toContain(text);
    expect(turn).not.toHaveBeenCalled();
  });

  it.each([
    ["not_present", undefined, TEXT.notPresent], ["not_allowed", "photo_pending", TEXT.photoPending], ["not_allowed", "photo_limit", TEXT.photoLimit],
    ["not_allowed", "conversation_too_long", TEXT.conversationTooLong], ["unsupported", "photo_off", TEXT.photoOff], ["not_allowed", "something_new", TEXT.notAllowed], ["busy_mission", undefined, TEXT.notAllowed],
  ])("指令被拒 %s／%s", async (reason, cause, text) => {
    await start({ photo: () => PHOTO, rejectWith: (c: CommandMessage) => (c.action === "photo" ? { reason: reason as "internal", ...(cause ? { cause } : {}) } : null) });
    const result = await call(SEE_TOOL.see);
    expect(result).toMatchObject({ status: "refused", data: { duck_reason: reason } });
    expect(result.message).toContain(text);
    expect(wants()).toEqual(["photo"]);
  });

  it("沒有收到照片：unknown、補送 close；晚到的照片丟掉、不看圖", async () => {
    let id = "";
    await start({ photo: (c) => ((id = c.request_id), null) }, 80);
    const result = await call(SEE_TOOL.see);
    expect(result).toMatchObject({ ok: false, status: "unknown", reason: "timeout" });
    await until(() => wants().length === 2);
    expect(wants()).toEqual(["photo", "close"]);
    raw({ type: "photo", request_id: id, want: "photo", mock: false, ...PHOTO });
    await until(() => r!.hub.snapshot().counters.droppedPhotos === 1);
    expect(turn).not.toHaveBeenCalled();
  });

  it("沒有 ack：unknown、補送 close", async () => {
    await start({ photo: () => PHOTO, ackMode: (c) => (c.action === "photo" ? "silent" : "normal") });
    expect(await call(SEE_TOOL.see)).toMatchObject({ status: "unknown", reason: "timeout" });
    await until(() => wants().length === 2);
    expect(wants()).toEqual(["photo", "close"]);
  });

  it("等照片時斷線：unknown；對話先結束：不再看圖，補送 close", async () => {
    await start({ photo: () => null }, 2_000);
    const lost = call(SEE_TOOL.see);
    await until(() => wants().length === 1);
    await sleep(30);
    r!.duck.disconnect();
    expect(await lost).toMatchObject({ status: "unknown" });
    await r!.close();

    await start({ photo: () => null }, 2_000);
    const ended = new AbortController();
    const aborted = call(SEE_TOOL.see, {}, ended.signal);
    await until(() => wants().length === 1);
    await sleep(30);
    ended.abort();
    expect(await aborted).toMatchObject({ status: "unknown", reason: "aborted" });
    await until(() => wants().length === 2);
    expect(wants()).toEqual(["photo", "close"]);
    expect(turn).not.toHaveBeenCalled();
  });

  it("對不上的 request_id、對不上的 want 與重複的照片都丟掉", async () => {
    await start({ photo: () => [{ ...PHOTO, request_id: "see_someone_else" }, { ok: true, want: "open" }, PHOTO, PHOTO] });
    expect(await call(SEE_TOOL.see)).toMatchObject({ status: "confirmed" });
    await until(() => r!.hub.snapshot().counters.droppedPhotos === 3);
    expect(turn).toHaveBeenCalledTimes(1);
  });

  it.each([["cancelled", TEXT.cancelled], ["privacy", TEXT.privacy]])("拍到一半在設定頁關掉（%s）：說沒有照片；關著時不送，再打開不用重連就能用", async (reason, text) => {
    let id = "";
    let answer = false;
    await start({ photo: (c) => (answer ? PHOTO : ((id = c.request_id), null)) }, 2_000);
    const { photo: _on, ...off } = r!.hub.snapshot().hello!;
    const tools = () => registry.functionSpecs("live", "zh-TW", "duck").map((s) => s.name);
    const before = tools();
    const pending = call(SEE_TOOL.see);
    await until(() => id !== "");
    // duckd 重送的 hello 可能比那一則 photo 先到：等待中的請求不受影響。
    raw({ ...off });
    await until(() => r!.hub.snapshot().hello?.photo === undefined);
    raw({ type: "photo", request_id: id, want: "photo", mock: false, ok: false, reason });
    const result = await pending;
    expect(result).toMatchObject({ status: "refused", data: { duck_reason: reason } });
    expect(result.message).toContain(text);

    const refused = await call(SEE_TOOL.see);
    expect(refused).toMatchObject({ status: "refused", data: { sent: false } });
    expect(refused.message).toContain(TEXT.notOffered);
    expect(wants()).toEqual(["photo"]);
    expect(tools()).toEqual(before); // 工具表不跟著收起，由工具照實說沒有打開
    expect(turn).not.toHaveBeenCalled();

    answer = true;
    raw({ ...off, photo: true });
    await until(() => r!.hub.snapshot().hello?.photo === true);
    expect(await call(SEE_TOOL.see)).toMatchObject({ status: "confirmed" });
  });

  it("鴨子沒有宣告 photo 或沒有連線：不送", async () => {
    await start({});
    expect(await call(SEE_TOOL.see)).toMatchObject({ status: "refused", data: { sent: false } });
    expect(wants()).toEqual([]);
    r!.duck.disconnect();
    await until(() => !r!.hub.snapshot().connected);
    expect(await call(SEE_TOOL.see)).toMatchObject({ status: "failed", reason: "unavailable" });
  });

  it.each([
    ["auth", new CodexError({ kind: "auth", reason: "not_logged_in" }, JPEG), TEXT.describeAuth],
    ["其他", new Error(JPEG), TEXT.describeFailed],
  ])("拍到了但看圖失敗（%s）：failed，不描述、不帶上游訊息", async (_n, error, text) => {
    await start({ photo: () => PHOTO });
    turn.mockRejectedValueOnce(error);
    const result = await call(SEE_TOOL.see);
    expect(result).toMatchObject({ status: "failed" });
    expect(result.message).toContain(text);
    expect(JSON.stringify([result, r!.logs])).not.toContain(CANARY);
  });
});

describe("沒有看成時，交給語音模型的話", () => {
  const OLD = "桌上有一個紅色杯子";
  /** 交辦：模型先叫看東西的工具，再寫一段話。最近的對話裡有上一張的描述。 */
  async function delegate(calls: string[], written: string) {
    const plan = [...calls.map((name, n) => ({ ...say(""), calls: [{ call_id: `c${n}`, name, arguments: name === "end_conversation" ? "{}" : '{"question":"現在呢？"}' }] })), say(written)];
    const caller = new LiveToolCaller({
      responses: { turn: async () => plan.shift()! },
      caps: () => ({ webSearch: false, mcp: [], home: false, integrations: (l) => registry.functionSpecs("live", l, "duck") }),
      host: { call: async () => ({ ok: true }) } as never,
      tasks: () => [],
      approval: () => ({ open: false, resolvedAt: null }),
      integrations: { dispatcher, sessionId: "s", page: "duck" },
    });
    return caller.run({ id: "d", text: "現在看到什麼？", source: "voice", transcript: [{ role: "assistant", text: OLD }] } as never, new AbortController().signal);
  }
  const SEE = "app__duck__see";

  it("看圖逾時：模型拿上一張的描述來答也不會說出口，只說沒看成", async () => {
    await start({ photo: () => PHOTO });
    turn.mockRejectedValue(new CodexError({ kind: "timeout" }, ""));
    const result = await delegate([SEE], `還是一樣，${OLD}。`);
    expect(result).toMatchObject({ ok: false, text: `（模擬）${TEXT.describeTimeout}` });
    expect(result.text).toContain("沒有看成");
    expect(result.text).not.toContain("杯子");
  });

  it("鴨子沒有拍：同樣只說原因", async () => {
    await start({ photo: () => ({ ok: false, reason: "busy" }) });
    expect(await delegate([SEE], `${OLD}。`)).toMatchObject({ ok: false, text: `（模擬）${TEXT.busy}` });
  });

  it("前一次成功、這一次逾時：以最後一次為準，不用模型寫的話", async () => {
    await start({ photo: () => PHOTO });
    turn.mockResolvedValueOnce(say("第一張。")).mockRejectedValueOnce(new CodexError({ kind: "timeout" }, ""));
    const result = await delegate([SEE, SEE], `${OLD}。`);
    expect(result.ok).toBe(false);
    expect(result.text).toContain("沒有看成");
    expect(result.text).not.toContain(OLD);
  });

  it("看成了：照模型轉述的話說", async () => {
    await start({ photo: () => PHOTO });
    expect(await delegate([SEE], "桌上有一個杯子。")).toMatchObject({ ok: true, text: "桌上有一個杯子。" });
  });
});

describe("計時：只有時刻與步驟名稱", () => {
  it("看成與沒看成的步驟順序；開關鏡頭不記", async () => {
    await start({ photo: (command) => (command.params?.want === "photo" ? PHOTO : { ok: true }) });
    turn.mockImplementationOnce(async (request) => {
      request.onStep?.("accepted");
      request.onStep?.("first_text");
      return say("桌上有一個杯子。");
    });
    await call(SEE_TOOL.see, { question: "這是什麼" });
    expect(steps).toEqual(["start", "photo", "accepted", "first_text", "done"]);
    steps = [];
    turn.mockRejectedValueOnce(new CodexError({ kind: "timeout" }, ""));
    await call(SEE_TOOL.see);
    expect(steps).toEqual(["start", "photo", "failed"]);
    steps = [];
    await call(SEE_TOOL.camera, { action: "open" });
    expect(steps).toEqual([]);
  });

  it("一行一個時間點；別的頁面的通話不記，也不寫出工作階段 ID", () => {
    const lines: string[] = [];
    let now = new Date(2026, 11, 26, 22, 1, 48, 7).getTime();
    const timing = new SeeTiming({ log: (line) => lines.push(line), now: () => now });
    timing.call({ kind: "delegation", sessionId: "rt_main", state: "started" });
    timing.phase("rt_duck", "thinking");
    timing.call({ kind: "delegation", sessionId: "rt_duck", state: "started" });
    timing.see("start");
    now += 9_400;
    timing.see("done");
    timing.call({ kind: "delegation", sessionId: "rt_duck", state: "finished" });
    timing.phase("rt_duck", "speaking");
    timing.call({ kind: "ended", sessionId: "rt_duck", reason: "idle" });
    timing.call({ kind: "delegation", sessionId: "rt_duck", state: "started" });
    expect(lines).toEqual([
      "計時 22:01:48.007 phase thinking", "計時 22:01:48.007 delegation started", "計時 22:01:48.007 see start",
      "計時 22:01:57.407 see done", "計時 22:01:57.407 delegation ended", "計時 22:01:57.407 phase speaking", "計時 22:01:57.407 call ended",
    ]);
  });
});

describe("app.duck.camera", () => {
  it("open 只有鴨子回報開好才 confirmed，而且不看圖；close 只能是 unconfirmed", async () => {
    await start({ photo: () => ({ ok: true }) });
    const opened = await call(SEE_TOOL.camera, { action: "open" });
    expect(opened).toMatchObject({ status: "confirmed" });
    expect(opened.message).toContain(TEXT.opened);
    expect(await call(SEE_TOOL.camera, { action: "close" })).toMatchObject({ status: "unconfirmed" });
    expect(wants()).toEqual(["open", "close"]);
    expect(turn).not.toHaveBeenCalled();
  });

  it("open 沒有結果是 unknown；青色環沒亮是 refused", async () => {
    let answer: Record<string, unknown> | null = null;
    await start({ photo: () => answer }, 60);
    expect((await call(SEE_TOOL.camera, { action: "open" })).message).toContain(TEXT.noOpenResult);
    answer = { ok: false, reason: "ring_not_shown" };
    expect(await call(SEE_TOOL.camera, { action: "open" })).toMatchObject({ status: "refused" });
  });
});

describe("photo 訊息驗證失敗", () => {
  const base = { type: "photo", request_id: "see_00000001", want: "photo", mock: false, ...PHOTO };
  const bad: [string, Record<string, unknown>][] = [
    ["太長", { ...base, jpeg_b64: JPEG.repeat(15) }],
    ["不是 base64", { ...base, jpeg_b64: `${JPEG}!` }],
    ["ok:false 卻帶照片", { ...base, ok: false, reason: "busy" }],
    ["放錯欄位", { ...base, width: JPEG }],
    ["放在 want", { ...base, want: JPEG }],
    ["放在 request_id", { ...base, request_id: JPEG }],
  ];

  it.each(bad)("%s：錯誤只有欄位與規則，沒有值", (_n, body) => {
    const result = createValidator().validate({ protocol_version: "0.1", sent_at_ms: 1, ...body });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain(CANARY);
    expect(JSON.stringify(result)).not.toContain(JPEG.slice(0, 24));
  });

  it("hub 收到時丟掉、連線不斷，log 沒有照片", async () => {
    await start({ photo: () => null });
    for (const [, body] of bad) raw(body);
    await until(() => r!.hub.snapshot().counters.rxInvalid === bad.length);
    expect(r!.hub.snapshot().connected).toBe(true);
    expect(r!.logs.filter((l) => l.includes("不合 schema"))).toHaveLength(bad.length);
    expect(r!.logs.join("\n")).not.toContain(JPEG.slice(0, 24));
  });
});
