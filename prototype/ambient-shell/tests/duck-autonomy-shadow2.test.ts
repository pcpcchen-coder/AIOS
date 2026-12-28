import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventMessage, HelloMessage, StateMessage } from "../shared/duck-link.ts";
import type { CodexResponses, CodexTurn } from "../server/codex-responses.ts";
import { loadConfig } from "../server/config.ts";
import { ago, contextFor, LONG_QUIET_MS, shadow2System, TALK_SETTLE_MS } from "../server/duck/autonomy/context.ts";
import { SEND_ITEMS, type SendItem } from "../server/duck/autonomy/send-items.ts";
import { AUTONOMY_SYSTEM } from "../server/duck/autonomy/decide.ts";
import { EVENTS_PER_HOUR, gate, ROUNDS_PER_DAY, TICK_MS } from "../server/duck/autonomy/gate.ts";
import { AUTONOMY_LOG_FILE, AUTONOMY_SHADOW2_LOG_FILE, parseAutonomyLog, RECORD_KEYS } from "../server/duck/autonomy/log.ts";
import { startAutonomyShadow, type AutonomyLink, type AutonomyShadow } from "../server/duck/autonomy/service.ts";
import { SUMMARY_KEYS } from "../server/duck/autonomy/snapshot.ts";
import type { LinkSnapshot } from "../server/duck/link.ts";

// 新版影子模式。全部用假模型、假時鐘與合成的通話事件；沒有任何一個測試會連到 OpenAI。
const NOON = new Date(2026, 11, 29, 12, 0, 0).getTime();
const MIN = 60_000;
const PAGE = "duck";
type Turn = CodexResponses["turn"];
const reply = (action = "none"): CodexTurn => ({ text: "", calls: [{ call_id: "c", name: "choose_action", arguments: JSON.stringify({ action }) }], citations: [], model: "fixture-model", replay: [], usage: { input_tokens: 600, output_tokens: 20 } });

