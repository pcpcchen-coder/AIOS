import { afterEach, describe, expect, it } from "vitest";
import { sendDuckSpeechEmotion } from "../server/duck/exec.ts";
import { createPresenceBridge } from "../server/duck/session-bridge.ts";
import {
  classifySentence,
  DUCK_EMOTION_LEAD_S,
  DUCK_EMOTION_MIN_S,
  DUCK_SPEECH_EMOTIONS,
  isDuckEmotionDuration,
  isDuckSpeechEmotion,
  speechSeconds,
  splitSentences,
} from "../shared/duck-speech-emotion.ts";
import { DuckSpeechEmotionTracker } from "../src/duck-speech-emotion.ts";
import { FAST, rig, type Rig } from "./fixtures/duck-rig.ts";

// DUCK-7（Nous Duck ADR-0023）：鴨子說話時，眼睛跟著那句話的情緒換表情。
// 驗證層級：單元測試（關鍵詞規則、切句、估計的時間點用假時鐘）＋對 TypeScript mock 鴨子的整合測試。
// 沒有瀏覽器、沒有真的語音模型、沒有實體鴨子；念字速度是未校準的估計。

describe("情緒判斷（關鍵詞規則）", () => {
  it.each([
    ["對不起，我剛剛聽錯了。", "sorry"],
    ["不好意思，讓你久等了。", "sorry"],
    ["聽到這個我很難過。", "sad"],
    ["今天不開心嗎？", "sad"], // 「不開心」先比，不會算成 happy
    ["哇，你竟然已經做完了？", "surprised"],
    ["太好了！明天會是好天氣。", "happy"],
    ["哈哈，這個好好笑。", "joy"],
    ["我最喜歡你了。", "love"],
    ["搞定，鬧鐘設好了。", "proud"],
    ["你好，我是鴨子。", "greeting"],
    ["我不太確定你的意思。", "confused"],
    ["好奇問一下，你喜歡什麼顏色？", "curious"],
    ["哼，不要啦。", "grumpy"],
    ["Sorry, I misheard that.", "sorry"],
    ["Wow, that's amazing!", "surprised"],
    ["Great news, it's sunny tomorrow.", "happy"],
  ])("%s → %s", (sentence, emotion) => {
    expect(classifySentence(sentence)).toBe(emotion);
  });

  it.each(["我幫你記下來。", "現在是下午三點。", "明天台北二十度。", "This is a test.", "I think so."])("沒有情緒詞：%s → null（留在說話表情）", (sentence) => {
    expect(classifySentence(sentence)).toBeNull();
  });

  it("英文詞要整個字：this 不是 hi、ninety 不是 nice", () => {
    expect(classifySentence("this is ninety")).toBeNull();
  });

  it("名稱和鴨子的 SPEECH_EMOTIONS 一致，都是 duck-link 的 name", () => {
    expect([...DUCK_SPEECH_EMOTIONS]).toEqual(["happy", "joy", "love", "sad", "sorry", "surprised", "curious", "confused", "proud", "greeting", "grumpy"]);
    for (const e of DUCK_SPEECH_EMOTIONS) expect(e).toMatch(/^[a-z][a-z0-9_]{0,47}$/);
    expect(isDuckSpeechEmotion("thinking")).toBe(false);
    expect(isDuckEmotionDuration(0)).toBe(false);
    expect(isDuckEmotionDuration(30)).toBe(true);
    expect(isDuckEmotionDuration(30.1)).toBe(false);
  });
});

describe("切句與念多久", () => {
  it("中文標點、英文句點後接空白才斷；3.5 不斷", () => {
    expect(splitSentences("對不起。不過好消息！還有")).toEqual({ sentences: ["對不起。", "不過好消息！"], rest: "還有" });
    expect(splitSentences("It is 3.5 degrees. Nice")).toEqual({ sentences: ["It is 3.5 degrees."], rest: " Nice" });
    expect(splitSentences("真的嗎？？")).toEqual({ sentences: ["真的嗎？？"], rest: "" });
  });

  it("中文每秒 4.5 字、英文每秒 2.7 字、每個標點 0.25 秒（估計）", () => {
    expect(speechSeconds("對不起，我剛剛聽錯了。")).toBeCloseTo(9 / 4.5 + 2 * 0.25, 5);
    expect(speechSeconds("Sorry, I misheard that.")).toBeCloseTo(4 / 2.7 + 2 * 0.25, 5);
  });
});

