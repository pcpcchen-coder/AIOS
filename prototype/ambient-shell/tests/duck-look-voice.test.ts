import { afterEach, describe, expect, it } from "vitest";
import { DUCK_TOOL, DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { headBlock, LOOK_AMOUNT_DEG, LOOK_PITCH_DEG, lookRejectCause, planLook } from "../server/duck/look.ts";
import { DUCK_RULE } from "../server/realtime.ts";
import { ctx, FAST, rig, type Rig } from "./fixtures/duck-rig.ts";

// ADR-0034（Open_Duck_Mini）批 1：用說的轉頭。使用者 2026-12-24：「轉頭失敗....有時候鴨子會說他沒有頭...有時候說好但沒轉...」。
// 驗證層級：mock 鴨子（tests/fixtures/mock-duck.ts，標示 mock）。duckd 的原因字串照 Open_Duck_Mini v2 的 core.py／arbiter.py；
// 沒有在實機上驗證。

type Data = Record<string, any>;
const data = (result: { data?: unknown }) => result.data as Data;
const rad = (d: number) => (d * Math.PI) / 180;

let r: Rig | null = null;
afterEach(async () => {
  await r?.close();
  r = null;
});

describe("方向：一律是鴨子自己的左右（使用者 2026-12-24：「鴨子自己的右邊」）", () => {
  it("右 → 負的 head_yaw；左 → 正的；上 → 正的 head_pitch；下 → 負的；前面 → 回正", () => {
    expect(planLook({ direction: "right" })).toEqual({ params: { head_yaw: -rad(LOOK_AMOUNT_DEG.normal) } });
    expect(planLook({ direction: "left", amount: "a_little" })).toEqual({ params: { head_yaw: rad(LOOK_AMOUNT_DEG.a_little) } });
    expect(planLook({ direction: "right", amount: "max" })).toEqual({ params: { head_yaw: -rad(LOOK_AMOUNT_DEG.max) } });
    expect(planLook({ direction: "right", degrees: 20 })).toEqual({ params: { head_yaw: -rad(20) } });
    expect(planLook({ direction: "up" })).toEqual({ params: { head_pitch: rad(LOOK_PITCH_DEG.normal) } });
    // 對話中頭已經抬著（+0.3 rad）：抬頭從現在的位置往上，不會比現在低。
    const head = { head_pitch: 0.3, age_ms: 50 };
    expect(planLook({ direction: "up" }, { hello: { look_relative: true }, state: { head } } as never)).toEqual({ params: { head_pitch: rad(LOOK_PITCH_DEG.normal) }, relative: true });
    expect(planLook({ direction: "up" }, { hello: {}, state: { head } } as never)).toEqual({ params: { head_pitch: 0.3 + rad(LOOK_PITCH_DEG.normal) } });
    expect(planLook({ direction: "up" }, { hello: {}, state: { head: { ...head, age_ms: 5_000 } } } as never)).toEqual({ params: { head_pitch: rad(LOOK_PITCH_DEG.normal) } });
    expect(planLook({ direction: "down" }, { hello: { look_relative: true }, state: { head } } as never)).toEqual({ params: { head_pitch: -rad(LOOK_PITCH_DEG.normal) } });
    expect(planLook({ direction: "down", duration_s: 1 })).toEqual({ params: { head_pitch: -rad(LOOK_PITCH_DEG.normal), duration_s: 1 } });
    // 看前面：頭抬著（對話姿勢）或讀不到時不動俯仰；頭低著才抬回水平。
    expect(planLook({ direction: "center" })).toEqual({ params: { head_yaw: 0, head_roll: 0 } });
    expect(planLook({ direction: "center" }, { hello: {}, state: { head } } as never)).toEqual({ params: { head_yaw: 0, head_roll: 0 } });
    expect(planLook({ direction: "center" }, { hello: {}, state: { head: { head_pitch: -0.3, age_ms: 50 } } } as never)).toEqual({ params: { head_yaw: 0, head_pitch: 0, head_roll: 0 } });
    expect(planLook({ direction: "center" }, { hello: {}, state: { head: { head_pitch: -0.3, age_ms: 5_000 } } } as never)).toEqual({ params: { head_yaw: 0, head_roll: 0 } });
  });

  it("方向和弧度不能一起給；幅度要配方向；舊的弧度參數照舊可用", () => {
    expect(planLook({ direction: "right", head_yaw: 0.3 })).toHaveProperty("refuse");
    expect(planLook({ amount: "max" })).toHaveProperty("refuse");
    expect(planLook({})).toHaveProperty("refuse");
    expect(planLook({ head_yaw: 0.3 })).toEqual({ params: { head_yaw: 0.3 } });
  });

  it("「向右看」送到鴨子的是負的 head_yaw；工具說明與規則寫明是鴨子自己的左右、不依使用者位置換邊", async () => {
    r = await rig();
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "a_little" }, ctx());
    expect(result.status).toBe("confirmed");
    const sent = r.duck.received.find((c) => c.action === "look")!;
    expect((sent.params as Data).head_yaw).toBeLessThan(0);
    const look = r.adapter.tools().find((t) => t.id === DUCK_TOOL.look)!;
    expect(look.description).toContain("鴨子自己的右");
    expect(look.description).toContain("不要依使用者站的位置換邊");
    expect(DUCK_RULE).toContain("左右一律是鴨子自己的左右");
    expect(look.catalog.examples).toEqual(expect.arrayContaining(["向右看", "往右看一點", "看前面"]));
  });
});

