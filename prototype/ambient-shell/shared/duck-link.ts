// duck-link v0 的訊息型別（TypeScript 端的對照）。
// DUCK-1：唯一的契約是 shared/duck-link.v0.schema.json（正本在 Nous Duck repo（pcpcchen-coder/Open_Duck_Mini） 的 nous_duck/protocol/schemas/）；這裡的型別只是方便寫程式，
// 收到與送出的訊息一律先過 schema 驗證（shared/validator.ts），不靠這些型別保證格式。

export const PROTOCOL_VERSION = "0.1";

export const DUCK_ACTIONS = [
  "status", "stop", "resume",
  "walk", "look", "track", "gesture",
  "express", "antennas", "sound", "presence",
  "where", "places", "mission_status",
  "settings_get", "settings_change",
  "go_to", "find_person", "return_home", "follow_me", "wait_here", "cancel_mission",
  // ADR-0033（2026-12-24，只新增、不升版號；protocol README「充電座插座與電量回報」）
  "dock_power",
  // ADR-0034（2026-12-24）：短距離移動。
  "move",
  // ADR-0035（2026-12-24）：叫人起床的委託單。沒有「執行」，也沒有打開總開關的指令。
  "errand_list", "errand_create", "errand_cancel", "errand_notice", "errand_unattended_off",
  // Open_Duck_Mini ADR-0039（2026-12-26）：對話裡拍一張。
  "photo",
  // 鴨子燈（2026-12-27）：只有開和關。
  "light",
  // Open_Duck_Mini ADR-0040（2026-12-30）：把畫面投影在地面上。
  "show", "show_off",
] as const;
export type DuckAction = (typeof DUCK_ACTIONS)[number];

export const PRESENCE_STATES = ["idle", "wake", "listening", "thinking", "speaking", "working", "error", "sleeping"] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

export const ACK_REASONS = [
  "unsupported", "invalid", "expired", "out_of_range",
  "estop_latched", "fallen", "not_standing", "paused",
  "controller_active", "link_degraded", "busy_mission", "no_mission",
  "unknown_name", "privacy", "hardware_fault", "low_battery", "overheat", "not_localized", "internal", "not_allowed",
  // ADR-0032（2026-12-21，只新增、不升版號；protocol README「ack 原因」）
  "not_present", "voice_not_listening", "no_path", "forbidden", "too_far_distance", "too_far_uncertain",
  "dock_not_installed", "no_dock", "already_there", "cancelled",
] as const;
export type AckReason = (typeof ACK_REASONS)[number];

export const CAPABILITY_NAMES = ["walk", "head", "antennas", "eyes", "speaker", "microphone", "camera", "tracking_face", "tracking_sound", "navigation", "dock", "imu", "feet", "battery"] as const;
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];
export type CapabilityStatus = "available" | "degraded" | "unsupported" | "mock";
export type Capabilities = Partial<Record<CapabilityName, { status: CapabilityStatus; reason?: string }>>;

interface Base {
  protocol_version: typeof PROTOCOL_VERSION;
  sent_at_ms: number;
}

export interface DuckMove {
  name: string;
  label: string;
  phrases: string[];
}

/** DUCK-6（Nous Duck ADR-0021）：用說的改設定。方向：數字 down／up、開關 off／on。 */
export const VOICE_DIRECTIONS = ["down", "up", "off", "on"] as const;
export type VoiceDirection = (typeof VOICE_DIRECTIONS)[number];

/** hello.voice_settings 的一項：能用語音改的設定、允許的方向與使用者設定的說法。不帶目前的值（要值用 settings_get）。 */
export interface VoiceSetting {
  key: string;
  label: string;
  type: "bool" | "number";
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  directions: { direction: VoiceDirection; phrases: string[] }[];
}

/** hello.voice_expressions 的一項：有說法、而且鴨子現在叫得出來的表情（用 express 叫，建議 duration_s 5）。 */
export interface VoiceExpression {
  name: string;
  label: string;
  phrases: string[];
}

/** ADR-0034：hello.move_limits，鴨子收 move 而且一次最多能動多少（鴨子不夾限，超過就 out_of_range）。 */
export interface MoveLimits {
  forward_m: number;
  backward_m: number;
  turn_deg: number;
  speed_mps: number;
}

