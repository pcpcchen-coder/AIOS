import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../server/config.ts";
import { batteryReport } from "../server/duck/battery-report.ts";
import type { DuckNotification } from "../server/duck/errand-reporter.ts";
import type { LinkChange, LinkSnapshot } from "../server/duck/link.ts";
import { DUCK_POWER_NOTES as N, DuckPowerNotifier, EVENT_VOLTAGE_MS, LOW_HOLD_MS, LOW_RESET_MS, LOW_UNKNOWN_HOLD_MS, plainNotify, POWER_OFF_EXTRA_MS } from "../server/duck/power-notify.ts";
import { macNotifier, type RunFile } from "../server/mac-notify.ts";
import { DUCK_TOOL, DuckAdapter } from "../server/integrations/adapters/duck.ts";
import type { BatteryState, EventMessage, StateMessage } from "../shared/duck-link.ts";
import { ctx, FAST, rig, until, type Rig } from "./fixtures/duck-rig.ts";

// 鴨子電量過低的 Mac 通知。驗證層級：單元測試，假連線、mock 鴨子、合成電壓；沒有真的跳過 macOS 通知。

const LOW: BatteryState = { source: "none", charging: false, alert_level: "warn", reading_age_s: null };

function setup(o: { show?: boolean; mock?: boolean } = {}) {
  let now = 1_000_000;
  let accept = true;
  const shown: DuckNotification[] = [];
  const logs: string[] = [];
  const snap = { connected: true, state: null, stateAt: null, hello: o.mock ? { mock: true } : null } as unknown as LinkSnapshot;
  const on = { state: (_: StateMessage) => {}, event: (_: EventMessage) => {}, link: (_: LinkChange) => {} };
  const n = new DuckPowerNotifier({
    link: {
      snapshot: () => snap,
      onState: (l) => ((on.state = l), () => {}),
      onEvent: (l) => ((on.event = l), () => {}),
      onLink: (l) => ((on.link = l), () => {}),
    },
    now: () => now,
    tickMs: 0,
    log: (l) => logs.push(l),
    ...(o.show === false ? {} : { show: async (note) => (shown.push(note), accept) }),
  });
  let battery: BatteryState | undefined;
  /** 每秒一則 state，走 ms 毫秒。 */
  const run = async (ms: number, b: BatteryState | undefined = battery) => {
    battery = b;
    for (let t = 0; t < ms; t += 1_000) {
      now += 1_000;
      if (snap.connected && battery) {
        snap.state = { battery } as StateMessage;
        snap.stateAt = now;
        on.state(snap.state);
      }
      await n.tick();
    }
  };
  return {
    n, shown, logs, run,
    bodies: () => shown.map((s) => s.body),
    accept: (v: boolean) => (accept = v),
    event: async (data: Record<string, unknown>) => {
      on.event({ type: "event", event: "battery_low", event_id: "e1", data } as unknown as EventMessage);
      await Promise.resolve();
      await Promise.resolve();
    },
    drop: () => ((snap.connected = false), on.link({ up: false, reason: "stale" })),
    up: () => ((snap.connected = true), on.link({ up: true, hello: {} as never })),
  };
}
const OFF = { level: "critical", threshold_v: 6.6, voltage_v: 6.52, reading_age_s: 20, source: "servo_bus", action: "power_off", action_in_s: 60 };

