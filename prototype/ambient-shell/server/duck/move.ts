import type { AckMessage, EventMessage, MoveLimits, StateMessage } from "../../shared/duck-link.ts";
import type { ReadbackContext, ReadbackVerdict } from "./exec.ts";
import { DUCK_TEXT } from "./text.ts";

// ADR-0034（Open_Duck_Mini）批 5：用說的短距離移動（履帶）。
// - 只在鴨子終端開始的通話提供；真正的在場檢查在鴨子本機（not_present）。
// - 上限是鴨子在 hello.move_limits 宣告的值：超過就拒絕並說上限，不夾限（使用者 2026-12-24 定上限；不夾限是整合線的決定）。
// - 不複誦、直接動（使用者 2026-12-24）。
// - confirmed 只看 walk_done（kind: move、result: done）：做完才算，ack accepted 只是開始動。

export const MOVE_DIRECTIONS = ["forward", "backward", "turn_left", "turn_right"] as const;
export type MoveDirection = (typeof MOVE_DIRECTIONS)[number];

/** 使用者沒說數字時的量（使用者 2026-12-24 同意，整合線轉述；未在實機校準）。 */
export const MOVE_DEFAULT_CM = 10;
export const MOVE_DEFAULT_TURN_DEG = 45;
/** 指令在鴨子開始處理前的有效時間；不是移動的長度（移動多久由鴨子決定）。 */
export const MOVE_TTL_MS = 5_000;
/**
 * 等 ack：要比 ttl 長。duckd 要等停止句在聽、履帶開起來才回 accepted（約 1 s），取代舊的 move 時還要等舊的停穩；
 * 比 ttl 短的話會變成 Nous 已經說「結果不明」，鴨子才開始動（整合線 2026-12-24）。
 */
export const MOVE_ACK_TIMEOUT_MS = MOVE_TTL_MS + 2_000;
/** 等 walk_done：duckd 端最長是轉向 30 s 逾時加停穩 2 s（A 線 2026-12-24）。 */
export const MOVE_DONE_TIMEOUT_MS = 35_000;

/** Nous 自己擋下、沒有送給鴨子的原因代碼（只進 log）。 */
export type MoveBlock = "mixed" | "not_positive" | "cap_unknown" | "over_limit" | "not_supported";
export type MovePlan = { params: { distance_m: number } | { turn_deg: number } } | { refuse: string; why: MoveBlock; data?: Record<string, unknown> };

const cm = (m: number) => Math.round(m * 1000) / 10;

/** 協定的格式界限（不是鴨子的上限）：鴨子沒宣告上限時，超過這個連指令都送不出去。 */
const FORMAT_MAX = { m: 2, deg: 360 };

/**
 * limits 是 null＝鴨子認得 move、但現在沒宣告上限（開關關著或履帶沒開）：不查上限，由鴨子的 ack 說為什麼不能動。
 * 工具參數 → duck-link move 的 params。左右是鴨子自己的左右：左＝正（逆時針）。
 */
export function planMove(args: Record<string, unknown>, limits: MoveLimits | null): MovePlan {
  const direction = args.direction as MoveDirection;
  const straight = direction === "forward" || direction === "backward";
  if (straight ? args.degrees !== undefined : args.distance_cm !== undefined) return { refuse: DUCK_TEXT.moveMixed, why: "mixed" };
  if (straight) {
    const want = typeof args.distance_cm === "number" ? args.distance_cm : MOVE_DEFAULT_CM;
    if (!(want > 0)) return { refuse: DUCK_TEXT.moveNotPositive, why: "not_positive" };
    if (!limits && want > FORMAT_MAX.m * 100) return { refuse: DUCK_TEXT.moveFarUnknown, why: "cap_unknown" };
    const max = !limits ? Infinity : cm(direction === "forward" ? limits.forward_m : limits.backward_m);
    if (want > max) return { refuse: DUCK_TEXT.moveTooFar, why: "over_limit", data: { requested_cm: want, limit_cm: max, direction, limits: capsFor(limits!, true) } };
    return { params: { distance_m: (direction === "forward" ? 1 : -1) * Number((want / 100).toFixed(4)) } };
  }
  const want = typeof args.degrees === "number" ? args.degrees : MOVE_DEFAULT_TURN_DEG;
  if (!(want > 0)) return { refuse: DUCK_TEXT.moveNotPositive, why: "not_positive" };
  if (!limits && want > FORMAT_MAX.deg) return { refuse: DUCK_TEXT.moveFarUnknown, why: "cap_unknown" };
  if (limits && want > limits.turn_deg) return { refuse: DUCK_TEXT.moveTurnTooFar, why: "over_limit", data: { requested_deg: want, limit_deg: limits.turn_deg, direction } };
  return { params: { turn_deg: direction === "turn_left" ? want : -want } };
}

