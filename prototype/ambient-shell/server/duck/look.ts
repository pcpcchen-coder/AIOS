import type { DuckLink, LinkSnapshot } from "./link.ts";
import { HEAD_JOINTS, type AckMessage, type Capabilities } from "../../shared/duck-link.ts";
import type { ReadbackContext, ReadbackVerdict } from "./exec.ts";
import { HEAD_TOLERANCE_RAD, headDistance, lookReadback } from "./exec.ts";
import { DUCK_TEXT } from "./text.ts";

// ADR-0034（Open_Duck_Mini）：用說的轉頭。
// 1. 方向＋幅度換成絕對弧度（換算在 Nous adapter，鴨子協定不變）。左右一律是「鴨子自己的」左右（使用者 2026-12-24：
//    「鴨子自己的右邊」）：右＝負的 head_yaw，照 duckd 的慣例（2026-11-26 實機確認 head_yaw 正＝往鴨子的左、head_pitch 正＝抬頭）。
// 2. 頭停放中或沒出力（duckd 把 capability head 報成 unsupported）時，說出真正的原因，不說成「沒有這項能力」；
//    頭正在自己接手時，等一下再送一次。
// 3. 沒到位不算好了；被夾限時照實說只轉到哪裡。

export const LOOK_DIRECTIONS = ["left", "right", "up", "down", "center"] as const;
export type LookDirection = (typeof LOOK_DIRECTIONS)[number];
export const LOOK_AMOUNTS = ["a_little", "normal", "max"] as const;
export type LookAmount = (typeof LOOK_AMOUNTS)[number];

/** 左右的幅度（度）。使用者 2026-12-24 決定（「都照建議」，ADR-0034 §6.2）；未在實機校準。改這裡就好。 */
export const LOOK_AMOUNT_DEG: Readonly<Record<LookAmount, number>> = { a_little: 15, normal: 30, max: 45 };
/** 上下的幅度（度）。B 線定的預設值，使用者沒有另外決定。頭往上的上限由使用者在鴨子設定頁決定（2026-12-24 實機是 +30°，對話姿勢 +20°），不要在這裡寫死；一般值照 duckd 內建動作 look_up 的 15°。未校準。 */
export const LOOK_PITCH_DEG: Readonly<Record<LookAmount, number>> = { a_little: 8, normal: 15, max: 20 };
/** 鴨子說頭還沒出力時，最多等這麼久再送一次。 */
export const HEAD_ENGAGE_WAIT_MS = 3_000;
/** duckd 頭部限速的預設值（30°/s，`head.speed_deg_s`）：用來估轉到位要多久、ttl 要給多長。 */
export const DUCKD_HEAD_SPEED_RAD_S = (30 * Math.PI) / 180;
/** duckd 現在的 LOOK_HOLD_S（到位後再停 3 s 才交還）。鴨子在 ack.applied 帶 hold_s 時以它為準（#330）。 */
export const DUCKD_LOOK_HOLD_S = 3;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => Math.round((r * 180) / Math.PI);
const JOINT_KEYS = ["neck_pitch", "head_pitch", "head_yaw", "head_roll"] as const;

/** relative：params 的角度是相對鴨子目前頭部目標的位移（弧度），不是絕對角度。 */
export type LookPlan = { params: Record<string, number>; relative?: true } | { refuse: string };

/**
 * 工具參數 → duck-link look 的 params。一般是絕對弧度；more（「再往右一點」）和「抬頭」是相對位移：
 * 鴨子宣告 hello.look_relative 就送 relative，舊的鴨子用目前讀到的角度換算成絕對弧度（讀不到就不送）。
 * 「抬頭」：對話中頭本來就抬著（duckd 的 talk_pitch，實機設 +20°），送絕對 +15° 反而會低下去，所以從現在的位置往上；
 * 舊的鴨子又讀不到角度時退回絕對角度。到頂時鴨子會夾限，由 lookResultReadback 照 applied 說只到哪裡，或已經在最遠處。
 * 「看前面」：只把左右與側傾轉回 0。頭抬著時不送俯仰（送 0 會把對話姿勢的 +20° 壓低）；頭低著（讀得到而且 < 0）才抬回水平。
 */
