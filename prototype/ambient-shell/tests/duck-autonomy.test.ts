import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DuckEventName, EventMessage, HelloMessage, StateMessage } from "../shared/duck-link.ts";
import type { CodexAuth } from "../server/codex-auth.ts";
import { CodexError, CodexResponses, type CodexFailure, type CodexTurn } from "../server/codex-responses.ts";
import { loadConfig } from "../server/config.ts";
import { AUTONOMY_SYSTEM, createDecide, optionsFor, parseChoice, requestFor } from "../server/duck/autonomy/decide.ts";
import { COOLDOWN_MS, EVENTS_PER_HOUR, gate, QUOTA_PAUSE_MS, QUOTA_STOP_PCT, quotaIsLow, ROUNDS_PER_DAY, STATE_STALE_MS, TICK_MS, type GateInput } from "../server/duck/autonomy/gate.ts";
import { AUTONOMY_LOG_FILE, AutonomyLog, dailyStats, parseAutonomyLog, RECORD_KEYS, type AutonomyRecord } from "../server/duck/autonomy/log.ts";
import { SAY_PER_DAY, startAutonomyShadow, type AutonomyLink, type AutonomyShadow } from "../server/duck/autonomy/service.ts";
import { sayable, SUMMARY_KEYS, summarize } from "../server/duck/autonomy/snapshot.ts";
import type { LinkSnapshot } from "../server/duck/link.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { MockDuck } from "./fixtures/mock-duck.ts";

// 全部用假模型與假時鐘；沒有任何一個測試會連到 OpenAI。
const SECRET = "test-token-DO-NOT-LOG";
const NOON = new Date(2026, 11, 25, 12, 0, 0).getTime();
const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "duck-autonomy-"));
  dirs.push(d);
  return d;
};
const state = (extra: Partial<StateMessage> & Record<string, unknown> = {}): StateMessage => ({ protocol_version: 0, type: "state", sent_at_ms: 0, mode: "standing", control_source: "none", capabilities: {}, faults: [], ...extra }) as unknown as StateMessage;
const pass: GateInput = { run: "shadow", trigger: "battery_warn", now: NOON, hour: 12, connected: true, stateAgeMs: 100, inCall: false, busy: false, quotaLow: false, roundsToday: 0, recent: [] };

afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("閘門", () => {
  it("每個擋下的原因", () => {
    expect(gate(pass)).toEqual({ pass: true });
    const cases: [Partial<GateInput>, string][] = [
      [{ connected: false }, "disconnected"],
      [{ stateAgeMs: null }, "stale_state"],
      [{ stateAgeMs: STATE_STALE_MS + 1 }, "stale_state"],
      [{ hour: 5 }, "resting"],
      [{ hour: 23 }, "resting"],
      [{ inCall: true }, "in_call"],
      [{ busy: true }, "busy"],
      [{ quotaLow: true }, "quota"],
      [{ roundsToday: ROUNDS_PER_DAY }, "daily_limit"],
      [{ recent: [{ at: NOON - COOLDOWN_MS + 1, trigger: "battery_warn" }] }, "cooldown"],
      [{ recent: Array.from({ length: EVENTS_PER_HOUR }, () => ({ at: NOON - 30 * 60_000, trigger: "mission_done" as const })) }, "hourly_limit"],
    ];
    for (const [change, reason] of cases) expect(gate({ ...pass, ...change }), reason).toEqual({ pass: false, reason });
    expect(gate({ ...pass, hour: 6 }).pass).toBe(true);
    expect(gate({ ...pass, hour: 22 }).pass).toBe(true);
  });

  it("額度的兩個窗各有各的上限：5 小時 50%、一週 80%；讀不到的窗不算", () => {
    expect(QUOTA_STOP_PCT).toEqual({ primary: 50, secondary: 80 });
    const low = (primary_pct: number | null, secondary_pct: number | null) => quotaIsLow({ primary_pct, secondary_pct });
    // 使用者的帳號 2026-12-25 第一輪讀到的就是 33／64。
    expect([low(33, 64), low(49.9, 79.9), low(null, null), quotaIsLow(null), quotaIsLow(undefined)]).toEqual([false, false, false, false, false]);
    expect([low(50, 0), low(50, null), low(0, 80), low(null, 80)]).toEqual([true, true, true, true]);
  });

  it("定時檢查只在影子模式；真的執行一律擋", () => {
    expect(gate({ ...pass, trigger: "tick" }).pass).toBe(true);
    expect(gate({ ...pass, trigger: "tick", run: "live" })).toEqual({ pass: false, reason: "tick_shadow_only" });
  });

  it("充電開始與停止共用冷卻；定時檢查不占事件的額度", () => {
    expect(gate({ ...pass, trigger: "charging_stopped", recent: [{ at: NOON - 1000, trigger: "charging_started" }] })).toEqual({ pass: false, reason: "cooldown" });
    expect(gate({ ...pass, recent: Array.from({ length: 4 }, () => ({ at: NOON - 1000, trigger: "tick" as const })) }).pass).toBe(true);
  });
});