/** 給模型的上限：只帶和這次有關的（往前後給兩個方向的公分，轉身給度數），免得把往後的上限說成所有移動的上限。 */
export function capsFor(limits: MoveLimits, straight: boolean): Record<string, number> {
  return straight ? { forward_cm: cm(limits.forward_m), backward_cm: cm(limits.backward_m) } : { turn_deg: limits.turn_deg };
}

/** 被 Nous 自己擋下時的 log：代碼、方向和數值，沒有對話內容。 */
export function moveBlockedLine(why: MoveBlock, args: Record<string, unknown>, data: Record<string, unknown> = {}): string {
  const parts = [`direction=${(MOVE_DIRECTIONS as readonly unknown[]).includes(args.direction) ? String(args.direction) : "?"}`];
  for (const key of ["distance_cm", "degrees"]) if (typeof args[key] === "number") parts.push(`${key}=${args[key]}`);
  for (const key of ["limit_cm", "limit_deg"]) if (typeof data[key] === "number") parts.push(`${key}=${data[key]}`);
  return `move 沒有送出 why=${why} ${parts.join(" ")}`;
}

type Say = { zh: string; en: string };
/** state.move.reason → 現在為什麼不能移動。不是列舉：不認得的用 READY_UNKNOWN，不猜。 */
const READY_SAY: Readonly<Record<string, Say>> = {
  move_not_available: { zh: "履帶或停止口令的服務沒有開", en: "the tracks, or the service that hears the stop phrase, are not running" },
  move_disabled: { zh: "鴨子設定頁的移動開關關著", en: "the movement switch in the duck's settings page is off" },
  estop_latched: { zh: "鴨子在緊急停止狀態，要有人在旁邊解除", en: "the duck is in emergency stop and someone has to clear it at the duck" },
  fallen: { zh: "鴨子回報跌倒了", en: "the duck reports that it has fallen" },
  low_battery: { zh: "電量太低", en: "the battery is too low" },
  overheat: { zh: "鴨子過熱", en: "the duck is overheated" },
  hardware_fault: { zh: "鴨子回報硬體有問題", en: "the duck reports a hardware problem" },
  head_not_engaged: { zh: "頭沒有出力或正在放下", en: "the head is not held up or is being put down" },
  voltage_unknown: { zh: "讀不到電壓", en: "the voltage cannot be read" },
  low_voltage: { zh: "電壓太低", en: "the voltage is too low" },
  throttled: { zh: "鴨子的電腦供電不穩，或讀不到供電狀態", en: "the power to the duck's computer is unstable or cannot be read" },
  tilt: { zh: "車身傾斜，或上次因為傾斜停車還沒解除", en: "the body is tilted, or an earlier stop because of tilt has not cleared" },
  tilt_unknown: { zh: "方向感測器暫時沒讀到，不知道車身有沒有傾斜", en: "the heading sensor is not giving a reading, so it is unknown whether the body is tilted" },
  imu_unavailable: { zh: "方向感測器讀不到方向", en: "the heading sensor is not giving a direction" },
  imu_bias_not_ready: { zh: "方向感測器的零點還沒估好，要鴨子靜止不動才估得出來", en: "the heading sensor's zero point is not estimated yet, which needs the duck to be still" },
  imu_calibration_invalid: { zh: "方向感測器的校正檔有問題", en: "the heading sensor's calibration file has a problem" },
};

/**
 * 鴨子回報的「現在能不能移動」（state.move），只用在回答鴨子的狀態。**不拿來擋指令**：使用者要求移動時照樣送，以 ack 為準。
 * null＝不知道（舊的鴨子沒帶，或 state 太舊）。
 */
