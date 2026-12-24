import { afterEach, describe, expect, it } from "vitest";
import { DUCK_TOOL, DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { ctx, FAST, rig, type Rig } from "./fixtures/duck-rig.ts";

// 重現（2026-12-24）：使用者說「轉頭常失敗：有時候鴨子說他沒有頭，有時候說好但沒轉」。
// 這個檔案固定的是 main b11baae（也是使用者開發實例 d29e215 在轉頭這部分）的「現況」，不是想要的行為：
// 修好之後這些斷言要跟著翻過來（見 Open_Duck_Mini ADR-0034 草案的判準）。
// 驗證層級：mock 鴨子（tests/fixtures/mock-duck.ts，標示 mock）。duckd 端的行為（停放、休息時段、接手視窗、
// 到位後停 3 秒交還）是讀 Open_Duck_Mini v2 的 duckd 程式推得的，這裡只模擬它回給 Nous 的東西。

type Data = Record<string, any>;
const data = (result: { data?: unknown }) => result.data as Data;

let r: Rig | null = null;
afterEach(async () => {
  await r?.close();
  r = null;
});

describe("症狀一「說沒有頭」：頭不能動時，回給模型的字是「沒有這項能力（硬體沒裝）」", () => {
  it("頭停放中或沒接手（duckd 把 capability head 報成 unsupported）：Nous 送出前就拒絕，字面是硬體沒裝", async () => {
    r = await rig();
    const adapter = new DuckAdapter(r.hub, { timing: FAST });
    // duckd core.py:335-341：停放中「head parked … re-engages on conversation」、沒接手「servo bus not engaged …」都是 unsupported。
    r.duck.setCapability("head", "unsupported", "head parked: torque held, duckd monitoring voltage/temperature; re-engages on conversation");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await adapter.execute(DUCK_TOOL.look, { head_yaw: -0.5 }, ctx());
    expect(result.status).toBe("refused");
    expect(result.message).toContain("沒有這項能力（硬體沒裝或還沒驗證）");
    // 真正的原因（停放中、對話開始就會接手）沒有進到給模型的字。
    expect(result.message).not.toContain("停放");
    expect(r.duck.received.some((c) => c.action === "look")).toBe(false);
  });

  it("duckd 在休息時段或頭沒接手時拒絕 look（reason unsupported）：給模型的字一樣是硬體沒裝，detail 只在 data", async () => {
    r = await rig({ duck: { reject: (c) => (c.action === "look" ? "unsupported" : null) } });
    const adapter = new DuckAdapter(r.hub, { timing: FAST });
    const result = await adapter.execute(DUCK_TOOL.look, { head_yaw: -0.5 }, ctx());
    expect(result.status).toBe("refused");
    expect(result.message).toBe("（模擬）鴨子拒絕了，沒有執行：鴨子沒有這項能力（硬體沒裝或還沒驗證）。");
    expect(data(result).duck_reason).toBe("unsupported");
  });
});

describe("症狀二「說好但沒轉」：工具結果是 confirmed，但頭可能沒轉到使用者以為的地方", () => {
  it("角度被夾限：仍回 confirmed＋「頭已經轉到位」，夾到多少只在 applied", async () => {
    r = await rig();
    const adapter = new DuckAdapter(r.hub, { timing: FAST });
    // mock 的 head_yaw 上限 ±0.5；duckd 實際還有「接手位置 ±head.window_deg」（預設 15°≈0.26 rad）的視窗。
    const result = await adapter.execute(DUCK_TOOL.look, { head_yaw: -1.4, duration_s: 0.2 }, ctx());
    expect(result.status).toBe("confirmed");
    expect(data(result).reached).toBe(true);
    expect(result.message).toContain("頭已經轉到位");
    expect(data(result).clamped).toBe(true);
  });

  it("轉得慢、讀回時還沒到位：仍是 confirmed（reached false），模型拿到的是「已經開始轉」", async () => {
    r = await rig({ duck: { speed: 0.2 } });
    const adapter = new DuckAdapter(r.hub, { timing: FAST });
    const result = await adapter.execute(DUCK_TOOL.look, { head_yaw: 0.5, duration_s: 0.3 }, ctx());
    expect(result.status).toBe("confirmed");
    expect(data(result).reached).toBe(false);
    expect(result.message).toContain("頭已經開始轉，還沒到位");
  });

  it("「向右看」要模型自己給負的弧度：工具只收絕對弧度，沒有方向參數", async () => {
    r = await rig();
    const adapter = new DuckAdapter(r.hub, { timing: FAST, enableAllTools: true });
    const look = adapter.tools().find((t) => t.id === DUCK_TOOL.look)!;
    const props = Object.keys((look.inputSchema as { properties: Record<string, unknown> }).properties);
    expect(props.sort()).toEqual(["duration_s", "head_pitch", "head_roll", "head_yaw", "neck_pitch"]);
    expect(look.description).toContain("弧度");
  });
});
