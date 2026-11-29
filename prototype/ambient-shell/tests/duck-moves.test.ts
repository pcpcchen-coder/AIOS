import { afterEach, describe, expect, it } from "vitest";
import { DUCK_MOVE_TTL_MS, DUCK_TOOL, DuckAdapter, describeMoves } from "../server/integrations/adapters/duck.ts";
import { IntegrationRegistry } from "../server/integrations/registry.ts";
import { buildLiveInstructions, DUCK_RULE, realtimeToolRules } from "../server/realtime.ts";
import type { DuckMove } from "../shared/duck-link.ts";
import { ctx, FAST, rig, until, type Rig } from "./fixtures/duck-rig.ts";

// DUCK-4：鴨子設定頁的具名動作（hello.moves）→ 給模型看的說明、gesture 執行；語音模型的鴨子規則。
// 驗證層級：單元／整合測試（TypeScript 的 mock 鴨子），不是實機。

let r: Rig | null = null;
afterEach(async () => {
  await r?.close();
  r = null;
});

const MOVES: DuckMove[] = [
  { name: "look_up", label: "抬頭", phrases: ["抬頭", "頭抬起來"] },
  { name: "nod_twice", label: "點點頭", phrases: ["點點頭"] },
];

const gestureSpec = (registry: IntegrationRegistry, locale: "zh-TW" | "en" = "zh-TW") => registry.functionSpecs("live", locale).find((s) => s.name === "app__duck__gesture")!;

function registryFor(adapter: DuckAdapter): IntegrationRegistry {
  const registry = new IntegrationRegistry({ enabled: new Set(["duck"]) } as never);
  registry.register(adapter);
  return registry;
}

describe("具名動作的說明", () => {
  it("鴨子回報 moves 時，gesture 的說明帶名稱與說法；沒有時用原本的說明", async () => {
    r = await rig({ duck: { moves: MOVES } });
    const registry = registryFor(r.adapter);
    const zh = gestureSpec(registry).description;
    expect(zh).toContain("look_up（抬頭）：抬頭／頭抬起來");
    expect(zh).toContain("nod_twice（點點頭）：點點頭");
    expect(gestureSpec(registry, "en").description).toContain("look_up (抬頭): 抬頭 / 頭抬起來");
    // 其他工具的說明不變
    expect(registry.functionSpecs("live").find((s) => s.name === "app__duck__look")!.description).toBe(r.adapter.tools().find((t) => t.id === DUCK_TOOL.look)!.description);

    await r.close();
    r = await rig();
    expect(gestureSpec(registryFor(r.adapter)).description).toBe(r.adapter.tools().find((t) => t.id === DUCK_TOOL.gesture)!.description);
  });

  it("對應表改了（鴨子重送 hello），下一次的說明就跟著改，不用重連", async () => {
    r = await rig({ duck: { moves: MOVES } });
    const registry = registryFor(r.adapter);
    r.duck.setMoves([{ name: "look_left", label: "看左邊", phrases: ["看左邊"] }]);
    await until(() => gestureSpec(registry).description.includes("look_left"));
    expect(gestureSpec(registry).description).not.toContain("look_up");
  });

  it("清單最多列 32 筆", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `m${i}`, label: `動作${i}`, phrases: [`說法${i}`] }));
    expect(describeMoves(many, "zh-TW").split("；")).toHaveLength(32);
  });
});

describe("用 gesture 執行具名動作", () => {
  it("具名動作用較長的時效送出、記一行參數；動作庫的名稱照舊 3 秒", async () => {
    const logs: string[] = [];
    r = await rig({ duck: { moves: MOVES } });
    const adapter = new DuckAdapter(r.hub, { timing: FAST, log: (l) => logs.push(l) });
    expect(await adapter.execute(DUCK_TOOL.gesture, { name: "look_up" }, ctx())).toMatchObject({ status: "confirmed" });
    expect(await adapter.execute(DUCK_TOOL.gesture, { name: "nod" }, ctx())).toMatchObject({ status: "confirmed" });
    const sent = r.duck.received.filter((c) => c.action === "gesture");
    expect(sent.map((c) => [c.params, c.ttl_ms])).toEqual([[{ name: "look_up" }, DUCK_MOVE_TTL_MS], [{ name: "nod" }, 3_000]]);
    expect(logs).toEqual(['鴨子：送出 gesture {"name":"look_up"}', '鴨子：送出 gesture {"name":"nod"}']);
  });

  it("look 的參數也記下來（只有角度與時間）", async () => {
    const logs: string[] = [];
    r = await rig();
    const adapter = new DuckAdapter(r.hub, { timing: FAST, log: (l) => logs.push(l) });
    await adapter.execute(DUCK_TOOL.look, { head_pitch: 0.2, duration_s: 0.3 }, ctx());
    expect(logs).toEqual(['鴨子：送出 look {"head_pitch":0.2,"duration_s":0.3}']);
  });

  it("不在清單上的名稱照舊拒絕、不送出", async () => {
    r = await rig({ duck: { moves: MOVES } });
    const result = await r.adapter.execute(DUCK_TOOL.gesture, { name: "look_down" }, ctx());
    expect(result).toMatchObject({ status: "refused" });
    expect(r.duck.received.some((c) => c.action === "gesture")).toBe(false);
  });
});

describe("語音模型的鴨子規則", () => {
  const duckSpecs = () => [{ type: "function" as const, name: "app__duck__gesture", description: "x", parameters: { type: "object" } }];
  const otherSpecs = () => [{ type: "function" as const, name: "app__timer__start", description: "x", parameters: { type: "object" } }];

  it("有鴨子工具時，工具規則加上鴨子規則；沒有時不加", () => {
    expect(realtimeToolRules({ webSearch: false, mcp: [], integrations: duckSpecs as never })).toContain(DUCK_RULE);
    expect(realtimeToolRules({ webSearch: false, mcp: [], integrations: otherSpecs as never })).not.toContain(DUCK_RULE);
  });

  it("ChatGPT 方案的語音模型：有鴨子工具時要它把動作交辦", () => {
    const withDuck = buildLiveInstructions([], new Date(0), { mcp: [], integrations: duckSpecs as never });
    const without = buildLiveInstructions([], new Date(0), { mcp: [], integrations: otherSpecs as never });
    expect(withDuck).toContain("鴨子就是你的身體");
    expect(withDuck).toContain("每一句都要交辦");
    expect(without).not.toContain("鴨子就是你的身體");
  });
});