export function moveReadyView(move: StateMessage["move"], stale: boolean): { ready: true } | { ready: false; reason: string | null; say: Say } | null {
  if (!move || stale) return null;
  if (move.ready) return { ready: true };
  const why = move.reason !== undefined && Object.hasOwn(READY_SAY, move.reason) ? READY_SAY[move.reason]! : null;
  return { ready: false, reason: move.reason ?? null, say: why ? { zh: `現在不能移動：${why.zh}。`, en: `It cannot move right now: ${why.en}.` } : { zh: "現在暫時不能移動。", en: "It cannot move for the moment." } };
}

/** cause 是 not_started 時，duckd 把方向感測器的精確代碼放在 detail（Open_Duck_Mini PR 559 的協定說明）。 */
const NOT_STARTED_TEXT: Readonly<Record<string, string>> = {
  imu_unavailable: DUCK_TEXT.moveImuUnavailable,
  imu_bias_not_ready: DUCK_TEXT.moveImuBias,
  imu_calibration_invalid: DUCK_TEXT.moveImuCalibration,
};
const notStartedCode = (ack: AckMessage): string | null => (ack.cause === "not_started" && ack.detail !== undefined && Object.hasOwn(NOT_STARTED_TEXT, ack.detail) ? ack.detail : null);

/** 被鴨子拒絕時的 log：只有代碼。detail 是自由文字，只記上面認得的三個代碼。 */
export function moveRejectedLine(ack: AckMessage): string {
  return `move 被拒 duck_reason=${ack.reason ?? "internal"} cause=${ack.cause ?? "-"}${notStartedCode(ack) ? ` detail=${notStartedCode(ack)}` : ""}`;
}

const STOPPED_TEXT: Readonly<Record<string, string>> = {
  local_voice: DUCK_TEXT.moveStoppedByUser,
  stop: DUCK_TEXT.moveStoppedByUser,
  operator: DUCK_TEXT.moveStoppedByConsole,
  superseded: DUCK_TEXT.moveSuperseded,
  voice_not_listening: DUCK_TEXT.moveStoppedNotListening,
};
const FAILED_TEXT: Readonly<Record<string, string>> = {
  low_voltage: DUCK_TEXT.moveFailedVoltage,
  imu_lost: DUCK_TEXT.moveFailedImu,
  timeout: DUCK_TEXT.moveFailedTimeout,
  estop: DUCK_TEXT.moveFailedEstop,
  fell: DUCK_TEXT.moveFailedFell,
  hardware_fault: DUCK_TEXT.moveFailedHardware,
  not_started: DUCK_TEXT.moveNotStarted,
  tilt: DUCK_TEXT.moveFailedTilt,
  tilt_unknown: DUCK_TEXT.moveFailedTiltUnknown,
};

/**
 * 開始前被拒絕時說什麼：先看 ack.cause（duckd 沒通過的檢查），再看 reason；回 null 就用一般的拒絕說法。
 * unsupported 一定要在這裡說清楚：一般的說法是「沒有這項能力」，會讓人以為鴨子不會動。
 */
