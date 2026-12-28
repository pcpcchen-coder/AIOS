// 鴨子依自己的判斷使用身體（Open_Duck_Mini ADR-0036）的規則閘門：純函式，不花模型用量。
// 大部分的事在這裡就擋掉；「什麼時候絕對不想」由程式保證，不靠提示詞。

/** shadow：只想不做（service.ts）。live：真的執行（act.ts）。 */
export type AutonomyRun = "shadow" | "live";

export type AutonomyTrigger = "battery_warn" | "battery_critical" | "charging_started" | "charging_stopped" | "mission_done" | "mission_failed" | "talk_ended" | "long_quiet" | "tick";

export type GateBlock =
  | "tick_shadow_only"
  | "disconnected"
  | "stale_state"
  | "resting"
  | "in_call"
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
  inCall: boolean;
  /** 正在想上一輪。 */
  busy: boolean;
  /** 方案額度快用完或剛被拒絕：先讓給語音對話。 */
  quotaLow: boolean;
  /** 今天已經想過幾輪。 */
  roundsToday: number;
  /** 最近想過的每一輪：時間與觸發。 */
  recent: readonly { at: number; trigger: AutonomyTrigger }[];
  /** 一天最多幾輪；null 是不限（新版影子模式）。沒給就是 ROUNDS_PER_DAY。 */
  perDay?: number | null;
}

export type GateResult = { pass: true } | { pass: false; reason: GateBlock };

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
/**
 * 方案額度用到這個百分比，就先不想，把剩下的留給語音對話。primary 通常是 5 小時的窗、secondary 通常是一週的窗。
 * 一週的窗原本也是 50：實際開影子模式時它已經用了 64%，重置前每一輪都會停 3 小時，所以使用者 2026-12-25 改成 80。
 */
export const QUOTA_STOP_PCT = { primary: 50, secondary: 80 } as const;

/** 任一個窗到了自己的上限。讀不到的窗不算。 */
export function quotaIsLow(quota: { primary_pct: number | null; secondary_pct: number | null } | null | undefined): boolean {
  return (quota?.primary_pct ?? 0) >= QUOTA_STOP_PCT.primary || (quota?.secondary_pct ?? 0) >= QUOTA_STOP_PCT.secondary;
}
/** 看到額度偏低或被拒絕之後停多久再試一次（百分比只有呼叫時才讀得到）。暫定。 */
export const QUOTA_PAUSE_MS = 3 * 3_600_000;
/** 同一類事件的冷卻：充電開始與停止可能反覆。 */
export const COOLDOWN_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;

export const isAwake = (hour: number): boolean => hour >= AWAKE_FROM_H && hour < AWAKE_TO_H;

/** 冷卻用的分類。電量變低另外只在升級時觸發一次（triggers.ts），兩級各算各的。 */
const family = (t: AutonomyTrigger): string => (t.startsWith("charging_") ? "charging" : t);

/** 「現在」的條件：想之前擋一次；真的執行時，模型想完到送出之前再擋一次。 */
export function blockedNow(i: Pick<GateInput, "connected" | "stateAgeMs" | "hour" | "inCall">): "disconnected" | "stale_state" | "resting" | "in_call" | null {
  if (!i.connected) return "disconnected";
  if (i.stateAgeMs === null || i.stateAgeMs > STATE_STALE_MS) return "stale_state";
  if (!isAwake(i.hour)) return "resting";
  return i.inCall ? "in_call" : null;
}

/**
 * 能不能想這一輪。
 * 影子模式和真的執行只差一處：定時檢查只在影子模式有。
 * 不看 state.privacy_mode：使用者 2026-12-24 決定不做訪客模式（Open_Duck_Mini ADR-0036 §5）。
 */
export function gate(i: GateInput): GateResult {
  const no = (reason: GateBlock): GateResult => ({ pass: false, reason });
  if (i.trigger === "tick" && i.run !== "shadow") return no("tick_shadow_only");
  const blocked = blockedNow(i);
  if (blocked) return no(blocked);
  if (i.busy) return no("busy");
  if (i.quotaLow) return no("quota");
  if (i.perDay !== null && i.roundsToday >= (i.perDay ?? ROUNDS_PER_DAY)) return no("daily_limit");
  if (i.trigger !== "tick") {
    // 對話結束不套冷卻：兩次對話各是各的事，次數由每小時的上限管。
    if (i.trigger !== "talk_ended" && i.recent.some((r) => family(r.trigger) === family(i.trigger) && i.now - r.at < COOLDOWN_MS)) return no("cooldown");
    if (i.recent.filter((r) => r.trigger !== "tick" && i.now - r.at < HOUR_MS).length >= EVENTS_PER_HOUR) return no("hourly_limit");
  }
  return { pass: true };
}
