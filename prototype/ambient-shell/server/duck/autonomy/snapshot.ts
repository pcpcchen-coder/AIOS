import type { DuckMode, StateMessage } from "../../../shared/duck-link.ts";
import type { AutonomyTrigger } from "./gate.ts";

// 給模型看的狀態摘要。這就是會送到 OpenAI（ChatGPT 方案）的全部內容（加上固定的說明文字）：逐欄挑，不展開 state。
// 沒有：人名、地點與座標、任務 ID、記憶、對話內容、錯誤文字、設備 ID。要加欄位先改 SUMMARY_KEYS 與驗證紀錄。

/** 主動說話的固定句型代號；句子由程式組成。 */
export type SayCode = "battery_low" | "mission_done" | "mission_failed";

export interface AutonomySummary {
  trigger: AutonomyTrigger;
  /** 本機時間 HH:MM，沒有日期。 */
  local_time: string;
  mode: string;
  head: { yaw_deg: number | null; pitch_deg: number | null };
  battery: { alert_level: "ok" | "warn" | "critical" | null; voltage_v: number | null; reading_age_s: number | null; charging: boolean | null };
  mission: "go_to" | "find_person" | "return_home" | "follow_me" | "other" | null;
  /** 影子模式今天已經「想說」幾次。 */
  said_today: number;
  /** 現在有根據的句型代號。 */
  sayable: SayCode[];
  /** 鴨子身上的燈；沒有燈或沒有打開旗標時沒有這一欄。on 是 null＝不知道。 */
  light?: { on: boolean | null; mock: boolean };
}

/** 白名單（含巢狀）；tests/duck-autonomy.test.ts 固定送出的內容只有這些。 */
export const SUMMARY_KEYS = ["trigger", "local_time", "mode", "head", "head.yaw_deg", "head.pitch_deg", "battery", "battery.alert_level", "battery.voltage_v", "battery.reading_age_s", "battery.charging", "mission", "said_today", "sayable"] as const;

/** 有燈時才多出來的欄位（NOUS_DUCK_LIGHT）。 */
export const SUMMARY_LIGHT_KEYS = ["light", "light.on", "light.mock"] as const;

/** 電壓讀值超過這麼久就不主動說（ADR-0036 §3.2，暫定）。 */
export const VOLTAGE_FRESH_S = 30;

/** duck-link 的 DuckMode；不在這裡的值一律送 other，不把鴨子回報的字串原樣轉出去。 */
const MODES: ReadonlySet<string> = new Set<DuckMode>(["booting", "limp", "holding", "standing", "walking", "paused", "fallen", "estop", "docked", "waiting"]);
const KINDS = new Set(["go_to", "find_person", "return_home", "follow_me"]);
const deg = (rad: number | undefined): number | null => (typeof rad === "number" && Number.isFinite(rad) ? Math.round((rad * 180) / Math.PI) : null);
const num = (v: unknown, digits: number): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10 ** digits) / 10 ** digits : null);

export function voltageFresh(state: StateMessage | null): boolean {
  const age = state?.battery?.reading_age_s;
  return typeof age === "number" && age <= VOLTAGE_FRESH_S;
}

/** 現在有根據、能照實說的句型（ADR-0036 §3.3：句子由程式組成，模型只選代號）。沒有根據的不給模型選。 */
export function sayable(state: StateMessage, trigger: AutonomyTrigger): SayCode[] {
  const out: SayCode[] = [];
  const level = state.battery?.alert_level;
  if (voltageFresh(state) && (level === "warn" || level === "critical")) out.push("battery_low");
  if (trigger === "mission_done" || trigger === "mission_failed") out.push(trigger);
  return out;
}

export function summarize(state: StateMessage, trigger: AutonomyTrigger, clock: { hour: number; minute: number }, saidToday: number, light: AutonomySummary["light"] | null = null): AutonomySummary {
  const b = state.battery;
  const two = (n: number) => String(n).padStart(2, "0");
  return {
    trigger,
    local_time: `${two(clock.hour)}:${two(clock.minute)}`,
    mode: MODES.has(state.mode) ? state.mode : "other",
    head: { yaw_deg: deg(state.head?.head_yaw), pitch_deg: deg(state.head?.head_pitch) },
    battery: { alert_level: b?.alert_level ?? null, voltage_v: num(b?.voltage_v, 2), reading_age_s: num(b?.reading_age_s, 0), charging: b?.charging ?? null },
    mission: state.mission ? (KINDS.has(state.mission.kind ?? "") ? state.mission.kind! : "other") : null,
    said_today: saidToday,
    sayable: sayable(state, trigger),
    ...(light ? { light } : {}),
  };
}
