import { afterEach, describe, expect, it } from "vitest";
import { DUCK_TOOL, DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { MOVE_ACK_TIMEOUT_MS, MOVE_DONE_TIMEOUT_MS, MOVE_TTL_MS, planMove } from "../server/duck/move.ts";
import { planLook } from "../server/duck/look.ts";
import { IntegrationDispatcher } from "../server/integrations/dispatcher.ts";
import { IntegrationRegistry } from "../server/integrations/registry.ts";
import { buildLiveInstructions, DUCK_MOVE_RULE, DUCK_MOVE_RULE_LIVE, DUCK_RULE, realtimeToolRules } from "../server/realtime.ts";
import { toWireName } from "../shared/integrations.ts";
import type { MockDuckOptions } from "./fixtures/mock-duck.ts";
import { ctx, FAST, rig, sleep, type Rig } from "./fixtures/duck-rig.ts";

// ADR-0034（Open_Duck_Mini）批 4、5 的 Nous 端：用說的短距離移動（move）與「再往右一點」（look.relative）。
// 驗證層級：對 mock 鴨子（標示 mock）的單元／整合測試；沒有真的 duckd、沒有實機、沒有真的語音模型。

const LIMITS = { forward_m: 0.5, backward_m: 0.2, turn_deg: 180, speed_mps: 0.06 };
type Data = Record<string, any>;
const data = (result: { data?: unknown }) => result.data as Data;

let r: Rig | null = null;
afterEach(async () => {
  await r?.close();
  r = null;
});
const start = async (duck: Partial<MockDuckOptions> = {}) => (r = await rig({ duck: { moveLimits: LIMITS, speed: 40, ...duck } }));
const move = (args: Record<string, unknown>, signal?: AbortSignal) => r!.adapter.execute(DUCK_TOOL.move, args, ctx(signal));
const sent = () => r!.duck.received.filter((c) => c.action === "move");

describe("planMove：公分、度 → 協定的公尺、度", () => {
  it.each([
    [{ direction: "forward", distance_cm: 10 }, { distance_m: 0.1 }],
    [{ direction: "backward", distance_cm: 20 }, { distance_m: -0.2 }],
    [{ direction: "turn_right", degrees: 90 }, { turn_deg: -90 }],
    [{ direction: "turn_left", degrees: 180 }, { turn_deg: 180 }],
    [{ direction: "forward" }, { distance_m: 0.1 }],
    [{ direction: "turn_left" }, { turn_deg: 45 }],
    [{ direction: "forward", distance_cm: 50 }, { distance_m: 0.5 }],
  ])("%o → %o（左右是鴨子自己的，左為正）", (args, params) => {
    expect(planMove(args, LIMITS)).toEqual({ params });
  });

  it("超過上限不夾限：拒絕並帶上限", () => {
    expect(planMove({ direction: "forward", distance_cm: 100 }, LIMITS)).toMatchObject({ data: { requested_cm: 100, limit_cm: 50 } });
    expect(planMove({ direction: "backward", distance_cm: 21 }, LIMITS)).toMatchObject({ data: { limit_cm: 20 } });
    expect(planMove({ direction: "turn_right", degrees: 360 }, LIMITS)).toMatchObject({ data: { limit_deg: 180 } });
  });

  it("公分和度數混用、0 或負數：拒絕", () => {
    for (const args of [{ direction: "forward", degrees: 30 }, { direction: "turn_left", distance_cm: 10 }, { direction: "forward", distance_cm: 0 }, { direction: "turn_left", degrees: -5 }]) {
      expect(planMove(args, LIMITS)).toHaveProperty("refuse");
    }
  });

  it("ack 等得比 ttl 久（不會說了不明鴨子才動）；walk_done 等得比 duckd 端最長的 32 秒久；都在工具逾時以內", () => {
    expect(MOVE_ACK_TIMEOUT_MS).toBeGreaterThan(MOVE_TTL_MS);
    expect(MOVE_DONE_TIMEOUT_MS).toBeGreaterThanOrEqual(35_000);
    expect(new DuckAdapter({} as never).tools().find((t) => t.id === DUCK_TOOL.move)!.timeoutMs).toBeGreaterThan(MOVE_ACK_TIMEOUT_MS + MOVE_DONE_TIMEOUT_MS);
  });
});

describe("app.duck.move：只有 walk_done 說做完才是 confirmed", () => {
  it("往前 10 公分：送一則 move，做完才回 confirmed，帶實際走的公分數", async () => {
    await start();
    const result = await move({ direction: "forward", distance_cm: 10 });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.params).toEqual({ distance_m: 0.1 });
    expect(result.status).toBe("confirmed");
    expect(data(result)).toMatchObject({ result: "done", requested_cm: 10, actual_cm: 9.8 });
  });

  it("做完但差很多：confirmed，訊息要照實說實際的量", async () => {
    await start({ moveOutcome: { result: "done", actualScale: 0.5 } });
    const result = await move({ direction: "turn_right", degrees: 90 });
    expect(result.status).toBe("confirmed");
    expect(data(result)).toMatchObject({ requested_deg: -90, actual_deg: -45 });
    expect(result.message).toContain("不要說剛好到了");
  });

  it("沒有 walk_done、格式不對、或沒帶實際量：unconfirmed，不當成做完", async () => {
    for (const moveOutcome of ["silent", "legacy", { result: "done", noActual: true }] as const) {
      await start({ moveOutcome });
      expect((await move({ direction: "forward", distance_cm: 5 })).status).toBe("unconfirmed");
      await r!.close();
    }
  });

  it.each([
    ["stopped", "local_voice", "被叫停"],
    ["stopped", "stop", "被叫停"],
    ["stopped", "operator", "控制台"],
    ["stopped", "superseded", "新的移動"],
    ["stopped", "voice_not_listening", "聽不到停止的口令"],
    ["failed", "low_voltage", "電壓太低"],
    ["failed", "imu_lost", "方向感測器"],
    ["failed", "timeout", "時限內"],
    ["failed", "estop", "緊急停止"],
    ["failed", "fell", "跌倒"],
    ["failed", "hardware_fault", "硬體"],
    ["failed", "not_started", "沒有動"],
    ["failed", "something_new", "data.move_reason"],
  ] as const)("%s／%s → failed，說出原因", async (result, reason, text) => {
    await start({ moveOutcome: { result, reason } });
    const out = await move({ direction: "forward", distance_cm: 10 });
    expect(out.status).toBe("failed");
    expect(out.message).toContain(text);
    expect(data(out).move_reason).toBe(reason);
  });

  it("移動中斷線：unknown，不說做完也不說沒動", async () => {
    await start({ moveOutcome: "silent" });
    const pending = move({ direction: "forward", distance_cm: 50 });
    await sleep(60);
    r!.duck.disconnect();
    expect((await pending).status).toBe("unknown");
  });

  it("沒連線：failed，不說成不支援", async () => {
    await start();
    r!.duck.disconnect();
    await sleep(50);
    const result = await move({ direction: "forward" });
    expect(result.status).toBe("failed");
    expect(result.message).toContain("沒有連線");
  });
});

