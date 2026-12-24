import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCallerInstructions } from "../server/live-tool-caller.ts";
import { parseDuckMemoryText, refersToPrevious } from "../server/memory/duck-parse.ts";
import { DUCK_SENTENCES, duckMemoryGate, isMemoryWrite, type DuckMemoryGate } from "../server/memory/duck-voice.ts";
import { parseMemoryText } from "../server/memory/parse.ts";
import { buildRealtimeInstructions, SCREENLESS_RECALL_NAME_RULE } from "../server/realtime.ts";
import { advance, DUCK, facts, hear, line, readLast, refused, rememberOnDuck, say, startCall, typedContext } from "./fixtures/duck-memory.ts";
import { rig } from "./fixtures/duck-rig.ts";
import { realLockAvailable } from "./fixtures/memory-lock.ts";
import { CLAUDE, CODEX, enable, harness, OPENAI_RT, type Harness } from "./fixtures/memory-service.ts";

// DUCK-MEM-2（NOUS_MEMORY_ROUTES 列出 duck）：鴨子旁邊的本次人物、多認得的句型、「把這件事記起來」與隱私模式。
// 驗證層級：fixture（真 AES-GCM 快照與檔案鎖、假時鐘、假通話）；沒有真的語音模型、辨識、鴨子或 Nous.app。人物與內容全部虛構。

let dir: string, key: Buffer;
const open: Harness[] = [];
function make(extra: Partial<Parameters<typeof harness>[0]> = {}): Harness {
  const h = harness({ dir, key, live: CODEX, duckTerminal: DUCK, ...extra });
  open.push(h);
  return h;
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "nous-duck-people-")); key = randomBytes(32); });
afterEach(async () => { await Promise.all(open.splice(0).map(h => h.close())); rmSync(dir, { recursive: true, force: true }); });

const none = () => new AbortController().signal;
type Live = Awaited<ReturnType<typeof startCall>>;
async function recall(live: Live, query: string): Promise<string[]> {
  const got = await live.binding.callerPort()!.recall(query, none()) as { facts?: { text: string }[] };
  return (got.facts ?? []).map(f => f.text);
}
/** Mac 主視窗的本次人物（稱呼；沒有選定是 null）。 */
async function macPerson(h: Harness): Promise<string | null> {
  const status = await h.call({ op: "status" });
  return (status.presence as { name: string | null }).name;
}
/** 問句念完、播完之後說確認詞。 */
async function confirm(live: Live, h: Harness) {
  advance(h, 2500);
  readLast(live.binding, live.call, h);
  advance(h, 2000);
  await say(live.binding, "確認記住", h);
}
const brief = (text: string, parse = parseDuckMemoryText) => parse(text).map(s => `${s.op}${"reason" in s ? `:${s.reason}` : ""}${"value" in s ? `=${s.value}` : ""}`);