export function planLook(args: Record<string, unknown>, snapshot?: LinkSnapshot): LookPlan {
  if (args.more !== true) {
    const plan = planAbsolute(args);
    if (args.direction === "center" && !("refuse" in plan)) {
      const head = snapshot?.state?.head;
      const lowered = typeof head?.head_pitch === "number" && (head.age_ms ?? 0) <= 1_000 && head.head_pitch < 0;
      return lowered ? { params: { ...plan.params, head_pitch: 0 } } : plan;
    }
    if (args.direction !== "up" || "refuse" in plan) return plan;
    if (snapshot?.hello?.look_relative === true) return { ...plan, relative: true };
    const now = snapshot?.state?.head;
    if (typeof now?.head_pitch !== "number" || (now.age_ms ?? 0) > 1_000) return plan;
    return { params: { ...plan.params, head_pitch: now.head_pitch + plan.params.head_pitch! } };
  }
  const direction = args.direction as LookDirection | undefined;
  if (direction === undefined || direction === "center") return { refuse: DUCK_TEXT.lookMoreNeedsDirection };
  // 「再往右」沒說多少時當成一點（左右 15 度：使用者 2026-12-24 同意，整合線轉述）。
  const plan = planAbsolute({ ...args, amount: args.amount ?? "a_little" });
  if ("refuse" in plan) return plan;
  if (snapshot?.hello?.look_relative === true) return { ...plan, relative: true };
  const head = snapshot?.state?.head;
  const params: Record<string, number> = { ...plan.params };
  for (const k of JOINT_KEYS) {
    if (params[k] === undefined) continue;
    const now = head?.[k];
    if (typeof now !== "number" || (head?.age_ms ?? 0) > 1_000) return { refuse: DUCK_TEXT.lookMoreNoPose };
    params[k] = now + params[k];
  }
  return { params };
}

function planAbsolute(args: Record<string, unknown>): LookPlan {
  const joints: Record<string, number> = {};
  for (const k of JOINT_KEYS) if (typeof args[k] === "number") joints[k] = args[k] as number;
  const duration: Record<string, number> = typeof args.duration_s === "number" ? { duration_s: args.duration_s } : {};
  const direction = args.direction as LookDirection | undefined;
  if (direction === undefined) {
    if (args.amount !== undefined || args.degrees !== undefined) return { refuse: DUCK_TEXT.lookNeedsDirection };
    if (!Object.keys(joints).length) return { refuse: DUCK_TEXT.lookNeedsJoint };
    return { params: { ...joints, ...duration } };
  }
  if (Object.keys(joints).length) return { refuse: DUCK_TEXT.lookMixed };
  if (direction === "center") return { params: { head_yaw: 0, head_roll: 0, ...duration } };
  const table = direction === "up" || direction === "down" ? LOOK_PITCH_DEG : LOOK_AMOUNT_DEG;
  const amountDeg = typeof args.degrees === "number" ? args.degrees : table[(args.amount as LookAmount | undefined) ?? "normal"];
  const value = rad(amountDeg);
  const params: Record<string, number> =
    direction === "left" ? { head_yaw: value } : direction === "right" ? { head_yaw: -value } : direction === "up" ? { head_pitch: value } : { head_pitch: -value };
  return { params: { ...params, ...duration } };
}

/** 依目前頭的角度估轉到位要多久（秒）；讀不到目前角度時當成要轉 90°。 */
export function estimateLookSeconds(snapshot: LinkSnapshot, params: Record<string, number>, relative = false): number {
  const head = snapshot.state?.head;
  let worst = 0;
  for (const k of JOINT_KEYS) {
    const target = params[k];
    if (typeof target !== "number") continue;
    if (relative) {
      worst = Math.max(worst, Math.abs(target));
      continue;
    }
    const now = head?.[k];
    worst = Math.max(worst, typeof now === "number" ? Math.abs(target - now) : Math.PI / 2);
  }
  return worst / DUCKD_HEAD_SPEED_RAD_S;
}

/** ttl：要蓋住轉到位的時間（duckd 在 ttl 到時把頭停在當下的位置），再多 1 s。 */
export function lookTtlMs(snapshot: LinkSnapshot, params: Record<string, number>, relative = false): number {
  const seconds = Math.max(typeof params.duration_s === "number" ? params.duration_s : 0, estimateLookSeconds(snapshot, params, relative));
  return Math.min(60_000, Math.round((seconds + 1) * 1000));
}

export type HeadBlock = "parked" | "auto_engage" | "no_auto_engage" | "other";

/** duckd 的 capability head 為什麼是 unsupported（比對 duckd core.py 的英文原因字串；capability 沒有 cause 欄位）。 */
export function headBlock(cap: Capabilities["head"]): HeadBlock | null {
  if (!cap || cap.status !== "unsupported") return null;
  const reason = cap.reason ?? "";
  if (reason.startsWith("head parked")) return "parked";
  if (reason.includes("auto engage on conversation is on")) return "auto_engage";
  if (reason.includes("auto engage on conversation is off")) return "no_auto_engage";
  return "other";
}

function headCapability(snapshot: LinkSnapshot): Capabilities["head"] {
  return (snapshot.state?.capabilities ?? snapshot.hello?.capabilities ?? {}).head;
}