export function moveRejectText(ack: AckMessage): string | null {
  const byCause: Readonly<Record<string, string>> = {
    move_disabled: DUCK_TEXT.moveDisabled,
    move_not_available: DUCK_TEXT.moveNotAvailable,
    busy: DUCK_TEXT.moveBusy,
    operator_driving: DUCK_TEXT.moveOperatorDriving,
    not_present: DUCK_TEXT.moveNotPresent,
    voice_not_listening: DUCK_TEXT.moveNotListening,
    low_voltage: DUCK_TEXT.moveLowVoltage,
    voltage_unknown: DUCK_TEXT.moveVoltageUnknown,
    throttled: DUCK_TEXT.moveThrottled,
    head_not_engaged: DUCK_TEXT.moveHeadDown,
    not_started: DUCK_TEXT.moveNotStarted,
    tilt: DUCK_TEXT.moveTilted,
    tilt_unknown: DUCK_TEXT.moveTiltUnknown,
    estop: DUCK_TEXT.moveEstop,
    expired: DUCK_TEXT.moveExpired,
    cancelled: DUCK_TEXT.moveCancelled,
  };
  const imu = notStartedCode(ack);
  if (imu) return NOT_STARTED_TEXT[imu]!;
  if (ack.cause !== undefined && Object.hasOwn(byCause, ack.cause)) return byCause[ack.cause]!;
  if (ack.reason === "busy_mission") return DUCK_TEXT.moveBusy;
  if (ack.reason === "not_present") return DUCK_TEXT.moveNotPresent;
  if (ack.reason === "voice_not_listening") return DUCK_TEXT.moveNotListening;
  if (ack.reason === "out_of_range") return DUCK_TEXT.moveOutOfRange;
  if (ack.reason === "unsupported") return DUCK_TEXT.moveNotSupported;
  if (ack.reason === "estop_latched") return DUCK_TEXT.moveEstop;
  if (ack.reason === "expired") return DUCK_TEXT.moveExpired;
  if (ack.reason === "cancelled") return DUCK_TEXT.moveCancelled;
  return null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 鴨子回報的實際量（公分、度）；沒有就不帶。距離是履帶里程，打滑量不到。 */
function actualOf(event: EventMessage): { actual_cm?: number; actual_deg?: number } {
  const actual = (event.data?.actual ?? {}) as Record<string, unknown>;
  const d = num(actual.distance_m);
  const t = num(actual.turn_deg);
  return { ...(d !== null ? { actual_cm: cm(d) } : {}), ...(t !== null ? { actual_deg: Math.round(t * 10) / 10 } : {}) };
}

/** 做完了，但實際量和要求差太多（超過 20 %，而且超過 2 公分或 5 度）。沒有實際量時回 null。 */
function offTarget(params: { distance_m?: number; turn_deg?: number }, actual: ReturnType<typeof actualOf>): boolean | null {
  const [want, got, floor] = params.distance_m !== undefined ? [params.distance_m * 100, actual.actual_cm, 2] : [params.turn_deg ?? 0, actual.actual_deg, 5];
  if (got === undefined) return null;
  return Math.abs(got - want) > Math.max(floor, Math.abs(want) * 0.2);
}

/** move 的回讀：只認同一個 request_id 的 walk_done。 */
export function moveReadback(params: { distance_m?: number; turn_deg?: number }) {
  return async (ctx: ReadbackContext): Promise<ReadbackVerdict | "link_lost" | "aborted"> => {
    const requested = params.distance_m !== undefined ? { requested_cm: cm(params.distance_m) } : { requested_deg: params.turn_deg };
    const seen = await ctx.link.waitFor((o) => o.kind === "event" && o.event.event === "walk_done" && o.event.request_id === ctx.requestId, {
      sinceSeq: ctx.sentSeq,
      timeoutMs: ctx.timing.moveDoneMs ?? MOVE_DONE_TIMEOUT_MS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    if (seen === "link_lost") return { status: "unknown", message: DUCK_TEXT.moveLinkLost, data: requested };
    if (seen === "aborted") return seen;
    if (seen === "timeout" || seen.kind !== "event") return { status: "unconfirmed", message: DUCK_TEXT.moveUnconfirmed, data: requested };
    const result = seen.event.data?.kind === "move" ? seen.event.data.result : undefined;
    const reason = seen.event.reason;
    const actual = actualOf(seen.event);
    const data = { ...requested, ...actual, ...(typeof result === "string" ? { result } : {}), ...(reason ? { move_reason: reason } : {}) };
    if (result === "done") {
      const off = offTarget(params, actual);
      return off === null ? { status: "unconfirmed", message: DUCK_TEXT.moveDoneNoActual, data } : { status: "confirmed", message: off ? DUCK_TEXT.moveDoneOff : DUCK_TEXT.moveDone, data };
    }
    if (result === "stopped") return { status: "failed", reason: "aborted", message: STOPPED_TEXT[reason ?? ""] ?? DUCK_TEXT.moveStoppedOther, data };
    if (result === "failed") return { status: "failed", message: FAILED_TEXT[reason ?? ""] ?? DUCK_TEXT.moveFailedOther, data };
    // 不是這一版的格式：不能當成做完。
    return { status: "unconfirmed", message: DUCK_TEXT.moveUnconfirmed, data };
  };
}
