import { afterEach, describe, expect, it } from "vitest";
import { CallDirectory, type DirectoryCall } from "../server/call-directory.ts";
import { DuckMissionSpeech } from "../server/duck/mission-speech.ts";
import { DUCK_MISSION_SPEECH, DUCK_MISSION_SPEECH_EN } from "../server/duck/text.ts";
import { DUCK_TOOL, DuckAdapter } from "../server/integrations/adapters/duck.ts";
import type { Locale } from "../shared/i18n.mjs";
import { ctx, FAST, rig, sleep, until, type Rig } from "./fixtures/duck-rig.ts";

// DUCK-9：語音出發任務的結果怎麼進對話（使用者 2026-12-23 的四個決定之三）：
// - 鴨子終端的通話還開著：核心送一句固定句進那通通話；已經結束：不主動開口，只記在任務紀錄，mission_status 問了才說；
// - 休息時段（23:00–06:00）跟白天一樣講；
// - 使用者自己對鴨子說「停」（cause: local_voice）：講「好，我停了」；Nous 自己的 stop／cancel_mission 不重講。
// 驗證層級：對 mock 鴨子（tests/fixtures/mock-duck.ts，標示 mock）與假的通話（只記 inject）；沒有對實機鴨子、沒有真的語音模型。

type Data = Record<string, any>;
const data = (result: { data?: unknown }) => result.data as Data;

class FakeCall implements DirectoryCall {
  active = true;
  readonly said: Array<{ channel: string; text: string }> = [];
  private resolve!: () => void;
  readonly closed = new Promise<void>((resolve) => (this.resolve = resolve));
  inject(channel: "speakable" | "commentary", text: string): void {
    this.said.push({ channel, text });
  }
  end(): void {
    this.active = false;
    this.resolve();
  }
}

let r: Rig | null = null;
let speech: DuckMissionSpeech | null = null;
afterEach(async () => {
  speech?.dispose();
  speech = null;
  await r?.close();
  r = null;
});

/** 核心的組法：通話名冊＋任務播報＋鴨子 Adapter；地點名稱用固定對照（不用真的設定檔）。 */
async function core(options: { now?: () => number } = {}) {
  r = await rig({ duck: { missionOutcome: "hold" } });
  const calls = new CallDirectory();
  const logs: string[] = [];
  speech = new DuckMissionSpeech({ link: r.hub, calls, terminal: "duck", placeName: (place) => (place === "brother_room" ? "哥哥房間" : null), log: (line) => logs.push(line), ...(options.now ? { now: options.now } : {}) });
  const adapter = new DuckAdapter(r.hub, { timing: FAST, missions: speech });
  return { calls, adapter, logs, speech };
}

const openCall = (calls: CallDirectory, page = "duck", locale: Locale = "zh-TW") => {
  const call = new FakeCall();
  calls.add({ sessionId: `s_${page}_${Math.random()}`, page, locale, call });
  return call;
};

async function startGoTo(adapter: DuckAdapter, place = "brother_room"): Promise<string> {
  const result = await adapter.execute(DUCK_TOOL.goTo, { place }, ctx());
  expect(result.status).toBe("confirmed");
  const id = data(result).mission_id;
  expect(typeof id).toBe("string");
  return id as string;
}

async function finish(event: "mission_done" | "mission_failed", missionId: string, extra: { reason?: string; data?: Record<string, unknown> } = {}) {
  // 假鴨子的任務停在 hold：測試自己送結束事件，也把假鴨子的任務清掉（下一個 go_to 才不會 busy_mission）。
  (r!.duck as unknown as { mission: unknown }).mission = null;
  r!.duck.emitEvent(event, { mission_id: missionId, ...extra });
  // 紀錄最多 MAX_RECORDS 筆：用最新一筆的 mission_id 判斷，不用筆數。
  await until(() => speech!.recent()[0]?.mission_id === missionId);
}