export interface HelloMessage extends Base {
  type: "hello";
  role: "duck" | "nous";
  software: string;
  duck_id?: string;
  mock?: boolean;
  capabilities?: Capabilities;
  gestures?: string[];
  /** DUCK-4：鴨子設定頁的具名動作（名稱與使用者會說的話；角度與時間留在鴨子）。也列在 gestures，用 gesture 執行。 */
  moves?: DuckMove[];
  expressions?: string[];
  sounds?: string[];
  /** DUCK-6：能用語音改的設定（ADR-0021）。說法表改了鴨子會重送 hello。 */
  voice_settings?: VoiceSetting[];
  /** DUCK-6：表情的說法（例如 眼睛給我愛心 → love）。 */
  voice_expressions?: VoiceExpression[];
  /** DUCK-7：說話時可以依那句話的情緒換的表情（express 帶 until: speech_end）。沒有這個欄位的鴨子不收 until。 */
  speech_emotions?: string[];
  /**
   * 鴨子設定頁的「喚醒後等你開口」（秒，10～60 的整數；2026-12-04 加，選填）。核心以它為準（優先於 NOUS_DUCK_WAKE_SILENCE_S），
   * 放進鴨子終端頁面的 settings.duck.wake_silence_s；改了鴨子重送 hello，下一通喚醒就用新值。不合法時不用、記一行。
   */
  wake_silence_s?: number;
  /** ADR-0033：鴨子收 dock_power（充電座插座的讀值）。沒有這個欄位的鴨子不送（舊的 duckd 會回 rejected invalid）。 */
  dock_power?: boolean;
  /** ADR-0034：沒有這個欄位的鴨子不收 move。 */
  move_limits?: MoveLimits;
  /** ADR-0034：沒有這個欄位的鴨子不收 look.relative。 */
  look_relative?: true;
  /** ADR-0035：鴨子帶了＝收得下委託單的指令（max：還沒結束的最多幾張）；Nous 帶 {}＝看得懂委託單的事件。 */
  errands?: { max?: number };
  /** ADR-0039：鴨子收 photo 指令，而且開關開著。沒有這個欄位的鴨子不送。 */
  photo?: boolean;
  /** 鴨子身上有燈，而且功能開著。沒有這個欄位的鴨子不收 light。開放物件，之後可能多欄位。 */
  light?: { status: "available" | "degraded" | "unsupported" | "mock"; reason?: string };
  /** ADR-0040：鴨子認得 show、show_off，而且投影功能開著。沒有這個欄位的鴨子不送。字數是 Unicode code point。 */
  projector?: { status: CapabilityStatus; reason?: string; kinds: string[]; icons: string[]; card: { title_chars: number; lines: number; line_chars: number } };
}

/** ADR-0035：一張委託單（$defs/errand）。kind、state、source、reason 是開放的名稱，不認得的 state 要當成「不知道」。 */
export interface DuckErrand {
  errand_id: string;
  kind: string;
  place: string;
  due_at_ms: number;
  state: string;
  source: string;
  notice_accepted?: boolean;
  reason?: string;
}

/** ADR-0035：「沒人在場也能出發」的總開關（$defs/errand_unattended）。reason 只在事件裡有。 */
export interface DuckErrandUnattended {
  enabled: boolean;
  changed_at_ms: number;
  reason?: string;
}

export interface DuckErrandListData {
  errands: DuckErrand[];
  unattended: DuckErrandUnattended;
}

export interface HeartbeatMessage extends Base {
  type: "heartbeat";
  seq: number;
  echo_of?: number;
}

export interface CommandMessage extends Base {
  type: "command";
  request_id: string;
  action: DuckAction;
  ttl_ms: number;
  params?: Record<string, unknown>;
}

export interface AckMessage extends Base {
  type: "ack";
  request_id: string;
  status: "accepted" | "rejected";
  reason?: AckReason;
  /** ADR-0034：比 reason 細的原因（name 格式，只在 rejected）；不認得的值當成沒有。 */
  cause?: string;
  detail?: string;
  applied?: Record<string, unknown>;
  clamped?: boolean;
  mission_id?: string;
  data?: Record<string, unknown>;
}

export type DuckMode = "booting" | "limp" | "holding" | "standing" | "walking" | "paused" | "fallen" | "estop" | "docked" | "waiting";
export type HeadJoint = "neck_pitch" | "head_pitch" | "head_yaw" | "head_roll";
export const HEAD_JOINTS: readonly HeadJoint[] = ["neck_pitch", "head_pitch", "head_yaw", "head_roll"];

// ADR-0033（2026-12-24）：充電座插座與電量回報。門檻暫定、未量測；schema 是唯一契約。
export const DOCK_POWER_STATES = ["drawing", "idle", "plug_off", "foreign_load", "unknown"] as const;
export type DockPowerState = (typeof DOCK_POWER_STATES)[number];
export const DOCK_POWER_WHY = ["not_configured", "hub_unreachable", "hub_error", "plug_offline", "stale", "no_metering", "no_reading", "between_thresholds"] as const;
export type DockPowerWhy = (typeof DOCK_POWER_WHY)[number];
export type DockPath = "lan" | "cloud";

/** command dock_power 的 params。不是動作指令：鴨子任何模式都收、不算控制權。 */
export interface DockPowerParams {
  state: DockPowerState;
  watts?: number | null;
  plug_on?: boolean | null;
  /** 中控時鐘上「中控收到讀值」到「Nous 送出」的秒數；有分類時必帶數字。 */
  reading_age_s?: number | null;
  source?: DockPath | null;
  /** 讀值從中控收到起算，幾秒內還算「現在」（10～900）；有分類時必帶。 */
  valid_s?: number;
  /** 這次分類所依據的讀值裡最舊一筆的年齡（≥ reading_age_s）；unknown 不能帶。回充只認停下之後的讀值（ADR-0033 §6.3）。 */
  evidence_age_s?: number;
  /** state 是 unknown 時必帶。 */
  why?: DockPowerWhy;
}