describe("沒在充電又低電壓", () => {
  it("沒有事件也通知；同一次只通知一次，變成 critical 也不再跳", async () => {
    const r = setup();
    await r.run(LOW_HOLD_MS - 1_000, LOW);
    expect(r.shown).toEqual([]);
    await r.run(3_000);
    expect(r.shown).toEqual([{ title: N.title, body: N.low, args: [] }]);
    await r.run(600_000, { ...LOW, alert_level: "critical" });
    expect(r.shown).toHaveLength(1);
  });

  it("休息時的電壓取自事件；太舊就不顯示", async () => {
    const r = setup();
    await r.event({ level: "warn", voltage_v: 7.04, reading_age_s: 5 });
    await r.run(LOW_HOLD_MS + 2_000, LOW);
    expect(r.shown).toEqual([{ title: N.title, body: N.lowVolts, args: ["7.0"] }]);
    const old = setup();
    await old.event({ level: "warn", voltage_v: 7.04, reading_age_s: EVENT_VOLTAGE_MS / 1000 });
    await old.run(LOW_HOLD_MS + 2_000, LOW);
    expect(old.bodies()).toEqual([N.low]);
  });

  it("state 有新鮮的電壓就用它", async () => {
    const r = setup();
    await r.run(LOW_HOLD_MS + 2_000, { ...LOW, source: "servo_bus", voltage_v: 7.11, reading_age_s: 1 });
    expect(r.shown[0]).toMatchObject({ body: N.lowVolts, args: ["7.1"] });
  });

  it("state 帶休息時的讀值就用它，不看事件；超過 10 分鐘不顯示", async () => {
    const r = setup();
    await r.event({ level: "warn", voltage_v: 7.1, reading_age_s: 5 });
    await r.run(LOW_HOLD_MS + 2_000, { ...LOW, rest_voltage_v: 6.9, rest_reading_age_s: 170 });
    expect(r.shown).toEqual([{ title: N.title, body: N.lowVolts, args: ["6.9"] }]);
    const old = setup();
    await old.run(LOW_HOLD_MS + 2_000, { ...LOW, rest_voltage_v: 6.9, rest_reading_age_s: 601 });
    expect(old.bodies()).toEqual([N.low]);
  });

  it("先變低、後來才停止充電：停止後才通知", async () => {
    const r = setup();
    await r.run(120_000, { ...LOW, charging: true });
    expect(r.shown).toEqual([]);
    await r.run(LOW_HOLD_MS + 2_000, LOW);
    expect(r.bodies()).toEqual([N.low]);
  });

  it("不知道有沒有在充電：等久一點，寫不確定；這段時間內知道在充電就不通知", async () => {
    const r = setup();
    await r.run(LOW_UNKNOWN_HOLD_MS - 2_000, { ...LOW, charging: null });
    expect(r.shown).toEqual([]);
    await r.run(4_000);
    expect(r.bodies()).toEqual([N.lowUnknown]);
    const c = setup();
    await c.run(30_000, { ...LOW, charging: null });
    await c.run(LOW_UNKNOWN_HOLD_MS, { ...LOW, charging: true });
    expect(c.shown).toEqual([]);
  });

  it("電壓正常、沒有等級或沒有電量欄位時不通知", async () => {
    const r = setup();
    await r.run(200_000, { ...LOW, alert_level: "ok" });
    await r.run(200_000, { source: "none", charging: false });
    expect(r.shown).toEqual([]);
  });

  it("恢復或充電夠久才算下一次；短暫恢復不會重複通知", async () => {
    const r = setup();
    await r.run(20_000, LOW);
    await r.run(60_000, { ...LOW, alert_level: "ok" });
    await r.run(60_000, LOW);
    expect(r.shown).toHaveLength(1);
    await r.run(LOW_RESET_MS + 2_000, { ...LOW, charging: true });
    await r.run(20_000, LOW);
    expect(r.shown).toHaveLength(2);
  });

  it("短暫斷線重連不重複通知；重連後重新計時", async () => {
    const r = setup();
    await r.run(8_000, LOW);
    r.drop();
    await r.run(60_000);
    expect(r.shown).toEqual([]);
    r.up();
    await r.run(8_000);
    expect(r.shown).toEqual([]);
    await r.run(5_000);
    r.drop();
    r.up();
    await r.run(60_000);
    expect(r.shown).toHaveLength(1);
  });

  it("macOS 沒收下：30 秒後再試，收下就停", async () => {
    const r = setup();
    r.accept(false);
    await r.run(LOW_HOLD_MS + 2_000, LOW);
    expect(r.shown).toHaveLength(1);
    await r.run(20_000);
    expect(r.shown).toHaveLength(1);
    r.accept(true);
    await r.run(60_000);
    expect(r.shown).toHaveLength(2);
    expect(r.logs.filter((l) => l.includes("沒有收下"))).toHaveLength(1);
  });

  it("模擬的鴨子標示（模擬）", async () => {
    const r = setup({ mock: true });
    await r.run(LOW_HOLD_MS + 2_000, LOW);
    expect(r.shown[0]!.title).toBe("鴨子（模擬）");
  });
});

describe("鴨子要自己關機", () => {
  it("馬上通知；同時送來的 critical 不再多跳一則", async () => {
    const r = setup();
    await r.event({ ...OFF, action: undefined, action_in_s: undefined });
    await r.event(OFF);
    expect(r.shown).toEqual([{ title: N.title, body: N.powerOffVolts, args: ["6.5"] }]);
    await r.run(120_000, { ...LOW, alert_level: "critical" });
    expect(r.shown).toHaveLength(1);
  });

  it("先通知過低電壓，要關機時還是會再通知；沒帶電壓就不顯示", async () => {
    const r = setup();
    await r.run(LOW_HOLD_MS + 2_000, LOW);
    await r.event({ level: "critical", action: "power_off" });
    expect(r.bodies()).toEqual([N.low, N.powerOff]);
  });

  it("沒有 action 或不認得的 action 不當成關機", async () => {
    const r = setup();
    await r.event({ level: "critical", voltage_v: 6.5 });
    await r.event({ level: "critical", voltage_v: 6.5, action: "reboot" });
    expect(r.shown).toEqual([]);
    r.drop();
    expect(r.n.down()).toMatchObject({ why: "unknown", volts: null });
  });

  it("先說要關機再斷線：和原因不明分得出來；連回來就清掉", async () => {
    const r = setup();
    expect(r.n.down()).toBeNull();
    await r.event(OFF);
    await r.run(62_000, LOW);
    r.drop();
    expect(r.n.down()).toMatchObject({ why: "low_battery_power_off", volts: 6.5 });
    r.up();
    expect(r.n.down()).toBeNull();
  });

  it("對話中多等也算；過了時間還連著就是沒關成，之後斷線是原因不明", async () => {
    const r = setup();
    await r.event(OFF);
    await r.run(60_000 + POWER_OFF_EXTRA_MS - 1_000, LOW);
    expect(r.logs.join()).not.toContain("power_off_not_done");
    await r.run(3_000);
    expect(r.logs.join()).toContain("power_off_not_done");
    r.drop();
    expect(r.n.down()!.why).toBe("unknown");
  });

  it("不能跳通知的版本：不跳，斷線原因照樣分得出來", async () => {
    const r = setup({ show: false });
    await r.event(OFF);
    await r.run(20_000, LOW);
    r.drop();
    expect(r.shown).toEqual([]);
    expect(r.n.down()!.why).toBe("low_battery_power_off");
  });
});

