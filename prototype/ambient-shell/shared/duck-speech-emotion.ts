// DUCK-7：鴨子說話時，眼睛跟著「正在說的那句話」的情緒換表情（Nous Duck ADR-0023）。
// 這裡是頁面與核心共用的純邏輯：切句、用關鍵詞判斷一句話的情緒、估計一句話念多久。沒有模型、沒有網路。
// - 情緒判斷是**規則（關鍵詞）**，不是模型；判斷不出來就是 null（鴨子留在「說話」表情），寧可漏、不亂猜。
// - 念多久是**估計**（每秒中文字數、英文字數），沒有用實際聲音校準過；只用來決定什麼時候換下一句的表情。
// - 表情名稱是鴨子 duckd 的 duck_eyes.policy.SPEECH_EMOTIONS；鴨子在 hello.speech_emotions 宣告自己認得哪些，
//   核心只送宣告過的（舊的鴨子沒有這個欄位，不送）。

/** 鴨子說話時可以換的情緒表情（和 Nous Duck 的 duck_eyes.policy.SPEECH_EMOTIONS 同名同序）。 */
export const DUCK_SPEECH_EMOTIONS = ["happy", "joy", "love", "sad", "sorry", "surprised", "curious", "confused", "proud", "greeting", "grumpy"] as const;
export type DuckSpeechEmotion = (typeof DUCK_SPEECH_EMOTIONS)[number];

export function isDuckSpeechEmotion(value: unknown): value is DuckSpeechEmotion {
  return typeof value === "string" && (DUCK_SPEECH_EMOTIONS as readonly string[]).includes(value);
}

/** 一句話的表情最多維持多久（秒；和鴨子的封頂 30 秒一致）。 */
export const DUCK_EMOTION_MAX_S = 30;
/** 一句話的表情至少維持多久（秒）：太短的句子（「好！」）眼睛來不及換完（過場 0.22 秒）就又換回去。 */
export const DUCK_EMOTION_MIN_S = 1.2;
/** 估計的念字速度（未校準的初始值；台灣華語 TTS 約每秒 4～5 字）。 */
export const DUCK_EMOTION_CJK_PER_S = 4.5;
/** 估計的英文念字速度（每秒字數，約每分鐘 160 字）。 */
export const DUCK_EMOTION_WORDS_PER_S = 2.7;
/** 標點的停頓（秒）。 */
export const DUCK_EMOTION_PAUSE_S = 0.25;
/** 提早這麼多送出（秒）：網路與眼睛過場（0.22 秒）的時間，讓表情在開口時已經換好。 */
export const DUCK_EMOTION_LEAD_S = 0.2;

export function isDuckEmotionDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= DUCK_EMOTION_MAX_S;
}