describe("不該動的時候不送出", () => {
  it("超過上限：不送、說上限", async () => {
    await start();
    const result = await move({ direction: "forward", distance_cm: 100 });
    expect(result.status).toBe("refused");
    expect(data(result)).toMatchObject({ limit_cm: 50, sent: false });
    expect(sent()).toHaveLength(0);
  });

  it("move_limits 和 look_relative 都沒有（舊版）：不送、說還不支援", async () => {
    await start({ moveLimits: undefined });
    const result = await move({ direction: "forward" });
    expect(result.status).toBe("refused");
    expect(result.message).toContain("還不支援");
    expect(sent()).toHaveLength(0);
  });

  it("只有 look_relative（開關關著）：照送，由鴨子的 cause 說還沒打開；不知道上限就不查、不編上限", async () => {
    await start({ moveLimits: undefined, lookRelative: true, rejectWith: (c) => (c.action === "move" ? { reason: "unsupported", cause: "move_disabled" } : null) });
    const result = await move({ direction: "forward", distance_cm: 100 });
    expect(sent()).toHaveLength(1);
    expect(result.status).toBe("refused");
    expect(result.message).toContain("功能開關");
    expect(result.message).toContain("旁邊有人");
    expect(data(result)).not.toHaveProperty("limits");
    expect(data(result)).not.toHaveProperty("limit_cm");
    const far = await move({ direction: "forward", distance_cm: 300 });
    expect(far.status).toBe("refused");
    expect(far.message).toContain("沒有回報上限");
    expect(sent()).toHaveLength(1);
  });

  it("鴨子重送 hello（剛打開開關）：下一次就用新的上限", async () => {
    await start({ moveLimits: undefined });
    expect((await move({ direction: "forward" })).status).toBe("refused");
    r!.duck.setMoveLimits(LIMITS);
    await sleep(60);
    expect((await move({ direction: "forward" })).status).toBe("confirmed");
  });

  it.each([
    ["busy_mission", "我正在路上，要先停下來嗎"],
    ["not_present", "喚醒詞"],
    ["out_of_range", "上限"],
    ["low_battery", "電量太低"],
    ["controller_active", "手把或控制台"],
    ["voice_not_listening", "聽不到停止的口令"],
    ["estop_latched", "緊急停止"],
    ["fallen", "跌倒"],
    ["expired", "已經過期"],
  ] as const)("鴨子回 %s：refused，照原因說", async (reason, text) => {
    await start({ reject: (c) => (c.action === "move" ? reason : null) });
    const result = await move({ direction: "forward" });
    expect(result.status).toBe("refused");
    expect(result.message).toContain(text);
    expect(data(result).duck_reason).toBe(reason);
  });

  it.each([
    ["unsupported", "move_disabled", "功能開關打開"],
    ["unsupported", "move_not_available", "沒有開履帶"],
    ["hardware_fault", "not_started", "履帶沒有開起來"],
    ["hardware_fault", "voltage_unknown", "讀不到電壓"],
    ["hardware_fault", "throttled", "供電不穩"],
    ["hardware_fault", "head_not_engaged", "頭還沒抬起來"],
    ["low_battery", "low_voltage", "電壓太低"],
    ["voice_not_listening", "voice_not_listening", "聽不到停止的口令"],
    ["busy_mission", "operator_driving", "控制台"],
    ["unsupported", "something_new", "還不支援"],
  ] as const)("duckd 的細原因 %s／%s：說得出是什麼，不說成沒有這項能力", async (reason, cause, text) => {
    await start({ rejectWith: (c) => (c.action === "move" ? { reason, cause } : null) });
    const result = await move({ direction: "forward" });
    expect(result.status).toBe("refused");
    expect(result.message).toContain(text);
    expect(result.message).not.toContain("沒有這項能力");
    expect(data(result).cause).toBe(cause);
  });

  it("ack 在一般的 1.5 秒之後才到（等停止句在聽、等舊的停穩）：用正式的等待時間，仍照 accepted 等到做完", async () => {
    await start({ ackDelayMs: (c) => (c.action === "move" ? 1_700 : 0) });
    const adapter = new DuckAdapter(r!.hub, { enableAllTools: true });
    expect((await adapter.execute(DUCK_TOOL.move, { direction: "forward", distance_cm: 5 }, ctx())).status).toBe("confirmed");
  });

  it("只有鴨子終端開始的通話有這個工具；別的頁面叫不動", async () => {
    await start();
    const registry = new IntegrationRegistry({ enabled: { has: () => true } });
    registry.register(new DuckAdapter(r!.hub, { timing: FAST }));
    const names = (page?: string) => registry.functionSpecs("live", "zh-TW", page).map((s) => s.name);
    expect(names("duck")).toContain(toWireName(DUCK_TOOL.move));
    expect(names("main")).not.toContain(toWireName(DUCK_TOOL.move));
    const dispatcher = new IntegrationDispatcher(registry);
    const call = { tool: toWireName(DUCK_TOOL.move), args: { direction: "forward", distance_cm: 10 }, route: "live" as const, actor: "agent" as const, sessionId: "s" };
    expect(await dispatcher.execute({ ...call, page: "main" })).toMatchObject({ status: "refused", reason: "page_not_supported" });
    expect(sent()).toHaveLength(0);
    expect(await dispatcher.execute({ ...call, page: "duck" })).toMatchObject({ status: "confirmed" });
  });
});

