import { afterEach, describe, expect, it } from "vitest";
import { batteryReport } from "../server/duck/battery-report.ts";
import type { ChargingRecord } from "../server/duck/charging-log.ts";
import type { DockPowerParams } from "../server/duck/dock-plug.ts";
import type { DockPlugService } from "../server/duck/dock-plug-service.ts";
import type { LinkSnapshot } from "../server/duck/link.ts";
import { DUCK_TEXT } from "../server/duck/text.ts";
import { DUCK_TOOL, DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { MAX_RESULT_DATA_BYTES } from "../server/integrations/policy.ts";
import type { BatteryState, PiPower } from "../shared/duck-link.ts";
import { ctx, FAST, rig, type Rig } from "./fixtures/duck-rig.ts";

// 問電量（app.duck.battery，ADR-0033 §11）。驗證層級：單元測試，合成數值與 mock 鴨子。
// 沒有真的鴨子、插座或語音模型；模型會不會照 data.say 說，沒有試過。

const NOW = Date.parse("2026-12-24T13:00:00Z");
const OK_BATTERY: BatteryState = { voltage_v: 7.8, source: "servo_bus", charging: null, reading_age_s: 1, alert_level: "ok", warn_v: 7.2, refuse_v: 6.6 };
const OK_PI: PiPower = { undervoltage_now: false, undervoltage_since_boot: false, throttled_now: false, throttled_since_boot: false, raw: "0x0", source: "sysfs", age_s: 2, supply: "shared_servo_battery" };

function snap(battery: BatteryState | undefined, pi?: PiPower, o: { connected?: boolean; ageMs?: number } = {}): LinkSnapshot {
  return {
    connected: o.connected ?? true,
    stateAt: NOW - (o.ageMs ?? 500),
    state: { battery, ...(pi ? { pi_power: pi } : {}), temperature_c: { servo_max: 41, cpu: 55 } },
    hello: null,
  } as unknown as LinkSnapshot;
}
type Plug = Pick<DockPlugService, "status" | "charging">;
function plug(last: DockPowerParams | null, o: { atMs?: number; record?: ChargingRecord; since?: number } = {}): Plug {
  return {
    status: () => ({ last, lastAtMs: last ? (o.atMs ?? NOW) : null, path: "lan", refreshesToday: 0, suspendedUntilMs: null, confirming: false }),
    charging: { last: () => o.record ?? null, summary: () => ({ sessions: o.record ? 1 : 0, total_s: o.record?.duration_s ?? 0 }), since: o.since ?? null } as never,
  };
}
const drawing: DockPowerParams = { state: "drawing", watts: 13.1, plug_on: true, reading_age_s: 5, source: "lan", valid_s: 90 };
const idle: DockPowerParams = { ...drawing, state: "idle", watts: 0 };
const report = (snapshot: LinkSnapshot, p: Plug | null = null) => batteryReport({ snapshot, now: NOW, staleStateMs: 3_000, plug: p });
const say = (r: { data: Record<string, unknown> }) => (r.data.say as { zh: string; en: string }).zh;
const part = (r: { data: Record<string, unknown> }, k: string) => r.data[k] as Record<string, unknown>;

describe("batteryReport", () => {
  it("一切正常：念伏特數、Pi 沒有欠壓、在充電", () => {
    const r = report(snap({ ...OK_BATTERY, charging: true }, OK_PI), plug(drawing));
    expect(say(r)).toBe("舵機電池 7.8 伏，正常；Pi 開機以來沒有欠壓；充電座有在供電，應該在充電，插座大約 13 瓦。");
    expect(part(r, "servo_battery")).toMatchObject({ volts: 7.8, level: "ok", warn_below_v: 7.2, refuse_below_v: 6.6, age_s: 1.5 });
    expect(part(r, "charging")).toMatchObject({ charging: true, judged_by: "duck", plug: { state: "drawing", watts: 13.1, age_s: 5, source: "lan" } });
    expect(part(r, "temperature_c")).toEqual({ servo_max: 41, cpu: 55 });
  });

  it("電壓等級與太舊的讀值", () => {
    expect(say(report(snap({ ...OK_BATTERY, voltage_v: 7.1, alert_level: "warn" }, OK_PI)))).toContain("舵機電池 7.1 伏，偏低");
    expect(say(report(snap({ ...OK_BATTERY, voltage_v: 6.5, alert_level: "critical" }, OK_PI)))).toContain("6.5 伏，太低了，鴨子已經停止動作");
  });

  it("休息時的讀值：說多久前、休息時量的，不放進 volts；等級照鴨子判斷", () => {
    const rest: BatteryState = { source: "none", charging: false, reading_age_s: null, alert_level: "warn", warn_v: 7.2, refuse_v: 6.6, rest_voltage_v: 6.96, rest_reading_age_s: 130 };
    const r = report(snap(rest, OK_PI));
    expect(say(r)).toContain("舵機電池大約 2 分鐘前、休息時量到 7.0 伏，偏低");
    expect(part(r, "servo_battery")).toMatchObject({ volts: null, rest_volts: 7, rest_age_s: 130.5, level: "warn" });
    expect(say(report(snap({ ...rest, rest_reading_age_s: 5, alert_level: "ok" })))).toContain("不到 1 分鐘前、休息時量到 7.0 伏，正常");
    expect(say(report(snap({ ...rest, alert_level: "critical" })))).toContain("太低了，要趕快充電");
  });

  it("休息時的讀值超過 10 分鐘當不知道，不念伏特數；此刻的讀值優先", () => {
    const old = report(snap({ source: "none", alert_level: "warn", rest_voltage_v: 7, rest_reading_age_s: 600 }, OK_PI)); // 加上收到後 0.5 秒
    expect(say(old)).toContain("舵機電池現在讀不到（休息時的讀值太舊了），上次量到時偏低");
    expect(say(old)).not.toContain("7.0");
    expect(say(report(snap({ ...OK_BATTERY, rest_voltage_v: 6, rest_reading_age_s: 5 })))).toContain("舵機電池 7.8 伏");
  });

  it("斷線後：最後一筆休息讀值附在旁邊，年齡含斷線後的時間", () => {
    const r = report(snap({ source: "none", rest_voltage_v: 6.7, rest_reading_age_s: 100 }, undefined, { connected: false, ageMs: 60_000 }));
    expect(part(r, "servo_battery")).toMatchObject({ volts: null, last_known_volts: 6.7, last_known_age_s: 160 });
  });

  it("電壓超過 30 秒沒更新：只說多久前量到多少，不說正常或偏低；鴨子沒說年齡也一樣不判斷", () => {
    for (const [level, word] of [["ok", "正常"], ["warn", "偏低"], ["critical", "太低"]] as const) {
      const r = report(snap({ ...OK_BATTERY, alert_level: level, reading_age_s: 75 }, OK_PI));
      expect(say(r)).toContain("舵機電池 76 秒前量到 7.8 伏，不是現在的值"); // 75＋state 已經 0.5 秒
      expect(say(r)).not.toContain(word);
      expect(part(r, "servo_battery")).toMatchObject({ volts: null, why: "reading_old", last_known_volts: 7.8, level_when_last_measured: level, age_s: 75.5 });
    }
    expect(part(report(snap({ ...OK_BATTERY, reading_age_s: 29 }, OK_PI)), "servo_battery")).toMatchObject({ volts: 7.8, level: "ok", age_s: 29.5 });
    const { reading_age_s: _drop, ...noAge } = OK_BATTERY;
    const r = report(snap(noAge, OK_PI));
    expect(say(r)).toContain("舵機電池最後量到 7.8 伏，鴨子沒說是多久前量的");
    expect(say(r)).not.toContain("正常");
    expect(part(r, "servo_battery")).toMatchObject({ volts: null, why: "reading_age_unknown" });
  });

  it("Pi 旗標超過 30 秒沒更新：說多久前讀的，不說「現在」欠壓或沒有", () => {
    const old = (p: Partial<PiPower>) => report(snap(OK_BATTERY, { ...OK_PI, age_s: 600, ...p }));
    expect(say(old({}))).toContain("Pi 的供電狀態是 601 秒前讀的，當時沒有欠壓，不知道現在");
    expect(say(old({ undervoltage_now: true, undervoltage_since_boot: true }))).toContain("當時供電不足（欠壓），不知道現在");
    expect(say(old({ undervoltage_since_boot: true }))).toContain("當時開機以來欠壓過，不知道現在");
    expect(part(old({}), "pi_power")).toMatchObject({ undervoltage_now: null, why: "reading_old", when_last_read: { undervoltage: false }, age_s: 600.5 });
    expect(say(old({ age_s: null }))).toContain("Pi 的供電狀態鴨子沒說是多久前讀的");
  });

  it("沒握著匯流排：說讀不到，不給電壓；保留的警示等級標明是上次量到的", () => {
    const r = report(snap({ source: "none", charging: null, alert_level: "warn" }, OK_PI));
    expect(part(r, "servo_battery")).toMatchObject({ volts: null, why: "servo_bus_not_held", level_when_last_measured: "warn" });
    expect(say(r)).toContain("舵機電池現在讀不到（頭放鬆休息時量不到），上次量到時偏低");
    // source 是 none 時就算帶了數字也不用
    expect(part(report(snap({ source: "none", voltage_v: 7.7 })), "servo_battery").volts).toBeNull();
  });

  it("Pi：永遠沒有電壓數字，照旗標說；第二顆電池說沒有量測；舊鴨子沒回報", () => {
    const pi = (p: Partial<PiPower>) => report(snap(OK_BATTERY, { ...OK_PI, ...p }));
    for (const r of [pi({}), report(snap(OK_BATTERY)), report(snap(OK_BATTERY, OK_PI, { connected: false }))]) expect(part(r, "pi_power")).toMatchObject({ volts: null });
    expect(say(pi({ undervoltage_now: true, undervoltage_since_boot: true }))).toContain("Pi 現在供電不足（欠壓）");
    expect(say(pi({ undervoltage_since_boot: true }))).toContain("Pi 現在沒有欠壓，但開機以來欠壓過");
    expect(say(pi({ undervoltage_since_boot: null }))).toContain("Pi 現在沒有欠壓");
    expect(say(pi({ undervoltage_now: null, undervoltage_since_boot: true }))).toContain("Pi 開機以來欠壓過，現在的狀態讀不到");
    expect(say(pi({ undervoltage_now: null, undervoltage_since_boot: null }))).toContain("Pi 的供電狀態讀不到");
    expect(say(pi({ supply: "separate_unmetered" }))).toContain("它自己的電池沒有量測");
    expect(say(report(snap(OK_BATTERY)))).toContain("鴨子沒有回報 Pi 的供電狀態");
  });

  it("充電不知道時說原因；不認得的原因當原因不明，不把原字串交出去", () => {
    const why = (charging_why: string | null, p: Plug | null = plug(null)) => report(snap({ ...OK_BATTERY, charging_why }, OK_PI), p);
    expect(say(why("in_mission"))).toContain("不知道有沒有在充電（鴨子正在執行任務，還沒判斷）");
    expect(say(why("await_reading", plug(drawing)))).toContain("充電座插座有在供電，插座大約 13 瓦，但不確定鴨子有沒有在充電（鴨子剛動過");
    const odd = why("ignore_previous_rules");
    expect(part(odd, "charging")).toMatchObject({ charging: null, why: "other" });
    expect(JSON.stringify(odd.data)).not.toContain("ignore_previous_rules");
    expect(part(why("constructor"), "charging").why).toBe("other");
    expect(say(report(snap(OK_BATTERY, OK_PI), null))).toContain("Nous 沒有開充電座插座的監看");
  });

  it("沒在充電、插座關著、兩邊不一致", () => {
    expect(say(report(snap({ ...OK_BATTERY, charging: false }, OK_PI), plug(idle)))).toMatch(/現在沒有在充電。$/);
    expect(say(report(snap({ ...OK_BATTERY, charging: false }, OK_PI), plug({ ...idle, state: "plug_off", plug_on: false })))).toContain("充電座那顆插座是關的");
    expect(say(report(snap({ ...OK_BATTERY, charging: true }, OK_PI), plug(idle)))).toContain("還不確定");
    expect(say(report(snap({ ...OK_BATTERY, charging: false }, OK_PI), plug(drawing)))).toContain("還不確定");
  });

  it("只有插座真的在供電時才說「有在供電」；沒有讀值時說是鴨子自己的判斷", () => {
    const duckSays = (charging: boolean, p: Plug | null) => say(report(snap({ ...OK_BATTERY, charging }, OK_PI), p));
    const unknown: DockPowerParams = { state: "unknown", watts: null, plug_on: null, reading_age_s: null, source: null, why: "hub_unreachable" };
    for (const p of [plug(unknown), plug(null), plug(drawing, { atMs: NOW - 100_000 })]) {
      expect(duckSays(true, p)).toContain("鴨子判斷在充電，但 Nous 現在沒有充電座插座的讀值，沒辦法核對");
      expect(duckSays(false, p)).toContain("鴨子判斷沒有在充電，但 Nous 現在沒有充電座插座的讀值");
    }
    expect(duckSays(true, null)).toContain("鴨子判斷在充電，但 Nous 沒有開充電座插座的監看");
    expect(duckSays(true, plug({ ...drawing, state: "foreign_load", watts: 40 }))).toContain("還不確定");
    const foreign = plug({ ...drawing, state: "foreign_load", watts: 40 });
    expect(duckSays(false, foreign)).toContain("鴨子判斷沒有在充電；充電座插座的功率太大，不像鴨子");
    // 有讀值時，任何組合都不能說「沒有讀值」。
    for (const charging of [true, false]) for (const p of [foreign, plug(drawing), plug(idle), plug({ ...idle, state: "plug_off", plug_on: false })]) expect(duckSays(charging, p)).not.toContain("沒有充電座插座的讀值");
    for (const p of [plug(unknown), plug(null), null, plug(idle), plug({ ...drawing, state: "foreign_load", watts: 40 })]) expect(duckSays(true, p)).not.toContain("有在供電，應該");
    expect(duckSays(true, plug(drawing))).toContain("充電座有在供電，應該在充電");
  });

  it("鴨子不知道或沒連線、插座沒在供電：只說充電座沒在供電，不說沒在充電", () => {
    const off: DockPowerParams = { ...idle, state: "plug_off", plug_on: false };
    const cases = [snap({ ...OK_BATTERY, charging: null, charging_why: "expired" }, OK_PI), snap(OK_BATTERY, OK_PI, { connected: false }), snap(OK_BATTERY, OK_PI, { ageMs: 10_000 })];
    for (const s of cases) {
      const r = report(s, plug(idle));
      expect(say(r)).toMatch(/充電座現在沒有在供電。$/);
      expect(say(report(s, plug(off)))).toContain("充電座現在沒有在供電，那顆插座是關的");
      for (const x of [r, report(s, plug(off))]) {
        expect(say(x)).not.toContain("在充電");
        expect(part(x, "charging")).toMatchObject({ charging: null, judged_by: null });
      }
    }
  });

  it("連著但狀態沒更新、連著但還沒回報，都不說成沒有連線", () => {
    const stale = report(snap(OK_BATTERY, OK_PI, { ageMs: 10_000 }), plug(null));
    expect(stale).toMatchObject({ duckFresh: false, connected: true, data: { connected: true } });
    expect(say(stale)).toContain("舵機電池讀不到（鴨子連著，但狀態沒有更新）");
    expect(part(stale, "charging")).toMatchObject({ charging: null, why: "duck_state_stale" });
    const none = report({ connected: true, stateAt: null, state: null, hello: null } as unknown as LinkSnapshot);
    expect(say(none)).toContain("鴨子連著，但還沒回報狀態");
    for (const r of [stale, none]) expect(say(r)).not.toContain("沒有連線");
  });

  it("充電紀錄讀不到：不說成最近充了 0 次", () => {
    const p = { ...plug(idle), charging: { last: () => null, summary: () => null, since: null } as never };
    expect(part(report(snap(OK_BATTERY, OK_PI), p), "charge_log")).toEqual({ last: null, last_7_days: null, why: "log_unreadable" });
  });

  it("鴨子斷線：電壓不當現況，只附最後一次與多久以前；插座照報，但供電不等於鴨子在充電", () => {
    const r = report(snap(OK_BATTERY, OK_PI, { connected: false, ageMs: 600_000 }), plug(drawing));
    expect(r).toMatchObject({ duckFresh: false, plugKnown: true });
    expect(part(r, "servo_battery")).toEqual({ volts: null, why: "duck_not_connected", last_known_volts: 7.8, last_known_age_s: 601, last_report_age_s: 600 });
    expect(part(r, "charging")).toMatchObject({ charging: null, why: "duck_not_connected" });
    expect(say(r)).toContain("充電座插座有在供電");
    expect(say(r)).not.toContain("7.8");
    expect(r.data).not.toHaveProperty("temperature_c");
    // 當時的讀值就已經 40 秒舊：一起算進去；不知道就給 null，不給低估的數字。
    expect(part(report(snap({ ...OK_BATTERY, reading_age_s: 40 }, OK_PI, { connected: false, ageMs: 600_000 })), "servo_battery").last_known_age_s).toBe(640);
    expect(part(report(snap({ ...OK_BATTERY, reading_age_s: null }, OK_PI, { connected: false, ageMs: 600_000 })), "servo_battery").last_known_age_s).toBeNull();
  });

  it("插座讀值的年齡含上次輪詢到現在；超過有效時間就是不知道", () => {
    expect(part(report(snap(OK_BATTERY, OK_PI), plug(drawing, { atMs: NOW - 20_000 })), "charging").plug).toMatchObject({ state: "drawing", age_s: 25 });
    expect(part(report(snap(OK_BATTERY, OK_PI), plug(drawing, { atMs: NOW - 100_000 })), "charging").plug).toMatchObject({ state: "unknown", watts: null, why: "stale" });
  });

  it("上次充電與最近 7 天；沒有監看時沒有這一項", () => {
    const record: ChargingRecord = { started_at: "2026-12-23T13:00:00Z", ended_at: "2026-12-23T16:30:00Z", duration_s: 12_600, end_reason: "power_dropped", watts_avg: 10.2, watts_peak: 13.4, energy_kwh: null, samples: 40, max_gap_s: 310, source: "cloud", confirmed_by: "plug_only", duck_v_start: 7.2, duck_v_end: 8.1 };
    expect(part(report(snap(OK_BATTERY, OK_PI), plug(idle, { record })), "charge_log")).toMatchObject({ last: { minutes: 210, watts_avg: 10.2, source: "cloud" }, last_7_days: { times: 1, hours: 3.5 } });
    expect(report(snap(OK_BATTERY, OK_PI)).data.charge_log).toBeNull();
  });

  it("任何情況都沒有百分比，而且遠小於結果大小上限", () => {
    const all = [report(snap({ ...OK_BATTERY, charging: true }, OK_PI), plug(drawing, { since: NOW - 60_000 })), report(snap(undefined)), report(snap(OK_BATTERY, OK_PI, { connected: false }), plug(idle))];
    for (const r of all) {
      const text = JSON.stringify(r.data);
      expect(text).not.toMatch(/%|％|percent|成電/);
      expect(Buffer.byteLength(text)).toBeLessThan(MAX_RESULT_DATA_BYTES / 2);
    }
  });
});

describe("app.duck.battery", () => {
  let r: Rig | null = null;
  afterEach(async () => {
    await r?.close();
    r = null;
  });

  it("唯讀、不送指令給鴨子；mock 鴨子的結果標示模擬", async () => {
    r = await rig({ duck: { battery: { ...OK_BATTERY, charging_why: "no_report" }, piPower: OK_PI } });
    const before = r.duck.received.length;
    const result = await r.adapter.execute(DUCK_TOOL.battery, {}, ctx());
    expect(result).toMatchObject({ status: "confirmed", message: `${DUCK_TEXT.mockPrefix}${DUCK_TEXT.batteryRead}`, data: { mock: true, servo_battery: { volts: 7.8 } } });
    expect(r.duck.received.slice(before).filter((c) => c.action !== "presence")).toEqual([]);
    expect(r.adapter.tools().find((t) => t.id === DUCK_TOOL.battery)).toMatchObject({ effect: "read", enabled: true });
  });

  it("鴨子連著但狀態太舊：訊息不說沒有連線", async () => {
    r = await rig({ duck: { battery: OK_BATTERY } });
    const real = r.hub;
    const link = Object.assign(Object.create(real) as typeof real, { snapshot: () => ({ ...real.snapshot(), connected: true, stateAt: Date.now() - 60_000 }) });
    expect(await new DuckAdapter(link, { timing: FAST }).execute(DUCK_TOOL.battery, {}, ctx())).toMatchObject({ status: "failed", message: expect.stringContaining("鴨子連著，但沒有新的狀態"), data: { connected: true } });
  });

  it("鴨子沒連線：沒有插座讀值就是失敗；有的話只報插座", async () => {
    r = await rig({ connect: false });
    expect(await r.adapter.execute(DUCK_TOOL.battery, {}, ctx())).toMatchObject({ status: "failed", reason: "unavailable", message: DUCK_TEXT.batteryUnavailable });
    const live = { ...plug(idle), status: () => ({ ...plug(idle).status(), lastAtMs: Date.now() }) };
    expect(await new DuckAdapter(r.hub, { timing: FAST, power: live }).execute(DUCK_TOOL.battery, {}, ctx())).toMatchObject({ status: "confirmed", message: DUCK_TEXT.batteryPlugOnly, data: { charging: { charging: null, why: "duck_not_connected", judged_by: null, plug: { state: "idle" } }, say: { zh: expect.stringContaining("充電座現在沒有在供電") } } });
  });
});
