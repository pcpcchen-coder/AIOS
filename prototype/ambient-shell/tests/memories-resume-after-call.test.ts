// Pi（?terminal=）對話後不回到回憶模式（George 2026-12-20，docs/validation/memories-resume-after-call-2026-12-20.md）。
// 全部是 fixture：假的時鐘、假的請求與合成的 Shell 狀態，沒有麥克風、鏡頭、模型或私人照片。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callSurfaceToClose, ConnectWatch, IDLE_INPUT_CLOSE_MS, IdleInputGuard, inputAfterCall, REALTIME_CONNECT_TIMEOUT_MS } from "../src/call-end.ts";
import { initialShell, reduceShell, type ShellState, type Surface, type SurfaceKind } from "../src/shell-state.ts";
import { MEMORIES_OFF, stepMemories, type MemoriesItem, type MemoriesState } from "../shared/memories.ts";
import {
  isMemoriesHoldName,
  MEMORIES_HOLD_REPORT_MS,
  MEMORIES_HOLD_SENSORS,
  MEMORIES_HOLD_SURFACES,
  MemoriesHoldTracker,
  parseMemoriesHold,
} from "../shared/memories-hold.ts";
import type { SensorState } from "../shared/sense.ts";
import { MEMORIES_FETCH_TIMEOUT_MS, refreshMemoriesItems } from "../src/memories.ts";
import { MemoriesHoldLog } from "../server/memories-hold-log.ts";
import { startNous, type NousHandle } from "../server/nous.ts";

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

// 編譯期核對：允許清單和真正的型別一致（tsc --noEmit 會檢查測試）。
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const surfacesMatch: Same<(typeof MEMORIES_HOLD_SURFACES)[number], SurfaceKind> = true;
const sensorsMatch: Same<(typeof MEMORIES_HOLD_SENSORS)[number], SensorState> = true;
void surfacesMatch;
void sensorsMatch;

/** 回憶模式的狀態機跑 10 分鐘（其他條件都沒事，只看輸入列），回傳最後的階段。和原始 probe 相同的方法。 */
function phaseAfter10Min(shell: ShellState): MemoriesState["phase"] {
  let st = MEMORIES_OFF;
  for (let t = 0; t <= 10 * 60_000; t += 1000) st = stepMemories(st, { now: t, enabled: true, busy: shell.listening || shell.surface !== null, hasItems: true, idleMs: 60_000 });
  return st.phase;
}

function afterCall(code: string | undefined, draft = "", surface: Surface | null = null): ShellState {
  const start: ShellState = { ...initialShell, surface };
  return reduceShell(start, { type: inputAfterCall(code, draft, surface) === "close" ? "input.close" : "input.open" });
}

const memorySurface = (request_id: string): Surface => ({ surface_id: "s1", kind: "memory", visibility_reason: "user_request", request_id, task_id: null, artifact_id: null, message: null });

describe("fix 1a: a goodbye ending is a normal ending (probe: goodbye left memories busy forever)", () => {
  it("idle, max_duration and goodbye close an empty input when no surface is open; memories then show", () => {
    for (const code of ["idle", "max_duration", "goodbye"]) {
      const shell = afterCall(code);
      expect(shell.listening, code).toBe(false);
      expect(phaseAfter10Min(shell), code).toBe("showing");
    }
  });

  it("real failures (no code) still open the input for an honest error; drafts and open surfaces are kept", () => {
    expect(inputAfterCall(undefined, "", null)).toBe("open");
    expect(inputAfterCall("goodbye", "把冷氣", null)).toBe("open");
    expect(inputAfterCall("goodbye", "", memorySurface("r1"))).toBe("open");
    expect(inputAfterCall("hidden", "", null)).toBe("open");
  });

  it("main.ts: both the realtime and voice-mode onClosed use inputAfterCall; goodbye is not sent to the core's cost record", () => {
    const callbacks = main.slice(main.indexOf("const realtimeCallbacks: RealtimeCallbacks = {"));
    const closed = callbacks.slice(callbacks.indexOf("onClosed: (reason, code) => {"), callbacks.indexOf("\n};\n"));
    expect(closed).toContain('if (inputAfterCall(code, input.value, shell.surface) === "close") {\n      dispatch({ type: "input.close" });\n      return;\n    }');
    expect(closed).toContain("const pageReason = parsePageEndReason(code);");
    expect(closed).not.toMatch(/code === "idle" \|\| code === "max_duration"/);
    const voiceMode = main.slice(main.indexOf("const conversation = new VoiceConversation("), main.indexOf("let pendingConsent"));
    expect(voiceMode).toContain("if (inputAfterCall(code, input.value, shell.surface) === \"close\") {");
  });
});