describe("DUCK-MEM-2 sentences the duck also understands", () => {
  it.each([
    ["請記住，阿哲是我兒子", ["remember=阿哲是我兒子"]],
    ["鴨子，記住阿哲是我兒子", ["remember=阿哲是我兒子"]],
    ["請記住，我兒子叫阿哲", ["remember=兒子叫阿哲"]],
    ["記住我的女兒叫小美", ["remember=我的女兒叫小美"]],
    ["Remember, my son's name is Bob", ["remember=my son's name is Bob"]],
    ["Nous, remember my son is called Bob", ["remember=my son is called Bob"]],
    ["鴨子記住我不喝咖啡", ["remember=不喝咖啡"]],
    ["Nous 幫我記下來：我不喝咖啡", ["remember=不喝咖啡"]],
    ["鴨子把這件事記下來：我不喝咖啡", ["remember=不喝咖啡"]],
    ["請記住，我是阿哲的爸爸", ["remember=我是阿哲的爸爸"]],
    ["記起來，我週末不用叫我起床", ["remember=週末不用叫我起床"]],
    ["把這件事記下來：週末不用叫我起床", ["remember=週末不用叫我起床"]],
    ["你要記得我不喝咖啡", ["remember=不喝咖啡"]],
    ["我不喝咖啡，把這件事記起來", ["remember=不喝咖啡"]],
    ["我不喝咖啡。把這件事記起來", ["chat", "remember=不喝咖啡"]],
  ])("%s", (text, want) => {
    expect(brief(text)).toEqual(want);
    expect(isMemoryWrite(text)).toBe(true);
  });

  it("still refuses what is not a name, third-party facts and secrets (also through 「把這件事記起來」)", () => {
    for (const text of ["記住我兒子不喝牛奶", "我兒子不喝牛奶\n把這件事記起來"]) expect(brief(text).at(-1), text).toBe("rejected:third_party");
    expect(brief("我的密碼是 hunter2\n把這件事記起來").at(-1)).toBe("rejected:sensitive");
  });

  it("「這件事」 without a usable previous sentence is never stored as content", () => {
    for (const text of ["把這件事記起來", "記住這件事", "鴨子，把這件事記起來吧", "remember this"]) {
      expect(refersToPrevious(text), text).toBe(true);
      expect(brief(text), text).toEqual(["unclear:empty="]);
    }
  });

  it("「我兒子是 X」 is never stored: a name cannot be told from an illness or an accusation, so the duck asks for 「我兒子叫 X」", () => {
    for (const text of ["記住我兒子是阿哲", "我兒子是阿哲，記住", "我兒子是阿哲\n把這件事記起來", "記住我兒子是憂鬱症", "記住，我的女兒是白血病", "記住我鄰居是小偷", "記住我朋友是Gay", "記住我兒子是ADHD", "Remember my son is Autistic", "Remember, my son is Bob"]) {
      expect(brief(text).at(-1), text).toBe("unclear:kin_name=");
      expect(isMemoryWrite(text), text).toBe(true);
    }
  });

  it("鴨子／Nous as the subject of the sentence is kept word for word", () => {
    expect(brief("鴨子的充電座在客廳，記住")).toEqual(["remember=鴨子的充電座在客廳"]);
    expect(brief("鴨子的充電座在客廳\n把這件事記起來")).toEqual(["chat", "remember=鴨子的充電座在客廳"]);
    expect(brief("鴨子、貓和魚都是我養的，記住")).toEqual(["remember=鴨子、貓和魚都是我養的"]);
    expect(brief("小鴨 在客廳充電\n記住")).toEqual(["chat", "remember=小鴨 在客廳充電"]);
    for (const text of ["Nous 的設定在書房，記住", "鴨子記住了我的名字", "鴨子忘記了我的名字", "Nous is in the study"]) expect(parseDuckMemoryText(text), text).toEqual(parseMemoryText(text));
  });

  it("「把這件事記起來」 after a question (speech has no question mark) is not stored", () => {
    for (const text of ["晚餐吃什麼", "明天幾點開會", "他是誰", "你要不要喝茶", "這樣好不好", "what time is dinner"]) expect(brief(`${text}\n把這件事記起來`).at(-1), text).toMatch(/^unclear:question=/);
    expect(brief("明天幾點開會，把這件事記起來")).toEqual(["unclear:question=明天幾點開會"]);
    expect(brief("我不喝咖啡。你呢？把這件事記起來").at(-1)).toMatch(/^unclear:question=/);
  });

  it("without a comma, 鴨子 is only called when a command or a whole 「我是 X」 follows", () => {
    expect(brief("鴨子我是很喜歡的，記住")).toEqual(["remember=鴨子我是很喜歡的"]);
    expect(brief("鴨子我是很喜歡的\n記住")).toEqual(["chat", "remember=鴨子我是很喜歡的"]);
    // 原本會被當成「要求忘記『吃飯』」。
    expect(brief("鴨子忘記吃飯\n記住")).toEqual(["chat", "remember=鴨子忘記吃飯"]);
    expect(brief("鴨子忘記吃飯")).toEqual(["chat"]);
    for (const [text, op] of [["鴨子我是Amy", "self_id"], ["鴨子我叫阿哲", "self_id"], ["鴨子忘記我不喝咖啡", "forget"], ["鴨子忘記我不喝咖啡這件事", "forget"]] as const) expect(parseDuckMemoryText(text).map(s => s.op), text).toEqual([op]);
  });

  it("known limit: after 「鴨子，」 the duck counts as being called even when it is the topic (the question still reads the content)", () => {
    expect(brief("鴨子，我養了兩年，記住")).toEqual(["remember=養了兩年"]);
  });

  it("question words speech often has: 啥、是否、何時、幾位、多重、…吧; statements that look alike are still stored", () => {
    for (const text of ["晚餐吃啥", "明天是否要開會", "何時出發", "等一下幾位客人要來", "這個多重", "明天會下雨吧", "你吃飽沒", "明天要多早起床"]) expect(brief(`${text}\n把這件事記起來`).at(-1), text).toMatch(/^unclear:question=/);
    for (const text of ["我任何時候都不喝茶", "我養了好幾隻貓", "過幾天阿姨要來", "我幾乎不喝茶", "我和他差不多高", "我週末多睡一點", "我有十幾本書", "我喜歡去酒吧", "冰箱裡沒有牛奶"]) expect(brief(`${text}\n把這件事記起來`).at(-1), text).toMatch(/^remember=/);
    // 已知限制：沒有疑問詞的問句擋不到，靠確認問句。
    expect(brief("要喝茶還是咖啡\n記住").at(-1)).toMatch(/^remember=/);
  });

  it("asking twice in one sentence does not put the second request into the content", () => {
    for (const text of ["我不喝茶，記住，把這件事記起來", "我不喝茶，把這件事記起來，記住", "記住，我不喝茶，把這件事記起來", "把這件事記起來，我不喝茶，記住", "我不喝茶，記住，記住"]) expect(brief(text), text).toEqual(["remember=不喝茶"]);
  });

  it("a bare 「記住」「記一下」「幫我記下來」 also means the previous sentence (on purpose)", () => {
    for (const text of ["記住", "記一下", "幫我記下來", "鴨子記住"]) {
      expect(refersToPrevious(text), text).toBe(true);
      expect(brief(text), text).toEqual(["unclear:empty="]);
      expect(brief(`我不喝咖啡\n${text}`), text).toEqual(["chat", "remember=不喝咖啡"]);
    }
  });

  it("a leftover 「把這件事記起來」 does not throw away the content said in the same breath, in either order", () => {
    expect(brief("我不喝茶，記住。把這件事記起來")).toEqual(["remember=不喝茶"]);
    expect(brief("把這件事記起來。我不喝茶，記住")).toEqual(["remember=不喝茶"]);
    expect(parseDuckMemoryText("把這件事記起來。我不喝茶，記住。關燈").map(s => s.part)).toEqual([0, 1]);
  });

  it("ordinary talk and the existing sentences parse exactly as before", () => {
    for (const text of ["你記得我不喝咖啡嗎", "請記得幫我關燈", "你記住了嗎", "我都記住了", "去叫阿哲起床", "把燈關掉", "今天天氣好", "我想不起來這個", "記住，我不吃香菜", "忘記我不喝咖啡", "我是Amy", "你記得我什麼"]) {
      expect(parseDuckMemoryText(text), text).toEqual(parseMemoryText(text));
    }
  });

  it("the shared parser is unchanged (typing and Mac calls)", () => {
    expect(brief("請記住，我兒子是阿哲", parseMemoryText)).toEqual(["rejected:third_party"]);
    expect(brief("把這件事記起來", parseMemoryText)).toEqual(["chat"]);
    expect(brief("鴨子，記住阿哲是我兒子", parseMemoryText)).toEqual(["chat"]);
  });
});