/** 等下一則 state 說頭不再是 unsupported（或逾時、中止）。不看手上這則：它可能已經過時。 */
export function waitHeadMovable(link: DuckLink, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      off();
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    const off = link.onState(() => {
      if (headBlock(headCapability(link.snapshot())) === null) finish(true);
    });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 頭不能動時給模型的話（不是「沒有這項能力」）。 */
export function headBlockText(block: HeadBlock): string {
  if (block === "parked" || block === "auto_engage") return DUCK_TEXT.headNotUpYet;
  if (block === "no_auto_engage") return DUCK_TEXT.headAutoEngageOff;
  return DUCK_TEXT.headUnavailable;
}

export type LookReject = "head_not_engaged" | "head_engaging" | "head_releasing" | "rest_period";

/** duckd 拒絕 look 的細原因：先看 #330 的 ack.cause，沒有再比對 duckd 的 detail 字串。 */
export function lookRejectCause(ack: AckMessage): LookReject | null {
  if (ack.reason !== "unsupported") return null;
  const cause = ack.cause;
  if (cause === "head_not_engaged" || cause === "head_engaging" || cause === "head_releasing" || cause === "rest_period") return cause;
  const detail = ack.detail ?? "";
  if (detail.includes("rest period")) return "rest_period";
  if (detail.includes("being released")) return "head_releasing";
  if (detail.includes("head is not engaged")) return "head_not_engaged";
  return null;
}

export function lookRejectText(cause: LookReject): string {
  if (cause === "rest_period") return DUCK_TEXT.headRestPeriod;
  if (cause === "head_releasing") return DUCK_TEXT.headReleasing;
  return DUCK_TEXT.headNotUpYet;
}

function appliedDeg(ack: AckMessage): Record<string, number> {
  const out: Record<string, number> = {};
  for (const joint of HEAD_JOINTS) {
    const v = ack.applied?.[joint];
    if (typeof v === "number") out[joint] = deg(v);
  }
  return out;
}

/**
 * look 的回讀（包住 lookReadback）：
 *   到位、沒被夾限                → confirmed「轉到位了」
 *   到位、被夾限                  → confirmed，但說只轉到鴨子能到的位置（data.applied_deg）
 *   被夾限、而且送出時就已經在那裡 → confirmed，at_limit：說已經轉到底了
 *   時限內沒到位（還在轉或沒讀到）→ unconfirmed，不能說好了
 * 另外帶 data.hold_s：到位後頭會停幾秒才回到原本的姿勢（鴨子沒在 applied 帶 hold_s 時用 duckd 現況估，hold_estimated）。
 */
export function lookResultReadback(params: Record<string, number>, ttlMs: number, relative = false) {
  return async (ctx: ReadbackContext): Promise<ReadbackVerdict | "link_lost" | "aborted"> => {
    // 相對位移不能當目標比對：鴨子要在 applied 回絕對目標；沒回就沒辦法確認。
    if (relative && !JOINT_KEYS.some((k) => typeof ctx.ack.applied?.[k] === "number")) return { status: "unconfirmed", message: DUCK_TEXT.lookUnconfirmed, data: { reached: false } };
    // 起點：送出之後鴨子回的第一則 state（duckd 一接受指令就馬上送一則）。不用送出前手上那則：每秒才一則，可能還是上一次轉到位之前的角度。
    // 門檻和「算到位」同一個，否則上一次算到位、這一次卻算有動。
    const targets = Object.fromEntries(JOINT_KEYS.flatMap((k) => (typeof ctx.ack.applied?.[k] === "number" ? [[k, ctx.ack.applied[k] as number]] : [])));
    const alreadyThere = ctx.link
      .waitFor((o) => o.kind === "state", { sinceSeq: ctx.sentSeq, timeoutMs: ctx.timing.lookSettleMaxMs, ...(ctx.signal ? { signal: ctx.signal } : {}) })
      .then((first) => {
        if (typeof first === "string" || first.kind !== "state") return false;
        const d = headDistance(first.state.head, targets);
        return Object.keys(targets).length > 0 && d !== null && d <= HEAD_TOLERANCE_RAD;
      });
    const verdict = await lookReadback(ctx, params);
    if (verdict === "link_lost" || verdict === "aborted") return verdict;
    const applied = ctx.ack.applied ?? {};
    const hold = typeof applied.hold_s === "number" ? { hold_s: applied.hold_s } : { hold_s: Math.round(Math.max(ttlMs / 1000 - (typeof applied.duration_s === "number" ? applied.duration_s : 0), DUCKD_LOOK_HOLD_S)), hold_estimated: true };
    const extra = { applied_deg: appliedDeg(ctx.ack), ...hold };
    const reached = (verdict.data as { reached?: unknown } | undefined)?.reached === true;
    if (verdict.status === "confirmed" && reached) {
      if (ctx.ack.clamped) {
        if (await alreadyThere) return { status: "confirmed", message: DUCK_TEXT.lookAtLimit, data: { ...verdict.data, ...extra, at_limit: true } };
        return { status: "confirmed", message: DUCK_TEXT.lookReachedClamped, data: { ...verdict.data, ...extra } };
      }
      return { status: "confirmed", message: DUCK_TEXT.lookReached, data: { ...verdict.data, ...extra } };
    }
    if (verdict.status === "confirmed") return { status: "unconfirmed", message: DUCK_TEXT.lookMoving, data: { ...verdict.data, ...extra } };
    return { ...verdict, data: { ...verdict.data, ...extra } } as ReadbackVerdict;
  };
}
