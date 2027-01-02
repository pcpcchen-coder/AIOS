import type { BatteryState, DockPowerParams, PiPower } from "../../shared/duck-link.ts";
import type { ChargingRecord } from "./charging-log.ts";
import type { DockPlugService } from "./dock-plug-service.ts";
import type { LinkSnapshot } from "./link.ts";

// 問電量的回報（ADR-0033 §11，批 4）：純函式，不送指令、不碰中控。
// 兩個來源分開：鴨子的 state（舵機電壓、Pi 供電旗標、充電判斷），與 Nous 自己讀的充電座插座（沒開監看時沒有）。
// 誠實規則：量不到就是 null 加原因；不換算百分比；Pi 4 沒有 5 V 輸入的電壓讀值，這裡不會出現 Pi 的電壓數字。

/** 最近一次斷線（鴨子連回來就清掉）。 */
export interface DuckDown {
  why: "low_battery_power_off" | "unknown";
  at: number;
  /** 關機事件帶的舵機電壓；沒有就是 null。 */
  volts: number | null;
}

export interface BatteryReportInput {
  snapshot: LinkSnapshot;
  now: number;
  /** state 多久沒更新就不算現況。 */
  staleStateMs: number;
  /** 沒開 NOUS_DUCK_DOCK_PLUG 時是 null。 */
  plug: Pick<DockPlugService, "status" | "charging"> | null;
  /** 沒有連線的原因；沒開 NOUS_DUCK_POWER_NOTIFY 時沒有。 */
  down?: DuckDown | null;
}

export interface BatteryReport {
  /** 鴨子的狀態是新的。 */
  duckFresh: boolean;
  connected: boolean;
  /** 插座有可用的讀值。 */
  plugKnown: boolean;
  data: Record<string, unknown>;
}

/** 電壓與 Pi 旗標超過這麼久沒更新就不算現況：只說多久以前的值，不說正常或偏低、也不說「現在」（暫定）。 */
const OLD_READING_S = 30;
/** 休息時的讀值平常每 3 分鐘一筆；超過 10 分鐘當不知道（duck-link README）。 */
export const REST_READING_MAX_S = 600;

type Say = { zh: string; en: string };
/** 為什麼沒有鴨子的現況；有現況時是 null。 */
type NoState = { code: "duck_not_connected" | "duck_state_stale" | "duck_no_state"; say: Say } | null;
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
  duck_state_stale: { zh: "鴨子連著，但狀態沒有更新", en: "the duck is connected but its state is not updating" },
  duck_no_state: { zh: "鴨子連著，但還沒回報狀態", en: "the duck is connected but has not reported its state yet" },
  other: { zh: "原因不明", en: "reason unknown" },
};

/** charging_why 是開放字串：不認得的一律當原因不明，不把原字串交給模型。 */
const whyCode = (why: unknown): string => (typeof why === "string" && Object.hasOwn(WHY, why) ? why : "other");

/** 讀值現在多舊：鴨子量完到送出，加上 Nous 收到之後。鴨子沒說量了多久時是 null。 */
const ageOf = (atSendS: unknown, sinceStateS: number): number | null => {
  const a = num(atSendS);
  return a === null ? null : round1(a + sinceStateS);
};
/** 能不能當現況：太舊，或鴨子沒說是多久前量的，都不能。 */
const isCurrent = (age: number | null): boolean => age !== null && age <= OLD_READING_S;

/** 頭放鬆時的讀值，年齡算到現在；沒有就是 null。太舊的也照給，由呼叫端決定要不要用。 */
export function restReading(battery: BatteryState | undefined, sinceStateS: number): { volts: number; ageS: number } | null {
  const volts = num(battery?.rest_voltage_v);
  const ageS = ageOf(battery?.rest_reading_age_s, sinceStateS);
  return volts === null || volts <= 0 || ageS === null ? null : { volts: round1(volts), ageS };
}

