// DUCK-2：鴨子當 Nous 的語音終端（Pi 上的 Chromium 開 Nous 頁面，?terminal=<鴨子的終端 ID>）。
// 鴨子本機偵測到喚醒詞 → duck-link 的 wake_word 事件 → 核心對這個終端的頁面送 SSE voice.request →
// 頁面走既有的喚醒開始流程。這裡是核心與頁面共用的常數。

import { WAKE_SILENCE_OPTIONS_S } from "./wake.ts";

/** 預設的鴨子終端 ID（NOUS_DUCK_TERMINAL 可以改）。 */
export const DEFAULT_DUCK_TERMINAL = "duck";

/**
 * 核心為一次鴨子喚醒發出的一次性權杖。頁面在 /api/realtime/start 帶回來，核心才把這通當成 wake_word 開始
 * （NOUS_WAKE 關閉時也一樣：喚醒是鴨子偵測的，證據是 duck-link 上的事件，不是頁面說了算）。
 */
export const DUCK_WAKE_TOKEN = /^dw_[0-9a-f]{32}$/;
/** 權杖多久沒用就作廢。 */
export const DUCK_WAKE_TTL_MS = 15_000;

/**
 * 鴨子喚醒後「等使用者開口」的秒數（沒人出聲就結束這通）。預設 10 秒，比 Mac 的 5 秒長（2026-12-04）：
 * 鴨子從休息姿勢叫醒要先抬到對話姿勢（約 4 秒，Open_Duck_Mini PR #148），人通常等它抬完頭才開口，5 秒常常已經過期。
 * 可以用 NOUS_DUCK_WAKE_SILENCE_S 改，只能是 WAKE_SILENCE_OPTIONS_S 其中一個（3～20 秒；上限 20 秒同 Mac：誤喚醒時麥克風不會外傳太久）。
 */
export const DEFAULT_DUCK_WAKE_SILENCE_S = 10;

export function isDuckWakeSilence(value: unknown): value is number {
  return (WAKE_SILENCE_OPTIONS_S as readonly unknown[]).includes(value);
}

/** 頁面用的倒數毫秒：設定（settings.duck.wake_silence_s）不合法或沒有時用預設。 */
export function duckWakeSilenceMs(view: { wake_silence_s?: unknown } | undefined): number {
  const s = view?.wake_silence_s;
  return (isDuckWakeSilence(s) ? s : DEFAULT_DUCK_WAKE_SILENCE_S) * 1000;
}

/** 頁面回報給核心的語音狀態（src/realtime.ts 的 RealtimePhase，不含 off：結束由核心自己知道）。 */
export const DUCK_REPORT_PHASES = ["connecting", "listening", "hearing", "thinking", "speaking"] as const;
export type DuckReportPhase = (typeof DUCK_REPORT_PHASES)[number];

export function isDuckReportPhase(value: unknown): value is DuckReportPhase {
  return typeof value === "string" && (DUCK_REPORT_PHASES as readonly string[]).includes(value);
}

/**
 * DUCK-3：Nous 說話時頁面回報的回話音量（遠端音訊串流的 RMS，0～1；不是麥克風）。
 * 核心轉成 duck-link presence 的 speech_level（src/duck-speech-level.ts、server/duck/presence.ts）。
 */
export const DUCK_LEVEL_INTERVAL_MS = 100;
/** 和上一次送出的 RMS 差多少才再送（presence 的 speech_level 以 RMS 0.2 為滿格、取到 0.05，所以 0.01 已經夠細）。 */
export const DUCK_LEVEL_MIN_DELTA = 0.01;

export function isDuckReportLevel(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