/** 假時鐘＋假計時器。 */
function clock() {
  let now = 1_000_000;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let seq = 0;
  return {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const t = { at: now + ms, run, id: ++seq };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id: unknown) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.run();
      }
      now = end;
    },
    get pending() {
      return timers.length;
    },
  };
}

describe("頁面：逐句的情緒照估計的時間點送出", () => {
  const A = "對不起，我剛剛聽錯了。"; // 2.5 秒
  const B = "我幫你記下來。"; // 6/4.5+0.25 ≈ 1.58 秒，沒有情緒
  const C = "哇，你竟然已經做完了？"; // 9/4.5+0.5 = 2.5 秒

  it("逐字稿比聲音先到：第一句一開口就送、第三句在前兩句念完前 0.2 秒送；沒有情緒的句子不送", () => {
    const c = clock();
    const sent: [string, number, number][] = [];
    const t = new DuckSpeechEmotionTracker({ send: (e, d) => void sent.push([e, d, c.now()]), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
    t.phase("thinking");
    for (const ch of A + B + C) t.partial(ch); // 一個字一個字來（realtime 的 delta）
    t.final();
    expect(sent).toEqual([]); // 還沒開口
    const start = c.now();
    t.phase("speaking");
    expect(sent).toEqual([["sorry", 2.5, start]]); // 從開口到這句念完
    const cAt = speechSeconds(A) + speechSeconds(B) - DUCK_EMOTION_LEAD_S;
    c.advance(cAt * 1000 - 1);
    expect(sent).toHaveLength(1);
    c.advance(1);
    expect(sent[1]).toEqual(["surprised", 2.7, start + Math.round(cAt * 1000)]); // 提早 0.2 秒送，維持到這句念完
    t.phase("listening");
    expect(c.pending).toBe(0);
  });

  it("逐字稿比聲音晚到：已經念過的句子不送，正在念的那句馬上送剩下的時間", () => {
    const c = clock();
    const sent: [string, number][] = [];
    const t = new DuckSpeechEmotionTracker({ send: (e, d) => void sent.push([e, d]), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
    t.phase("speaking");
    c.advance(3_000); // A（2.5 秒）已經念完
    t.partial(A);
    expect(sent).toEqual([]);
    t.partial(C); // C 從 2.5 秒開始（B 還沒到，先排在 A 後面）
    expect(sent).toEqual([["surprised", 2]]); // 這句估計 5.0 秒念完，現在 3.0 秒
  });

  it("整段（到目前為止的全文）型的片段也收；太短的句子至少維持 1.2 秒", () => {
    const c = clock();
    const sent: [string, number][] = [];
    const t = new DuckSpeechEmotionTracker({ send: (e, d) => void sent.push([e, d]), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
    t.partial("哇");
    t.partial("哇！");
    t.partial("哇！好");
    t.final();
    t.phase("speaking");
    expect(sent).toEqual([["surprised", DUCK_EMOTION_MIN_S]]); // 「哇！」0.47 秒 → 1.2 秒；「好」沒有情緒
  });

  it("說完（離開 speaking）或通話結束：取消還沒送的，下一段回話從 0 開始", () => {
    const c = clock();
    const sent: string[] = [];
    const t = new DuckSpeechEmotionTracker({ send: (e) => void sent.push(e), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
    t.partial(B + C);
    t.phase("speaking");
    expect(c.pending).toBe(1);
    t.phase("thinking"); // 被打斷
    expect(c.pending).toBe(0);
    c.advance(10_000);
    expect(sent).toEqual([]);
    t.partial("太好了！");
    t.phase("speaking");
    expect(sent).toEqual(["happy"]);
    t.stop();
    t.phase("speaking");
    expect(sent).toEqual(["happy"]); // 停了之後沒有殘留的句子
  });

  it("還沒開口就被取消（插話、手掌停止、本機指令）：收到的句子丟掉，下一段回話不會先顯示上一段的情緒", () => {
    // OpenAI 路徑：thinking 時 delta 已經到了，聲音還沒開始播（output_audio_buffer.started 沒來）就被插話（→ hearing）
    // 或手掌停止、本機指令（→ listening）。Gemini 路徑：本機指令靜音（→ listening）。
    for (const cancelled of ["hearing", "listening", "off"]) {
      const c = clock();
      const sent: [string, number][] = [];
      const t = new DuckSpeechEmotionTracker({ send: (e, d) => void sent.push([e, d]), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
      t.phase("thinking");
      t.partial(A); // 只到 delta，沒有 final（本機指令那一輪不給整句）
      t.phase(cancelled);
      t.phase("thinking");
      t.partial("太好了！");
      t.phase("speaking");
      expect(sent, cancelled).toEqual([["happy", DUCK_EMOTION_MIN_S]]); // 不是先 sorry，happy 也從第 0 秒開始
      expect(c.pending, cancelled).toBe(0);
    }
  });

  it("逐字稿在 thinking 時就到：一直留到開口", () => {
    const c = clock();
    const sent: string[] = [];
    const t = new DuckSpeechEmotionTracker({ send: (e) => void sent.push(e), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
    t.phase("hearing");
    t.phase("thinking");
    t.partial(A);
    t.final();
    t.phase("thinking"); // 重複的同一階段（頁面不會送，保險起見）
    t.phase("speaking");
    expect(sent).toEqual(["sorry"]);
  });
});

describe("核心：轉送給鴨子", () => {
  let r: Rig | null = null;
  afterEach(async () => {
    await r?.close();
    r = null;
  });

  it("鴨子宣告了 speech_emotions：送 express until=speech_end 與秒數，讀回表情才 confirmed", async () => {
    r = await rig({ duck: { expressions: ["neutral", "happy", "sorry"], speechEmotions: ["happy", "sorry"], capabilities: { eyes: { status: "mock" } } } });
    const result = await sendDuckSpeechEmotion(r.hub, "sorry", 2.4, undefined, FAST);
    expect(result.status).toBe("confirmed");
    expect(r.duck.received.at(-1)).toMatchObject({ action: "express", params: { expression: "sorry", until: "speech_end", duration_s: 2.4 } });
  });

  it("舊版鴨子（沒有 speech_emotions）或沒宣告的表情：不送", async () => {
    r = await rig({ duck: { expressions: ["neutral", "happy", "sorry"], capabilities: { eyes: { status: "mock" } } } });
    const before = r.duck.received.length;
    const result = await sendDuckSpeechEmotion(r.hub, "sorry", 2.4, undefined, FAST);
    expect(result).toMatchObject({ status: "refused", reason: "unavailable", data: { sent: false } });
    expect(r.duck.received.length).toBe(before);
    await r.close();
    r = await rig({ duck: { expressions: ["neutral", "happy", "sorry"], speechEmotions: ["happy"], capabilities: { eyes: { status: "mock" } } } });
    expect((await sendDuckSpeechEmotion(r.hub, "sorry", 2, undefined, FAST)).data).toMatchObject({ sent: false });
  });

  it("presence bridge：只轉送進行中、有頁面回報語音狀態的那通的情緒", () => {
    const emotions: [string, number][] = [];
    const bridge = createPresenceBridge({ handle: () => undefined, emotion: (e, d) => void emotions.push([e, d]) });
    bridge.observe({ kind: "emotion", sessionId: "s1", expression: "happy", durationS: 1 }); // 還沒連上
    bridge.observe({ kind: "connected", sessionId: "s1" } as never);
    bridge.observe({ kind: "emotion", sessionId: "s1", expression: "happy", durationS: 1 }); // 沒有頁面回報（不是鴨子終端）
    bridge.observe({ kind: "phase", sessionId: "s1", phase: "speaking" });
    bridge.observe({ kind: "emotion", sessionId: "s1", expression: "sorry", durationS: 2 });
    bridge.observe({ kind: "emotion", sessionId: "s2", expression: "sad", durationS: 2 }); // 別通
    expect(emotions).toEqual([["sorry", 2]]);
    bridge.dispose();
  });
});