const PRIVATE = ["客廳測試", "王小明測試", "m_secret_1", "35.71", "wave_to_ming", "err detail"];
const crowded = state({
  head: { head_yaw: 0.5236, head_pitch: 0 },
  battery: { voltage_v: 7.123, alert_level: "warn", reading_age_s: 2.4, charging: null, charging_why: "err detail" },
  mission: { mission_id: "m_secret_1", kind: "go_to", phase: "客廳測試" },
  location: { place: "客廳測試", localized: true, uncertainty_m: 35.71 },
  faults: ["err detail"],
  face: { name: "王小明測試" },
});
const hello = { gestures: ["nod", "tilt", "wave_to_ming"], expressions: ["happy", "王小明測試"] } as Pick<HelloMessage, "gestures" | "expressions">;
const keysOf = (v: object, prefix = ""): string[] => Object.entries(v).flatMap(([k, x]) => [prefix + k, ...(x && typeof x === "object" && !Array.isArray(x) ? keysOf(x, `${prefix}${k}.`) : [])]);

/** 一則 Codex 串流回覆：呼叫 choose_action。 */
const sse = (action: string, usage?: object) => [
  { type: "response.output_item.done", item: { type: "function_call", name: "choose_action", call_id: "c1", arguments: JSON.stringify({ action }) } },
  { type: "response.completed", response: { model: "fixture-model", ...(usage ? { usage } : {}) } },
].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
/** 真的 CodexResponses，只換掉登入與網路。 */
function codexWith(reply: () => Response): { codex: CodexResponses; sent: { url: string; init: RequestInit }[] } {
  const sent: { url: string; init: RequestInit }[] = [];
  const auth = { readiness: () => ({ ready: true }), withAuth: (fn: (a: { headers(): Record<string, string> }) => unknown) => fn({ headers: () => ({ Authorization: `Bearer ${SECRET}` }) }) } as unknown as CodexAuth;
  const fetchFake = (async (url: string, init: RequestInit) => (sent.push({ url, init }), reply())) as unknown as typeof fetch;
  return { codex: new CodexResponses(auth, { model: "fixture-model", clientVersion: "0", turnTimeoutMs: 1_000, fetch: fetchFake }), sent };
}