describe("被拒絕時說真正的原因（使用者 2026-12-28 回報「說無法移動、又說上限 20 公分」）", () => {
  it.each([
    ["hardware_fault", "tilt_unknown", "方向感測器暫時沒讀到"],
    ["fallen", "tilt", "傾斜"],
    ["estop_latched", "estop", "緊急停止"],
    ["expired", "expired", "已經過期"],
    ["cancelled", "cancelled", "開始之前就被取消"],
  ] as const)("%s／%s：有自己的句子，data 帶 cause，不帶上限", async (reason, cause, text) => {
    await start({ rejectWith: (c) => (c.action === "move" ? { reason, cause } : null) });
    const result = await move({ direction: "backward", distance_cm: 20 });
    expect(result.status).toBe("refused");
    expect(result.message).toContain(text);
    expect(result.message).not.toContain("硬體故障");
    expect(data(result)).toMatchObject({ duck_reason: reason, cause });
    expect(data(result)).not.toHaveProperty("limits");
  });

  it("tilt_unknown 的句子：不叫人檢查接線、不說等一下就好", async () => {
    await start({ rejectWith: (c) => (c.action === "move" ? { reason: "hardware_fault", cause: "tilt_unknown" } : null) });
    const { message } = await move({ direction: "forward" });
    expect(message).not.toMatch(/接線|接頭|等一下/);
    expect(message).toContain("不要保證");
  });

  it.each([
    ["imu_unavailable", "讀不到方向", " detail=imu_unavailable"],
    ["imu_bias_not_ready", "零點還沒估好", " detail=imu_bias_not_ready"],
    ["imu_calibration_invalid", "校正檔有問題", " detail=imu_calibration_invalid"],
    ["not_ready", "履帶沒有開起來", ""],
  ] as const)("not_started 的 detail 是 %s：說得出是方向感測器的哪一種；不認得的照原本的說法、不進 log", async (detail, text, logged) => {
    const lines: string[] = [];
    await start({ rejectWith: (c) => (c.action === "move" ? { reason: "hardware_fault", cause: "not_started", detail } : null) });
    const adapter = new DuckAdapter(r!.hub, { timing: FAST, enableAllTools: true, log: (l) => lines.push(l) });
    const result = await adapter.execute(DUCK_TOOL.move, { direction: "forward" }, ctx());
    expect(result.message).toContain(text);
    expect(result.message).not.toMatch(/接線|接頭/);
    expect(data(result)).toMatchObject({ cause: "not_started", detail });
    expect(lines[1]).toBe(`鴨子：move 被拒 duck_reason=hardware_fault cause=not_started${logged}`);
  });

  it("沒有專屬句子的原因：照一般說法，data 還是帶 cause、不帶上限", async () => {
    await start({ rejectWith: (c) => (c.action === "move" ? { reason: "overheat", cause: "something_new" } : null) });
    const result = await move({ direction: "forward" });
    expect(result.message).toContain("過熱");
    expect(data(result)).toMatchObject({ duck_reason: "overheat", cause: "something_new" });
    expect(data(result)).not.toHaveProperty("limits");
  });

  it("鴨子說 out_of_range：附和這次有關的上限，數字照鴨子宣告的", async () => {
    await start({ moveLimits: { ...LIMITS, forward_m: 0.4, backward_m: 0.15 }, reject: (c) => (c.action === "move" ? "out_of_range" : null) });
    expect(data(await move({ direction: "backward", distance_cm: 10 })).limits).toEqual({ forward_cm: 40, backward_cm: 15 });
    expect(data(await move({ direction: "turn_left", degrees: 90 })).limits).toEqual({ turn_deg: 180 });
  });

  it("Nous 自己擋的超過上限：往前往後分開說；轉身只說度數", async () => {
    await start({ moveLimits: { ...LIMITS, forward_m: 0.4, backward_m: 0.15 } });
    const back = await move({ direction: "backward", distance_cm: 30 });
    expect(data(back)).toMatchObject({ limit_cm: 15, direction: "backward", limits: { forward_cm: 40, backward_cm: 15 } });
    expect(back.message).toContain("往前一次最多 data.limits.forward_cm 公分、往後一次最多 data.limits.backward_cm 公分");
    expect(back.message).not.toMatch(/\d/);
    const turn = await move({ direction: "turn_right", degrees: 270 });
    expect(data(turn)).toMatchObject({ limit_deg: 180 });
    expect(data(turn)).not.toHaveProperty("limits");
    expect(sent()).toHaveLength(0);
  });

  it.each([["tilt", "車身傾斜"], ["tilt_unknown", "方向感測器沒讀到"]] as const)("走到一半因為 %s 停下：說得出原因", async (reason, text) => {
    await start({ moveOutcome: { result: "failed", reason } });
    const result = await move({ direction: "forward" });
    expect(result.status).toBe("failed");
    expect(result.message).toContain(text);
  });

  it("log：鴨子拒絕記代碼；Nous 擋下記方向和數值；detail 的文字不記", async () => {
    const lines: string[] = [];
    await start({ rejectWith: (c) => (c.action === "move" ? { reason: "hardware_fault", cause: "tilt_unknown", detail: "不該進 log 的文字" } : null) });
    const adapter = new DuckAdapter(r!.hub, { timing: FAST, enableAllTools: true, log: (l) => lines.push(l) });
    await adapter.execute(DUCK_TOOL.move, { direction: "backward", distance_cm: 20 }, ctx());
    await adapter.execute(DUCK_TOOL.move, { direction: "backward", distance_cm: 30 }, ctx());
    await adapter.execute(DUCK_TOOL.move, { direction: "turn_left", degrees: 270 }, ctx());
    await adapter.execute(DUCK_TOOL.move, { direction: "不該進 log 的文字", degrees: "不該進 log 的文字" }, ctx());
    expect(lines.slice(0, 4)).toEqual([
      '鴨子：送出 move {"distance_m":-0.2}',
      "鴨子：move 被拒 duck_reason=hardware_fault cause=tilt_unknown",
      "鴨子：move 沒有送出 why=over_limit direction=backward distance_cm=30 limit_cm=20",
      "鴨子：move 沒有送出 why=over_limit direction=turn_left degrees=270 limit_deg=180",
    ]);
    expect(lines.join("\n")).not.toContain("不該進 log");
  });

  it("做完的移動：log 只有原本的送出那一行", async () => {
    const lines: string[] = [];
    await start();
    const adapter = new DuckAdapter(r!.hub, { timing: FAST, enableAllTools: true, log: (l) => lines.push(l) });
    expect((await adapter.execute(DUCK_TOOL.move, { direction: "forward", distance_cm: 10 }, ctx())).status).toBe("confirmed");
    expect(lines).toEqual(['鴨子：送出 move {"distance_m":0.1}']);
  });
});