describe("通話還開著：送一句固定句進鴨子終端的通話", () => {
  it("go_to 到了：「（鴨子任務）我到哥哥房間了。」，紀錄是 spoken／told", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls);
    const id = await startGoTo(adapter);
    await finish("mission_done", id, { data: { kind: "go_to", place: "brother_room" } });
    expect(call.said).toEqual([{ channel: "speakable", text: "（鴨子任務）我到哥哥房間了。" }]);
    expect(speech!.recent()[0]).toMatchObject({ mission_id: id, kind: "go_to", place: "brother_room", result: "done", reason: null, spoken: true, told: true });
  });

  it("使用者自己對鴨子說「停」（cancelled＋cause: local_voice）：「好，我停了。」", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls);
    const id = await startGoTo(adapter);
    await finish("mission_failed", id, { reason: "cancelled", data: { kind: "go_to", place: "brother_room", cause: "local_voice" } });
    expect(call.said.map((s) => s.text)).toEqual([`（鴨子任務）${DUCK_MISSION_SPEECH.userStopped}`]);
    expect(DUCK_MISSION_SPEECH.userStopped).toBe("好，我停了。");
  });

  it("Nous 自己的 stop／cancel_mission 取消：工具結果已經說過，不再講一次（紀錄 told、沒有 spoken）", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls);
    for (const cause of ["stop", "cancel_mission"]) {
      const id = await startGoTo(adapter);
      await finish("mission_failed", id, { reason: "cancelled", data: { kind: "go_to", cause } });
      expect(speech!.recent()[0]).toMatchObject({ mission_id: id, cause, spoken: false, told: true });
    }
    expect(call.said).toEqual([]);
  });

  it("回充沒接上（dock_failed）：「我沒有接上充電座。」；不說已在充電、不說到了座前", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls);
    const result = await adapter.execute(DUCK_TOOL.returnHome, {}, ctx());
    expect(result.status).toBe("confirmed");
    await finish("mission_failed", data(result).mission_id, { reason: "dock_failed", data: { kind: "return_home", detail: "no_charging_signal" } });
    expect(call.said.map((s) => s.text)).toEqual(["（鴨子任務）我沒有接上充電座。"]);
    for (const s of Object.values(DUCK_MISSION_SPEECH)) {
      expect(s).not.toContain("在充電");
      expect(s).not.toContain("座前");
    }
  });

  it("其他失敗照原因說；沒有地點名稱時用不帶名稱的那句", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls);
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["blocked", {}, DUCK_MISSION_SPEECH.blocked],
      ["lost", {}, DUCK_MISSION_SPEECH.lost],
      ["timeout", {}, DUCK_MISSION_SPEECH.timeout],
      ["undock_failed", { detail: "undock_timeout", moved_m: 0.05 }, DUCK_MISSION_SPEECH.undockFailed],
      ["voice_not_listening", {}, DUCK_MISSION_SPEECH.voiceNotListening],
      ["cancelled", { cause: "voice_not_listening" }, DUCK_MISSION_SPEECH.voiceNotListening],
      ["cancelled", { cause: "mission_not_started" }, DUCK_MISSION_SPEECH.notStarted],
      ["announce_timeout", {}, DUCK_MISSION_SPEECH.notStarted],
      ["nav_start_failed", {}, DUCK_MISSION_SPEECH.notStarted],
      ["cancelled", { cause: "console" }, DUCK_MISSION_SPEECH.cancelledOther],
      ["nav_exited", {}, "這次沒有走到哥哥房間，我先停下來了。"],
    ];
    for (const [reason, extra] of cases) {
      const id = await startGoTo(adapter);
      await finish("mission_failed", id, { reason, data: { kind: "go_to", ...extra } });
    }
    const unnamed = await startGoTo(adapter, "living_room");
    await finish("mission_done", unnamed, { data: { kind: "go_to", place: "living_room" } });
    expect(call.said.map((s) => s.text.replace("（鴨子任務）", ""))).toEqual([...cases.map((c) => c[2]), DUCK_MISSION_SPEECH.arrived]);
  });

  it("英文的通話用英文的固定句", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls, "duck", "en");
    const id = await startGoTo(adapter);
    await finish("mission_failed", id, { reason: "cancelled", data: { kind: "go_to", cause: "local_voice" } });
    expect(call.said.map((s) => s.text)).toEqual([`(Duck mission) ${DUCK_MISSION_SPEECH_EN.userStopped}`]);
  });

  it("休息時段（台灣時間 02:30）跟白天一樣講", async () => {
    const night = Date.parse("2026-12-24T02:30:00+08:00");
    const { calls, adapter } = await core({ now: () => night });
    const call = openCall(calls);
    const id = await startGoTo(adapter);
    await finish("mission_done", id, { data: { kind: "go_to" } });
    expect(call.said.map((s) => s.text)).toEqual(["（鴨子任務）我到哥哥房間了。"]);
    expect(speech!.recent()[0]!.ended_at).toBe("2026-12-23T18:30:00.000Z");
  });
});

