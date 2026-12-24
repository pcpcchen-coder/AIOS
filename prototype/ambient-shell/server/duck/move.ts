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

/** 使用者沒說數字時的量（B 線定的預設值，使用者沒有另外決定；未在實機校準）。 */
export const MOVE_DEFAULT_CM = 10;
export const MOVE_DEFAULT_TURN_DEG = 45;
/** 指令在鴨子開始處理前的有效時間；不是移動的長度（移動多久由鴨子決定）。 */
export const MOVE_TTL_MS = 5_000;
/** 等 walk_done：估計時間之外多等的時間，和總上限（工具逾時 30 s 以內）。 */
export const MOVE_MARGIN_MS = 5_000;
export const MOVE_DONE_MAX_MS = 25_000;
/** 估轉向時間用的保守角速度（協定沒有宣告轉速；只影響等多久，不影響鴨子怎麼轉）。 */
export const MOVE_TURN_ESTIMATE_DEG_S = 10;

export type MovePlan = { params: { distance_m: number } | { turn_deg: number } } | { refuse: string; data?: Record<string, unknown> };

const cm = (m: number) => Math.round(m * 1000) / 10;

/** 工具參數 → duck-link move 的 params。左右是鴨子自己的左右：左＝正（逆時針）。 */
export function planMove(args: Record<string, unknown>, limits: MoveLimits): MovePlan {
  const direction = args.direction as MoveDirection;
  const straight = direction === "forward" || direction === "backward";
  if (straight ? args.degrees !== undefined : args.distance_cm !== undefined) return { refuse: DUCK_TEXT.moveMixed };
  if (straight) {
    const want = typeof args.distance_cm === "number" ? args.distance_cm : MOVE_DEFAULT_CM;
    if (!(want > 0)) return { refuse: DUCK_TEXT.moveNotPositive };
    const max = cm(direction === "forward" ? limits.forward_m : limits.backward_m);
    if (want > max) return { refuse: DUCK_TEXT.moveTooFar, data: { requested_cm: want, limit_cm: max, direction } };
    return { params: { distance_m: (direction === "forward" ? 1 : -1) * Number((want / 100).toFixed(4)) } };
  }
  const want = typeof args.degrees === "number" ? args.degrees : MOVE_DEFAULT_TURN_DEG;
  if (!(want > 0)) return { refuse: DUCK_TEXT.moveNotPositive };
  if (want > limits.turn_deg) return { refuse: DUCK_TEXT.moveTurnTooFar, data: { requested_deg: want, limit_deg: limits.turn_deg, direction } };
  return { params: { turn_deg: direction === "turn_left" ? want : -want } };
}

/** walk_done 最多等多久。 */
export function moveWaitMs(params: { distance_m?: number; turn_deg?: number }, ack: AckMessage, limits: MoveLimits, marginMs = MOVE_MARGIN_MS): number {
  const speed = typeof ack.applied?.speed_mps === "number" && ack.applied.speed_mps > 0 ? ack.applied.speed_mps : limits.speed_mps;
  const seconds = params.distance_m !== undefined ? Math.abs(params.distance_m) / speed : Math.abs(params.turn_deg ?? 0) / MOVE_TURN_ESTIMATE_DEG_S;
  return Math.min(MOVE_DONE_MAX_MS, Math.round(seconds * 1000) + marginMs);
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
export function moveReadback(params: { distance_m?: number; turn_deg?: number }, limits: MoveLimits) {
  return async (ctx: ReadbackContext): Promise<ReadbackVerdict | "link_lost" | "aborted"> => {
    const requested = params.distance_m !== undefined ? { requested_cm: cm(params.distance_m) } : { requested_deg: params.turn_deg };
    const seen = await ctx.link.waitFor((o) => o.kind === "event" && o.event.event === "walk_done" && o.event.request_id === ctx.requestId, {
      sinceSeq: ctx.sentSeq,
      timeoutMs: moveWaitMs(params, ctx.ack, limits, ctx.timing.moveMarginMs),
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