function servoPart(battery: BatteryState | undefined, none: NoState, sinceStateS: number): { data: Record<string, unknown>; say: Say } {
  const volts = battery?.source === "none" ? null : num(battery?.voltage_v);
  if (none) return { data: { volts: null, why: none.code }, say: { zh: `舵機電池讀不到（${none.say.zh}）`, en: `the servo battery cannot be read (${none.say.en})` } };
  const level = battery?.alert_level ?? null;
  const rest = volts === null ? restReading(battery, sinceStateS) : null;
  if (rest && rest.ageS <= REST_READING_MAX_S) {
    // 休息時的讀值不是此刻的電壓：一定說是多久前、休息時量的。等級是鴨子自己判斷的。
    const word: Say | null = level === "ok" ? { zh: "，正常", en: ", normal" } : level === "warn" ? { zh: "，偏低", en: ", low" } : level === "critical" ? { zh: "，太低了，要趕快充電", en: ", too low, it needs charging soon" } : null;
    const min = Math.round(rest.ageS / 60);
    return {
      data: { volts: null, why: "servo_bus_not_held", rest_volts: rest.volts, rest_age_s: rest.ageS, level, warn_below_v: num(battery?.warn_v), refuse_below_v: num(battery?.refuse_v), measured: "median of the servos, 0.1 V steps, head relaxed (about one reading every 3 minutes)" },
      say: { zh: `舵機電池${min < 1 ? "不到 1 分鐘前" : `大約 ${min} 分鐘前`}、休息時量到 ${rest.volts.toFixed(1)} 伏${word?.zh ?? ""}`, en: `the servo battery read ${rest.volts.toFixed(1)} volts at rest ${min < 1 ? "less than a minute" : `about ${min} minute${min === 1 ? "" : "s"}`} ago${word?.en ?? ""}` },
    };
  }
  if (volts === null) {
    // 讀不到時鴨子會保留已經成立的警示等級（battery_watch.py）：照說，但標明是上次量到的。
    const held: Say | null = level === "warn" ? { zh: "，上次量到時偏低", en: "; it was low when last measured" } : level === "critical" ? { zh: "，上次量到時太低，鴨子已經停止動作", en: "; it was too low when last measured and the duck has stopped moving" } : null;
    return {
      data: { volts: null, why: "servo_bus_not_held", level_when_last_measured: level },
      say: { zh: `舵機電池現在讀不到（${rest ? "休息時的讀值太舊了" : "頭放鬆休息時量不到"}）${held?.zh ?? ""}`, en: `the servo battery cannot be read right now (${rest ? "the last reading taken at rest is too old" : "it is not measured while the head is relaxed"})${held?.en ?? ""}` },
    };
  }
  const v = round1(volts);
  const age = ageOf(battery?.reading_age_s, sinceStateS);
  const limits = { warn_below_v: num(battery?.warn_v), refuse_below_v: num(battery?.refuse_v), age_s: age, measured: "median of the servos, 0.1 V steps, under load" };
  if (!isCurrent(age)) {
    return {
      data: { volts: null, why: age === null ? "reading_age_unknown" : "reading_old", last_known_volts: v, level_when_last_measured: level, ...limits },
      say: age === null
        ? { zh: `舵機電池最後量到 ${v.toFixed(1)} 伏，鴨子沒說是多久前量的`, en: `the servo battery last read ${v.toFixed(1)} volts; the duck does not say how long ago` }
        : { zh: `舵機電池 ${Math.round(age)} 秒前量到 ${v.toFixed(1)} 伏，不是現在的值`, en: `the servo battery read ${v.toFixed(1)} volts ${Math.round(age)} seconds ago, which is not a current value` },
    };
  }
  const word: Say | null = level === "ok" ? { zh: "正常", en: "normal" } : level === "warn" ? { zh: "偏低", en: "low" } : level === "critical" ? { zh: "太低了，鴨子已經停止動作，要趕快充電", en: "too low, the duck has stopped moving and needs charging soon" } : null;
  return {
    data: { volts: v, level, ...limits },
    say: { zh: `舵機電池 ${v.toFixed(1)} 伏${word ? `，${word.zh}` : ""}`, en: `servo battery ${v.toFixed(1)} volts${word ? `, ${word.en}` : ""}` },
  };
}