describe.skipIf(!realLockAvailable)("DUCK-MEM-2 who is speaking next to the duck", () => {
  it("does not use the person picked on the Mac: remembers as household and never carries that person's memories", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    await h.turn("記住，我不吃香菜");
    expect((await facts(h)).map(f => f.text)).toEqual(["不吃香菜"]);
    const live = await startCall(h);
    expect(live.block ?? "").not.toContain("香菜");
    expect(await recall(live, "我不吃什麼，香菜嗎")).toEqual([]);
    await say(live.binding, "請記住，阿哲是我兒子", h);
    expect(live.call.spoken().at(-1)).toBe(line("要記住：阿哲是我兒子，記在全家共用。請說『確認記住』。"));
    await confirm(live, h);
    expect(live.call.spoken().at(-1)).toBe(line("已記住。"));
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
    // Mac 上選的人沒有變；Mac 的新對話也取得到這件事。
    expect(await macPerson(h)).toBe("Amy");
    expect(await typedContext(h, "阿哲是誰？")).toContain("阿哲是我兒子");
  });

  it("「我是 Amy」 next to the duck selects Amy only for the duck; the next wake starts from household again", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    await h.turn("記住，我不吃香菜");
    await h.turn("改用全家共用的記憶");
    expect(await macPerson(h)).toBeNull();
    const live = await startCall(h);
    await say(live.binding, "我是 Amy", h);
    expect(await macPerson(h)).toBeNull();
    // 換人會撤銷這通並重建（rebuild）；重建的通話沿用 Amy。
    live.call.end();
    const again = await startCall(h, { rebuild: true });
    expect(await recall(again, "我不吃香菜嗎")).toEqual(["不吃香菜"]);
    await say(again.binding, "記住，我週末不用叫我起床", h);
    expect(again.call.spoken().at(-1)).toBe(line("要記住：週末不用叫我起床，記在 Amy 名下。請說『確認記住』。"));
    await confirm(again, h);
    expect(again.call.spoken().at(-1)).toBe(line("已記住。"));
    again.call.end();
    advance(h, 60_000);
    // 下一次喚醒：可能是別人，從全家共用開始。
    const next = await startCall(h);
    expect(await recall(next, "我不吃香菜嗎")).toEqual([]);
  });

  it("switching the person on the Mac does not end the duck call; forgetting on the Mac does (the data changed)", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    await rememberOnDuck(h, "請記住，阿哲是我兒子").then(l => l.call.end());
    advance(h, 60_000);
    const live = await startCall(h);
    expect(await recall(live, "阿哲")).toEqual(["阿哲是我兒子"]);
    await h.turn("改用全家共用的記憶");
    expect(live.call.revokes).toEqual([]);
    expect(live.call.active).toBe(true);
    const forgotten = await h.turn("忘記阿哲是我兒子");
    expect((forgotten.receipts as { status: string }[]).map(r => r.status)).toEqual(["forgotten"]);
    expect(live.call.revokes).toHaveLength(1);
    const after = await startCall(h, { rebuild: true });
    expect(await recall(after, "阿哲")).toEqual([]);
  });

  it("without duckTerminal (flag off) there is one shared person, as before", async () => {
    const h = make({ duckTerminal: undefined });
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const live = await startCall(h, { screenless: false });
    await say(live.binding, "記住，我週末不用叫我起床", h);
    expect(live.call.spoken().at(-1)).toBe(line("要記住：週末不用叫我起床，記在 Amy 名下。請說『確認記住』。"));
  });
});

