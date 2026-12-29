// DUCK-2：鴨子當 Nous 的語音終端（Pi 上的 Chromium 開 Nous 頁面，?terminal=<鴨子的終端 ID>）。
// 鴨子本機偵測到喚醒詞 → duck-link 的 wake_word 事件 → 核心對這個終端的頁面送 SSE voice.request →
// 頁面走既有的喚醒開始流程。這裡是核心與頁面共用的常數。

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
 * 來源（先到先用）：鴨子 hello 的 wake_silence_s（鴨子設定頁）→ NOUS_DUCK_WAKE_SILENCE_S → 這個預設。
 * 合法值是 10～60 的整數（使用者 2026-12-04 要的範圍）。代價：超過 Mac 的上限 20 秒時，誤喚醒後麥克風外傳的時間跟著變長
 * （最多 60 秒才自己結束）；這是使用者自己的選擇。Mac 那條路徑的選項（3～20）與 5 秒預設不變。
 */
export const DEFAULT_DUCK_WAKE_SILENCE_S = 10;
export const DUCK_WAKE_SILENCE_MIN_S = 10;
export const DUCK_WAKE_SILENCE_MAX_S = 60;

export function isDuckWakeSilence(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= DUCK_WAKE_SILENCE_MIN_S && value <= DUCK_WAKE_SILENCE_MAX_S;
}

/** 核心用的秒數：鴨子 hello 帶的值合法就用它（source duck），否則用設定（環境變數或預設，source config）。 */
export function resolveDuckWakeSilence(fromDuck: unknown, configured: number): { seconds: number; source: "duck" | "config" } {
  return isDuckWakeSilence(fromDuck) ? { seconds: fromDuck, source: "duck" } : { seconds: configured, source: "config" };
}

/** 頁面用的倒數毫秒：設定（settings.duck.wake_silence_s）不合法或沒有時用預設。 */
export function duckWakeSilenceMs(view: { wake_silence_s?: unknown } | undefined): number {
  const s = view?.wake_silence_s;
  return (isDuckWakeSilence(s) ? s : DEFAULT_DUCK_WAKE_SILENCE_S) * 1000;
}

/**
 * 鴨子設定頁的「一通對話最長多久」（duck-link hello.max_call_s，選填；使用者 2026-12-29 要的 10～60 分鐘）。
 * 合法值是 600～3600、60 的倍數；不合法時不採用，也不夾到邊界。只有鴨子終端的通話用它，其他頁面照 voice.json。
 */
export const DUCK_MAX_CALL_MIN_S = 600;
export const DUCK_MAX_CALL_MAX_S = 3600;
export const DUCK_MAX_CALL_STEP_S = 60;

export function isDuckMaxCall(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= DUCK_MAX_CALL_MIN_S && value <= DUCK_MAX_CALL_MAX_S && value % DUCK_MAX_CALL_STEP_S === 0;
}

/** 收到鴨子的 hello 之後要記住的值：沒帶＝null（照 voice.json）；合法＝新值；不合法＝不採用，維持原本的。 */
export function nextDuckMaxCall(previous: number | null, fromDuck: unknown): number | null {
  if (fromDuck === undefined) return null;
  return isDuckMaxCall(fromDuck) ? fromDuck : previous;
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
