// 充電座插座（dock_plug）的讀值解析與分類：純函式，不連任何服務、不接進 nous.ts。
// 規格：Open_Duck_Mini nous_duck/docs/adr/ADR-0033（提議，未採用）§2.6、§4.1、§6.3；duck-link `dock_power`（PR #326、#333）。
//
// 輸入是中控 `GET /api/v1/devices/{id}` 的回應（在邊界解析，其他欄位忽略）。輸出是 duck-link `dock_power` 指令的 params。
// 門檻全部是設定值、暫定、未量測。使用者 2026-12-24 從歷史曲線讀到充電約 13 W、沒在充 0 W，這是概略值，不是量測。
//
// 安全：這裡的分類只當「有沒有在充電」的證據，不進任何安全判斷（低電壓、過熱都在鴨子本機）。
// 讀不到、過期、中控連不到時一律是 unknown（不知道），不是 idle（沒在充）。

import type { DockPath, DockPowerParams, DockPowerState, DockPowerWhy } from "../../shared/duck-link.ts";
export type { DockPath, DockPowerParams, DockPowerState, DockPowerWhy };

/** 暫定、未量測；放 Nous 本機設定，可調。 */
export interface DockPlugSettings {
  /** 至少這麼多 W 才算 drawing。 */
  drawingMinW: number;
  /** 少於這麼多 W 才算 idle。 */
  idleMaxW: number;
  /** 超過這麼多 W 算 foreign_load（5 V 3 A 變壓器最多約 15 W）。 */
  foreignLoadW: number;
  /** drawing／idle 要連續幾筆「不同」的讀值。 */
  consecutive: number;
  /** 介於兩個門檻之間時，保留前一個分類最多幾秒。 */
  betweenHoldS: number;
  /** 讀值從中控收到起算，幾秒內還算「現在」；依路徑。 */
  validS: Record<DockPath, number>;
}

export const DOCK_PLUG_DEFAULTS: DockPlugSettings = {
  drawingMinW: 2.0,
  idleMaxW: 1.0,
  foreignLoadW: 20,
  consecutive: 2,
  betweenHoldS: 60,
  validS: { lan: 90, cloud: 360 },
};

/** 中控 state.source／telemetry.source → 路徑。不認得的來源回 null。 */
export function pathOf(source: string | null): DockPath | null {
  if (source === "tuya-lan" || source === "tuya-gateway-lan") return "lan";
  if (source === "tuya-cloud-control" || source === "tuya-cloud" || source === "tuya-cloud-snapshot") return "cloud";
  return null;
}