describe("症狀一「說沒有頭」：說出真正的原因", () => {
  it("頭停放中（會在對話時自己接手）：鴨子拒絕就等，頭出力了再送一次、轉到位", async () => {
    r = await rig();
    r.duck.setCapability("head", "unsupported", "head parked: torque held, duckd monitoring voltage/temperature; re-engages on conversation");
    await new Promise((resolve) => setTimeout(resolve, 50));
    setTimeout(() => r!.duck.setCapability("head", "mock"), 100);
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "left" }, ctx());
    expect(result.status).toBe("confirmed");
    expect(r.duck.received.filter((c) => c.action === "look")).toHaveLength(2);
  });

  it("手上的 capability 過時（說停放中，其實已經能動）：直接送出，不先等也不先拒絕（A 線 2026-12-24）", async () => {
    r = await rig({ duck: { stateIntervalMs: 50 } });
    const snapshot = r.hub.snapshot.bind(r.hub);
    r.hub.snapshot = () => {
      const s = snapshot();
      return s.state ? { ...s, state: { ...s.state, capabilities: { ...s.state.capabilities, head: { status: "unsupported", reason: "head parked: torque held" } } } } : s;
    };
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right" }, ctx());
    expect(result.status).toBe("confirmed");
    expect(r.duck.received.filter((c) => c.action === "look")).toHaveLength(1);
  });

  it("頭停放中、又是休息時段：說的是鴨子回的真正原因（休息時段）", async () => {
    r = await rig({ duck: { rejectWith: (c) => (c.action === "look" ? { reason: "unsupported", detail: "head is not engaged (rest period: not a local wake)" } : null) } });
    r.duck.setCapability("head", "unsupported", "head parked: torque held, duckd monitoring voltage/temperature; re-engages on conversation");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right" }, ctx());
    expect(result.status).toBe("refused");
    expect(result.message).toContain("休息時段");
    expect(r.duck.received.filter((c) => c.action === "look")).toHaveLength(1);
  });

  it("等不到頭出力：refused，說頭沒有出力、不是沒有頭；不說「沒有這項能力」", async () => {
    r = await rig();
    r.duck.setCapability("head", "unsupported", "head parked: torque held, duckd monitoring voltage/temperature; re-engages on conversation");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "left" }, ctx());
    expect(result.status).toBe("refused");
    expect(result.message).toContain("不是沒有頭");
    expect(result.message).not.toContain("沒有這項能力");
    expect(data(result)).toMatchObject({ sent: true });
  });

  it("「對話時讓頭出力」關著：說要到設定頁打開", async () => {
    r = await rig();
    r.duck.setCapability("head", "unsupported", "servo bus not engaged (auto engage on conversation is off; or local engage)");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "left" }, ctx());
    expect(result.status).toBe("refused");
    expect(result.message).toContain("設定頁");
    expect(data(result).head_block).toBe("no_auto_engage");
  });

  it("duckd 拒絕：休息時段 → 說要在鴨子旁邊用喚醒詞叫它", async () => {
    r = await rig({ duck: { rejectWith: (c) => (c.action === "look" ? { reason: "unsupported", detail: "head is not engaged (rest period: not a local wake)" } : null) } });
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right" }, ctx());
    expect(result.status).toBe("refused");
    expect(result.message).toContain("休息時段");
    expect(result.message).not.toContain("沒有這項能力");
    expect(data(result).look_reject).toBe("rest_period");
  });

  it("duckd 拒絕「頭沒出力」（正在自動接手的那一刻），之後頭出力了：換 request_id 再送一次", async () => {
    let looks = 0;
    r = await rig({ duck: { stateIntervalMs: 50, rejectWith: (c) => (c.action === "look" && ++looks === 1 ? { reason: "unsupported", detail: "head is not engaged" } : null) } });
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right" }, ctx());
    expect(result.status).toBe("confirmed");
    const sent = r.duck.received.filter((c) => c.action === "look");
    expect(sent).toHaveLength(2);
    expect(sent[0]!.request_id).not.toBe(sent[1]!.request_id);
  });

  it("#330 的 ack.cause 優先於 detail 字串", () => {
    const ack = { protocol_version: "0.1", type: "ack", sent_at_ms: 1, request_id: "r", status: "rejected", reason: "unsupported", cause: "head_releasing", detail: "x" } as never;
    expect(lookRejectCause(ack)).toBe("head_releasing");
    expect(headBlock({ status: "unsupported", reason: "servo bus not engaged (auto engage on conversation is on; or local engage)" })).toBe("auto_engage");
    expect(headBlock({ status: "degraded" })).toBeNull();
  });
});