const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/g;
const WORD = /[A-Za-z0-9]+(?:['’][A-Za-z]+)?/g;
const PAUSE = /[，,、；;：:。！？!?…~～—]|\.(?=\s|$)/g;

/** 估計一句話念多久（秒）。 */
export function speechSeconds(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const words = text.replace(CJK, " ").match(WORD)?.length ?? 0;
  const pauses = text.match(PAUSE)?.length ?? 0;
  return cjk / DUCK_EMOTION_CJK_PER_S + words / DUCK_EMOTION_WORDS_PER_S + pauses * DUCK_EMOTION_PAUSE_S;
}

/** 句尾：中文全形標點一律算；英文的 . ! ? 後面要接空白（避免 3.5、e.g. 中間斷開）。 */
const SENTENCE_END = /[。！？!?…\n]+|[.](?=\s)|[;；](?=\s|$)/g;

/**
 * 切句（串流用）：回傳完整的句子與還沒結束的尾巴。標點留在句子裡（判斷情緒用得到「！」「？」）。
 */
export function splitSentences(text: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let start = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = (m.index ?? 0) + m[0].length;
    const s = text.slice(start, end).trim();
    if (s) sentences.push(s);
    start = end;
  }
  return { sentences, rest: text.slice(start) };
}

// 關鍵詞表：先比長的詞，比到的部分遮掉再比短的（「不開心」不會再被算成「開心」）。
// 中文用台灣用語；英文小寫比對。同一句多種情緒時取分數高的，同分依 PRIORITY。
const LEXICON: Record<DuckSpeechEmotion, readonly string[]> = {
  sorry: ["對不起", "不好意思", "抱歉", "很抱歉", "失禮", "我的錯", "是我搞錯", "我搞錯", "我聽錯", "sorry", "apologize", "apologies", "my mistake", "my bad"],
  sad: ["不開心", "不高興", "難過", "傷心", "可惜", "遺憾", "好慘", "心疼", "不太好", "很糟", "失望", "哭", "unfortunately", "sadly", "too bad", "that's a shame", "i'm sad", "heartbreaking"],
  surprised: ["哇", "竟然", "居然", "真的嗎", "真的假的", "不會吧", "天啊", "天哪", "沒想到", "嚇一跳", "嚇到", "wow", "whoa", "really?", "no way", "oh my", "can't believe", "surprising"],
  love: ["喜歡你", "愛你", "最喜歡", "好可愛", "可愛", "抱抱", "想你", "愛心", "love you", "adore", "so cute", "cute", "hugs"],
  joy: ["哈哈", "呵呵", "嘻嘻", "好好笑", "太好笑", "笑死", "haha", "hehe", "lol", "hilarious"],
  happy: ["太好了", "太棒了", "好棒", "很棒", "開心", "高興", "好消息", "恭喜", "真好", "好耶", "沒問題", "great", "awesome", "wonderful", "glad", "happy", "good news", "congrat", "yay", "nice"],
  proud: ["搞定", "完成了", "做到了", "成功了", "辦好了", "厲害吧", "交給我", "all done", "nailed it", "all set", "leave it to me", "i did it"],
  greeting: ["你好", "哈囉", "嗨", "早安", "午安", "晚安", "歡迎回來", "好久不見", "hello", "hi there", "good morning", "good evening", "welcome back"],
  curious: ["好奇", "為什麼呢", "是什麼呢", "想知道", "說說看", "告訴我", "怎麼了嗎", "i wonder", "curious", "tell me more"],
  confused: ["不確定", "不太確定", "不知道", "聽不太懂", "聽不懂", "沒聽清楚", "什麼意思", "搞不清楚", "嗯…", "我想想", "not sure", "don't know", "confused", "what do you mean", "didn't catch"],
  grumpy: ["哼", "不要啦", "討厭", "好煩", "生氣", "不公平", "hmph", "annoying", "not fair", "grr"],
};

const PRIORITY: readonly DuckSpeechEmotion[] = ["sorry", "sad", "surprised", "love", "joy", "happy", "proud", "greeting", "confused", "curious", "grumpy"];

const ENTRIES: readonly { word: string; emotion: DuckSpeechEmotion }[] = Object.entries(LEXICON)
  .flatMap(([emotion, words]) => words.map((word) => ({ word: word.toLowerCase(), emotion: emotion as DuckSpeechEmotion })))
  .sort((a, b) => b.word.length - a.word.length);

const ASCII_WORD = /^[a-z0-9' ?]+$/;

/** 一句話的情緒；判斷不出來回 null。 */
export function classifySentence(sentence: string): DuckSpeechEmotion | null {
  let text = sentence.toLowerCase().replace(/’/g, "'");
  const score = new Map<DuckSpeechEmotion, number>();
  for (const { word, emotion } of ENTRIES) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(word, from);
      if (at < 0) break;
      // 英文詞要整個字（hi 不算 this 的一部分）
      const ascii = ASCII_WORD.test(word);
      const before = text[at - 1];
      const after = text[at + word.length];
      if (ascii && ((before && /[a-z0-9]/.test(before)) || (after && /[a-z0-9]/.test(after) && !word.endsWith("congrat")))) {
        from = at + 1;
        continue;
      }
      score.set(emotion, (score.get(emotion) ?? 0) + 1);
      text = text.slice(0, at) + "\u0000".repeat(word.length) + text.slice(at + word.length);
      from = at + word.length;
    }
  }
  if (!score.size) return null;
  let best: DuckSpeechEmotion | null = null;
  for (const emotion of PRIORITY) {
    const s = score.get(emotion) ?? 0;
    if (s > 0 && (best === null || s > (score.get(best) ?? 0))) best = emotion;
  }
  return best;
}