describe.skipIf(!realLockAvailable)("DUCK-MEM-2 「把這件事記起來」 means the user's own previous sentence", () => {
  it("within 30 s: reads the content back, saves only after 確認記住", async () => {
    const h = make();
    await enable(h, null, [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, "阿哲是我兒子", h);
    expect(live.call.spoken()).toEqual([]);
    hear(live.binding, "原來如此，我喜歡這個名字。", h);
    advance(h, 20_000);
    await say(live.binding, "把這件事記起來", h);
    expect(live.call.spoken().at(-1)).toBe(line("要記住：阿哲是我兒子，記在全家共用。請說『確認記住』。"));
    expect(await facts(h, null)).toEqual([]);
    await confirm(live, h);
    expect(live.call.spoken().at(-1)).toBe(line("已記住。"));
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
  });

  it("older than 30 s, or nothing said before (only the assistant spoke): says it does not know which thing", async () => {
    const h = make();
    await enable(h, null, [CLAUDE, CODEX]);
    const live = await startCall(h);
    hear(live.binding, "今天會下雨，記得帶傘。", h);
    advance(h, 12_000);
    await say(live.binding, "把這件事記起來", h);
    expect(live.call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.nothing));
    advance(h, 12_000);
    await say(live.binding, "阿哲是我兒子", h);
    advance(h, 31_000);
    await say(live.binding, "把這件事記起來", h);
    expect(live.call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.nothing));
    expect(live.call.openCards()).toEqual([]);
    expect(await facts(h, null)).toEqual([]);
  });
});

