import type { BatteryState, DockPowerParams, PiPower } from "../../shared/duck-link.ts";
import type { ChargingRecord } from "./charging-log.ts";
import type { DockPlugService } from "./dock-plug-service.ts";
import type { LinkSnapshot } from "./link.ts";

// 問電量的回報（ADR-0033 §11，批 4）：純函式，不送指令、不碰中控。
// 兩個來源分開：鴨子的 state（舵機電壓、Pi 供電旗標、充電判斷），與 Nous 自己讀的充電座插座（沒開監看時沒有）。
// 誠實規則：量不到就是 null 加原因；不換算百分比；Pi 4 沒有 5 V 輸入的電壓讀值，這裡不會出現 Pi 的電壓數字。

export interface BatteryReportInput {
  snapshot: LinkSnapshot;
  now: number;
  /** state 多久沒更新就不算現況。 */
  staleStateMs: number;
  /** 沒開 NOUS_DUCK_DOCK_PLUG 時是 null。 */
  plug: Pick<DockPlugService, "status" | "charging"> | null;
}

export interface BatteryReport {
  /** 鴨子的狀態是新的。 */
  duckFresh: boolean;
  /** 插座有可用的讀值。 */
  plugKnown: boolean;
  data: Record<string, unknown>;
}

/** 電壓超過這麼久沒更新，說的時候要帶上多久以前（暫定）。 */
const OLD_VOLTS_S = 30;

type Say = { zh: string; en: string };
const round1 = (v: number) => Math.round(v * 10) / 10;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const WHY: Record<string, Say> = {
  not_supported: { zh: "鴨子的程式還不會判斷充電", en: "the duck's software cannot tell yet" },
  no_report: { zh: "鴨子還沒收到充電座插座的讀值", en: "the duck has not received a dock plug reading yet" },
  expired: { zh: "充電座插座的讀值過期了", en: "the dock plug reading is out of date" },
  plug_unknown: { zh: "讀不到充電座插座", en: "the dock plug cannot be read" },
  foreign_load: { zh: "充電座插座的功率太大，不像鴨子在充電", en: "the dock plug draws too much power to be the duck" },
  away_from_dock: { zh: "鴨子不在充電座旁邊", en: "the duck is not at the dock" },
  in_mission: { zh: "鴨子正在執行任務，還沒判斷", en: "the duck is on a mission and has not judged yet" },
  await_reading: { zh: "鴨子剛動過，在等停下之後的插座讀值", en: "the duck moved recently and is waiting for a plug reading taken after it stopped" },
  monitor_off: { zh: "Nous 沒有開充電座插座的監看", en: "Nous is not monitoring the dock plug" },
  duck_not_connected: { zh: "鴨子沒有連線", en: "the duck is not connected" },
  other: { zh: "原因不明", en: "reason unknown" },
};

/** charging_why 是開放字串：不認得的一律當原因不明，不把原字串交給模型。 */
const whyCode = (why: unknown): string => (typeof why === "string" && Object.hasOwn(WHY, why) ? why : "other");

function servoPart(battery: BatteryState | undefined, fresh: boolean): { data: Record<string, unknown>; say: Say } {
  const volts = battery?.source === "none" ? null : num(battery?.voltage_v);
  if (!fresh) return { data: { volts: null, why: "duck_not_connected" }, say: { zh: "舵機電池讀不到（鴨子沒有連線）", en: "the servo battery cannot be read (the duck is not connected)" } };
  const level = battery?.alert_level ?? null;
  if (volts === null) {
    // 讀不到時鴨子會保留已經成立的警示等級（battery_watch.py）：照說，但標明是上次量到的。
    const held: Say | null = level === "warn" ? { zh: "，上次量到時偏低", en: "; it was low when last measured" } : level === "critical" ? { zh: "，上次量到時太低，鴨子已經停止動作", en: "; it was too low when last measured and the duck has stopped moving" } : null;
    return {
      data: { volts: null, why: "servo_bus_not_held", level_when_last_measured: level },
      say: { zh: `舵機電池現在讀不到（頭放鬆休息時量不到）${held?.zh ?? ""}`, en: `the servo battery cannot be read right now (it is not measured while the head is relaxed)${held?.en ?? ""}` },
    };
  }
  const v = round1(volts);
  const age = num(battery?.reading_age_s);
  const old: Say = age !== null && age > OLD_VOLTS_S ? { zh: `（${Math.round(age)} 秒前量的）`, en: ` (measured ${Math.round(age)} seconds ago)` } : { zh: "", en: "" };
  const word: Say | null = level === "ok" ? { zh: "正常", en: "normal" } : level === "warn" ? { zh: "偏低", en: "low" } : level === "critical" ? { zh: "太低了，鴨子已經停止動作，要趕快充電", en: "too low, the duck has stopped moving and needs charging soon" } : null;
  return {
    data: { volts: v, level, warn_below_v: num(battery?.warn_v), refuse_below_v: num(battery?.refuse_v), age_s: age, measured: "median of the servos, 0.1 V steps, under load" },
    say: { zh: `舵機電池 ${v.toFixed(1)} 伏${old.zh}${word ? `，${word.zh}` : ""}`, en: `servo battery ${v.toFixed(1)} volts${old.en}${word ? `, ${word.en}` : ""}` },
  };
}