describe("送到 OpenAI 的內容", () => {
  it("只有白名單欄位；地點、人、任務 ID、使用者取名的動作、錯誤文字都不在裡面", async () => {
    const summary = summarize(crowded, "battery_warn", { hour: 9, minute: 5 }, 1);
    expect(keysOf(summary).sort()).toEqual([...SUMMARY_KEYS].sort());
    expect(summary).toEqual({ trigger: "battery_warn", local_time: "09:05", mode: "standing", head: { yaw_deg: 30, pitch_deg: 0 }, battery: { alert_level: "warn", voltage_v: 7.12, reading_age_s: 2, charging: null }, mission: "go_to", said_today: 1, sayable: ["battery_low"] });
    const options = optionsFor(hello, summary);
    expect(options).toEqual(["none", "look:left", "look:right", "look:up", "look:front", "express:happy", "gesture:nod", "gesture:tilt", "say:battery_low"]);
    const request = requestFor(summary, options);
    expect(request.input).toEqual([{ role: "user", content: JSON.stringify(summary) }]);
    // 真正送上網路的整個內容（經過 Codex 連線層）。
    const { codex, sent } = codexWith(() => new Response(sse("none")));
    await createDecide(codex)(summary, options, new AbortController().signal);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://chatgpt.com/backend-api/codex/responses");
    const body = JSON.parse(String(sent[0]!.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model: "fixture-model",
      instructions: AUTONOMY_SYSTEM,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: JSON.stringify(summary) }] }],
      tools: request.tools,
      tool_choice: "auto",
      parallel_tool_calls: false,
      store: false,
      stream: true,
      include: ["reasoning.encrypted_content"],
    });
    expect(request.tools).toEqual([expect.objectContaining({ name: "choose_action", parameters: { type: "object", properties: { action: { type: "string", enum: options } }, required: ["action"], additionalProperties: false } })]);
    for (const p of PRIVATE) expect(JSON.stringify(body)).not.toContain(p);
  });

  it("不認得的模式與任務種類送 other，不轉送原字串", () => {
    const s = summarize(state({ mode: "王小明測試", mission: { kind: "客廳測試" } } as never), "tick", { hour: 9, minute: 0 }, 0);
    expect([s.mode, s.mission]).toEqual(["other", "other"]);
  });

  it("沒有根據的句子不給選：電壓讀值太舊或沒讀過", () => {
    const low = (age: number | null) => state({ battery: { alert_level: "warn", reading_age_s: age } });
    expect(sayable(low(5), "tick")).toEqual(["battery_low"]);
    expect(sayable(low(31), "tick")).toEqual([]);
    expect(sayable(low(null), "tick")).toEqual([]);
    expect(sayable(state(), "mission_done")).toEqual(["mission_done"]);
  });
});

describe("模型的回覆", () => {
  const options = ["none", "look:left", "say:battery_low"];
  const call = (args: string, name = "choose_action") => ({ call_id: "c", name, arguments: args });
  const summary = summarize(state(), "tick", { hour: 9, minute: 0 }, 0);

  it("只認這一輪給過的選項；move、go_to、別的工具、多次呼叫與自由文字都是 invalid", () => {
    expect(parseChoice([call('{"action":"none"}')], options)).toMatchObject({ decision: "none", error: null });
    expect(parseChoice([call('{"action":"look:left"}')], options)).toMatchObject({ decision: "act", tool: "look", choice: "left" });
    const bad = [[], [call('{"action":"none"}'), call('{"action":"none"}')], [call('{"action":"none"}', "app_duck_move")], ...['{"action":"move:forward"}', '{"action":"go_to:x"}', '{"action":"return_home"}', '{"action":"look:right"}', '{"action":"say:hi there"}', "hello", "null", "{}", '{"action":3}'].map((a) => [call(a)])];
    for (const calls of bad) expect(parseChoice(calls, options), JSON.stringify(calls)).toEqual({ decision: "error", tool: null, choice: null, error: "invalid" });
  });

  it("記字元數、token 與額度百分比；後端沒回報就是 null，不猜", async () => {
    const full = codexWith(() => new Response(sse("look:left", { input_tokens: 700, output_tokens: 30 }), { headers: { "x-codex-primary-used-percent": "12.5", "x-codex-secondary-used-percent": "3" } }));
    const d = await createDecide(full.codex)(summary, options, new AbortController().signal);
    expect(d).toMatchObject({ decision: "act", tool: "look", choice: "left", model: "fixture-model", outputChars: 22, usage: { input_tokens: 700, output_tokens: 30 }, quota: { primary_pct: 12.5, secondary_pct: 3 }, error: null });
    expect(d.inputChars).toBe(JSON.stringify(requestFor(summary, options)).length);
    const bare = await createDecide(codexWith(() => new Response(sse("none"))).codex)(summary, options, new AbortController().signal);
    expect(bare).toMatchObject({ decision: "none", usage: null, quota: null });
  });

  it("錯誤只留種類，不帶訊息", async () => {
    const kinds: CodexFailure[] = [{ kind: "usage_limit", plan: null, resets_in_min: null }, { kind: "timeout" }, { kind: "upstream", status: 500 }];
    for (const error of [...kinds.map((k) => new CodexError(k, SECRET)), new Error(SECRET)]) {
      const d = await createDecide({ turn: async () => { throw error; } })(summary, options, new AbortController().signal);
      expect(d.error).toBe(error instanceof CodexError ? error.failure.kind : "failed");
      expect(JSON.stringify(d)).not.toContain(SECRET);
    }
  });
});