describe("通話已經結束：不主動開口，只記在任務紀錄，問了才說", () => {
  it("沒有通話：不講；mission_status 回 data.voice_missions（told false），讀過之後就算告訴了", async () => {
    const { calls, adapter, logs } = await core();
    const call = openCall(calls);
    const id = await startGoTo(adapter);
    call.end();
    await sleep(0);
    expect(calls.size).toBe(0);
    await finish("mission_done", id, { data: { kind: "go_to", place: "brother_room" } });
    expect(call.said).toEqual([]);
    expect(logs.some((l) => l.includes("只記在任務紀錄"))).toBe(true);

    const first = await adapter.execute(DUCK_TOOL.missionStatus, {}, ctx());
    expect(first.status).toBe("confirmed");
    expect(data(first).voice_missions).toEqual([expect.objectContaining({ mission_id: id, result: "done", sentence: "我到哥哥房間了。", spoken: false, told: false })]);
    const second = await adapter.execute(DUCK_TOOL.missionStatus, {}, ctx());
    expect(data(second).voice_missions[0]).toMatchObject({ mission_id: id, told: true });
  });

  it("只有別的頁面（Mac 主視窗）有通話：不送進那通", async () => {
    const { calls, adapter } = await core();
    const main = openCall(calls, "main");
    const id = await startGoTo(adapter);
    await finish("mission_done", id, { data: { kind: "go_to" } });
    expect(main.said).toEqual([]);
    expect(speech!.recent()[0]).toMatchObject({ spoken: false, told: false });
  });

  it("沒有語音任務紀錄時 mission_status 不多帶 voice_missions", async () => {
    const { adapter } = await core();
    const result = await adapter.execute(DUCK_TOOL.missionStatus, {}, ctx());
    expect(data(result)?.voice_missions).toBeUndefined();
  });
});

describe("只處理語音出發任務；重複與搶先的事件", () => {
  it("同一個 mission_id 的結束事件只算一次；不是 go_to／return_home 的任務不理", async () => {
    const { calls, adapter } = await core();
    const call = openCall(calls);
    const id = await startGoTo(adapter);
    await finish("mission_done", id, { data: { kind: "go_to" } });
    r!.duck.emitEvent("mission_done", { mission_id: id, data: { kind: "go_to" } });
    r!.duck.emitEvent("mission_done", { mission_id: "other_1", data: { kind: "follow_me" } });
    r!.duck.emitEvent("mission_done", { mission_id: "other_2" });
    await sleep(50);
    expect(call.said).toHaveLength(1);
    expect(speech!.recent()).toHaveLength(1);
  });

  it("結束事件比工具結果早到（沒有追蹤到，但 data.kind 是 go_to）：只記下、不講", async () => {
    const { calls } = await core();
    const call = openCall(calls);
    r!.duck.emitEvent("mission_failed", { mission_id: "early_1", reason: "blocked", data: { kind: "go_to", place: "brother_room" } });
    await until(() => speech!.recent().length === 1);
    expect(call.said).toEqual([]);
    expect(speech!.recent()[0]).toMatchObject({ mission_id: "early_1", spoken: false, told: false });
    // 之後工具結果才回來、而且本身是失敗：模型已經照工具結果說了。
    speech!.track("early_1", "go_to", "brother_room", true);
    expect(speech!.recent()[0]).toMatchObject({ told: true });
  });
});

describe("通話名冊", () => {
  it("通話結束（closed）就移除；同一頁面取最後登記、還 active 的那通", async () => {
    const calls = new CallDirectory();
    const a = new FakeCall();
    const b = new FakeCall();
    calls.add({ sessionId: "a", page: "duck", locale: "zh-TW", call: a });
    calls.add({ sessionId: "b", page: "duck", locale: "zh-TW", call: b });
    expect(calls.activeOnPage("duck")?.sessionId).toBe("b");
    b.active = false;
    expect(calls.activeOnPage("duck")?.sessionId).toBe("a");
    a.end();
    b.end();
    await sleep(0);
    expect(calls.size).toBe(0);
    expect(calls.activeOnPage("duck")).toBeNull();
  });
});
