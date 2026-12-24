import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChargingLog, CHARGING_LOG_FILE } from "../server/duck/charging-log.ts";
import type { DockPowerParams, PlugReading } from "../server/duck/dock-plug.ts";

// 驗證層級：單元測試，合成讀值（mock），暫存資料夾。沒有真的插座或鴨子。

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(start = Date.parse("2026-12-24T13:00:00Z")) {
  const dir = mkdtempSync(join(tmpdir(), "duck-charging-"));
  dirs.push(dir);
  const clock = { now: start };
  const logs: string[] = [];
  const log = new ChargingLog({ dir, now: () => clock.now, log: (l) => logs.push(l) });
  return { dir, clock, log, logs };
}

const drawing = (watts: number, age = 2, source: "lan" | "cloud" = "lan"): DockPowerParams => ({ state: "drawing", watts, plug_on: true, reading_age_s: age, source, valid_s: 90 });
const idle: DockPowerParams = { state: "idle", watts: 0, plug_on: true, reading_age_s: 2, source: "lan", valid_s: 90 };
const unknown: DockPowerParams = { state: "unknown", watts: null, plug_on: null, reading_age_s: null, source: null, why: "hub_unreachable" };
const reading = (observedAt: number, energyKwh: number | null = null): PlugReading => ({ available: true, plugOn: true, watts: null, energyKwh, ageS: 2, observedAt, source: "tuya-lan" });

/** 用 chmod 讓檔案讀不到的測試：root 不受檔案權限限制，照樣讀得到，所以略過。 */
const isRoot = process.getuid?.() === 0;

