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
    status: () => ({ last, lastAtMs: last ? (o.atMs ?? NOW) : null, path: "lan", refreshesToday: 0, suspendedUntilMs: null, confirming: false, sparse: false }),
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
    expect(part(r, "servo_battery")).toMatchObject({ volts: 7.8, level: "ok", warn_below_v: 7.2, refuse_below_v: 6.6, age_s: 1 });
    expect(part(r, "charging")).toMatchObject({ charging: true, judged_by: "duck", plug: { state: "drawing", watts: 13.1, age_s: 5, source: "lan" } });
    expect(part(r, "temperature_c")).toEqual({ servo_max: 41, cpu: 55 });
  });

  it("電壓等級與太舊的讀值", () => {
    expect(say(report(snap({ ...OK_BATTERY, voltage_v: 7.1, alert_level: "warn" }, OK_PI)))).toContain("舵機電池 7.1 伏，偏低");
    expect(say(report(snap({ ...OK_BATTERY, voltage_v: 6.5, alert_level: "critical" }, OK_PI)))).toContain("6.5 伏，太低了，鴨子已經停止動作");
    expect(say(report(snap({ ...OK_BATTERY, alert_level: null, reading_age_s: 75 }, OK_PI)))).toContain("舵機電池 7.8 伏（75 秒前量的）；");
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

  it("鴨子斷線：電壓不當現況，只附最後一次與多久以前；插座照報，但供電不等於鴨子在充電", () => {
    const r = report(snap(OK_BATTERY, OK_PI, { connected: false, ageMs: 600_000 }), plug(drawing));
    expect(r).toMatchObject({ duckFresh: false, plugKnown: true });
    expect(part(r, "servo_battery")).toEqual({ volts: null, why: "duck_not_connected", last_known_volts: 7.8, last_known_age_s: 600 });
    expect(part(r, "charging")).toMatchObject({ charging: null, why: "duck_not_connected" });
    expect(say(r)).toContain("充電座插座有在供電");
    expect(say(r)).not.toContain("7.8");
    expect(r.data).not.toHaveProperty("temperature_c");
    // 連著但 state 太舊也一樣
    expect(report(snap(OK_BATTERY, OK_PI, { ageMs: 10_000 })).duckFresh).toBe(false);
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

  it("鴨子沒連線：沒有插座讀值就是失敗；有的話只報插座", async () => {
    r = await rig({ connect: false });
    expect(await r.adapter.execute(DUCK_TOOL.battery, {}, ctx())).toMatchObject({ status: "failed", reason: "unavailable", message: DUCK_TEXT.batteryUnavailable });
    const live = { ...plug(idle), status: () => ({ ...plug(idle).status(), lastAtMs: Date.now() }) };
    expect(await new DuckAdapter(r.hub, { timing: FAST, power: live }).execute(DUCK_TOOL.battery, {}, ctx())).toMatchObject({ status: "confirmed", message: DUCK_TEXT.batteryPlugOnly, data: { charging: { charging: false, judged_by: "dock_plug" } } });
  });
});
