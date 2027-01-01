import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCallerInstructions } from "../server/live-tool-caller.ts";
import { parseDuckMemoryText, refersToPrevious } from "../server/memory/duck-parse.ts";
import { DUCK_SENTENCES, duckMemoryGate, duckMemoryWrites, isMemoryWrite, type DuckMemoryGate } from "../server/memory/duck-voice.ts";
import { delegatePolicy } from "../server/memory/live.ts";
import { parseMemoryText } from "../server/memory/parse.ts";
import { buildRealtimeInstructions, SCREENLESS_RECALL_NAME_RULE } from "../server/realtime.ts";
import { advance, DUCK, facts, hear, line, readLast, refused, rememberOnDuck, say, startCall, typedContext } from "./fixtures/duck-memory.ts";
import { rig } from "./fixtures/duck-rig.ts";
import { DUCK_KEY_RETRY_MS } from "../server/memory/service.ts";
import { MemoryStore, MemoryStoreError } from "../server/memory/store.ts";
import { realLockAvailable } from "./fixtures/memory-lock.ts";
import { CLAUDE, CODEX, enable, harness, manage, OPENAI_RT, type Harness } from "./fixtures/memory-service.ts";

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

  it("other ways to ask 「你記得我什麼？」", () => {
    for (const text of ["你記得我什麼", "鴨子，你記得我什麼？", "你還記得什麼", "你記得哪些事", "你記得什麼事", "你記住了什麼", "你都記得我們什麼"]) expect(brief(text), text).toEqual(["inspect"]);
    for (const text of ["你記得什麼時候要出門", "你記得我什麼時候起床嗎", "你記得鑰匙在哪"]) expect(brief(text), text).not.toContain("inspect");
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
    h.service.duckMemoryStopped("privacy");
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
    h.service.duckMemoryStopped("privacy");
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
    h.service.duckMemoryStopped("privacy");
    await confirm(live, h);
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
  });
});

const SETTING = "鴨子的設定頁把記憶關掉了；打開後，從下一次叫我開始可以用。";
const WRITE = "鴨子的設定頁把『可以用說的記住』關掉了。";

describe.skipIf(!realLockAvailable)("the duck settings page's memory switches (hello.memory)", () => {
  /** 已經存了「阿哲是我兒子」；兩個開關可以改。 */
  async function withSwitches() {
    const set = { use: true, write: true };
    const h = make({ duckGate: () => duckMemoryGate({ state: null, hello: { memory: set } }), duckWrites: () => duckMemoryWrites({ hello: { memory: set } }) });
    await enable(h, null, [CLAUDE, CODEX]);
    await rememberOnDuck(h, "請記住，阿哲是我兒子").then(l => l.call.end());
    advance(h, 60_000);
    return { set, h };
  }

  it("use off during a call: revoked at once, the rebuilt call has nothing and names the settings page; on again counts from the next wake; facts stay", async () => {
    const { set, h } = await withSwitches();
    const live = await startCall(h);
    expect(await recall(live, "阿哲")).toEqual(["阿哲是我兒子"]);
    set.use = false;
    h.service.duckMemoryStopped("setting");
    await vi.waitFor(() => expect(live.call.revokes).toHaveLength(1));
    const rebuilt = await startCall(h, { rebuild: true });
    expect(rebuilt.active).toBe(false);
    await say(rebuilt.binding, "記住，我不喝咖啡", h);
    expect(rebuilt.call.spoken()).toEqual([refused(SETTING)]);
    set.use = true;
    advance(h, 10_000);
    await say(rebuilt.binding, "記住，我不喝咖啡", h);
    expect(rebuilt.call.spoken().at(-1)).toBe(refused(SETTING));
    expect(JSON.stringify(rebuilt.call.injected)).not.toContain("阿哲");
    rebuilt.call.end();
    // Mac 不受影響，已經記住的沒有刪。
    expect(await typedContext(h, "阿哲是誰？")).toContain("阿哲是我兒子");
    advance(h, 60_000);
    expect(await recall(await startCall(h), "阿哲")).toEqual(["阿哲是我兒子"]);
  });

  it("use off while a question is open: the confirmation saves nothing and says the real reason", async () => {
    const { set, h } = await withSwitches();
    const live = await startCall(h);
    await say(live.binding, "記住，我不喝咖啡", h);
    set.use = false;
    h.service.duckMemoryStopped("setting");
    await confirm(live, h);
    expect(live.call.spoken().at(-1)).toBe(refused(SETTING));
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
  });

  it("write off: still recalls, refuses to add or correct with the reason, corrects the model's claim, and forgetting still works", async () => {
    const { set, h } = await withSwitches();
    set.write = false;
    const live = await startCall(h);
    expect(live.active).toBe(true);
    expect(await recall(live, "阿哲")).toEqual(["阿哲是我兒子"]);
    await say(live.binding, "記住，我不喝咖啡", h);
    expect(live.call.spoken().at(-1)).toBe(refused(WRITE));
    expect(live.call.openCards()).toEqual([]);
    advance(h, 40_000);
    hear(live.binding, "好，我記住了。", h);
    expect(live.call.spoken().at(-1)).toBe(line(`更正：剛剛沒有記住。${WRITE}`));
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
    advance(h, 40_000);
    await say(live.binding, "忘記阿哲是我兒子", h);
    advance(h, 2500);
    readLast(live.binding, live.call, h);
    advance(h, 2000);
    await say(live.binding, "確認忘記", h);
    expect(await facts(h, null)).toEqual([]);
  });

  it("write off while a question is open: not saved, with the reason; Mac typing is not affected", async () => {
    const { set, h } = await withSwitches();
    const live = await startCall(h);
    await say(live.binding, "記住，我不喝咖啡", h);
    set.write = false;
    await confirm(live, h);
    expect(live.call.spoken().at(-1)).toBe(refused(WRITE));
    expect(live.call.openCards()).toEqual([]);
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
  });

  it("duckStatus: not_setup, no_consent, ready, and unavailable after close; an unused memory file is not opened", async () => {
    const h = make();
    expect(h.service.duckStatus()).toBe("not_setup");
    await h.service.duckOpen();
    expect(h.opens.count).toBe(0);
    await enable(h, null, [CLAUDE]);
    expect(h.service.duckStatus()).toBe("no_consent");
    await enable(h, null, [CLAUDE, CODEX]);
    expect(h.service.duckStatus()).toBe("ready");
    await h.close();
    expect(h.service.duckStatus()).toBe("unavailable");
  });
});