function piPart(pi: PiPower | undefined, none: NoState, sinceStateS: number): { data: Record<string, unknown>; say: Say } {
  const fixed = { volts: null, volts_why: "a Raspberry Pi 4 has no input voltage reading, only undervoltage flags" };
  if (none) return { data: { ...fixed, why: none.code }, say: { zh: "Pi 的供電狀態讀不到", en: "the Pi's power state cannot be read" } };
  if (!pi) return { data: { ...fixed, why: "not_reported" }, say: { zh: "鴨子沒有回報 Pi 的供電狀態", en: "the duck does not report the Pi's power state" } };
  const now = pi.undervoltage_now ?? null;
  const boot = pi.undervoltage_since_boot ?? null;
  const supply = pi.supply ?? "unknown";
  const age = ageOf(pi.age_s, sinceStateS);
  const old = (now !== null || boot !== null) && !isCurrent(age);
  const whenZh = age === null ? "鴨子沒說是多久前讀的" : `是 ${Math.round(age)} 秒前讀的`;
  const whenEn = age === null ? "the duck does not say when the Pi's power was read" : `the Pi's power was read ${Math.round(age)} seconds ago`;
  const flags: Say =
    old ? { zh: `Pi 的供電狀態${whenZh}，當時${now === true ? "供電不足（欠壓）" : boot === true ? "開機以來欠壓過" : "沒有欠壓"}，不知道現在`, en: `${whenEn}; ${now === true ? "it was undervolted then" : boot === true ? "it had been undervolted since it started" : "it was not undervolted then"}, and its present state is not known` }
    : now === true ? { zh: "Pi 現在供電不足（欠壓）", en: "the Pi is undervolted right now" }
    : boot === true ? { zh: now === false ? "Pi 現在沒有欠壓，但開機以來欠壓過" : "Pi 開機以來欠壓過，現在的狀態讀不到", en: now === false ? "the Pi is not undervolted now but has been since it started" : "the Pi has been undervolted since it started; its present state cannot be read" }
    : now === false ? { zh: boot === false ? "Pi 開機以來沒有欠壓" : "Pi 現在沒有欠壓", en: boot === false ? "the Pi has not been undervolted since it started" : "the Pi is not undervolted right now" }
    : { zh: "Pi 的供電狀態讀不到", en: "the Pi's power state cannot be read" };
  const extra: Say = supply === "separate_unmetered" ? { zh: "，它自己的電池沒有量測", en: ", and its own battery is not measured" } : { zh: "", en: "" };
  // 太舊時「現在」的旗標不給值，免得被當成現況。
  const flagData = old
    ? { undervoltage_now: null, throttled_now: null, why: age === null ? "reading_age_unknown" : "reading_old", when_last_read: { undervoltage: now, throttled: pi.throttled_now ?? null } }
    : { undervoltage_now: now, throttled_now: pi.throttled_now ?? null };
  return {
    data: { ...fixed, ...flagData, undervoltage_since_boot: boot, throttled_since_boot: pi.throttled_since_boot ?? null, age_s: age, supply },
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

function chargingPart(battery: BatteryState | undefined, none: NoState, plug: PlugView | null): { data: Record<string, unknown>; say: Say } {
  // 有沒有在充電只看鴨子的判斷；鴨子不知道時只說插座的事實：有沒有在供電，不等於鴨子有沒有在充電。
  const duck = none ? null : (battery?.charging ?? null);
  const plugOffOrIdle = plug?.state === "idle" || plug?.state === "plug_off";
  const charging = duck;
  const why = charging !== null ? null : none ? none.code : !plug && !battery?.charging_why ? "monitor_off" : whyCode(battery?.charging_why);
  const watts = plug?.watts ?? null;
  const wattsZh = plug?.state === "drawing" && watts !== null ? `，插座大約 ${Math.round(watts)} 瓦` : "";
  const wattsEn = plug?.state === "drawing" && watts !== null ? `, about ${Math.round(watts)} watts at the plug` : "";
  const noPlugZh = plug ? "現在沒有充電座插座的讀值" : "沒有開充電座插座的監看";
  const noPlugEn = plug ? "has no dock plug reading right now" : "is not monitoring the dock plug";
  let say: Say;
  // 兩邊時間差造成的不一致（鴨子還沒收到新讀值）：不挑一邊說死。
  if (charging === true && plugOffOrIdle) say = { zh: "鴨子說在充電，但充電座插座現在沒有在供電，還不確定", en: "the duck says it is charging, but the dock plug is not supplying power now, so this is uncertain" };
  else if (charging === false && plug?.state === "drawing") say = { zh: `鴨子說沒在充電，但充電座插座有在供電${wattsZh}，還不確定`, en: `the duck says it is not charging, but the dock plug is supplying power${wattsEn}, so this is uncertain` };
  else if (charging === true && plug?.state === "foreign_load") say = { zh: "鴨子說在充電，但充電座插座的功率太大，不像鴨子，還不確定", en: "the duck says it is charging, but the dock plug draws too much power to be the duck, so this is uncertain" };
  else if (charging === true && plug?.state === "drawing") say = { zh: `充電座有在供電，應該在充電${wattsZh}`, en: `the dock is supplying power, so it should be charging${wattsEn}` };
  else if (charging === false && plug?.state === "foreign_load") say = { zh: "鴨子判斷沒有在充電；充電座插座的功率太大，不像鴨子", en: "the duck judges that it is not charging; the dock plug draws too much power to be the duck" };
  // Nous 手上沒有可用的插座讀值：只轉述鴨子的判斷，不說充電座有沒有在供電。
  else if (duck !== null && !plugOffOrIdle) say = duck ? { zh: `鴨子判斷在充電，但 Nous ${noPlugZh}，沒辦法核對`, en: `the duck judges that it is charging, but Nous ${noPlugEn} and cannot check` } : { zh: `鴨子判斷沒有在充電，但 Nous ${noPlugZh}，沒辦法核對`, en: `the duck judges that it is not charging, but Nous ${noPlugEn} and cannot check` };
  else if (charging === false) say = plug?.state === "plug_off" ? { zh: "現在沒有在充電，充電座那顆插座是關的", en: "it is not charging; the dock's plug is off" } : { zh: "現在沒有在充電", en: "it is not charging" };
  else if (plugOffOrIdle) say = plug?.state === "plug_off" ? { zh: "充電座現在沒有在供電，那顆插座是關的", en: "the dock is not supplying power now; its plug is off" } : { zh: "充電座現在沒有在供電", en: "the dock is not supplying power now" };
  else if (plug?.state === "drawing") say = { zh: `充電座插座有在供電${wattsZh}，但不確定鴨子有沒有在充電（${WHY[why!]!.zh}）`, en: `the dock plug is supplying power${wattsEn}, but it is not certain the duck is charging (${WHY[why!]!.en})` };
  else say = { zh: `不知道有沒有在充電（${WHY[why!]!.zh}）`, en: `it is not known whether it is charging (${WHY[why!]!.en})` };
  return {
    data: {
      charging,
      ...(why ? { why } : {}),
      judged_by: duck !== null ? "duck" : null,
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

const DOWN_SAY: Record<DuckDown["why"], Say> = {
  low_battery_power_off: { zh: "鴨子先說電量過低要關機，之後就斷線了", en: "the duck said it would shut down because its battery was too low, and then disconnected" },
  unknown: { zh: "鴨子斷線了，原因不明", en: "the duck disconnected for an unknown reason" },
};

/** 斷線原因與時間；沒有資料時是空的，輸出和以前一樣。 */
export const disconnectData = (down: DuckDown | null): Record<string, unknown> =>
  down ? { disconnect: { why: down.why, at: local(new Date(down.at).toISOString()), ...(down.volts === null ? {} : { servo_volts_before: down.volts }), say: DOWN_SAY[down.why] } } : {};

export function batteryReport(o: BatteryReportInput): BatteryReport {
  const { snapshot, now } = o;
  const sinceStateMs = snapshot.stateAt === null ? null : Math.max(0, now - snapshot.stateAt);
  const code = !snapshot.connected ? "duck_not_connected" : snapshot.state === null || sinceStateMs === null ? "duck_no_state" : sinceStateMs > o.staleStateMs ? "duck_state_stale" : null;
  const down = snapshot.connected ? null : (o.down ?? null);
  const none: NoState = code ? { code, say: down ? DOWN_SAY[down.why] : WHY[code]! } : null;
  const duckFresh = none === null;
  const sinceStateS = (sinceStateMs ?? 0) / 1000;
  const state = snapshot.state;
  const plug = plugView(o.plug, now);
  const servo = servoPart(state?.battery, none, sinceStateS);
  const pi = piPart(state?.pi_power, none, sinceStateS);
  const charge = chargingPart(state?.battery, none, plug);
  const shared = duckFresh && state?.pi_power?.supply === "shared_servo_battery";
  const last = o.plug?.charging.last() ?? null;
  const week = o.plug?.charging.summary(7) ?? null;
  const since = o.plug?.charging.since ?? null;
  // 沒有現況時，最後一次的電壓只附在旁邊，標明多久以前（含鴨子當時就已經多舊），不放進 volts。
  const old = duckFresh ? null : num(state?.battery?.source === "none" ? null : state?.battery?.voltage_v);
  const oldRest = duckFresh || old !== null ? null : restReading(state?.battery, sinceStateS);
  return {
    duckFresh,
    connected: snapshot.connected,
    plugKnown: plug !== null && plug.state !== "unknown",
    data: {
      connected: snapshot.connected,
      ...disconnectData(down),
      say: { zh: `${[servo.say.zh, pi.say.zh, charge.say.zh].join("；")}。`, en: `${[servo.say.en, pi.say.en, charge.say.en].join("; ")}.` },
      servo_battery: { ...servo.data, ...(old !== null && snapshot.stateAt !== null ? { last_known_volts: round1(old), last_known_age_s: ageOf(state?.battery?.reading_age_s, sinceStateS), last_report_age_s: round1(sinceStateS) } : {}), ...(oldRest ? { last_known_volts: oldRest.volts, last_known_age_s: oldRest.ageS, last_report_age_s: round1(sinceStateS) } : {}) },
      pi_power: { ...pi.data, ...(shared ? { note: "the Pi runs from the same battery as the servos" } : {}) },
      charging: { ...charge.data, ...(since !== null && plug?.state === "drawing" ? { plug_supplying_since: local(new Date(since).toISOString()) } : {}) },
      ...(duckFresh ? { temperature_c: { servo_max: num(state?.temperature_c?.servo_max), cpu: num(state?.temperature_c?.cpu) } } : {}),
      charge_log: o.plug ? { last: last ? lastCharge(last) : null, last_7_days: week ? { times: week.sessions, hours: round1(week.total_s / 3600) } : null, ...(week ? {} : { why: "log_unreadable" }) } : null,
    },
  };
}