describe("ChargingLog", () => {
  it("離座後還沒過期的舊 drawing 不開新的一段；依據在離座之後的才算", () => {
    const { clock, log } = setup();
    log.observe(drawing(13), reading(1), { voltageV: 7.4 });
    clock.now += 60_000;
    expect(log.undocked({ voltageV: 7.8 })?.end_reason).toBe("undocked");
    clock.now += 10_000;
    log.observe({ ...drawing(13, 5), evidence_age_s: 40 }, reading(2), { voltageV: 7.8 }); // 兩筆依據裡舊的那筆在離座前
    expect(log.charging).toBe(false);
    clock.now += 60_000;
    log.observe({ ...drawing(13, 5), evidence_age_s: 40 }, reading(3), { voltageV: 7.8 });
    expect(log.charging).toBe(true);
    expect(log.list()).toHaveLength(1);
  });

  it("一段充電：drawing 開始、idle 結束，寫一行摘要（0600），同一筆讀值不重複算", () => {
    const { dir, clock, log } = setup();
    log.observe(drawing(13), reading(1, 1.0), { voltageV: 7.4 }, { byWindow: true });
    clock.now += 10_000;
    log.observe(drawing(13), reading(1, 1.0), { voltageV: 7.4 }); // 同一筆
    clock.now += 20_000;
    log.observe(drawing(12), reading(31, 1.004), { voltageV: 7.5 });
    clock.now += 30_000;
    const rec = log.observe(idle, reading(61, 1.006), { voltageV: 8.2 });
    expect(rec).toEqual({
      started_at: "2026-12-24T12:59:58.000Z",
      ended_at: "2026-12-24T13:00:28.000Z",
      duration_s: 30,
      end_reason: "power_dropped",
      watts_avg: 12.5,
      watts_peak: 13,
      energy_kwh: 0.004,
      samples: 2,
      max_gap_s: 30,
      source: "lan",
      confirmed_by: "dock_window",
      duck_v_start: 7.4,
      duck_v_end: 8.2,
    });
    const file = join(dir, CHARGING_LOG_FILE);
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(log.last()).toEqual(rec);
  });

  it("插座沒有累積用電就是 null，不用功率積分", () => {
    const { clock, log } = setup();
    log.observe(drawing(13), reading(1), { voltageV: null });
    clock.now += 30_000;
    const rec = log.observe({ ...idle, state: "plug_off" }, null, { voltageV: null });
    expect(rec).toMatchObject({ end_reason: "plug_off", energy_kwh: null, duck_v_start: null, confirmed_by: "plug_only" });
  });

  it("讀不到超過 10 分鐘才結束（reading_lost）；短暫讀不到不結束", () => {
    const { clock, log } = setup();
    log.observe(drawing(13), reading(1), { voltageV: 7.6 });
    clock.now += 60_000;
    expect(log.observe(unknown, null, { voltageV: 7.6 })).toBeNull();
    clock.now += 60_000;
    log.observe(drawing(13), reading(121), { voltageV: 7.7 });
    expect(log.charging).toBe(true);
    clock.now += 60_000;
    log.observe(unknown, null, { voltageV: 7.7 });
    clock.now += 10 * 60_000 + 1_000;
    expect(log.observe(unknown, null, { voltageV: null })).toMatchObject({ end_reason: "reading_lost", samples: 2 });
    expect(log.charging).toBe(false);
  });

  it("離座與 Nous 關閉", () => {
    const { clock, log } = setup();
    log.observe(drawing(13, 2, "cloud"), reading(1), { voltageV: 7.6 });
    clock.now += 300_000;
    log.observe(drawing(13, 2, "lan"), reading(301), { voltageV: 7.8 });
    expect(log.undocked({ voltageV: 7.9 })).toMatchObject({ end_reason: "undocked", source: "mixed" });
    clock.now += 60_000;
    log.observe(drawing(13), reading(400), { voltageV: 7.6 });
    expect(log.shutdown({ voltageV: null })).toMatchObject({ end_reason: "still_charging" });
    expect(log.undocked({ voltageV: null })).toBeNull();
  });

  it("沒在充時 idle／unknown 不產生紀錄", () => {
    const { log } = setup();
    expect(log.observe(idle, null, { voltageV: 7 })).toBeNull();
    expect(log.observe(unknown, null, { voltageV: 7 })).toBeNull();
    expect(log.list()).toEqual([]);
  });

  it("只留 365 天；最近 7 天的次數與總時長；讀不懂的行略過", () => {
    const { dir, clock, log } = setup();
    mkdirSync(join(dir, "duck"), { recursive: true });
    const old = { started_at: "2025-11-01T00:00:00.000Z", ended_at: "2025-11-01T03:00:00.000Z", duration_s: 10_800 };
    const week = { started_at: "2026-12-20T00:00:00.000Z", ended_at: "2026-12-20T02:00:00.000Z", duration_s: 7_200 };
    writeFileSync(join(dir, CHARGING_LOG_FILE), `${JSON.stringify(old)}\nnot json\n${JSON.stringify(week)}\n`);
    log.observe(drawing(13), reading(1), { voltageV: 7.6 });
    clock.now += 3_600_000;
    log.observe(drawing(13), reading(3601), { voltageV: 8 });
    log.observe(idle, null, { voltageV: 8.3 });
    const all = log.list()!;
    expect(all.map((r) => r.started_at)).toEqual(["2026-12-20T00:00:00.000Z", "2026-12-24T12:59:58.000Z"]);
    expect(log.summary(7)).toEqual({ sessions: 2, total_s: 7_200 + 3_600 });
  });

  /** 記一段 60 s 的充電。 */
  const oneSession = ({ clock, log }: ReturnType<typeof setup>, at: number) => {
    log.observe(drawing(13), reading(at), { voltageV: 7.6 });
    clock.now += 60_000;
    return log.observe(idle, null, { voltageV: 7.9 });
  };

  it.skipIf(isRoot)("讀不到舊紀錄：不覆蓋，新的一段加在後面，記一次 log；list／summary 是 null 不是「沒有紀錄」", () => {
    const s = setup();
    const file = join(s.dir, CHARGING_LOG_FILE);
    expect(oneSession(s, 1)).not.toBeNull();
    const before = readFileSync(file, "utf8");
    chmodSync(file, 0o200); // 寫得進去、讀不到
    expect(s.log.list()).toBeNull();
    expect(s.log.summary()).toBeNull();
    s.clock.now += 60_000;
    expect(oneSession(s, 200)).not.toBeNull();
    chmodSync(file, 0o600);
    const after = readFileSync(file, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(s.log.list()).toHaveLength(2);
    expect(s.logs.filter((l) => l.includes("讀不到舊紀錄"))).toHaveLength(1);
  });

  it.skipIf(isRoot)("讀不到也寫不進去：舊檔原封不動，記 log", () => {
    const s = setup();
    const file = join(s.dir, CHARGING_LOG_FILE);
    oneSession(s, 1);
    const before = readFileSync(file, "utf8");
    chmodSync(file, 0o000);
    s.clock.now += 60_000;
    oneSession(s, 200);
    chmodSync(file, 0o600);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(s.logs.some((l) => l.includes("寫入失敗"))).toBe(true);
  });

  it("既有檔案的權限比較寬：寫入後收回 0600，內容還在", () => {
    const s = setup();
    const file = join(s.dir, CHARGING_LOG_FILE);
    oneSession(s, 1);
    chmodSync(file, 0o644);
    s.clock.now += 60_000;
    oneSession(s, 200);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(s.log.list()).toHaveLength(2);
  });

  it("讀不懂的行留在檔案裡（清過期紀錄時也留），寫到一半的行不會和新的一筆黏在一起", () => {
    const s = setup();
    const file = join(s.dir, CHARGING_LOG_FILE);
    mkdirSync(join(s.dir, "duck"), { recursive: true });
    const old = JSON.stringify({ started_at: "2025-11-01T00:00:00.000Z", ended_at: "2025-11-01T03:00:00.000Z", duration_s: 10_800 });
    writeFileSync(file, `${old}\nnot json\n{"started_at":"2026-12-2`);
    oneSession(s, 1);
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    expect(lines.slice(0, 2)).toEqual(["not json", '{"started_at":"2026-12-2']);
    expect(lines).toHaveLength(3);
    expect(s.log.list()).toHaveLength(1);
  });

  it("插座上換成別的大用電：結束原因是 foreign_load，不是 power_dropped", () => {
    const { clock, log } = setup();
    log.observe(drawing(13), reading(1), { voltageV: 7.6 });
    clock.now += 30_000;
    expect(log.observe({ ...idle, state: "foreign_load", watts: 25 }, null, { voltageV: 7.7 })).toMatchObject({ end_reason: "foreign_load" });
  });

  it("只是保留前一個分類的 drawing 不開新的一段，也不延長、不算進平均瓦數", () => {
    const { clock, log } = setup();
    log.observe(drawing(0), reading(1), { voltageV: 7.6 }, { held: true });
    expect(log.charging).toBe(false);
    log.observe(drawing(13), reading(31), { voltageV: 7.6 });
    clock.now += 30_000;
    log.observe(drawing(13), reading(61), { voltageV: 7.6 });
    clock.now += 30_000;
    log.observe(drawing(0), reading(91), { voltageV: 7.6 }, { held: true });
    clock.now += 30_000;
    expect(log.observe(idle, reading(121), { voltageV: 7.7 })).toMatchObject({ duration_s: 30, watts_avg: 13, samples: 2 });
  });

  it("紀錄裡沒有設備 ID 或名稱的欄位", () => {
    const { clock, log } = setup();
    log.observe(drawing(13), reading(1), { voltageV: 7.6 });
    clock.now += 30_000;
    const rec = log.observe(idle, null, { voltageV: 7.6 })!;
    expect(Object.keys(rec).sort()).toEqual(
      ["confirmed_by", "duck_v_end", "duck_v_start", "duration_s", "end_reason", "ended_at", "energy_kwh", "max_gap_s", "samples", "source", "started_at", "watts_avg", "watts_peak"].sort(),
    );
  });
});