describe.skipIf(!realLockAvailable)("DUCK-MEM-2 the Mac and the duck at the same time", () => {
  it("typing on the Mac and talking to the duck interleaved: each keeps its own person and its own answer", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const live = await startCall(h);
    // 不等前一個完成就送下一個：打字與通話在同一個互斥佇列裡交錯。
    const typed: Promise<unknown>[] = [];
    typed.push(h.turn("記住，我不吃香菜"));
    live.binding.onUserFinal("記住，我不喝咖啡", h.clock.now);
    typed.push(h.turn("記住，我怕冷"), h.call({ op: "status" }));
    await Promise.all([...typed, live.binding.idle()]);
    expect(live.call.spoken()).toEqual([line("要記住：不喝咖啡，記在全家共用。請說『確認記住』。")]);
    advance(h, 2500);
    readLast(live.binding, live.call, h);
    advance(h, 2000);
    const more = h.turn("記住，我喜歡安靜");
    live.binding.onUserFinal("確認記住", h.clock.now);
    await Promise.all([more, live.binding.idle(), h.turn("記住，我週末晚起")]);
    expect(live.call.spoken().at(-1)).toBe(line("已記住。"));
    const all = await facts(h);
    expect(all.map(f => f.text).sort()).toEqual(["不吃香菜", "怕冷", "喜歡安靜", "週末晚起"].sort());
    expect((await facts(h, null)).map(f => f.text)).toEqual(["不喝咖啡"]);
    expect(await macPerson(h)).toBe("Amy");
  });

  it("one call on the Mac and one on the duck: a card clicked on the Mac answers the Mac's call, the duck says nothing", async () => {
    const h = make({ apiKey: OPENAI_RT, release: { api_key: true } });
    // 只有 api_key 路徑（鴨子用）有同意：Mac 的 live 通話只出畫面卡，所以兩通會同時處理記憶。
    await enable(h, null, [CLAUDE, OPENAI_RT]);
    const mac = await startCall(h, { page: "main" });
    const duck = await startCall(h, { route: "api_key" });
    expect([mac.active, duck.active]).toEqual([false, true]);
    await say(mac.binding, "記住，我不吃香菜", h);
    await say(duck.binding, "記住，我不喝咖啡", h);
    // 鴨子開了自己的卡，Mac 的卡還在。
    expect(mac.call.openCards()).toHaveLength(1);
    const before = duck.call.spoken().length;
    const answer = await h.call({ op: "card_answer", card: mac.call.openCards()[0], choice: "confirm" });
    expect((answer.receipts as { status: string }[]).map(r => r.status)).toEqual(["saved"]);
    expect(duck.call.spoken()).toHaveLength(before);
    expect(mac.call.events).toContainEqual(expect.objectContaining({ kind: "memory_notice", message: "已記住。" }));
    // 鴨子自己的那張照常確認。
    await confirm(duck, h);
    expect(duck.call.spoken().at(-1)).toBe(line("已記住。"));
    expect((await facts(h, null)).map(f => f.text).sort()).toEqual(["不吃香菜", "不喝咖啡"].sort());
  });

  it("the duck call is rebuilt while the Mac's call is open: after both duck calls end, the Mac still gets its answers", async () => {
    const h = make({ apiKey: OPENAI_RT, release: { api_key: true } });
    await enable(h, null, [CLAUDE, OPENAI_RT]);
    const mac = await startCall(h, { page: "main" });
    const first = await startCall(h, { route: "api_key" });
    // 重建：新的 binding 先建立，舊的才結束。
    const second = h.service.openVoice("api_key", { lookToTalk: false, rebuild: true, now: () => h.clock.now, page: DUCK, screenless: true });
    first.binding.close();
    await second.connect(async () => ({ closed: Promise.resolve() }));
    second.close();
    await say(mac.binding, "記住，我不吃香菜", h);
    await h.call({ op: "card_answer", card: mac.call.openCards()[0], choice: "confirm" });
    expect(mac.call.events).toContainEqual(expect.objectContaining({ kind: "memory_notice", message: "已記住。" }));
  });

  it("says how to give a name when it hears 「我兒子是 X」", async () => {
    const h = make();
    await enable(h, null, [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, "記住，我兒子是阿哲", h);
    expect(live.call.spoken()).toEqual([line(DUCK_SENTENCES.kinName)]);
    expect(live.call.openCards()).toEqual([]);
  });
});