const record = (extra: Partial<AutonomyRecord> = {}): AutonomyRecord => ({ at: new Date(NOON).toISOString(), trigger: "tick", gate: "pass", would_block: [], decision: "none", tool: null, choice: null, model: "fixture-model", input_chars: 900, output_chars: 18, input_tokens: 800, output_tokens: 20, quota_primary_pct: 10, quota_secondary_pct: 2, ms: 5, error: null, ...extra });

describe("紀錄檔", () => {
  it("0600；同一原因連續被擋合成一行；過期 30 天清掉；讀不懂的行留著", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "duck"));
    writeFileSync(join(dir, AUTONOMY_LOG_FILE), `${JSON.stringify(record({ at: new Date(NOON - 31 * 86_400_000).toISOString() }))}\nnot json`, { mode: 0o644 });
    const log = new AutonomyLog({ dir, now: () => NOON });
    for (let i = 0; i < 4; i++) log.add(record({ gate: "resting", decision: null }));
    log.add(record());
    const text = readFileSync(join(dir, AUTONOMY_LOG_FILE), "utf8");
    expect(text.startsWith("not json\n")).toBe(true);
    expect(parseAutonomyLog(text).map((r) => [r.gate, r.repeats])).toEqual([["resting", undefined], ["resting", 3], ["pass", undefined]]);
    expect(statSync(join(dir, AUTONOMY_LOG_FILE)).mode & 0o777).toBe(0o600);
  });

  it("每日統計", () => {
    const [d] = dailyStats([record(), record({ decision: "act", tool: "look", choice: "left", would_block: ["say_limit"] }), record({ decision: "error", error: "timeout", output_chars: null, input_tokens: null, output_tokens: null, quota_primary_pct: 30 }), record({ gate: "in_call", decision: null, input_chars: null }), record({ gate: "in_call", decision: null, repeats: 3 })]);
    expect(d).toEqual({ date: "2026-12-25", rounds: 3, blocked: { in_call: 4 }, triggers: { tick: 3 }, wanted: { none: 1, "look:left": 1 }, errors: { timeout: 1 }, would_block: { say_limit: 1 }, calls: 3, input_chars: 2700, output_chars: 36, ms: 15, calls_with_tokens: 2, input_tokens: 1600, output_tokens: 40, quota_primary_max: 30, quota_secondary_max: 2 });
  });
});

