import type { AckMessage, EventMessage, MoveLimits } from "../../shared/duck-link.ts";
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

export type MovePlan = { params: { distance_m: number } | { turn_deg: number } } | { refuse: string; data?: Record<string, unknown> };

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
  if (straight ? args.degrees !== undefined : args.distance_cm !== undefined) return { refuse: DUCK_TEXT.moveMixed };
  if (straight) {
    const want = typeof args.distance_cm === "number" ? args.distance_cm : MOVE_DEFAULT_CM;
    if (!(want > 0)) return { refuse: DUCK_TEXT.moveNotPositive };
    if (!limits && want > FORMAT_MAX.m * 100) return { refuse: DUCK_TEXT.moveFarUnknown };
    const max = !limits ? Infinity : cm(direction === "forward" ? limits.forward_m : limits.backward_m);
    if (want > max) return { refuse: DUCK_TEXT.moveTooFar, data: { requested_cm: want, limit_cm: max, direction } };
    return { params: { distance_m: (direction === "forward" ? 1 : -1) * Number((want / 100).toFixed(4)) } };
  }
  const want = typeof args.degrees === "number" ? args.degrees : MOVE_DEFAULT_TURN_DEG;
  if (!(want > 0)) return { refuse: DUCK_TEXT.moveNotPositive };
  if (!limits && want > FORMAT_MAX.deg) return { refuse: DUCK_TEXT.moveFarUnknown };
  if (limits && want > limits.turn_deg) return { refuse: DUCK_TEXT.moveTurnTooFar, data: { requested_deg: want, limit_deg: limits.turn_deg, direction } };
  return { params: { turn_deg: direction === "turn_left" ? want : -want } };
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
  };
  if (ack.cause !== undefined && Object.hasOwn(byCause, ack.cause)) return byCause[ack.cause]!;
  if (ack.reason === "busy_mission") return DUCK_TEXT.moveBusy;
  if (ack.reason === "not_present") return DUCK_TEXT.moveNotPresent;
  if (ack.reason === "voice_not_listening") return DUCK_TEXT.moveNotListening;
  if (ack.reason === "out_of_range") return DUCK_TEXT.moveOutOfRange;
  if (ack.reason === "unsupported") return DUCK_TEXT.moveNotSupported;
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