describe("fix 1b: idle empty-input safety net", () => {
  const view = { listening: true, draft: "", consent: false, composing: false, callActive: false };

  it("closes an empty, untouched input after IDLE_INPUT_CLOSE_MS (about a minute)", () => {
    expect(IDLE_INPUT_CLOSE_MS).toBe(60_000);
    const g = new IdleInputGuard();
    expect(g.step(0, view)).toBe(false);
    expect(g.step(IDLE_INPUT_CLOSE_MS - 1, view)).toBe(false);
    expect(g.step(IDLE_INPUT_CLOSE_MS, view)).toBe(true);
  });

  it("never closes while the user is typing: any key, input or tap restarts the minute", () => {
    const g = new IdleInputGuard();
    g.step(0, view);
    for (let t = 10_000; t <= 300_000; t += 10_000) {
      g.touch(t);
      expect(g.step(t + 5_000, view)).toBe(false);
    }
  });

  it("never closes with a draft, a consent prompt, IME composition or during a call", () => {
    for (const patch of [{ draft: "明天提醒我" }, { consent: true }, { composing: true }, { callActive: true }]) {
      const g = new IdleInputGuard();
      for (let t = 0; t <= 10 * IDLE_INPUT_CLOSE_MS; t += 1000) expect(g.step(t, { ...view, ...patch }), JSON.stringify(patch)).toBe(false);
    }
  });

  it("a draft that is cleared starts a fresh minute (not counted from when the input opened)", () => {
    const g = new IdleInputGuard();
    g.step(0, view);
    g.step(30_000, { ...view, draft: "a" });
    expect(g.step(40_000, view)).toBe(false);
    expect(g.step(40_000 + IDLE_INPUT_CLOSE_MS - 1, view)).toBe(false);
    expect(g.step(40_000 + IDLE_INPUT_CLOSE_MS, view)).toBe(true);
  });

  it("main.ts runs it in syncMemories with the real draft, consent box and call state, and touch listens on every page", () => {
    const sync = main.slice(main.indexOf("function syncMemories(): void {"), main.indexOf("const was = memoriesState.phase;", main.indexOf("function syncMemories(): void {")));
    expect(sync).toContain("if (idleInput.step(now, {");
    expect(sync).toContain("draft: input.value,");
    expect(sync).toContain("consent: !consentBox.hidden,");
    expect(sync).toContain('dispatch({ type: "input.close" });');
    expect(main).toContain('for (const type of ["keydown", "pointerdown", "input", "wheel", "touchstart"] as const) {\n  window.addEventListener(type, () => idleInput.touch(performance.now()), { capture: true, passive: true });');
  });
});

describe("fix 2: surfaces opened by the call close when it ends", () => {
  it("only memory/delegate cards registered by the call are closed; a memory view the user opened stays", () => {
    const callIds = new Set(["call_r1"]);
    expect(callSurfaceToClose(memorySurface("call_r1"), callIds)).toBe(true);
    expect(callSurfaceToClose(memorySurface("user_r9"), callIds)).toBe(false);
    expect(callSurfaceToClose({ ...memorySurface("call_r1"), kind: "settings" }, callIds)).toBe(false);
    expect(callSurfaceToClose(null, callIds)).toBe(false);
  });

  it("main.ts: stopRealtime and onClosed both end the search panel and call cards; call cards register their request id", () => {
    const stop = main.slice(main.indexOf("function stopRealtime("), main.indexOf("function makeRealtimeSession("));
    expect(stop).toContain("if (hadCall) endCallSurfaces();");
    const end = main.slice(main.indexOf("function endCallSurfaces(): void {"), main.indexOf("/** 沒有同意：每條路徑每次執行只說一次。 */"));
    expect(end).toContain("endSearchPanel();");
    expect(end).toContain('if (callSurfaceToClose(shell.surface, callSurfaceRequests)) dispatch({ type: "dismiss" });');
    const events = main.slice(main.indexOf("function onLiveMemoryEvent("), main.indexOf("function showCallMemory("));
    expect(events).not.toContain('dispatch({ type: "show.memory", request_id: userRequest() })');
    expect(events.match(/showCallMemory\(\)/g)).toHaveLength(3);
  });
});