/** 假 link：sendCommand 記數；服務的型別拿不到它，這裡放著是為了證明真的沒有被呼叫。 */
class FakeLink {
  sent = 0;
  state: StateMessage = state({ battery: { alert_level: "ok", reading_age_s: 1 } });
  connected = true;
  private states: ((s: StateMessage) => void)[] = [];
  private events: ((e: EventMessage) => void)[] = [];
  sendCommand = () => { this.sent += 1; };
  snapshot = (): LinkSnapshot => ({ connected: this.connected, hello: hello as HelloMessage, state: this.state, stateAt: Date.now(), rttMs: 1, connectedAt: Date.now() - 1000, counters: {} as never });
  onState = (l: (s: StateMessage) => void) => (this.states.push(l), () => void this.states.splice(this.states.indexOf(l), 1));
  onEvent = (l: (e: EventMessage) => void) => (this.events.push(l), () => void this.events.splice(this.events.indexOf(l), 1));
  battery(alert_level: string, reading_age_s: number | null = 1): void {
    this.state = state({ battery: { alert_level, reading_age_s } } as never);
    for (const l of this.states) l(this.state);
  }
  event(event: DuckEventName): void {
    for (const l of this.events) l({ type: "event", event, event_id: "e", protocol_version: 0, sent_at_ms: 0 } as unknown as EventMessage);
  }
}

