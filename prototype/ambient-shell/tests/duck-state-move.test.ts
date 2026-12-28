import { afterEach, describe, expect, it } from "vitest";
import { moveReadyView } from "../server/duck/move.ts";
import { DUCK_TOOL } from "../server/integrations/adapters/duck.ts";
import type { MockDuckOptions } from "./fixtures/mock-duck.ts";
import { ctx, rig, sleep, type Rig } from "./fixtures/duck-rig.ts";

// state.move（Open_Duck_Mini PR 559）：鴨子說現在能不能移動，Nous 只用來回答狀態，不拿來擋指令。
// 驗證層級：對 mock 鴨子的單元／整合測試；沒有真的 duckd、沒有實機、沒有真的語音模型。

const LIMITS = { forward_m: 0.5, backward_m: 0.2, turn_deg: 180, speed_mps: 0.06 };
const REASONS = [
  "move_not_available", "move_disabled", "estop_latched", "fallen", "low_battery", "overheat", "hardware_fault", "head_not_engaged",
  "voltage_unknown", "low_voltage", "throttled", "tilt", "tilt_unknown", "imu_unavailable", "imu_bias_not_ready", "imu_calibration_invalid",
];
type Data = Record<string, any>;

let r: Rig | null = null;
afterEach(async () => {
  await r?.close();
  r = null;
});
const start = async (duck: Partial<MockDuckOptions> = {}) => {
  r = await rig({ duck: { moveLimits: LIMITS, speed: 40, ...duck } });
  await sleep(60);
};
const run = (tool: (typeof DUCK_TOOL)[keyof typeof DUCK_TOOL], args: Record<string, unknown> = {}) => r!.adapter.execute(tool, args, ctx());

describe("moveReadyView", () => {
  it("協定列出的 16 個原因各有自己的中英說法", () => {
    const said = REASONS.map((reason) => moveReadyView({ ready: false, reason }, false) as Data);
    expect(new Set(said.map((v) => v.say.zh)).size).toBe(REASONS.length);
    expect(new Set(said.map((v) => v.say.en)).size).toBe(REASONS.length);
    for (const v of said) expect(v.say.zh).toMatch(/^現在不能移動：/);
  });

  it("不認得的原因：說暫時不能移動，不猜；物件內建的名稱也算不認得", () => {
    for (const reason of ["a_later_reason", "constructor"]) expect(moveReadyView({ ready: false, reason }, false)).toEqual({ ready: false, reason, say: { zh: "現在暫時不能移動。", en: "It cannot move for the moment." } });
  });

  it("沒帶、或 state 太舊：不知道（null），不是不能動", () => {
    expect(moveReadyView(undefined, false)).toBeNull();
    expect(moveReadyView({ ready: false, reason: "tilt_unknown" }, true)).toBeNull();
  });
});

describe("app.duck.status 的 data.move", () => {
  it("不能動時帶原因與說法；能動時只有 ready", async () => {
    await start({ moveState: { ready: false, reason: "tilt_unknown" } });
    const result = await run(DUCK_TOOL.status);
    expect(result.status).toBe("confirmed");
    expect((result.data as Data).move).toMatchObject({ ready: false, reason: "tilt_unknown", say: { zh: expect.stringContaining("方向感測器") } });
    await r!.close();
    await start({ moveState: { ready: true } });
    expect(((await run(DUCK_TOOL.status)).data as Data).move).toEqual({ ready: true });
  });

  it("舊的鴨子沒帶：沒有 data.move", async () => {
    await start();
    expect((await run(DUCK_TOOL.status)).data).not.toHaveProperty("move");
  });
});

describe("app.duck.move 不看 state.move", () => {
  it("ready 是 false：照樣送出，鴨子做完就是 confirmed", async () => {
    await start({ moveState: { ready: false, reason: "head_not_engaged" } });
    const result = await run(DUCK_TOOL.move, { direction: "forward", distance_cm: 10 });
    expect(r!.duck.received.filter((c) => c.action === "move")).toHaveLength(1);
    expect(result.status).toBe("confirmed");
  });

  it("兩邊說的不一樣：以 ack 的原因為準", async () => {
    await start({ moveState: { ready: false, reason: "head_not_engaged" }, rejectWith: (c) => (c.action === "move" ? { reason: "hardware_fault", cause: "tilt_unknown" } : null) });
    const result = await run(DUCK_TOOL.move, { direction: "forward", distance_cm: 10 });
    expect(result.status).toBe("refused");
    expect(result.message).toContain("方向感測器暫時沒讀到");
    expect((result.data as Data).cause).toBe("tilt_unknown");
  });
});