function piPart(pi: PiPower | undefined, fresh: boolean): { data: Record<string, unknown>; say: Say } {
  const fixed = { volts: null, volts_why: "a Raspberry Pi 4 has no input voltage reading, only undervoltage flags" };
  if (!fresh) return { data: { ...fixed, why: "duck_not_connected" }, say: { zh: "Pi 的供電狀態讀不到", en: "the Pi's power state cannot be read" } };
  if (!pi) return { data: { ...fixed, why: "not_reported" }, say: { zh: "鴨子沒有回報 Pi 的供電狀態", en: "the duck does not report the Pi's power state" } };
  const now = pi.undervoltage_now ?? null;
  const boot = pi.undervoltage_since_boot ?? null;
  const supply = pi.supply ?? "unknown";
  const flags: Say =
    now === true ? { zh: "Pi 現在供電不足（欠壓）", en: "the Pi is undervolted right now" }
    : boot === true ? { zh: now === false ? "Pi 現在沒有欠壓，但開機以來欠壓過" : "Pi 開機以來欠壓過，現在的狀態讀不到", en: now === false ? "the Pi is not undervolted now but has been since it started" : "the Pi has been undervolted since it started; its present state cannot be read" }
    : now === false ? { zh: boot === false ? "Pi 開機以來沒有欠壓" : "Pi 現在沒有欠壓", en: boot === false ? "the Pi has not been undervolted since it started" : "the Pi is not undervolted right now" }
    : { zh: "Pi 的供電狀態讀不到", en: "the Pi's power state cannot be read" };
  const extra: Say = supply === "separate_unmetered" ? { zh: "，它自己的電池沒有量測", en: ", and its own battery is not measured" } : { zh: "", en: "" };
  return {
    data: { ...fixed, undervoltage_now: now, undervoltage_since_boot: boot, throttled_now: pi.throttled_now ?? null, throttled_since_boot: pi.throttled_since_boot ?? null, age_s: num(pi.age_s), supply },
    say: { zh: flags.zh + extra.zh, en: flags.en + extra.en },
  };
}

interface PlugView {
  state: DockPowerParams["state"];
  watts: number | null;
  ageS: number | null;
  source: string | null;
  why: string | null;
}

function plugView(plug: BatteryReportInput["plug"], now: number): PlugView | null {
  if (!plug) return null;
  const s = plug.status();
  const r = s.last;
  if (!r) return { state: "unknown", watts: null, ageS: null, source: null, why: "no_reading" };
  const read = num(r.reading_age_s);
  const ageS = read === null ? null : Math.round(read + Math.max(0, now - (s.lastAtMs ?? now)) / 1000);
  // 輪詢卡住時，上一次的分類不能一直當成現況。
  if (r.state !== "unknown" && (ageS === null || ageS > (num(r.valid_s) ?? 0))) return { state: "unknown", watts: null, ageS, source: r.source ?? null, why: "stale" };
  return { state: r.state, watts: num(r.watts), ageS, source: r.source ?? null, why: r.why ?? null };
}

