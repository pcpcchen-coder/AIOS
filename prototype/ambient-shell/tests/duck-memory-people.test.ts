import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCallerInstructions } from "../server/live-tool-caller.ts";
import { parseDuckMemoryText, refersToPrevious } from "../server/memory/duck-parse.ts";
import { DUCK_SENTENCES, duckGuestMode, isMemoryWrite } from "../server/memory/duck-voice.ts";
import { parseMemoryText } from "../server/memory/parse.ts";
import { buildRealtimeInstructions, SCREENLESS_RECALL_NAME_RULE } from "../server/realtime.ts";
import { advance, DUCK, facts, hear, line, readLast, refused, rememberOnDuck, say, startCall, typedContext } from "./fixtures/duck-memory.ts";
import { realLockAvailable } from "./fixtures/memory-lock.ts";
import { CLAUDE, CODEX, enable, harness, type Harness } from "./fixtures/memory-service.ts";

// DUCK-MEM-2（NOUS_MEMORY_ROUTES 列出 duck）：鴨子旁邊的本次人物、多認得的句型、「把這件事記起來」與訪客模式。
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
    ["請記住，我兒子是阿哲", ["remember=我兒子是阿哲"]],
    ["我兒子是阿哲，記住", ["remember=我兒子是阿哲"]],
    ["記住我的女兒叫小美", ["remember=我的女兒叫小美"]],
    ["Remember, my son is Bob", ["remember=my son is Bob"]],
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
    for (const text of ["記住我兒子是醫生", "記住我兒子是左撇子", "記住我兒子不喝牛奶", "Remember my son is sick", "我兒子不喝牛奶\n把這件事記起來"]) expect(brief(text).at(-1), text).toBe("rejected:third_party");
    expect(brief("我的密碼是 hunter2\n把這件事記起來").at(-1)).toBe("rejected:sensitive");
  });

  it("「這件事」 without a usable previous sentence is never stored as content", () => {
    for (const text of ["把這件事記起來", "記住這件事", "鴨子，把這件事記起來吧", "remember this"]) {
      expect(refersToPrevious(text), text).toBe(true);
      expect(brief(text), text).toEqual(["unclear:empty="]);
    }
    expect(brief("記住我不喝茶\n把這件事記起來")).toEqual(["remember=不喝茶", "unclear:empty="]);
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

describe.skipIf(!realLockAvailable)("DUCK-MEM-2 guest mode on the duck", () => {
  it("does not read or write memory, says so; the Mac is not affected; turning it off restores the next call", async () => {
    let guest = false;
    const h = make({ duckGuest: () => guest });
    await enable(h, null, [CLAUDE, CODEX]);
    await rememberOnDuck(h, "請記住，阿哲是我兒子").then(l => l.call.end());
    advance(h, 60_000);
    const live = await startCall(h);
    expect(live.active).toBe(true);
    expect(await recall(live, "阿哲")).toEqual(["阿哲是我兒子"]);
    // 通話中切到訪客模式：帶著記憶的通話撤銷。
    guest = true;
    h.service.duckGuestChanged();
    await vi.waitFor(() => expect(live.call.revokes).toHaveLength(1));
    const visitor = await startCall(h, { rebuild: true });
    expect(visitor.active).toBe(false);
    expect(visitor.block).toBeNull();
    await say(visitor.binding, "記住，我不喝咖啡", h);
    expect(visitor.call.spoken()).toEqual([refused("現在是訪客模式，不能記，也不會用家裡的記憶。")]);
    advance(h, 10_000);
    await say(visitor.binding, "確認記住", h);
    expect((await facts(h, null)).map(f => f.text)).toEqual(["阿哲是我兒子"]);
    expect(await typedContext(h, "阿哲是誰？")).toContain("阿哲是我兒子");
    visitor.call.end();
    guest = false;
    h.service.duckGuestChanged();
    advance(h, 60_000);
    const back = await startCall(h);
    expect(await recall(back, "阿哲")).toEqual(["阿哲是我兒子"]);
  });

  it("a running call that has not used memory yet is not rebuilt, but gets nothing and says why", async () => {
    let guest = false;
    const h = make({ duckGuest: () => guest });
    await enable(h, null, [CLAUDE, CODEX]);
    await rememberOnDuck(h, "請記住，阿哲是我兒子").then(l => l.call.end());
    advance(h, 60_000);
    const live = await startCall(h);
    guest = true;
    h.service.duckGuestChanged();
    await live.binding.idle();
    expect(live.call.active).toBe(true);
    expect(await recall(live, "阿哲")).toEqual([]);
    await say(live.binding, "記住，我不喝咖啡", h);
    expect(live.call.spoken().at(-1)).toBe(refused("現在是訪客模式，不能記，也不會用家裡的記憶。"));
    expect(JSON.stringify(live.call.injected)).not.toContain("阿哲");
  });

  it("a card opened before guest mode cannot be confirmed afterwards", async () => {
    let guest = false;
    const h = make({ duckGuest: () => guest });
    await enable(h, null, [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, "記住，我不喝咖啡", h);
    guest = true;
    h.service.duckGuestChanged();
    await confirm(live, h);
    expect(await facts(h, null)).toEqual([]);
  });

  it("privacy_mode from the duck: guest / full / unknown block memory; missing (old duck), normal and night do not", () => {
    expect([undefined, null, {}, { privacy_mode: "normal" }, { privacy_mode: "night" }].map(duckGuestMode)).toEqual([false, false, false, false, false]);
    expect([{ privacy_mode: "guest" }, { privacy_mode: "full" }, { privacy_mode: "something_new" }].map(duckGuestMode)).toEqual([true, true, true]);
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