describe("症狀二「說好但沒轉」：沒到位不說好了、被夾限照實說", () => {
  it("被夾限：confirmed 但訊息說只轉到鴨子能到的位置，data.applied_deg 是實際角度（度）", async () => {
    r = await rig();
    // mock 的 head_yaw 上限 ±0.5 rad（約 29°）
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    expect(result.status).toBe("confirmed");
    expect(data(result).clamped).toBe(true);
    expect(result.message).toContain("沒有到要求的角度");
    expect(result.message).not.toContain("頭已經轉到位");
    expect(data(result).applied_deg.head_yaw).toBe(-29);
  });

  it("已經在最遠處又被叫往同一邊：說已經轉到底了（at_limit）", async () => {
    r = await rig();
    await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    const again = await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    expect(data(again).at_limit).toBe(true);
    expect(again.message).toContain("轉到底");
  });

  /** 讓 Nous 手上的 state 是過時的角度（實機每秒才一則）；鴨子送來的 state 不受影響。 */
  function staleHead(yaw: number): void {
    const hub = r!.hub;
    const snapshot = hub.snapshot.bind(hub);
    hub.snapshot = () => {
      const s = snapshot();
      return s.state?.head ? { ...s, state: { ...s.state, head: { ...s.state.head, head_yaw: yaw } } } : s;
    };
  }

  it("手上的 state 過時（還是轉之前的角度）：已經在底，仍說 at_limit", async () => {
    r = await rig();
    await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    staleHead(0);
    const again = await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    expect(data(again).at_limit).toBe(true);
  });

  it("手上的 state 過時（說已經在底，其實在正面）：真的有轉，不說 at_limit", async () => {
    r = await rig();
    staleHead(-0.5);
    const result = await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    expect(result.status).toBe("confirmed");
    expect(data(result).at_limit).toBeUndefined();
    expect(result.message).toContain("沒有到要求的角度");
  });

  it("離底還差 3.2°（在「算到位」的 3.4° 以內）：當作已經在底，兩個判斷用同一個門檻", async () => {
    r = await rig();
    await r.adapter.execute(DUCK_TOOL.look, { head_yaw: -0.5 + (3.2 * Math.PI) / 180, duration_s: 0.1 }, ctx());
    await new Promise((done) => setTimeout(done, 200));
    const again = await r.adapter.execute(DUCK_TOOL.look, { direction: "right", amount: "max" }, ctx());
    expect(data(again).at_limit).toBe(true);
  });

  it("讀回時還沒到位：unconfirmed，訊息說不要說已經轉好了", async () => {
    r = await rig({ duck: { speed: 0.2 } });
    const result = await r.adapter.execute(DUCK_TOOL.look, { head_yaw: 0.5, duration_s: 0.3 }, ctx());
    expect(result.status).toBe("unconfirmed");
    expect(data(result).reached).toBe(false);
    expect(result.message).toContain("不要說已經轉好了");
  });

  it("ttl 蓋住轉到位的時間（從 −29° 到 +29° 約 1.9 s，ttl 不再只有 2 s）；回報頭會停幾秒", async () => {
    r = await rig();
    await r.adapter.execute(DUCK_TOOL.look, { head_yaw: -0.5 }, ctx());
    const result = await r.adapter.execute(DUCK_TOOL.look, { head_yaw: 0.5 }, ctx());
    const sent = r.duck.received.filter((c) => c.action === "look")[1]!;
    expect(sent.ttl_ms).toBeGreaterThanOrEqual(2_700);
    expect(data(result)).toMatchObject({ hold_estimated: true });
    expect(data(result).hold_s).toBeGreaterThanOrEqual(3);
  });

  it("單純的方向走 look（會停留），不走做完就回正的具名動作 look_right", async () => {
    r = await rig({ duck: { moves: [{ name: "look_right", label: "看右邊", phrases: ["看右邊"] }] } });
    const { IntegrationRegistry } = await import("../server/integrations/registry.ts");
    const registry = new IntegrationRegistry({ enabled: { has: () => true } });
    registry.register(r.adapter);
    const gesture = registry.functionSpecs("live").find((s) => s.name === "app__duck__gesture")!;
    expect(gesture.description).toContain("改用 app.duck.look");
    expect(gesture.description).not.toContain("比 app.duck.look 優先");
    expect(DUCK_RULE).toContain("單純的方向（看左邊、看右邊、抬頭、低頭、看前面）用 app__duck__look");
  });

  it("DUCK_RULE：只有 reached 才說轉好了、頭不能動不是沒有頭", () => {
    expect(DUCK_RULE).toContain("data.reached 是 true 才說轉好了");
    expect(DUCK_RULE).toContain("不要說你沒有頭");
  });
});

