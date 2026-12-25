import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BrainGate, drawsAtLoad, type DrawnBrain } from "../src/brain-gate.ts";
import { RENDER_BUDGETS } from "../src/performance.ts";
import type { BrainVisualState } from "../src/brain.ts";

// DUCK-13：鴨子終端的頁面不建立、不啟動電子腦的繪製。真的頁面在 scripts/verify-duck-no-brain-browser.mjs。

const state: BrainVisualState = { conversation: "idle", listening: true, working: false, layout: "center", progress: null };
const webgl = { requested: "webgl", active: "webgl", fallback: null, detail: null } as const;

function setup() {
  const calls: string[] = [];
  const log = (name: string) => vi.fn((...args: unknown[]) => { calls.push([name, ...args.map((a) => JSON.stringify(a))].join(" ")); });
  const fake = {
    start: log("start"), stop: log("stop"), setRenderBudget: log("budget"), setDistanceScale: log("distance"), setProximityZoom: log("zoom"),
    setState: log("state"), setMemoriesCorner: log("corner"), pulse: log("pulse"), cuePing: log("ping"),
    setRendererPreference: vi.fn(() => { calls.push("renderer"); fake.onRendererChange?.(webgl); return webgl; }),
    rendererStatus: () => webgl, frameStats: () => ({ fps: 20, drawMs: 1 }), hitTest: () => true, memoriesCorner: () => ({ x: 3, y: 4 }),
    onRendererChange: null as DrawnBrain["onRendererChange"],
  };
  const create = vi.fn(() => fake as unknown as DrawnBrain);
  const decided = vi.fn();
  return { gate: new BrainGate({ create, decided }), fake, create, decided, calls };
}

describe("BrainGate", () => {
  it("only the Mac window, plain browsers and rpi4 draw before the settings arrive", () => {
    expect([null, "rpi4", "duck", "kitchen"].map(drawsAtLoad)).toEqual([true, true, false, false]);
  });

  it("a page that must not draw never creates a brain, and every call is still safe", () => {
    const { gate, create, decided } = setup();
    gate.setRenderBudget(RENDER_BUDGETS.balanced);
    gate.setRendererPreference(true);
    gate.setDrawing(false);
    gate.setState(state);
    gate.setMemoriesCorner(true);
    gate.setDistanceScale(1.2);
    gate.setProximityZoom(2);
    gate.pulse("submit", null);
    gate.cuePing();
    expect(create).not.toHaveBeenCalled();
    expect(decided.mock.calls).toEqual([[false]]);
    expect(gate.active).toBe(false);
    expect(gate.frameStats()).toBeNull();
    expect(gate.hitTest(1, 1)).toBe(false);
    expect(gate.memoriesCorner()).toEqual({ x: 0, y: 0 });
    expect(gate.rendererStatus()).toEqual({ requested: "webgl", active: "canvas", fallback: null, detail: null });
  });

  it("another terminal starts late with the latest settings; pulses from before are not replayed", () => {
    const { gate, create, calls } = setup();
    gate.setRenderBudget(RENDER_BUDGETS.full);
    gate.setRenderBudget(RENDER_BUDGETS.light);
    gate.setState(state);
    gate.pulse("submit", null);
    gate.setDrawing(true);
    gate.setDrawing(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([`budget ${JSON.stringify(RENDER_BUDGETS.light)}`, `state ${JSON.stringify(state)}`, "start"]);
    gate.pulse("submit", null);
    expect(calls.at(-1)).toMatch(/^pulse/);
    expect(gate.hitTest(1, 1)).toBe(true);
    expect(gate.frameStats()).toEqual({ fps: 20, drawMs: 1 });
  });

  it("the renderer callback is not fired while the settings are being applied, only for later changes", () => {
    const { gate } = setup();
    const changed = vi.fn();
    gate.setRendererPreference(true);
    gate.onRendererChange = changed;
    gate.start();
    expect(changed).not.toHaveBeenCalled();
    gate.setRendererPreference(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("when creating the brain fails, the error surfaces and later calls stay safe", () => {
    const gate = new BrainGate({ create: () => { throw new Error("canvas"); } });
    expect(() => gate.setDrawing(true)).toThrow("canvas");
    expect(() => { gate.pulse("submit", null); gate.cuePing(); gate.setState(state); }).not.toThrow();
    expect(gate.hitTest(1, 1)).toBe(false);
    expect(gate.active).toBe(false);
  });

  it("a page that was drawing and turns out to be the duck's stops; it can start again without a second brain", () => {
    const { gate, create, decided, calls } = setup();
    gate.start();
    gate.setDrawing(false);
    gate.setState(state);
    expect(calls).toEqual(["start", "stop"]);
    gate.setDrawing(true);
    expect(calls).toEqual(["start", "stop", `state ${JSON.stringify(state)}`, "start"]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(decided.mock.calls).toEqual([[true], [false], [true]]);
  });
});

describe("main.ts wiring", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  it("the duck page decides from the core's settings and mounts none of the look-only parts", () => {
    expect(main).toContain("if (drawsAtLoad(bridges.terminal)) brain.start();");
    expect(main).toContain("brain.setDrawing(!value.duck?.terminal);");
    expect(main).toContain("clockCorner.setEnabled(value.clock?.enabled === true && !value.duck?.terminal);");
    expect(main).toContain("homeCorner.setEnabled(value.home_corner?.enabled === true && !value.duck?.terminal);");
    expect(main).toContain("!!prefs?.enabled && !settings?.duck?.terminal && connected");
  });
});
