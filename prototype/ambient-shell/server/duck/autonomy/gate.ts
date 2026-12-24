import type { StateMessage } from "../../../shared/duck-link.ts";

// 鴨子依自己的判斷使用身體（Open_Duck_Mini ADR-0036）的規則閘門：純函式，不花模型用量。
// 大部分的事在這裡就擋掉；「什麼時候絕對不想」由程式保證，不靠提示詞。

/** shadow：只想不做。live：真的執行（還沒有任何程式會用它；先把兩條路的差別寫死並用測試固定）。 */
export type AutonomyRun = "shadow" | "live";

export type AutonomyTrigger = "battery_warn" | "battery_critical" | "charging_started" | "charging_stopped" | "mission_done" | "mission_failed" | "tick";

/** 鴨子回報的隱私模式。missing：有收到 state 但沒有這個欄位（舊版鴨子，或設定頁還沒做）。 */
export type PrivacyReading = "normal" | "private" | "missing";

export type GateBlock =
  | "tick_shadow_only"
  | "disconnected"
  | "stale_state"
  | "resting"
  | "in_call"
  | "privacy"
  | "privacy_unknown"
  | "cooldown"
  | "hourly_limit"
  | "daily_limit"
  | "quota"
  | "busy";

export interface GateInput {
  run: AutonomyRun;
  trigger: AutonomyTrigger;
  now: number;
  /** 本機時區的小時（0–23）。 */
  hour: number;
  connected: boolean;
  /** 最新 state 多舊；這次連線還沒收到 state 是 null。 */
  stateAgeMs: number | null;
  privacy: PrivacyReading;
  inCall: boolean;
  /** 正在想上一輪。 */
  busy: boolean;
  /** 方案額度快用完或剛被拒絕：先讓給語音對話。 */
  quotaLow: boolean;
  /** 今天已經想過幾輪。 */
  roundsToday: number;
  /** 最近想過的每一輪：時間與觸發。 */
  recent: readonly { at: number; trigger: AutonomyTrigger }[];
}

export type GateResult = { pass: true; wouldBlock: "privacy_unknown"[] } | { pass: false; reason: GateBlock };

/** 醒著的時段（使用者 2026-12-24：主動行為只在 06:00–23:00）。 */
export const AWAKE_FROM_H = 6;
export const AWAKE_TO_H = 23;
/** state 超過這麼久沒更新就不算數（鴨子每秒約送一次）。 */
export const STATE_STALE_MS = 3_000;
/** 定時檢查的間隔。只給影子模式蒐集資料用（整合線 2026-12-24 裁定）。改走 ChatGPT 方案後和語音共用額度，所以是一小時一次。 */
export const TICK_MS = 60 * 60_000;
/** 事件（不含定時檢查）一小時最多幾輪。和定時檢查分開算，不讓檢查占掉事件的額度。 */
export const EVENTS_PER_HOUR = 4;
/** 一天最多幾輪，定時檢查（最多 17 次）與事件合計。和語音對話共用方案額度，用量的上限靠它。暫定。 */
export const ROUNDS_PER_DAY = 34;
/** 方案額度的任何一個窗用到這個百分比，就先不想，把剩下的留給語音對話。暫定。 */
export const QUOTA_STOP_PCT = 50;
/** 看到額度偏低或被拒絕之後停多久再試一次（百分比只有呼叫時才讀得到）。暫定。 */
export const QUOTA_PAUSE_MS = 3 * 3_600_000;
/** 同一類事件的冷卻：充電開始與停止可能反覆。 */
export const COOLDOWN_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;

export const isAwake = (hour: number): boolean => hour >= AWAKE_FROM_H && hour < AWAKE_TO_H;

/** 冷卻用的分類。電量變低另外只在升級時觸發一次（service.ts），兩級各算各的。 */
const family = (t: AutonomyTrigger): string => (t.startsWith("charging_") ? "charging" : t);

/** state.privacy_mode：只有 normal 是一般；沒有欄位是 missing；其他（含不認得的值）一律當成不准。 */
export function privacyOf(state: StateMessage | null): PrivacyReading {
  const mode = (state as { privacy_mode?: unknown } | null)?.privacy_mode;
  if (mode === undefined) return "missing";
  return mode === "normal" ? "normal" : "private";
}

/**
 * 能不能想這一輪。
 * 影子模式和真的執行只有兩處不同：定時檢查只在影子模式有；讀不到隱私模式時，影子模式照想但標記「真的執行會被擋」，
 * 真的執行一律擋。訪客、夜間、完全隱私兩種都擋。
 */
export function gate(i: GateInput): GateResult {
  const no = (reason: GateBlock): GateResult => ({ pass: false, reason });
  if (i.trigger === "tick" && i.run !== "shadow") return no("tick_shadow_only");
  if (!i.connected) return no("disconnected");
  if (i.stateAgeMs === null || i.stateAgeMs > STATE_STALE_MS) return no("stale_state");
  if (!isAwake(i.hour)) return no("resting");
  if (i.privacy === "private") return no("privacy");
  if (i.privacy === "missing" && i.run !== "shadow") return no("privacy_unknown");
  if (i.inCall) return no("in_call");
  if (i.busy) return no("busy");
  if (i.quotaLow) return no("quota");
  if (i.roundsToday >= ROUNDS_PER_DAY) return no("daily_limit");
  if (i.trigger !== "tick") {
    if (i.recent.some((r) => family(r.trigger) === family(i.trigger) && i.now - r.at < COOLDOWN_MS)) return no("cooldown");
    if (i.recent.filter((r) => r.trigger !== "tick" && i.now - r.at < HOUR_MS).length >= EVENTS_PER_HOUR) return no("hourly_limit");
  }
  return { pass: true, wouldBlock: i.privacy === "missing" ? ["privacy_unknown"] : [] };
}
