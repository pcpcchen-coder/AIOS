import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { confirmPhrase, DUCK_SENTENCES } from "../server/memory/duck-voice.ts";
import { parseDuckMemoryText } from "../server/memory/duck-parse.ts";
import { DUCK_CONFIRM_RETRIES } from "../server/memory/live.ts";
import { advance, DUCK, facts, hear, line, readLast, rememberOnDuck, say, startCall } from "./fixtures/duck-memory.ts";
import { realLockAvailable } from "./fixtures/memory-lock.ts";
import { CLAUDE, CODEX, enable, harness, type Harness } from "./fixtures/memory-service.ts";

// DUCK-MEM-7：使用者 2027-01-01 實測「確認記住」沒有存也沒有出聲（docs/validation/duck-memory-confirm-2027-01-01.md）。
// 全部是 fixture：逐字稿是合成的，沒有語音模型、沒有麥克風。

const HEAD = "要記住：喜歡烏龍茶，記在全家共用。";
const TAIL = "請說『確認記住』。";
const NOT_ADOPTED = line("這次沒有改動記憶：要等我問完，再說『確認記住』。");

const logs: string[] = [];
const open: { h: Harness; dir: string }[] = [];
function make(): Harness {
  logs.length = 0;
  const dir = mkdtempSync(join(tmpdir(), "nous-duck-confirm-"));
  const h = harness({ dir, key: randomBytes(32), live: CODEX, duckTerminal: DUCK, log: l => logs.push(l) });
  open.push({ h, dir });
  return h;
}
afterEach(async () => { for (const { h, dir } of open.splice(0)) { await h.close(); rmSync(dir, { recursive: true, force: true }); } });
async function ask(h: Harness) {
  await enable(h, "Amy", [CLAUDE, CODEX]);
  const live = await startCall(h);
  await say(live.binding, "記住，我喜歡烏龍茶", h);
  expect(live.call.spoken().at(-1)).toBe(line(HEAD + TAIL));
  advance(h, 1000);
  return live;
}
const saved = async (h: Harness) => (await facts(h, null)).map(f => f.text);
const misses = () => logs.filter(l => l.includes("語音確認未採用")).map(l => /（([a-z_]+)/.exec(l)?.[1]);