describe("斷線原因放進電量與狀態的回答", () => {
  const snapshot = (connected: boolean) => ({ connected, state: null, stateAt: null, hello: null }) as unknown as LinkSnapshot;
  const at = Date.parse("2027-01-02T00:00:00Z");
  it("沒開功能或還連著時輸出不變", () => {
    for (const r of [batteryReport({ snapshot: snapshot(false), now: at, staleStateMs: 3_000, plug: null }), batteryReport({ snapshot: snapshot(true), now: at, staleStateMs: 3_000, plug: null, down: { why: "unknown", at, volts: null } })])
      expect(r.data).not.toHaveProperty("disconnect");
  });
  it("自己關機與原因不明的說法不同，不叫人檢查硬體", () => {
    const say = (why: "low_battery_power_off" | "unknown") => JSON.stringify(batteryReport({ snapshot: snapshot(false), now: at, staleStateMs: 3_000, plug: null, down: { why, at, volts: 6.5 } }).data);
    expect(say("low_battery_power_off")).toContain("鴨子先說電量過低要關機，之後就斷線了");
    expect(say("unknown")).toContain("原因不明");
    expect(say("low_battery_power_off") + say("unknown") + Object.values(N).join()).not.toMatch(/檢查|接線|線材/);
  });
});

describe("對 mock 鴨子走真的 duck-link", () => {
  let r: Rig | undefined;
  let n: DuckPowerNotifier | undefined;
  afterEach(async () => {
    n?.stop();
    await r?.close();
  });
  it("關機事件通過協定檢查、跳通知、斷線後查狀態說得出原因", async () => {
    r = await rig();
    const shown: DuckNotification[] = [];
    n = new DuckPowerNotifier({ link: r.hub, show: async (note) => (shown.push(note), true), tickMs: 0 });
    r.duck.emitEvent("battery_low", { data: OFF });
    await until(() => shown.length === 1);
    expect(shown[0]).toEqual({ title: N.mockTitle, body: N.powerOffVolts, args: ["6.5"] });
    r.duck.disconnect();
    await until(() => n!.down() !== null);
    const adapter = new DuckAdapter(r.hub, { timing: FAST, down: () => n!.down() });
    for (const tool of [DUCK_TOOL.battery, DUCK_TOOL.status]) {
      const result = await adapter.execute(tool, {}, ctx());
      expect(result.data).toMatchObject({ disconnect: { why: "low_battery_power_off", servo_volts_before: 6.5 } });
    }
  });
});

describe("osascript 與設定", () => {
  it("內容當參數交出去，不拼進腳本；有錯誤回 false；不是 macOS 就沒有", async () => {
    const calls: string[][] = [];
    let fail: Error | null = null;
    const exec: RunFile = (file, args, _o, done) => (calls.push([file, ...args]), done(fail));
    const send = plainNotify(macNotifier("darwin", exec)!);
    const nasty = '" & (do shell script "x") & "';
    expect(await send({ title: "鴨子", body: "電壓 {0} 伏", args: [nasty] })).toBe(true);
    expect(calls[0]![0]).toBe("/usr/bin/osascript");
    expect(calls[0]!.slice(-2)).toEqual(["鴨子", `電壓 ${nasty} 伏`]);
    expect(calls[0]!.slice(1, -2).join()).not.toContain("do shell");
    fail = new Error("x");
    expect(await send({ title: "a", body: "b", args: [] })).toBe(false);
    expect(macNotifier("linux", exec)).toBeUndefined();
  });

  it("預設關，只認得 on 與 off；App 的英文翻譯都有", () => {
    const at = (v?: string) => loadConfig({ ...(v === undefined ? {} : { NOUS_DUCK_POWER_NOTIFY: v }) } as NodeJS.ProcessEnv).duck.powerNotify;
    expect([at(), at("off"), at("on")]).toEqual([false, false, true]);
    expect(() => at("1")).toThrow(/NOUS_DUCK_POWER_NOTIFY/);
    const desktop = JSON.parse(readFileSync(join(import.meta.dirname, "../desktop/messages.en.json"), "utf8")) as Record<string, string>;
    for (const s of Object.values(N)) expect(desktop[s], s).toBeTruthy();
  });
});
