import type { MemoriesPhase } from "./memories.ts";

// 回憶模式卡住的診斷（George 2026-12-20：Pi 對話後兩次沒回到回憶模式）。只有固定的名稱與數字：
// 從不帶文字、標題、檔名、網址或影像。頁面（Pi 終端機）在心跳帶上 memories_hold，核心驗證後記一行 log。

/** 回憶連續「忙碌」或「等待但沒有照片」多久才回報。 */
export const MEMORIES_HOLD_REPORT_MS = 5 * 60_000;

/** memoriesBusy() 的每一個條件（固定名稱）。 */
export const MEMORIES_HOLD_FLAGS = [
  "task",
  "realtime",
  "realtime_starting",
  "conversation",
  "voice",
  "reply_pending",
  "processing",
  "input",
  "speech",
  "alarm",
  "facing",
  "fetch_failed",
] as const;
export type MemoriesHoldFlag = (typeof MEMORIES_HOLD_FLAGS)[number];

/** 與 src/shell-state.ts 的 SurfaceKind 相同（tests/memories-hold.test.ts 核對）。 */
export const MEMORIES_HOLD_SURFACES = ["progress", "artifact", "error", "notice", "settings", "conversation", "confirm", "family", "memory", "history", "search", "wake_calibration"] as const;
/** 與 shared/sense.ts 的 SensorState 相同。 */
export const MEMORIES_HOLD_SENSORS = ["off", "starting", "ok", "degraded", "error"] as const;

/** 一次回報最多幾個名稱（所有條件加上 surface、sensor、items 也不會超過）。 */
export const MEMORIES_HOLD_MAX = 24;
/** 最長可回報的秒數（一週）；超過就截在這裡。 */
export const MEMORIES_HOLD_MAX_S = 7 * 24 * 3600;

const FLAG_SET: ReadonlySet<string> = new Set(MEMORIES_HOLD_FLAGS);
const SURFACE_SET: ReadonlySet<string> = new Set(MEMORIES_HOLD_SURFACES);
const SENSOR_SET: ReadonlySet<string> = new Set(MEMORIES_HOLD_SENSORS);
const ITEMS = /^items:(0|[1-9]\d{0,5})$/;

/** 一個名稱是否在允許清單：固定旗標、surface:<kind>、sensor:<state>、items:<數字>。 */
export function isMemoriesHoldName(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 32) return false;
  if (FLAG_SET.has(value)) return true;
  const colon = value.indexOf(":");
  if (colon < 0) return false;
  const head = value.slice(0, colon);
  const tail = value.slice(colon + 1);
  if (head === "surface") return SURFACE_SET.has(tail);
  if (head === "sensor") return SENSOR_SET.has(tail);
  return ITEMS.test(value);
}

export interface MemoriesHoldReport {
  /** 卡住的原因（允許清單內的名稱，排序、不重複）。 */
  memories_hold: string[];
  /** 連續卡住的秒數。 */
  memories_hold_s: number;
}

/** 核心驗證心跳帶來的診斷：不合法就回 null（呼叫端回 400）。兩個欄位都沒帶時回 undefined（舊頁面、沒有卡住）。 */
export function parseMemoriesHold(body: { memories_hold?: unknown; memories_hold_s?: unknown }): MemoriesHoldReport | null | undefined {
  if (body.memories_hold === undefined && body.memories_hold_s === undefined) return undefined;
  const list = body.memories_hold;
  const secs = body.memories_hold_s;
  if (!Array.isArray(list) || list.length > MEMORIES_HOLD_MAX || !list.every(isMemoriesHoldName)) return null;
  if (typeof secs !== "number" || !Number.isInteger(secs) || secs < 0 || secs > MEMORIES_HOLD_MAX_S) return null;
  return { memories_hold: [...new Set(list)].sort(), memories_hold_s: secs };
}

/**
 * 頁面這邊的計時：回憶連續在 busy，或在 waiting 但沒有照片，超過 MEMORIES_HOLD_REPORT_MS 就回報當下的原因。
 * 其他階段（showing、off、有照片的 waiting）立刻重設。
 */
export class MemoriesHoldTracker {
  private since: number | null = null;
  private names: string[] = [];

  constructor(private readonly reportMs = MEMORIES_HOLD_REPORT_MS) {}

  /** 每次 syncMemories：階段、有沒有照片，與這一刻的原因（只在卡住時才需要算）。 */
  step(now: number, phase: MemoriesPhase, hasItems: boolean, names: () => string[]): void {
    const held = phase === "busy" || (phase === "waiting" && !hasItems);
    if (!held) {
      this.since = null;
      this.names = [];
      return;
    }
    this.since ??= now;
    if (now - this.since >= this.reportMs) this.names = names().filter(isMemoriesHoldName);
  }

  /** 要放進心跳的診斷；沒有卡住滿 MEMORIES_HOLD_REPORT_MS 時回 null。 */
  report(now: number): MemoriesHoldReport | null {
    if (this.since === null || now - this.since < this.reportMs) return null;
    return { memories_hold: [...new Set(this.names)].sort().slice(0, MEMORIES_HOLD_MAX), memories_hold_s: Math.min(MEMORIES_HOLD_MAX_S, Math.floor((now - this.since) / 1000)) };
  }
}