describe("再往右一點（look more）", () => {
  const look = (args: Record<string, unknown>) => r!.adapter.execute(DUCK_TOOL.look, args, ctx());

  it("鴨子宣告 look_relative：送相對位移，用鴨子回的絕對目標確認", async () => {
    await start({ lookRelative: true });
    await look({ direction: "right", amount: "a_little" });
    const result = await look({ direction: "right", degrees: 10, more: true });
    const params = r!.duck.received.filter((c) => c.action === "look")[1]!.params!;
    expect(params).toMatchObject({ relative: true });
    expect(params.head_yaw as number).toBeCloseTo(-0.1745, 3);
    expect(result.status).toBe("confirmed");
    expect(data(result).applied_deg.head_yaw).toBe(-25);
  });

  it("舊的鴨子：用讀到的角度換算成絕對弧度，不送 relative", async () => {
    await start();
    await look({ direction: "right", amount: "a_little" });
    await sleep(120);
    const result = await look({ direction: "right", degrees: 10, more: true });
    expect(r!.duck.received.filter((c) => c.action === "look")[1]!.params).not.toHaveProperty("relative");
    expect(result.status).toBe("confirmed");
    expect(data(result).applied_deg.head_yaw).toBe(-25);
  });

  it("沒說多少＝一點；讀不到角度、沒有方向或 center：不送", () => {
    const hello = { look_relative: true } as never;
    const plan = planLook({ direction: "left", more: true }, { hello } as never) as { params: Record<string, number> };
    expect(plan.params.head_yaw).toBeCloseTo((15 * Math.PI) / 180);
    expect(planLook({ direction: "left", more: true }, { hello: null, state: null } as never)).toHaveProperty("refuse");
    expect(planLook({ more: true }, { hello } as never)).toHaveProperty("refuse");
    expect(planLook({ direction: "center", more: true }, { hello } as never)).toHaveProperty("refuse");
  });
});