describe.skipIf(!realLockAvailable)("DUCK-MEM-7: 「確認記住」 on the duck", () => {
  for (const [name, parts] of [
    ["read word for word", [HEAD + TAIL]],
    ["read in two parts", [HEAD, TAIL]],
    ["split inside the confirmation phrase", [HEAD + "請說『確認", "記住』。"]],
    ["the phrase is a part of its own", [HEAD + "請說", "『確認記住』。"]],
    ["only the second half", [TAIL]],
    ["in other words", ["好，你喜歡烏龍茶對吧？要存的話跟我說確認記住喔"]],
  ] as const) {
    it(`saves once when the question is ${name}`, async () => {
      const h = make();
      const { binding, call } = await ask(h);
      for (const part of parts) { hear(binding, part, h); advance(h, 1500); }
      advance(h, 1000);
      await say(binding, "確認記住", h);
      expect(await saved(h)).toEqual(["喜歡烏龍茶"]);
      expect(call.spoken().at(-1)).toBe(line("已記住。"));
      expect(misses()).toEqual([]);
      // 同一句被辨識成兩則：不再存一次，也不說沒存到。
      const n = call.spoken().length;
      await say(binding, "確認記住", h);
      expect(call.spoken()).toHaveLength(n);
      expect((await saved(h)).length).toBe(1);
      expect(misses()).toEqual(["already_answered"]);
    });
  }

  it("the duck's own voice never saves: each later part that says the phrase, or follows right away, restarts the wait", async () => {
    const h = make();
    const { binding } = await ask(h);
    hear(binding, HEAD + TAIL, h);
    advance(h, 1500);
    hear(binding, "說完我就會存起來", h);
    advance(h, 1000);
    // 第一則念完 2.5 秒，但第二則才念完 1 秒：喇叭可能還在播。
    await say(binding, "確認記住", h);
    expect(await saved(h)).toEqual([]);
    expect(misses()).toEqual(["too_early"]);

    const h2 = make();
    const second = await ask(h2);
    hear(second.binding, HEAD + TAIL, h2);
    advance(h2, 5000);
    hear(second.binding, "只要說確認記住就可以", h2);
    advance(h2, 1000);
    await say(second.binding, "確認記住", h2);
    expect(await saved(h2)).toEqual([]);
    expect(misses()).toEqual(["too_early"]);
  });

  it("the model saying only the phrase, or claiming it is done, is not the question; the reason is spoken", async () => {
    const h = make();
    const { binding, call } = await ask(h);
    hear(binding, "確認記住", h);
    advance(h, 2500);
    await say(binding, "確認記住", h);
    expect(await saved(h)).toEqual([]);
    expect(call.spoken().at(-1)).toBe(NOT_ADOPTED);
    expect(misses()).toEqual(["echo"]);

    const h2 = make();
    const claim = await ask(h2);
    hear(claim.binding, "好的，已經確認記住了", h2);
    advance(h2, 2500);
    await say(claim.binding, "確認記住", h2);
    expect(await saved(h2)).toEqual([]);
    expect(misses()).toHaveLength(1);
    expect(claim.call.spoken().at(-1)).toBe(NOT_ADOPTED);
  });

  it("the model repeats the phrase while the user is already speaking: not saved, and not silent", async () => {
    const h = make();
    const { binding, call } = await ask(h);
    hear(binding, HEAD + TAIL, h);
    advance(h, 2500);
    binding.onUserSpeechStart(h.clock.now);
    hear(binding, "好，你說確認記住", h);
    advance(h, 300);
    await say(binding, "確認記住", h);
    expect(await saved(h)).toEqual([]);
    expect(misses()).toEqual(["echo"]);
    expect(call.spoken().at(-1)).toBe(NOT_ADOPTED);
    advance(h, 1000);
    readLast(binding, call, h);
    advance(h, 2000);
    await say(binding, "確認記住", h);
    expect(await saved(h)).toEqual(["喜歡烏龍茶"]);
  });

  it("gives up after a few misses with a sentence that cannot trigger itself; the card is gone", async () => {
    const h = make();
    const { binding, call } = await ask(h);
    for (let i = 0; i <= DUCK_CONFIRM_RETRIES; i++) { await say(binding, "確認記住", h); advance(h, 300); }
    expect(call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.gaveUp));
    expect(call.openCards()).toEqual([]);
    const n = call.spoken().length;
    hear(binding, DUCK_SENTENCES.gaveUp, h);
    await say(binding, "確認記住", h);
    expect(call.spoken()).toHaveLength(n);
    expect(await saved(h)).toEqual([]);
    for (const s of [DUCK_SENTENCES.gaveUp, DUCK_SENTENCES.noQuestion]) for (const a of ["remember", "correct", "forget"] as const) expect(s).not.toContain(confirmPhrase(a, "zh-TW"));
  });

  it("nothing is waiting, a timeout, and a card that is no longer valid: spoken, with a code and no content in the log", async () => {
    const h = make();
    const { binding, call } = await ask(h);
    hear(binding, HEAD, h); hear(binding, TAIL, h);
    advance(h, 17_000);
    await say(binding, "確認記住", h);
    expect(call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.timeout));
    await say(binding, "確認記住", h);
    expect(call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.noQuestion));
    advance(h, 61_000);
    await say(binding, "記住，我喜歡烏龍茶", h);
    hear(binding, HEAD + TAIL, h);
    advance(h, 2500);
    const card = call.openCards()[0]!;
    h.service.voiceCancel(card);
    await say(binding, "確認記住", h);
    expect(call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.expired));
    expect(misses()).toEqual(["timeout", "no_question", "no_card"]);
    expect(await saved(h)).toEqual([]);
    expect(logs.join("\n")).not.toMatch(/烏龍茶|Amy/);
  });

  it("memory is not usable in this call (rebuilt after the question): the reason is spoken", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE]);
    const live = await startCall(h);
    await say(live.binding, "確認記住", h);
    expect(live.call.spoken()).toHaveLength(1);
    expect(misses()).toHaveLength(1);
  });

  // DUCK-MEM-8：使用者 2027-01-01 第二次實測，鴨子停下約 1.9 秒後才說「確認記住」，還是被當成太早。
  it("the duck page says playback finished: an answer right after counts; while it is still playing it does not", async () => {
    const h = make();
    const { binding } = await ask(h);
    binding.onPagePhase("speaking", h.clock.now);
    advance(h, 3000);
    binding.onPagePhase("listening", h.clock.now);
    advance(h, 200);
    hear(binding, HEAD + TAIL, h);
    advance(h, 500);
    binding.onUserSpeechStart(h.clock.now);
    advance(h, 900);
    await say(binding, "確認記住", h);
    expect(await saved(h)).toEqual(["喜歡烏龍茶"]);

    // 逐字稿先到、喇叭還在播：聽到的確認詞可能是自己的聲音，不存。
    const h2 = make();
    const second = await ask(h2);
    second.binding.onPagePhase("speaking", h2.clock.now);
    hear(second.binding, HEAD + TAIL, h2);
    advance(h2, 1000);
    await say(second.binding, "確認記住", h2);
    expect(await saved(h2)).toEqual([]);
    expect(misses()).toEqual(["too_early"]);

    // 剛播完的尾音（300 毫秒內）也不算。
    const h3 = make();
    const third = await ask(h3);
    third.binding.onPagePhase("speaking", h3.clock.now);
    hear(third.binding, HEAD + TAIL, h3);
    advance(h3, 1000);
    third.binding.onPagePhase("listening", h3.clock.now);
    advance(h3, 100);
    await say(third.binding, "確認記住", h3);
    expect(await saved(h3)).toEqual([]);
  });

  it("an old 「播完」 from before the question does not shorten the wait", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const { binding } = await startCall(h);
    binding.onPagePhase("listening", h.clock.now);
    advance(h, 1000);
    await say(binding, "記住，我喜歡烏龍茶", h);
    hear(binding, HEAD + TAIL, h);
    advance(h, 1000);
    await say(binding, "確認記住", h);
    expect(await saved(h)).toEqual([]);
    expect(misses()).toEqual(["too_early"]);
  });

  // DUCK-MEM-9：使用者 2027-01-01 第三次實測：已經存過的事再說一次，說「確認記住」後聽到「沒有改動記憶」。
  it("a fact that is already saved: says so, and the confirmation phrase afterwards is not answered with a failure", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const first = await rememberOnDuck(h, "請記住我喜歡喝烏龍茶");
    first.call.end(); first.binding.close();
    advance(h, 600_000);
    const { binding, call } = await startCall(h);
    await say(binding, "請記住我喜歡喝烏龍茶", h);
    expect(call.spoken()).toEqual([line(DUCK_SENTENCES.known)]);
    advance(h, 20_000);
    await say(binding, "確認記住", h);
    expect(call.spoken()).toEqual([line(DUCK_SENTENCES.known), line(DUCK_SENTENCES.known)]);
    expect(await saved(h)).toEqual(["喜歡喝烏龍茶"]);
    expect(logs).toContain("memory: 語音記憶沒有出卡（known）");
  });

  for (const said of ["请记住我喜欢喝乌龙茶。", "嗯，請記住我喜歡喝烏龍茶", "好，那你記住我喜歡喝烏龍茶", "我要你記住我喜歡喝烏龍茶", "可以幫我記住我喜歡喝烏龍茶嗎", "請幫我記得我喜歡喝烏龍茶", "幫我記住一件事，我喜歡喝烏龍茶"]) {
    it(`asks and saves for 「${said}」`, async () => {
      const h = make();
      await enable(h, "Amy", [CLAUDE, CODEX]);
      await rememberOnDuck(h, said);
      expect(await saved(h)).toEqual(["喜歡喝烏龍茶"]);
    });
  }

  it("sentences that are not a request to remember stay ordinary talk", () => {
    for (const said of ["好，你記住了嗎", "那你記得我的名字嗎", "嗯，我記住了", "那天我記得我有去", "你記得我喜歡喝什麼嗎", "好，往前走"]) expect(parseDuckMemoryText(said).some((s) => s.op === "remember"), said).toBe(false);
  });

  for (const q of ["我喜歡喝什麼", "我喜欢喝什么", "你記得我喜歡什麼嗎", "我剛剛請你記住的是哪件事"]) {
    it(`a new call: 「${q}」 hands the saved fact to the voice model without waiting for a tool call`, async () => {
      const h = make();
      await enable(h, "Amy", [CLAUDE, CODEX]);
      const first = await rememberOnDuck(h, "請記住我喜歡喝烏龍茶");
      first.call.end(); first.binding.close();
      advance(h, 600_000);
      const { binding, call } = await startCall(h);
      await say(binding, "今天天氣真好", h);
      await say(binding, "我的車停在哪裡", h);
      expect(call.injected).toEqual([]);
      await say(binding, q, h);
      const given = call.injected.filter((x) => x.channel === "commentary");
      expect(given).toHaveLength(1);
      expect(given[0]!.text).toContain("喜歡喝烏龍茶");
      await say(binding, q, h);
      expect(call.injected.filter((x) => x.channel === "commentary")).toHaveLength(1);
    });
  }

  it("recall on the duck returns the saved facts even when the query shares no words; the Mac stays strict", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const first = await rememberOnDuck(h, "請記住我喜歡喝烏龍茶");
    const signal = new AbortController().signal;
    expect(JSON.stringify(await first.binding.callerPort()!.recall("剛剛交代的事", signal))).toContain("烏龍茶");
    first.call.end(); first.binding.close();
    const mac = await startCall(h, { page: "main" });
    expect(JSON.stringify(await mac.binding.callerPort()!.recall("剛剛交代的事", signal))).not.toContain("烏龍茶");
  });

  it("the caller can check that the core really spoke", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const { binding } = await startCall(h);
    const signal = new AbortController().signal;
    const at = h.clock.now;
    await say(binding, "往前十公分", h);
    expect(await binding.callerPort()!.coreSpoke!(at, AbortSignal.abort())).toBe(false);
    await say(binding, "請記住我喜歡喝烏龍茶", h);
    expect(await binding.callerPort()!.coreSpoke!(at, signal)).toBe(true);
  });
});