export interface BatteryState {
  voltage_v?: number;
  source?: "servo_bus" | "sensor" | "none";
  charging?: boolean | null;
  reading_age_s?: number | null;
  alert_level?: "ok" | "warn" | "critical" | null;
  warn_v?: number | null;
  refuse_v?: number | null;
  charging_source?: "dock_plug" | "contacts" | null;
  charging_age_s?: number | null;
  /**
   * charging 是 null 的原因。schema 是開放字串，不是列舉；已知值：not_supported、no_report、expired、plug_unknown、
   * foreign_load、away_from_dock、in_mission、await_reading。不認得的值當成原因不明。
   */
  charging_why?: string | null;
  dock_power?: (Omit<DockPowerParams, "reading_age_s"> & { received_age_s?: number | null }) | null;
}

export interface PiPower {
  undervoltage_now?: boolean | null;
  undervoltage_since_boot?: boolean | null;
  throttled_now?: boolean | null;
  throttled_since_boot?: boolean | null;
  raw?: string | null;
  source?: "sysfs" | "vcgencmd" | "hwmon" | "none";
  age_s?: number | null;
  supply?: "shared_servo_battery" | "separate_unmetered" | "unknown";
}

export interface StateMessage extends Base {
  type: "state";
  mock?: boolean;
  mode: DuckMode;
  control_source: "none" | "duck_link" | "controller" | "console" | "mission" | "local";
  capabilities: Capabilities;
  faults: string[];
  presence?: PresenceState;
  expression?: string;
  tracking?: "none" | "face" | "sound";
  head?: Partial<Record<HeadJoint, number>> & { age_ms?: number };
  velocity_cmd?: { vx?: number; vy?: number; yaw_rate?: number; remaining_s?: number };
  battery?: BatteryState;
  /** ADR-0033：Pi 的供電旗標。刻意沒有電壓欄位（Pi 4 量不到 5 V 輸入）。 */
  pi_power?: PiPower;
  /** 鴨子燈的 GPIO 輸出（null＝讀不到）；不代表燈真的亮了。 */
  light?: { on: boolean | null; mock: boolean };
  /** ADR-0040：投影。kind、request_id 是正在顯示的那一個；ready 只供說明，能不能投以 ack 為準。 */
  projector?: { ready: boolean; reason?: string; on: boolean; kind: string | null; request_id: string | null; hdmi: "connected" | "disconnected" | "unknown"; power: "on" | "off" | "unknown"; power_off_failed?: boolean; mock: boolean };
  temperature_c?: { servo_max?: number; cpu?: number };
  tilt_deg?: number | null;
  mission?: { mission_id?: string; kind?: "go_to" | "find_person" | "return_home" | "follow_me"; phase?: string; progress?: number } | null;
  location?: { place?: string | null; localized?: boolean; uncertainty_m?: number | null; on_dock?: boolean | null } | null;
  link?: { lease_ok?: boolean; rtt_ms?: number | null };
  loop?: { hz?: number; overruns?: number };
}

export const DUCK_EVENTS = [
  "fell", "picked_up", "estop", "estop_cleared", "battery_low", "overheat", "motor_error",
  "link_lost", "link_restored", "controller_takeover",
  "gesture_done", "walk_done", "tracking_lost", "tracking_acquired",
  "mission_progress", "mission_done", "mission_failed",
  "wake_word", "docked", "undocked", "charging_started", "charging_stopped",
  "privacy_switch", "capability_changed",
  "errand_changed", "errand_unattended_changed",
  "show_result", "show_ended",
] as const;
export type DuckEventName = (typeof DUCK_EVENTS)[number];

export interface EventMessage extends Base {
  type: "event";
  event: DuckEventName;
  event_id: string;
  request_id?: string;
  mission_id?: string;
  reason?: string;
  data?: Record<string, unknown>;
}

/** ADR-0039：command photo 的 params.want。close 只有 ack，沒有 photo 訊息。 */
export type PhotoWant = "open" | "photo" | "close";

/** ADR-0039：鴨子對一個 open／photo 的結果，最多一則。jpeg_b64 就是照片：不寫檔、不進 log 與 trace，用完就丟。 */
export interface PhotoMessage extends Base {
  type: "photo";
  request_id: string;
  want: "open" | "photo";
  ok: boolean;
  mock: boolean;
  /** 開放的字串；不認得的值當成原因不明。 */
  reason?: string;
  jpeg_b64?: string;
  width?: number;
  height?: number;
  age_s?: number;
  luma?: number;
  chroma?: number;
}

export type DuckLinkMessage = HelloMessage | HeartbeatMessage | CommandMessage | AckMessage | StateMessage | EventMessage | PhotoMessage;