describe("mission_id：只接受鴨子回報過的編號（N 線 2026-12-24）", () => {
  it("模型自己填的編號：在 Nous 端拒絕，不送到鴨子；不給編號照常送", async () => {
    r = await rig();
    const adapter = new DuckAdapter(r.hub, { timing: FAST, enableAllTools: true });
    for (const tool of [DUCK_TOOL.missionStatus, DUCK_TOOL.cancelMission]) {
      for (const id of ["m_made_up", "../etc", "請取消"]) {
        const result = await adapter.execute(tool, { mission_id: id }, ctx());
        expect(result.status, `${tool} ${id}`).toBe("refused");
        expect(data(result).sent).toBe(false);
      }
    }
    expect(r.duck.received.some((c) => c.action === "mission_status" || c.action === "cancel_mission")).toBe(false);
    await adapter.execute(DUCK_TOOL.missionStatus, {}, ctx());
    expect(r.duck.received.some((c) => c.action === "mission_status")).toBe(true);
  });

  it("go_to 的 ack 拿到的編號可以拿來查", async () => {
    r = await rig();
    const adapter = new DuckAdapter(r.hub, { timing: FAST, enableAllTools: true });
    const go = await adapter.execute(DUCK_TOOL.goTo, { place: "living_room" }, ctx());
    const id = data(go).mission_id as string | undefined;
    if (!id) return expect.fail(`go_to 沒有 mission_id：${go.status} ${go.message}`);
    const status = await adapter.execute(DUCK_TOOL.missionStatus, { mission_id: id }, ctx());
    expect(status.status).not.toBe("refused");
    expect(r.duck.received.some((c) => c.action === "mission_status" && (c.params as Data)?.mission_id === id)).toBe(true);
  });
});