describe("給模型的說明", () => {
  it("向右看是轉頭、向右轉是轉身；不複誦、不自己改小", async () => {
    const tool = new DuckAdapter({} as never).tools().find((t) => t.id === DUCK_TOOL.move)!;
    expect(tool.description).toContain("「向右看」是轉頭");
    expect(tool.description).toContain("不要先複誦");
    expect(tool.description).toContain("不要自己改小");
    expect(DUCK_RULE).toContain("app__duck__move 只有 confirmed 才說做完了");
    expect(DUCK_RULE).toContain("只有 message 說超過上限時才提上限");
  });

  // 使用者 2027-01-01 回報：鴨子常說「沒有腳也沒有履帶」，要一直叫它檢查才會動。
  const specs = (registry: IntegrationRegistry, page?: string) => (locale?: "zh-TW" | "en") => registry.functionSpecs("live", locale, page);
  const text = (integrations: ReturnType<typeof specs>) => buildLiveInstructions([], new Date(0), { mcp: [], integrations });

  it("語音模型知道身體有履帶、被要求移動就交辦：每一通都有，不等狀態（沒連線、沒開功能時也一樣）", async () => {
    const registry = new IntegrationRegistry({ enabled: new Set(["duck"]) });
    r = await rig({ connect: false });
    registry.register(new DuckAdapter(r.hub));
    expect(r.hub.snapshot().connected).toBe(false);
    const before = text(specs(registry, "duck"));
    expect(before).toContain(DUCK_MOVE_RULE_LIVE);
    await r.duck.connect();
    await sleep(60);
    expect(r.hub.snapshot().hello?.move_limits).toBeUndefined();
    expect(text(specs(registry, "duck"))).toBe(before);
    expect(DUCK_MOVE_RULE_LIVE).toContain("第一次就交辦");
    expect(DUCK_MOVE_RULE_LIVE).toContain("不要自己說沒有腳、沒有履帶或不能移動");
    expect(DUCK_MOVE_RULE_LIVE).toContain("照結果說的原因講");
  });

  it("沒有移動工具的通話（Mac 主視窗、沒有鴨子）一個字都不多", async () => {
    const registry = new IntegrationRegistry({ enabled: new Set(["duck"]) });
    r = await rig({ connect: false });
    registry.register(new DuckAdapter(r.hub));
    const caps = (integrations: ReturnType<typeof specs>) => ({ webSearch: false, mcp: [], integrations }) as Parameters<typeof realtimeToolRules>[0];
    expect(text(specs(registry))).not.toContain("履帶");
    expect(realtimeToolRules(caps(specs(registry)))).not.toContain(DUCK_MOVE_RULE);
    expect(realtimeToolRules(caps(specs(registry, "duck")))).toContain(DUCK_MOVE_RULE);
    expect(text(() => [])).not.toContain("履帶");
  });

  it("工具說明裡的上限照鴨子現在宣告的：改了就跟著變；沒宣告或斷線時不寫", async () => {
    await start();
    const registry = new IntegrationRegistry({ enabled: new Set(["duck"]) });
    registry.register(new DuckAdapter(r!.hub));
    const described = (locale: "zh-TW" | "en" = "zh-TW") => specs(registry, "duck")(locale).find((s) => s.name === "app__duck__move")!.description;
    expect(described()).toContain("往前 50 公分、往後 20 公分、轉身 180 度");
    expect(described("en")).toContain("50 cm forward, 20 cm backward, 180 degrees");
    r!.duck.setMoveLimits({ ...LIMITS, forward_m: 1.2, backward_m: 0.35, turn_deg: 90 });
    await sleep(60);
    expect(described()).toContain("往前 120 公分、往後 35 公分、轉身 90 度");
    expect((await move({ direction: "turn_left", degrees: 91 })).status).toBe("refused");
    expect((await move({ direction: "backward", distance_cm: 36 })).status).toBe("refused");
    expect(sent()).toHaveLength(0);
    expect((await move({ direction: "forward", distance_cm: 100 })).status).toBe("confirmed");
    r!.duck.disconnect();
    await sleep(60);
    expect(described()).not.toContain("鴨子現在一次的上限");
  });
});