function chargingPart(battery: BatteryState | undefined, fresh: boolean, plug: PlugView | null): { data: Record<string, unknown>; say: Say } {
  // 鴨子的判斷優先；鴨子不知道時，插座的事實照說，但「在供電」不等於「鴨子在充電」。
  const duck = fresh ? (battery?.charging ?? null) : null;
  const plugOffOrIdle = plug?.state === "idle" || plug?.state === "plug_off";
  const charging = duck !== null ? duck : plugOffOrIdle ? false : null;
  const why = charging !== null ? null : !fresh ? "duck_not_connected" : !plug && !battery?.charging_why ? "monitor_off" : whyCode(battery?.charging_why);
  const watts = plug?.watts ?? null;
  const wattsZh = plug?.state === "drawing" && watts !== null ? `，插座大約 ${Math.round(watts)} 瓦` : "";
  const wattsEn = plug?.state === "drawing" && watts !== null ? `, about ${Math.round(watts)} watts at the plug` : "";
  let say: Say;
  // 兩邊時間差造成的不一致（鴨子還沒收到新讀值）：不挑一邊說死。
  if (charging === true && plugOffOrIdle) say = { zh: "鴨子說在充電，但充電座插座現在沒有在供電，還不確定", en: "the duck says it is charging, but the dock plug is not supplying power now, so this is uncertain" };
  else if (charging === false && plug?.state === "drawing") say = { zh: `鴨子說沒在充電，但充電座插座有在供電${wattsZh}，還不確定`, en: `the duck says it is not charging, but the dock plug is supplying power${wattsEn}, so this is uncertain` };
  else if (charging === true) say = { zh: `充電座有在供電，應該在充電${wattsZh}`, en: `the dock is supplying power, so it should be charging${wattsEn}` };
  else if (charging === false) say = plug?.state === "plug_off" ? { zh: "現在沒有在充電，充電座那顆插座是關的", en: "it is not charging; the dock's plug is off" } : { zh: "現在沒有在充電", en: "it is not charging" };
  else if (plug?.state === "drawing") say = { zh: `充電座插座有在供電${wattsZh}，但不確定鴨子有沒有在充電（${WHY[why!]!.zh}）`, en: `the dock plug is supplying power${wattsEn}, but it is not certain the duck is charging (${WHY[why!]!.en})` };
  else say = { zh: `不知道有沒有在充電（${WHY[why!]!.zh}）`, en: `it is not known whether it is charging (${WHY[why!]!.en})` };
  return {
    data: {
      charging,
      ...(why ? { why } : {}),
      judged_by: duck !== null ? "duck" : charging !== null ? "dock_plug" : null,
      plug: plug ? { state: plug.state, watts, age_s: plug.ageS, source: plug.source, ...(plug.why ? { why: plug.why } : {}) } : { state: "not_monitored" },
    },
    say,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 本機時間「2026-12-24 21:05」。 */
function local(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const lastCharge = (r: ChargingRecord) => ({ started: local(r.started_at), ended: local(r.ended_at), minutes: Math.round(r.duration_s / 60), end_reason: r.end_reason, watts_avg: r.watts_avg, energy_kwh: r.energy_kwh, source: r.source });

export function batteryReport(o: BatteryReportInput): BatteryReport {
  const { snapshot, now } = o;
  const duckFresh = snapshot.connected && snapshot.state !== null && snapshot.stateAt !== null && now - snapshot.stateAt <= o.staleStateMs;
  const state = snapshot.state;
  const plug = plugView(o.plug, now);
  const servo = servoPart(state?.battery, duckFresh);
  const pi = piPart(state?.pi_power, duckFresh);
  const charge = chargingPart(state?.battery, duckFresh, plug);
  const shared = duckFresh && state?.pi_power?.supply === "shared_servo_battery";
  const last = o.plug?.charging.last() ?? null;
  const week = o.plug?.charging.summary(7) ?? null;
  const since = o.plug?.charging.since ?? null;
  // 斷線時最後一次的電壓只附在旁邊，標明多久以前，不放進 volts。
  const old = duckFresh ? null : num(state?.battery?.source === "none" ? null : state?.battery?.voltage_v);
  return {
    duckFresh,
    plugKnown: plug !== null && plug.state !== "unknown",
    data: {
      connected: snapshot.connected,
      say: { zh: `${[servo.say.zh, pi.say.zh, charge.say.zh].join("；")}。`, en: `${[servo.say.en, pi.say.en, charge.say.en].join("; ")}.` },
      servo_battery: { ...servo.data, ...(old !== null && snapshot.stateAt !== null ? { last_known_volts: round1(old), last_known_age_s: Math.round((now - snapshot.stateAt) / 1000) } : {}) },
      pi_power: { ...pi.data, ...(shared ? { note: "the Pi runs from the same battery as the servos" } : {}) },
      charging: { ...charge.data, ...(since !== null && plug?.state === "drawing" ? { plug_supplying_since: local(new Date(since).toISOString()) } : {}) },
      ...(duckFresh ? { temperature_c: { servo_max: num(state?.temperature_c?.servo_max), cpu: num(state?.temperature_c?.cpu) } } : {}),
      charge_log: o.plug ? { last: last ? lastCharge(last) : null, last_7_days: { times: week!.sessions, hours: round1(week!.total_s / 3600) } } : null,
    },
  };
}