describe("影子模式服務", () => {
  let link: FakeLink;
  let dir: string;
  let logs: string[];
  let shadow: AutonomyShadow | null;
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const reply = (action = "none", extra: Partial<CodexTurn> = {}): CodexTurn => ({ text: "", calls: [{ call_id: "c", name: "choose_action", arguments: JSON.stringify({ action }) }], citations: [], model: "fixture-model", replay: [], usage: { input_tokens: 800, output_tokens: 20 }, ...extra });
  type Turn = CodexResponses["turn"];
  const start = (turn: Turn = async () => reply(), extra: { available?: boolean; inCall?: () => boolean } = {}) => (shadow = startAutonomyShadow({ configDir: dir, link: link as AutonomyLink, inCall: extra.inCall ?? (() => false), responses: { available: extra.available ?? true, turn }, log: (l) => logs.push(l) }));
  const saved = () => (existsSync(join(dir, AUTONOMY_LOG_FILE)) ? parseAutonomyLog(readFileSync(join(dir, AUTONOMY_LOG_FILE), "utf8")) : []);

  beforeEach(() => {
    vi.useFakeTimers({ now: NOON });
    link = new FakeLink();
    dir = tempDir();
    logs = [];
  });
  afterEach(() => shadow?.stop());

  it("跑完所有觸發：想做事也不送任何指令；紀錄只有固定欄位", async () => {
    const turn = vi.fn<Turn>(async () => reply("gesture:nod"));
    start(turn);
    for (const go of [() => link.battery("warn"), () => link.battery("critical"), () => link.event("charging_started"), () => link.event("mission_done")]) { go(); await settle(); }
    link.event("mission_failed");
    await settle();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    link.event("charging_stopped");
    await settle();
    expect(link.sent).toBe(0);
    expect(new Set(saved().filter((r) => r.gate === "pass").map((r) => r.trigger))).toEqual(new Set(["battery_warn", "battery_critical", "charging_started", "mission_done", "tick", "charging_stopped"]));
    expect(saved().find((r) => r.trigger === "mission_failed")?.gate).toBe("hourly_limit");
    for (const r of saved()) for (const k of Object.keys(r)) expect(RECORD_KEYS).toContain(k);
    expect(saved()[0]).toMatchObject({ would_block: [], decision: "act", tool: "gesture", choice: "nod", input_tokens: 800 });
  });

  it("有燈的時候想開燈：只記，不送", async () => {
    const plain = link.snapshot;
    link.snapshot = () => ({ ...plain(), hello: { ...hello, light: { status: "mock" } } as unknown as HelloMessage });
    const turn = vi.fn<Turn>(async () => reply("light:on"));
    shadow = startAutonomyShadow({ configDir: dir, link: link as AutonomyLink, inCall: () => false, responses: { available: true, turn }, light: true, log: (l) => logs.push(l) });
    link.event("mission_done");
    await settle();
    expect(JSON.stringify(turn.mock.calls[0]![0])).toContain("light:off");
    expect(saved()[0]).toMatchObject({ decision: "act", tool: "light", choice: "on" });
    expect(link.sent).toBe(0);
  });

  it("ChatGPT 方案沒登入：只跑閘門，記 no_model", async () => {
    const turn = vi.fn<Turn>(async () => reply());
    start(turn, { available: false });
    link.battery("warn");
    await settle();
    expect(turn).not.toHaveBeenCalled();
    expect(saved()).toEqual([expect.objectContaining({ gate: "pass", decision: null, model: null, error: "no_model" })]);
    expect(logs[0]).toContain("不呼叫模型");
  });

  it("方案額度用到門檻或被拒絕：停一段時間再試，把額度留給語音", async () => {
    let next: () => Promise<CodexTurn> = async () => reply("none", { quota: { primary_pct: 5, secondary_pct: QUOTA_STOP_PCT.secondary } });
    const turn = vi.fn<Turn>(() => next());
    start(turn);
    link.event("mission_done");
    await settle();
    link.battery("warn");
    await settle();
    expect(saved().map((r) => r.gate)).toEqual(["pass", "quota"]);
    expect(saved()[0]).toMatchObject({ quota_primary_pct: 5, quota_secondary_pct: QUOTA_STOP_PCT.secondary });
    next = async () => { throw new CodexError({ kind: "usage_limit", plan: null, resets_in_min: 1 }, SECRET); };
    vi.setSystemTime(Date.now() + QUOTA_PAUSE_MS);
    link.battery("critical");
    await settle();
    link.event("charging_started");
    await settle();
    expect(saved().map((r) => [r.gate, r.error])).toEqual([["pass", null], ["quota", null], ["pass", "usage_limit"], ["quota", null]]);
    expect(turn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(saved()) + logs.join()).not.toContain(SECRET);
  });

  it("通話中、斷線、休息時段：不呼叫模型", async () => {
    const turn = vi.fn<Turn>(async () => reply());
    let call = false;
    start(turn, { inCall: () => call });
    call = true;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    call = false;
    link.connected = false;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    link.connected = true;
    vi.setSystemTime(new Date(2026, 11, 25, 23, 0));
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(turn).not.toHaveBeenCalled();
    expect(saved().map((r) => r.gate)).toEqual(["in_call", "disconnected", "resting"]);
  });

  it("不看 privacy_mode：沒有欄位或任何值都照想，也不送出這個欄位", async () => {
    const turn = vi.fn<Turn>(async () => reply());
    start(turn);
    const modes = [undefined, "normal", "guest", "night", "full"];
    for (const m of modes) {
      link.state = state(m === undefined ? {} : { privacy_mode: m });
      await vi.advanceTimersByTimeAsync(TICK_MS);
    }
    expect(turn).toHaveBeenCalledTimes(modes.length);
    expect(JSON.stringify(turn.mock.calls.map(([r]) => r.input))).not.toContain("privacy");
  });

  it("電量：每次變低只觸發一次；讀值不新鮮的 ok 不重置", async () => {
    const turn = vi.fn<Turn>(async () => reply());
    start(turn);
    for (const [level, age] of [["warn", 1], ["warn", 1], ["ok", null], ["warn", 1]] as const) { link.battery(level, age); await settle(); }
    expect(turn).toHaveBeenCalledTimes(1);
    link.battery("ok");
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
    link.battery("warn");
    await settle();
    expect(turn).toHaveBeenCalledTimes(2);
  });

  it("想說超過一天 6 次：照記，標 say_limit", async () => {
    link.state = state({ battery: { alert_level: "warn", reading_age_s: 1 } });
    start(async () => reply("say:battery_low"));
    await vi.advanceTimersByTimeAsync(TICK_MS * (SAY_PER_DAY + 1));
    expect(saved().map((r) => r.would_block.includes("say_limit"))).toEqual([...Array(SAY_PER_DAY).fill(false), true]);
  });

  it("一天的上限在重開之後還算數", async () => {
    mkdirSync(join(dir, "duck"));
    writeFileSync(join(dir, AUTONOMY_LOG_FILE), Array.from({ length: ROUNDS_PER_DAY }, () => JSON.stringify(record())).join("\n"));
    const turn = vi.fn<Turn>(async () => reply());
    start(turn);
    link.battery("warn");
    await settle();
    expect(turn).not.toHaveBeenCalled();
    expect(saved().at(-1)?.gate).toBe("daily_limit");
  });

  it("紀錄寫不進去就停下，不再呼叫模型", async () => {
    const turn = vi.fn<Turn>(async () => reply());
    start(turn);
    chmodSync(dir, 0o500);
    await vi.advanceTimersByTimeAsync(TICK_MS * 3);
    chmodSync(dir, 0o700);
    expect(turn).toHaveBeenCalledTimes(1);
    expect(logs.at(-1)).toContain("停止");
  });

  it("停下後不再觸發，進行中的呼叫會被取消", async () => {
    let signal: AbortSignal | undefined;
    const turn = vi.fn<Turn>((request) => { signal = request.signal; return new Promise(() => {}); });
    start(turn);
    link.battery("warn");
    await settle();
    shadow!.stop();
    expect(signal?.aborted).toBe(true);
    link.event("mission_done");
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(turn).toHaveBeenCalledTimes(1);
  });
});