describe("新版影子模式", () => {
  let dir: string;
  let logs: string[];
  let shadow: AutonomyShadow | null;
  let sent: number;
  let emit: (event: EventMessage["event"]) => void;
  let calls: number;
  let turn: ReturnType<typeof vi.fn<Turn>>;
  const file = () => join(dir, AUTONOMY_SHADOW2_LOG_FILE);
  const saved = () => (existsSync(file()) ? parseAutonomyLog(readFileSync(file(), "utf8")) : []);
  const summaries = () => turn.mock.calls.map(([r]) => JSON.parse((r.input[0] as { content: string }).content) as Record<string, unknown>);
  const start = (send: readonly SendItem[] = SEND_ITEMS, v2 = true) => {
    const listeners: ((e: EventMessage) => void)[] = [];
    emit = (event) => listeners.forEach((l) => l({ event } as EventMessage));
    const state = { mode: "standing", battery: { alert_level: "ok", reading_age_s: 1 } } as unknown as StateMessage;
    const link = {
      sendCommand: () => (sent += 1),
      snapshot: (): LinkSnapshot => ({ connected: true, hello: { gestures: ["nod"], expressions: ["happy"] } as unknown as HelloMessage, state, stateAt: Date.now(), rttMs: 1, connectedAt: Date.now() - 1000, counters: {} as never }),
      onState: () => () => undefined,
      onEvent: (l: (e: EventMessage) => void) => (listeners.push(l), () => void listeners.splice(listeners.indexOf(l), 1)),
    };
    shadow = startAutonomyShadow({ configDir: dir, link: link as AutonomyLink, inCall: () => false, responses: { available: true, turn }, ...(v2 ? { v2: { page: PAGE, send } } : {}), log: (l) => logs.push(l) });
  };
  /** 一通合成的通話。talked：頁面回報過 thinking，也就是有人說了話。 */
  const talk = (talked = true, page = PAGE) => {
    const sessionId = `s${++calls}`;
    shadow!.call({ kind: "started", sessionId, route: "live", source: "wake_word", page });
    shadow!.call({ kind: "connected", sessionId, route: "live", page });
    shadow!.phase(sessionId, "listening");
    if (talked) shadow!.phase(sessionId, "thinking");
    shadow!.call({ kind: "ended", sessionId, reason: "user" });
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOON });
    dir = mkdtempSync(join(tmpdir(), "duck-shadow2-"));
    logs = [];
    shadow = null;
    sent = calls = 0;
    turn = vi.fn<Turn>(async () => reply());
  });
  afterEach(() => {
    shadow?.stop();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it("什麼都沒同意：對話結束與很久沒互動都不會想，送出的欄位和舊版一樣", async () => {
    start([]);
    talk();
    await vi.advanceTimersByTimeAsync(LONG_QUIET_MS + MIN);
    expect(new Set(summaries().map((s) => s.trigger))).toEqual(new Set(["tick"]));
    for (const s of summaries()) expect(Object.keys(s).sort()).toEqual(SUMMARY_KEYS.filter((k) => !k.includes(".")).sort());
    const instructions = turn.mock.calls[0]![0].instructions;
    for (const item of SEND_ITEMS) expect(instructions).not.toContain(item);
    expect(logs[0]).toContain("另外送出的項目：沒有");
  });

  it.each(SEND_ITEMS)("只同意 %s：其他五項不出現在請求裡", async (item) => {
    start([item]);
    talk();
    await vi.advanceTimersByTimeAsync(LONG_QUIET_MS + MIN);
    expect(turn).toHaveBeenCalled();
    const text = JSON.stringify(turn.mock.calls.map(([r]) => [r.instructions, r.input]));
    expect(text).toContain(item);
    for (const other of SEND_ITEMS) if (other !== item) expect(text, other).not.toContain(other);
  });

  it("全部同意：多出來的只有四個標籤；不送指令，寫進另一個 0600 的檔，欄位不變", async () => {
    turn = vi.fn<Turn>(async () => reply("look:left"));
    start();
    talk();
    await vi.advanceTimersByTimeAsync(TALK_SETTLE_MS);
    emit("mission_done");
    await vi.advanceTimersByTimeAsync(0);
    const [first, second] = summaries();
    expect(first).toMatchObject({ trigger: "talk_ended", since_talk: "just_now", talks_today: null, last_action: null, actions_today: 0 });
    expect(second).toMatchObject({ trigger: "mission_done", last_action: { action: "look:left", ago: "just_now" }, actions_today: 1 });
    expect(Object.keys(first!).filter((k) => !(SUMMARY_KEYS as readonly string[]).includes(k))).toEqual(["since_talk", "talks_today", "last_action", "actions_today"]);
    expect(sent).toBe(0);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(existsSync(join(dir, AUTONOMY_LOG_FILE))).toBe(false);
    for (const r of saved()) for (const k of Object.keys(r)) expect(RECORD_KEYS).toContain(k);
    const options = (turn.mock.calls[0]![0].tools as unknown as { parameters: { properties: { action: { enum: string[] } } } }[])[0]!.parameters.properties.action.enum;
    expect(options.some((x) => /move|go_to|return_home/.test(x))).toBe(false);
  });

  it("對話結束後等 30 秒；中間又開始講就不想；沒人說話、別的頁面都不算對話", async () => {
    start(["talk_ended"]);
    talk(false);
    talk(true, "main");
    await vi.advanceTimersByTimeAsync(TALK_SETTLE_MS * 2);
    expect(turn).not.toHaveBeenCalled();
    talk();
    await vi.advanceTimersByTimeAsync(TALK_SETTLE_MS - 1);
    shadow!.call({ kind: "started", sessionId: "again", route: "live", source: "wake_word", page: PAGE });
    await vi.advanceTimersByTimeAsync(TALK_SETTLE_MS * 2);
    expect(turn).not.toHaveBeenCalled();
    shadow!.phase("again", "thinking");
    shadow!.call({ kind: "ended", sessionId: "again", reason: "user" });
    await vi.advanceTimersByTimeAsync(TALK_SETTLE_MS);
    expect(turn).toHaveBeenCalledTimes(1);
  });

  it("很久沒互動：3 小時一次；對話會重新算，休息時段不算", async () => {
    start(["long_quiet"]);
    const count = () => summaries().filter((s) => s.trigger === "long_quiet").length;
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    talk();
    await vi.advanceTimersByTimeAsync(LONG_QUIET_MS - MIN);
    expect(count()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(count()).toBe(1);
    await vi.advanceTimersByTimeAsync(LONG_QUIET_MS + MIN);
    expect(count()).toBe(2);
    // 20:0x 之後到隔天 09:00 之前：晚上滿 3 小時時已經是休息時段。
    await vi.advanceTimersByTimeAsync(new Date(2026, 11, 30, 8, 58).getTime() - Date.now());
    expect(count()).toBe(2);
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(count()).toBe(3);
  });

  it("重開之後不知道的是 null；上次想做的事從紀錄檔接回來", async () => {
    turn = vi.fn<Turn>(async () => reply("express:happy"));
    start();
    emit("mission_done");
    await vi.advanceTimersByTimeAsync(0);
    shadow!.stop();
    vi.setSystemTime(NOON + 2 * 60 * MIN);
    start();
    emit("mission_failed");
    await vi.advanceTimersByTimeAsync(0);
    expect(summaries().at(-1)).toMatchObject({ since_talk: null, talks_today: null, last_action: { action: "express:happy", ago: "hours" }, actions_today: 1 });
  });

  it("今天的對話次數：前一天就開著才能說 none 或 few；4 次以上一律是 many", async () => {
    start(["talks_today"]);
    const now = async () => {
      await vi.advanceTimersByTimeAsync(TICK_MS);
      return summaries().at(-1)!.talks_today;
    };
    for (let i = 0; i < 4; i++) talk();
    expect(await now()).toBe("many");
    vi.setSystemTime(new Date(2026, 11, 30, 12, 0));
    expect(await now()).toBe("none");
    talk();
    expect(await now()).toBe("few");
  });

  it("沒有一天的上限；每小時的事件上限照舊；舊版的 34 輪不變", async () => {
    mkdirSync(dirname(file()));
    const old = { at: new Date(NOON - 3 * 60 * MIN).toISOString(), trigger: "tick", gate: "pass", would_block: [], decision: "none" };
    for (const f of [AUTONOMY_LOG_FILE, AUTONOMY_SHADOW2_LOG_FILE]) writeFileSync(join(dir, f), Array.from({ length: ROUNDS_PER_DAY }, () => JSON.stringify(old)).join("\n"));
    start([], false);
    emit("mission_done");
    await vi.advanceTimersByTimeAsync(0);
    expect(turn).not.toHaveBeenCalled();
    expect(parseAutonomyLog(readFileSync(join(dir, AUTONOMY_LOG_FILE), "utf8")).at(-1)?.gate).toBe("daily_limit");
    shadow!.stop();
    start(["talk_ended"]);
    for (let i = 0; i <= EVENTS_PER_HOUR; i++) {
      talk();
      await vi.advanceTimersByTimeAsync(TALK_SETTLE_MS);
    }
    expect(turn).toHaveBeenCalledTimes(EVENTS_PER_HOUR);
    expect(saved().at(-1)?.gate).toBe("hourly_limit");
  });

  it("停下後計時器都停了", async () => {
    start();
    talk();
    shadow!.stop();
    await vi.advanceTimersByTimeAsync(LONG_QUIET_MS * 2);
    expect(turn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("舊版不受影響：說明、欄位與觸發都一樣", async () => {
    start([], false);
    talk();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(turn).toHaveBeenCalledTimes(1);
    expect(turn.mock.calls[0]![0].instructions).toBe(AUTONOMY_SYSTEM);
    expect(existsSync(file())).toBe(false);
  });
});

describe("標籤與旗標", () => {
  it("時間只送四個範圍", () => {
    expect([0, 5 * MIN - 1, 5 * MIN, 60 * MIN, 240 * MIN].map(ago)).toEqual(["just_now", "just_now", "within_hour", "hours", "long"]);
    expect(contextFor(new Set(), { sinceTalk: () => "long", talksToday: () => "many" }, [], NOON)).toEqual({});
  });

  it("說明放寬成偶爾可以有小動作；不說成沒人在家", () => {
    const text = shadow2System(new Set(SEND_ITEMS));
    expect(text).toContain("Now and then a small movement");
    expect(text).not.toContain("unless there is a clear reason");
    expect(text).toContain("does not mean that nobody is home");
  });

  it("真的執行的閘門照舊有一天的上限", () => {
    const base = { run: "live", trigger: "mission_done", now: NOON, hour: 12, connected: true, stateAgeMs: 1, inCall: false, busy: false, quotaLow: false, roundsToday: ROUNDS_PER_DAY, recent: [] } as const;
    expect(gate(base)).toEqual({ pass: false, reason: "daily_limit" });
  });

  it("送出的項目預設是空的；不認得的名稱報錯", () => {
    expect(loadConfig({ NOUS_DUCK_AUTONOMY: "shadow2" }).duck).toMatchObject({ autonomy: "shadow2", autonomySend: [] });
    expect(loadConfig({ NOUS_DUCK_AUTONOMY_SEND: " Since_talk, talk_ended ,since_talk" }).duck.autonomySend).toEqual(["talk_ended", "since_talk"]);
    for (const bad of ["all", "on", "talk_ended,face"]) expect(() => loadConfig({ NOUS_DUCK_AUTONOMY_SEND: bad })).toThrow("NOUS_DUCK_AUTONOMY_SEND");
  });
});