describe("fix 4: realtime connect timeout", () => {
  it("fires once after REALTIME_CONNECT_TIMEOUT_MS while connecting; reaching listening or ending cancels it", () => {
    vi.useFakeTimers();
    try {
      expect(REALTIME_CONNECT_TIMEOUT_MS).toBe(30_000);
      const fired: number[] = [];
      const w = new ConnectWatch(() => fired.push(Date.now()));
      w.begin();
      w.phase("connecting", true);
      w.phase("off", true); // 改路徑中：不取消
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS - 1);
      expect(fired).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(fired).toHaveLength(1);
      expect(w.armed).toBe(false);
      w.begin();
      w.phase("listening", false);
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS * 2);
      expect(fired).toHaveLength(1);
      w.begin();
      w.phase("off", false);
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS * 2);
      expect(fired).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("main.ts arms it on start and per session, and the timeout stops the call with an honest reason", () => {
    const watch = main.slice(main.indexOf("const connectWatch = new ConnectWatch("), main.indexOf("const CONNECT_TIMEOUT_TEXT"));
    expect(watch).toContain('if (!realtimeStarting && realtime.current !== "connecting") return;');
    expect(watch).toContain("stopRealtime();");
    expect(watch).toContain("showSubtitle(t(CONNECT_TIMEOUT_TEXT), true);");
    const start = main.slice(main.indexOf("function startRealtime("), main.indexOf("const REALTIME_STATE_LABEL"));
    expect(start.match(/connectWatch\.begin\(\);/g)).toHaveLength(2);
    expect(main).toContain("connectWatch.phase(phase, realtimeStarting);");
    const en = JSON.parse(readFileSync(new URL("../src/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    expect(en["即時語音連線逾時，已停止連線；請稍後再試。"]).toMatch(/timed out/);
  });
});

describe("fix 5: a failed or hung items fetch keeps the list", () => {
  const items = [{ id: "m1" }, { id: "m2" }] as unknown as MemoriesItem[];

  it("a failure keeps the previous list and flags failed; a success (even empty) replaces it", async () => {
    expect(await refreshMemoriesItems(async () => { throw new Error("offline (fixture)"); }, items)).toEqual({ items, failed: true });
    expect(await refreshMemoriesItems(async () => ({ items: [] }), items)).toEqual({ items: [], failed: false });
  });

  it("a hung request times out after MEMORIES_FETCH_TIMEOUT_MS, is aborted and keeps the list", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | null = null;
      const pending = refreshMemoriesItems((s) => {
        signal = s;
        return new Promise(() => {});
      }, items);
      await vi.advanceTimersByTimeAsync(MEMORIES_FETCH_TIMEOUT_MS);
      expect(await pending).toEqual({ items, failed: true });
      expect(signal!.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("main.ts uses it instead of replacing the list with []", () => {
    expect(main).toContain("void refreshMemoriesItems((signal) => api.memoriesItems(signal), memoriesItems).then(({ items, failed }) => {");
    expect(main).not.toContain("() => { memoriesItems = []; },");
  });
});

describe("fix 6: privacy-safe hold diagnostic", () => {
  it("accepts only allow-listed names and integer seconds; text, titles and file names are refused", () => {
    expect(parseMemoriesHold({})).toBeUndefined();
    expect(parseMemoriesHold({ memories_hold: ["input", "surface:memory", "sensor:degraded", "items:12", "fetch_failed", "input"], memories_hold_s: 300 }))
      .toEqual({ memories_hold: ["fetch_failed", "input", "items:12", "sensor:degraded", "surface:memory"], memories_hold_s: 300 });
    for (const bad of [
      { memories_hold: ["IMG_0001.jpg"], memories_hold_s: 300 },
      { memories_hold: ["surface:我的照片"], memories_hold_s: 300 },
      { memories_hold: ["items:-1"], memories_hold_s: 300 },
      { memories_hold: ["sensor:"], memories_hold_s: 300 },
      { memories_hold: "input", memories_hold_s: 300 },
      { memories_hold: ["input"], memories_hold_s: 1.5 },
      { memories_hold: ["input"] },
      { memories_hold: Array(25).fill("input"), memories_hold_s: 300 },
    ]) expect(parseMemoriesHold(bad), JSON.stringify(bad)).toBeNull();
    expect(isMemoriesHoldName("realtime_starting")).toBe(true);
    expect(isMemoriesHoldName("對話已結束。")).toBe(false);
  });

  it("reports after MEMORIES_HOLD_REPORT_MS of busy (or waiting with no items), and resets when memories show", () => {
    expect(MEMORIES_HOLD_REPORT_MS).toBe(300_000);
    const t = new MemoriesHoldTracker();
    const names = vi.fn(() => ["input", "sensor:ok", "items:3", "a title with spaces"]);
    t.step(0, "busy", true, names);
    expect(t.report(MEMORIES_HOLD_REPORT_MS - 1)).toBeNull();
    expect(names).not.toHaveBeenCalled();
    t.step(MEMORIES_HOLD_REPORT_MS, "busy", true, names);
    expect(t.report(MEMORIES_HOLD_REPORT_MS)).toEqual({ memories_hold: ["input", "items:3", "sensor:ok"], memories_hold_s: 300 });
    t.step(MEMORIES_HOLD_REPORT_MS + 1000, "showing", true, names);
    expect(t.report(MEMORIES_HOLD_REPORT_MS + 1000)).toBeNull();
    t.step(0, "waiting", true, names);
    expect(t.report(10 * MEMORIES_HOLD_REPORT_MS)).toBeNull();
    t.step(0, "waiting", false, () => ["items:0", "fetch_failed"]);
    t.step(MEMORIES_HOLD_REPORT_MS, "waiting", false, () => ["items:0", "fetch_failed"]);
    expect(t.report(MEMORIES_HOLD_REPORT_MS)?.memories_hold).toEqual(["fetch_failed", "items:0"]);
  });

  it("the core logs one line per change of the set, and a cleared line once", () => {
    const lines: string[] = [];
    const log = new MemoriesHoldLog((l) => lines.push(l));
    log.note("rpi4", undefined);
    log.note("rpi4", { memories_hold: ["input"], memories_hold_s: 300 });
    log.note("rpi4", { memories_hold: ["input"], memories_hold_s: 310 });
    log.note("rpi4", { memories_hold: ["input", "surface:memory"], memories_hold_s: 320 });
    log.note("rpi4", undefined);
    log.note("rpi4", undefined);
    expect(lines).toEqual([
      "[memories] terminal=rpi4 held 300s by: input",
      "[memories] terminal=rpi4 held 320s by: input, surface:memory",
      "[memories] terminal=rpi4 hold cleared",
    ]);
  });

  it("main.ts builds the names from the same flags memoriesBusy uses and sends them only on the terminal heartbeat", () => {
    expect(main).toContain("function memoriesBusy(): boolean {\n  return memoriesBusyFlags().length > 0;\n}");
    expect(main).toContain("return [...memoriesBusyFlags(), `sensor:${sensorState}`, `items:${memoriesItems.length}`, ...(memoriesFetchFailed ? [\"fetch_failed\"] : [])];");
    expect(main).toContain("memoriesHold.step(now, phase, memoriesItems.length > 0, memoriesHoldNames);");
    expect(main).toContain("return api.terminalHeartbeat(terminal, memoriesHold.report(performance.now()));");
  });
});

describe("POST /api/terminal/heartbeat with memories_hold through startNous", () => {
  let core: NousHandle | null = null;
  let root: string | null = null;
  afterEach(async () => {
    await core?.close();
    core = null;
    if (root) rmSync(root, { recursive: true, force: true });
    root = null;
  });

  it("validates the optional field, logs [memories] once per change and never logs refused content", async () => {
    root = mkdtempSync(join(tmpdir(), "nous-memories-hold-"));
    const lines: string[] = [];
    core = await startNous({
      envFile: null,
      dataDir: join(root, "data"),
      distDir: join(root, "no-dist"),
      fallbackPort: true,
      overrides: { NOUS_CONFIG_DIR: join(root, "config"), NOUS_PROVIDER: "mock", PORT: String(await freePort()) },
      log: (l) => lines.push(l),
    });
    const beat = (body: unknown) => fetch(`${core!.url}/api/terminal/heartbeat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await beat({ terminal: "rpi4" })).status).toBe(200);
    expect((await beat({ terminal: "rpi4", memories_hold: ["input", "sensor:ok", "items:4"], memories_hold_s: 300 })).status).toBe(200);
    expect((await beat({ terminal: "rpi4", memories_hold: ["input", "sensor:ok", "items:4"], memories_hold_s: 310 })).status).toBe(200);
    expect((await beat({ terminal: "rpi4", memories_hold: ["秘密的標題"], memories_hold_s: 320 })).status).toBe(400);
    expect((await beat({ terminal: "rpi4" })).status).toBe(200);
    const memories = lines.filter((l) => l.startsWith("[memories]"));
    expect(memories).toEqual(["[memories] terminal=rpi4 held 300s by: input, items:4, sensor:ok", "[memories] terminal=rpi4 hold cleared"]);
    expect(lines.join("\n")).not.toContain("秘密的標題");
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}