const PRIVACY = "鴨子開了隱私限制，這段對話不能用記憶。";
const LINK = "還沒收到鴨子的隱私設定，先不用記憶，等一下再說一次。";

describe.skipIf(!realLockAvailable)("DUCK-MEM-2 privacy mode on the duck", () => {
  /** 已經存了「阿哲是我兒子」，gate 可以改。 */
  async function withGate() {
    const gate: { now: DuckMemoryGate } = { now: "open" };
    const h = make({ duckGate: () => gate.now });
    await enable(h, null, [CLAUDE, CODEX]);
    await rememberOnDuck(h, "請記住，阿哲是我兒子").then(l => l.call.end());
    advance(h, 60_000);
    return { gate, h };
  }

  it("switching during a call revokes it; the rest of that conversation stays without memory even after switching back; the next wake has it again", async () => {
    const { gate, h } = await withGate();
    const live = await startCall(h);
    expect(await recall(live, "阿哲")).toEqual(["阿哲是我兒子"]);
    gate.now = "private";
    h.service.duckPrivacyTightened();
    await vi.waitFor(() => expect(live.call.revokes).toHaveLength(1));
    const rebuilt = await startCall(h, { rebuild: true });
    expect(rebuilt.active).toBe(false);
    expect(rebuilt.block).toBeNull();
    await say(rebuilt.binding, "記住，我不喝咖啡", h);
    expect(rebuilt.call.spoken()).toEqual([refused(PRIVACY)]);
    // 切回一般：同一段對話（含再次重建）仍然不能用。
    gate.now = "open";
    advance(h, 10_000);
    await say(rebuilt.binding, "記住，我不喝咖啡", h);
    expect(rebuilt.call.spoken().at(-1)).toBe(refused(PRIVACY));
    await say(rebuilt.binding, "確認記住", h);
    rebuilt.call.end();
    const again = await startCall(h, { rebuild: true });
    expect(again.active).toBe(false);
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
    // Mac 不受影響。
    expect(await typedContext(h, "阿哲是誰？")).toContain("阿哲是我兒子");
    again.call.end();
    advance(h, 60_000);
    const next = await startCall(h);
    expect(await recall(next, "阿哲")).toEqual(["阿哲是我兒子"]);
  });

  it("a running call that has not used memory yet is not rebuilt, but gets nothing and says why, also after switching back", async () => {
    const { gate, h } = await withGate();
    const live = await startCall(h);
    gate.now = "private";
    h.service.duckPrivacyTightened();
    await live.binding.idle();
    expect(live.call.active).toBe(true);
    gate.now = "open";
    expect(await recall(live, "阿哲")).toEqual([]);
    await say(live.binding, "記住，我不喝咖啡", h);
    expect(live.call.spoken().at(-1)).toBe(refused(PRIVACY));
    expect(JSON.stringify(live.call.injected)).not.toContain("阿哲");
  });

  it("a card opened before the switch cannot be confirmed afterwards", async () => {
    const { gate, h } = await withGate();
    const live = await startCall(h);
    await say(live.binding, "記住，我不喝咖啡", h);
    gate.now = "private";
    h.service.duckPrivacyTightened();
    await confirm(live, h);
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
  });

  it("unknown (link down or no state yet): a new call carries nothing; during a call it only pauses memory and does not end the call", async () => {
    const { gate, h } = await withGate();
    gate.now = "unknown";
    const early = await startCall(h);
    expect(early.active).toBe(false);
    expect(early.block).toBeNull();
    await say(early.binding, "記住，我不喝咖啡", h);
    expect(early.call.spoken()).toEqual([refused(LINK)]);
    early.call.end();
    advance(h, 60_000);
    gate.now = "open";
    const live = await startCall(h);
    gate.now = "unknown";
    expect(await recall(live, "阿哲")).toEqual([]);
    await say(live.binding, "記住，我不喝咖啡", h);
    expect(live.call.spoken().at(-1)).toBe(refused(LINK));
    expect(live.call.active).toBe(true);
    gate.now = "open";
    expect(await recall(live, "阿哲")).toEqual(["阿哲是我兒子"]);
  });
});