describe.skipIf(!realLockAvailable)("the duck's own memory is on by default (ADR-0005)", () => {
  it("turns on without asking, household only, for the signed-in voice account; remembering works right away", async () => {
    const h = make({ defaultOn: () => CODEX });
    await h.service.duckOpen();
    expect(h.service.duckStatus()).toBe("ready");
    const token = await manage(h);
    expect((await h.call({ op: "list", token })).facts).toEqual([]);
    const status = await h.call({ op: "status" }) as unknown as { targets: { provider: string; household_allowed: boolean }[]; profiles: unknown[] };
    expect(status.targets.filter(t => t.household_allowed).map(t => t.provider)).toEqual([CODEX.provider]);
    expect(status.profiles).toEqual([]);
    await rememberOnDuck(h, "請記住，阿哲是我兒子").then(l => l.call.end());
    advance(h, 60_000);
    expect(await recall(await startCall(h), "阿哲")).toEqual(["阿哲是我兒子"]);
  });

  it("not signed in: reports no_account and waits; after signing in it turns on", async () => {
    let target: typeof CODEX | null = null;
    const h = make({ defaultOn: () => target });
    await h.service.duckOpen();
    expect(h.service.duckStatus()).toBe("no_account");
    target = CODEX;
    expect(h.service.duckStatus()).toBe("not_setup");
    await h.service.duckOpen();
    expect(h.service.duckStatus()).toBe("ready");
  });

  it("a user who turned memory off stays off, also after a restart; another account is not allowed by itself", async () => {
    let target = CODEX;
    const h = make({ defaultOn: () => target });
    await h.service.duckOpen();
    target = { ...CODEX, account: "another-fixture-account" };
    await h.service.duckOpen();
    expect((await h.call({ op: "status" }) as unknown as { targets: { household_allowed: boolean }[] }).targets.filter(t => t.household_allowed)).toHaveLength(1);
    target = CODEX;
    const token = await manage(h);
    await h.call({ op: "setup", token, enabled: false, subject: { kind: "household" }, allow: [] });
    await h.service.duckOpen();
    expect(h.service.duckStatus()).toBe("disabled");
    await h.close();
    const again = make({ defaultOn: () => CODEX });
    await again.service.duckOpen();
    expect(again.service.duckStatus()).toBe("disabled");
  });

  // 鑰匙圈的視窗沒人按：開檔一直等著（B 線 2027-01-01 的要求：8791 是背景服務，重啟時使用者可能不在 Mac 前）。
  it("nobody answers the keychain window after a restart: the call starts anyway and says it did not remember; once answered, the next wake remembers", async () => {
    const first = make({ defaultOn: () => CODEX });
    await first.service.duckOpen();
    await rememberOnDuck(first, "請記住，阿哲是我兒子").then(l => l.call.end());
    await first.close();
    const real = MemoryStore.open.bind(MemoryStore);
    let answer = () => {};
    const answered = new Promise<void>(r => { answer = r; });
    const spy = vi.spyOn(MemoryStore, "open").mockImplementation(async (o) => { await answered; return real(o); });
    try {
      const h = make({ defaultOn: () => CODEX });
      const opening = h.service.duckOpen();
      expect(h.service.duckStatus()).toBe("unavailable");
      const began = Date.now();
      const live = await startCall(h);
      await say(live.binding, "請記住，週三倒垃圾", h);
      expect(Date.now() - began).toBeLessThan(5_000);
      expect(live.call.active).toBe(true);
      expect(live.call.spoken()).toHaveLength(1);
      expect(live.call.spoken()[0]).toContain("沒有記住");
      expect(live.call.spoken()[0]).not.toContain("還沒打開");
      live.call.end();
      answer();
      await opening;
      expect(h.service.duckStatus()).toBe("ready");
      advance(h, 60_000);
      expect(await recall(await startCall(h), "阿哲")).toEqual(["阿哲是我兒子"]);
      expect((await facts(h)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
    } finally { spy.mockRestore(); }
  });

  it("the very first keychain request was refused: a later wake tries again in the background, at most every 10 minutes, without a restart", async () => {
    const spy = vi.spyOn(MemoryStore, "open").mockRejectedValue(new MemoryStoreError("key_unavailable"));
    const h = make({ defaultOn: () => CODEX });
    await h.service.duckOpen();
    expect(h.service.duckStatus()).toBe("unavailable");
    expect(h.opens.count).toBe(1);
    await startCall(h).then(l => l.call.end());
    expect(h.opens.count).toBe(1);
    spy.mockRestore();
    advance(h, DUCK_KEY_RETRY_MS);
    await startCall(h).then(l => l.call.end());
    await vi.waitFor(() => expect(h.service.duckStatus()).toBe("ready"));
    expect(h.opens.count).toBe(2);
  });

  it("handing over background work in a call that used memory: the duck is not told to look at a screen card", () => {
    for (const route of ["live", "api_key"] as const) {
      expect(delegatePolicy(route, false, "查資料", true)).toEqual({ run: true });
      const duck = delegatePolicy(route, true, "查資料", true);
      expect(JSON.stringify(duck)).toContain("再叫一次鴨子");
      expect(JSON.stringify(duck)).not.toContain("畫面");
      expect(JSON.stringify(delegatePolicy(route, true, "查資料"))).toContain("畫面上的卡");
    }
  });

  it("without defaultOn (Nous.app) nothing is opened or turned on", async () => {
    const h = make();
    await h.service.duckOpen();
    expect(h.opens.count).toBe(0);
    expect(h.service.duckStatus()).toBe("not_setup");
  });
});

describe("DUCK-MEM-2 duckMemoryGate", () => {
  const link = (state: unknown) => duckMemoryGate({ state });
  it("only normal (or an old duck without the field) is open; guest, night, full and unknown values are private", () => {
    expect([{}, { privacy_mode: "normal" }].map(s => link(s))).toEqual(["open", "open"]);
    expect(["guest", "night", "full", "something_new", 3, null].map(m => link({ privacy_mode: m }))).toEqual(Array(6).fill("private"));
  });

  it("the settings page's switch: off blocks, a missing field counts as on, and a reported privacy mode is named first", () => {
    const hello = (use: boolean) => ({ memory: { use, write: true } });
    expect(duckMemoryGate({ state: null, hello: hello(false) })).toBe("off");
    expect(duckMemoryGate({ state: { privacy_mode: "normal" }, hello: hello(true) })).toBe("open");
    expect(duckMemoryGate({ state: { privacy_mode: "night" }, hello: hello(false) })).toBe("private");
    expect(duckMemoryGate({ state: null, hello: {} })).toBe("open");
    expect([undefined, null, { hello: null }, { hello: {} }].map(l => duckMemoryWrites(l))).toEqual([true, true, true, true]);
    expect(duckMemoryWrites({ hello: { memory: { write: false } } })).toBe(false);
  });

  it("no hub or no state yet: open (George 2026-12-24: the duck lives at home, a missing link does not block memory)", () => {
    expect([duckMemoryGate(null), duckMemoryGate(undefined), link(null)]).toEqual(["open", "open", "open"]);
  });

  it("with the real hub and a mock duck: open before, during and after the connection; a reported privacy mode is not loosened by a disconnect", async () => {
    const r = await rig();
    try {
      await vi.waitFor(() => expect(r.hub.snapshot().state).not.toBeNull());
      expect(duckMemoryGate(r.hub.snapshot())).toBe("open");
    } finally {
      await r.close();
    }
    const after = r.hub.snapshot();
    expect(after.connected).toBe(false);
    expect(duckMemoryGate(after)).toBe("open");
    expect(duckMemoryGate({ ...after, state: { ...after.state!, privacy_mode: "guest" } })).toBe("private");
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