describe("旗標與接線", () => {
  let core: NousHandle | null = null;
  let duck: MockDuck | null = null;
  afterEach(async () => {
    duck?.disconnect();
    await core?.close();
    core = duck = null;
  });
  const boot = async (env: Record<string, string>) => {
    const dir = tempDir();
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist", "index.html"), "<!doctype html><title>Nous</title>");
    const logs: string[] = [];
    core = await startNous({ envFile: null, dataDir: join(dir, "data"), distDir: join(dir, "dist"), fallbackPort: true, overrides: { NOUS_CONFIG_DIR: dir, NOUS_PROVIDER: "mock", PORT: "0", NOUS_CAMERA: "off", OPENAI_API_KEY: "", NOUS_WAKE: "off", ...env }, log: (l) => logs.push(l) });
    duck = new MockDuck({ url: `ws://127.0.0.1:${core.port}/duck-link`, stateIntervalMs: 50 });
    await duck.connect().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 200));
    return { dir, logs };
  };

  it("預設 off；不認得的值報錯", () => {
    expect(loadConfig({}).duck.autonomy).toBe("off");
    expect(loadConfig({ NOUS_DUCK_AUTONOMY: " Shadow " }).duck.autonomy).toBe("shadow");
    for (const bad of ["on", "live"]) expect(() => loadConfig({ NOUS_DUCK_AUTONOMY: bad })).toThrow("NOUS_DUCK_AUTONOMY");
  });

  it("關著：不啟動、不寫檔", async () => {
    const { dir, logs } = await boot({ NOUS_DUCK: "on" });
    expect(logs.join("\n")).not.toContain("自主");
    expect(existsSync(join(dir, AUTONOMY_LOG_FILE))).toBe(false);
  });

  it("打開但沒登入 ChatGPT 方案：啟動；mock 鴨子送事件後有紀錄，收到的指令沒有因此增加", async () => {
    const { dir, logs } = await boot({ NOUS_DUCK: "on", NOUS_DUCK_AUTONOMY: "shadow" });
    expect(logs.some((l) => l.includes("自主（影子模式）：開始"))).toBe(true);
    const before = duck!.received.length;
    duck!.emitEvent("charging_started");
    duck!.emitEvent("mission_done");
    await vi.waitFor(() => expect(parseAutonomyLog(readFileSync(join(dir, AUTONOMY_LOG_FILE), "utf8"))).toHaveLength(2));
    expect(duck!.received.length).toBe(before);
  });
});