/** 一次 GET /devices/{id} 裡分類要用的部分。 */
export interface PlugReading {
  /** 中控 state.available；false＝離線。 */
  available: boolean | null;
  /** 中控 state.values.power。 */
  plugOn: boolean | null;
  /** telemetry 的 power_usage（W）；插座沒有計量時是 null。 */
  watts: number | null;
  /** telemetry 的 energy（kWh，累積用電）；充電紀錄用，沒有就 null。 */
  energyKwh: number | null;
  /** 中控時鐘上「中控收到讀值」到「回應」的秒數（state.age_seconds）。 */
  ageS: number | null;
  /** 中控收到讀值的時間（中控時鐘）。只拿來分辨「是不是同一筆讀值」，不跟 Nous 的時鐘比。 */
  observedAt: number | null;
  /** 中控給的原始來源字串。 */
  source: string | null;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** 解析中控 GET /devices/{id} 的回應；形狀不對回 null（呼叫端當 hub_error）。 */
export function parsePlugDevice(body: unknown): PlugReading | null {
  const d = obj(body);
  const state = obj(d?.state);
  if (!d || !state) return null;
  const values = obj(state.values);
  const telemetry = obj(d.telemetry);
  const metrics = Array.isArray(telemetry?.metrics) ? telemetry.metrics : [];
  const metric = (key: string): number | null => {
    for (const m of metrics) {
      const row = obj(m);
      if (row?.key === key) return num(row.value);
    }
    return null;
  };
  // telemetry 可能比 state 新（中控的雲端快照）；它的來源標在 telemetry.source。年齡只用 state.age_seconds（偏舊，比較保守）。
  const source = str(telemetry?.source) ?? str(state.source);
  return {
    available: bool(state.available),
    plugOn: bool(values?.power),
    watts: metric("power_usage"),
    energyKwh: metric("energy"),
    ageS: num(state.age_seconds),
    observedAt: num(state.observed_at),
    source,
  };
}

type Sample = "drawing" | "idle" | "between";

export interface ClassifierState {
  /** 最近幾筆「不同」讀值的歸類，新的在後面。 */
  samples: { observedAt: number; sample: Sample }[];
  /** 上一次報出去的分類（drawing／idle 才記）。 */
  held: "drawing" | "idle" | null;
  /** held 最近一次被確認時，那幾筆讀值裡最舊一筆的時間（中控時鐘）。保留前一個分類時不更新，所以依據會一直變舊。 */
  heldOldestAt: number | null;
  /** 開始落在兩個門檻之間的時間（Nous 時鐘，毫秒）。 */
  betweenSinceMs: number | null;
}

export const INITIAL_CLASSIFIER: ClassifierState = { samples: [], held: null, heldOldestAt: null, betweenSinceMs: null };

export type PlugInput =
  | { kind: "reading"; reading: PlugReading }
  | { kind: "not_configured" }
  | { kind: "unreachable" }
  | { kind: "hub_error" };

export interface ClassifyResult {
  state: ClassifierState;
  report: DockPowerParams;
  /** true＝這筆讀值還沒確認方向，report 只是保留前一個分類（充電紀錄不把它算進去）。 */
  held?: boolean;
}

function unknown(why: DockPowerWhy, r?: PlugReading, path: DockPath | null = null): DockPowerParams {
  return { state: "unknown", watts: r?.watts ?? null, plug_on: r?.plugOn ?? null, reading_age_s: r?.ageS ?? null, source: path, why };
}

/**
 * 一次輪詢的分類（ADR-0033 §4.1）。`elapsedS` 是 Nous 拿到中控回應到要送出之間的秒數，加進 reading_age_s。
 * 同一筆讀值（observedAt 相同）重複讀到不算第二筆。
 */
export function classify(
  prev: ClassifierState,
  input: PlugInput,
  nowMs: number,
  settings: DockPlugSettings = DOCK_PLUG_DEFAULTS,
  elapsedS = 0,
): ClassifyResult {
  if (input.kind === "not_configured") return { state: INITIAL_CLASSIFIER, report: unknown("not_configured") };
  if (input.kind === "unreachable") return { state: prev, report: unknown("hub_unreachable") };
  if (input.kind === "hub_error") return { state: prev, report: unknown("hub_error") };

  const r0 = input.reading;
  const r = { ...r0, ageS: r0.ageS === null ? null : Math.round((r0.ageS + Math.max(0, elapsedS)) * 10) / 10 };
  const path = pathOf(r.source);
  // 不認得的來源用比較短的有效時間（保守）。
  const validS = path ? settings.validS[path] : Math.min(settings.validS.lan, settings.validS.cloud);

  if (r.available === false) return { state: prev, report: unknown("plug_offline", r, path) };
  if (r.ageS === null || r.observedAt === null) return { state: prev, report: unknown("no_reading", r, path) };
  if (r.ageS > validS) return { state: { ...prev, held: null, heldOldestAt: null, betweenSinceMs: null }, report: unknown("stale", r, path) };

  const observedAt = r.observedAt;
  const ageS = r.ageS;
  // oldestAt：這次分類所依據的最舊一筆。兩個時間都是中控時鐘，不跟 Nous 的時鐘比；不會小於 reading_age_s。
  const classified = (state: DockPowerState, oldestAt: number = observedAt): DockPowerParams => ({
    state,
    watts: r.watts,
    plug_on: r.plugOn,
    reading_age_s: r.ageS,
    source: path,
    valid_s: validS,
    evidence_age_s: Math.round((ageS + Math.max(0, observedAt - oldestAt)) * 10) / 10,
  });

  if (r.plugOn === false) return { state: INITIAL_CLASSIFIER, report: classified("plug_off") };
  if (r.watts === null) return { state: prev, report: unknown("no_metering", r, path) };
  if (r.watts > settings.foreignLoadW) return { state: INITIAL_CLASSIFIER, report: classified("foreign_load") };

  const sample: Sample = r.watts >= settings.drawingMinW ? "drawing" : r.watts < settings.idleMaxW ? "idle" : "between";
  const before = prev.samples[prev.samples.length - 1];
  // 隔太久（中控連不上、插座離線、Nous 停過）：前一筆早就過期，不能拿來湊連續，也不能保留它的分類，從這筆重新算。
  if (before && observedAt - before.observedAt > validS) prev = INITIAL_CLASSIFIER;
  const last = prev.samples[prev.samples.length - 1];
  const n = Math.max(1, settings.consecutive);
  let samples = prev.samples;
  if (!last || observedAt > last.observedAt) samples = [...prev.samples, { observedAt, sample }].slice(-n);
  // 時間倒退（中控重開或時鐘調過）：前面的讀值不能再拿來湊連續，從這筆重新算。
  else if (observedAt < last.observedAt) samples = [{ observedAt, sample }];
  const recent = samples.slice(-settings.consecutive);
  const confirmed = recent.length >= settings.consecutive && recent.every((s) => s.sample === recent[0]!.sample) ? recent[0]!.sample : null;

  if (confirmed === "drawing" || confirmed === "idle") {
    const oldestAt = Math.min(...recent.map((s) => s.observedAt));
    return { state: { samples, held: confirmed, heldOldestAt: oldestAt, betweenSinceMs: null }, report: classified(confirmed, oldestAt) };
  }
  const heldReport = (held: "drawing" | "idle") => classified(held, prev.heldOldestAt ?? observedAt);
  const latest = samples[samples.length - 1]!.sample;
  if (latest === "between") {
    const since = prev.betweenSinceMs ?? nowMs;
    const state: ClassifierState = { samples, held: prev.held, heldOldestAt: prev.heldOldestAt, betweenSinceMs: since };
    if (prev.held && nowMs - since <= settings.betweenHoldS * 1000) return { state, report: heldReport(prev.held), held: true };
    return { state: { ...state, held: null, heldOldestAt: null }, report: unknown("between_thresholds", r, path) };
  }
  // 新的方向還沒有連續夠多筆：保留前一個分類；一開始什麼都沒有時是 unknown（還沒有足夠的讀值）。
  const state: ClassifierState = { samples, held: prev.held, heldOldestAt: prev.heldOldestAt, betweenSinceMs: null };
  if (prev.held) return { state, report: heldReport(prev.held), held: true };
  return { state, report: unknown("no_reading", r, path) };
}
