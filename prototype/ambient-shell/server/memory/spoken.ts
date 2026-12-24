import { toTraditional } from "./parse.ts";

// 語音記憶共用的小工具（原本在 live.ts；DUCK-MEM-1 搬出來給 duck-voice.ts 用，live.ts 照原名再匯出，行為不變）。

export type VoiceAction = "remember" | "correct" | "forget";

/** 比對用：轉成繁體、去掉空白、標點與符號、英文小寫。 */
export function normalizeSpoken(text: string): string {
  return toTraditional(text).replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
}

/** 核心送給模型、要它照念的句子（「（記憶確認）」開頭，buildLiveInstructions 有對應規則）。 */
export function confirmLine(sentence: string): string {
  return `（記憶確認）「${sentence}」`;
}