describe("DUCK-MEM-2 duckMemoryGate", () => {
  const link = (state: unknown, extra = {}) => duckMemoryGate({ connected: true, connectedAt: 100, state, stateAt: 150, ...extra });
  it("only normal (or an old duck without the field) is open; guest, night, full and unknown values are private", () => {
    expect([{}, { privacy_mode: "normal" }].map(s => link(s))).toEqual(["open", "open"]);
    expect(["guest", "night", "full", "something_new", 3, null].map(m => link({ privacy_mode: m }))).toEqual(Array(6).fill("private"));
  });

  it("no link, no state yet, or only a state from the previous connection: unknown", () => {
    expect(duckMemoryGate(null)).toBe("unknown");
    expect(link({ privacy_mode: "normal" }, { connected: false, connectedAt: null })).toBe("unknown");
    expect(link(null, { stateAt: null })).toBe("unknown");
    expect(link({ privacy_mode: "normal" }, { stateAt: 99 })).toBe("unknown");
  });

  it("with the real hub and a mock duck: open once a state arrived, unknown after the duck disconnects", async () => {
    const r = await rig();
    try {
      await vi.waitFor(() => expect(r.hub.snapshot().state).not.toBeNull());
      expect(duckMemoryGate(r.hub.snapshot())).toBe("open");
    } finally {
      await r.close();
    }
    expect(duckMemoryGate(r.hub.snapshot())).toBe("unknown");
  });
});

describe("DUCK-MEM-2 look up an unknown name", () => {
  const now = new Date("2026-12-24T02:00:00Z");
  it("only the duck terminal's tool-using models get the rule, and only with memory", () => {
    const api = (memory: boolean, screenlessMemory: boolean) => buildRealtimeInstructions([], now, { webSearch: false, mcp: [], memory, screenlessMemory });
    const caller = (memory: boolean, screenlessMemory: boolean) => buildCallerInstructions({ webSearch: false, mcp: [], memory, screenlessMemory }, [], now);
    for (const build of [api, caller]) {
      expect(build(true, true)).toContain(SCREENLESS_RECALL_NAME_RULE);
      expect(build(true, false)).not.toContain(SCREENLESS_RECALL_NAME_RULE);
      expect(build(false, true)).not.toContain(SCREENLESS_RECALL_NAME_RULE);
    }
  });
});
