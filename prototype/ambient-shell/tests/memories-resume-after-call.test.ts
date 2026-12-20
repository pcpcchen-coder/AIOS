// Pi（?terminal=）對話後不回到回憶模式（George 2026-12-20，docs/validation/memories-resume-after-call-2026-12-20.md）。
// 全部是 fixture：假的時鐘、假的請求與合成的 Shell 狀態，沒有麥克風、鏡頭、模型或私人照片。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CallSurfaceGate,
  callSurfaceToClose,
  ConnectWatch,
  IDLE_INPUT_CLOSE_MS,
  IdleInputGuard,
  inputAfterCall,
  REALTIME_CONNECT_TIMEOUT_MS,
  stopClosesSearch,
} from "../src/call-end.ts";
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
import { isTaskResultSurface, TERMINAL_RESULT_DISMISS_MS, TerminalResultDismiss } from "../src/result-dismiss.ts";
import type { Task } from "../shared/types.ts";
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
  const view = { listening: true, draft: "", consent: false, composing: false, callActive: false, errorShown: false, terminal: false };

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

  it("main.ts: stopRealtime and onClosed both end the call cards; call cards register their request id", () => {
    const stop = main.slice(main.indexOf("function stopRealtime("), main.indexOf("function makeRealtimeSession("));
    expect(stop).toContain("if (hadCall) endCallSurfaces(by);");
    const end = main.slice(main.indexOf("function endCallSurfaces(by: CallStopBy): void {"), main.indexOf("/** 沒有同意：每條路徑每次執行只說一次。 */"));
    expect(end).toContain("if (stopClosesSearch(by)) endSearchPanel();");
    expect(end).toContain('if (callSurfaceToClose(shell.surface, callSurfaceRequests)) dispatch({ type: "dismiss" });');
    const events = main.slice(main.indexOf("function onLiveMemoryEvent("), main.indexOf("function showCallMemory("));
    expect(events).not.toContain('dispatch({ type: "show.memory", request_id: userRequest() })');
    expect(events.match(/showCallMemory\(/g)).toHaveLength(3);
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
    expect(watch).toContain('stopRealtime(undefined, "system");');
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
    // 審查修正 6：不合法的診斷不讓整個心跳失敗（終端機仍算在線），只丟掉診斷、記一行不帶內容的 log。
    expect((await beat({ terminal: "rpi4", memories_hold: ["秘密的標題"], memories_hold_s: 320 })).status).toBe(200);
    expect((await beat({ terminal: "rpi4", memories_hold: ["秘密的標題"], memories_hold_s: 330 })).status).toBe(200);
    expect((await beat({ terminal: "rpi4" })).status).toBe(200);
    const memories = lines.filter((l) => l.startsWith("[memories]"));
    expect(memories).toEqual([
      "[memories] terminal=rpi4 held 300s by: input, items:4, sensor:ok",
      "[memories] terminal=rpi4 invalid memories_hold ignored",
      "[memories] terminal=rpi4 hold cleared",
    ]);
    expect(lines.join("\n")).not.toContain("秘密的標題");
  });
});

describe("review fixes (2026-12-20 審查修正)", () => {
  it("1/2: a call card that resolves after the call ended does not open (race: card after onClosed)", async () => {
    const gate = new CallSurfaceGate();
    const opened: number[] = [];
    let callActive = true;
    let resolveCard!: (shown: boolean) => void;
    const card = new Promise<boolean>((r) => (resolveCard = r));
    // 事件到達：記下世代；卡片內容非同步取回。
    const epoch = gate.capture();
    const done = card.then((shown) => { if (shown && gate.canOpen(epoch, callActive)) opened.push(epoch); });
    // onClosed 先到：通話結束。
    callActive = false;
    gate.end();
    resolveCard(true);
    await done;
    expect(opened).toEqual([]);
    // 結束後馬上又開一通：舊一通的卡也不能在新一通裡打開。
    const old = gate.capture();
    gate.end();
    expect(gate.canOpen(old, true)).toBe(false);
    expect(gate.canOpen(gate.capture(), true)).toBe(true);
    expect(gate.canOpen(gate.capture(), false)).toBe(false);
  });

  it("2: main.ts captures the epoch when the event arrives and checks it before opening; every call end bumps it", () => {
    const events = main.slice(main.indexOf("function onLiveMemoryEvent("), main.indexOf("/** 通話自己打開的記憶卡、交辦卡的 request id"));
    expect(events).toContain("const epoch = callSurfaces.capture();\n      void memoryView.showLiveCard(event.card).then((shown) => { if (shown) showCallMemory(epoch); });");
    expect(events).toContain("if (!callSurfaces.canOpen(epoch, realtime.on || realtimeStarting)) return;\n        memoryView.showDelegate(title");
    const show = main.slice(main.indexOf("function showCallMemory(epoch: number): void {"), main.indexOf("function endCallSurfaces("));
    expect(show).toContain("if (!callSurfaces.canOpen(epoch, realtime.on || realtimeStarting)) return;");
    const end = main.slice(main.indexOf("function endCallSurfaces(by: CallStopBy): void {"), main.indexOf("/** 沒有同意：每條路徑每次執行只說一次。 */"));
    expect(end).toContain("callSurfaces.end();");
    const revoked = main.slice(main.indexOf("function onLiveRevoked("), main.indexOf("function ticketOf("));
    expect(revoked).toContain("callSurfaces.end();");
  });

  it("3: a user hang-up keeps the search results; system ends (goodbye/idle/error, leaving, background) close them", () => {
    expect(stopClosesSearch("user")).toBe(false);
    expect(stopClosesSearch("system")).toBe(true);
    const hangUp = main.slice(main.indexOf("function hangUpRealtime(): void {"), main.indexOf("function makeRealtimeSession("));
    expect(hangUp).toContain('stopRealtime(undefined, "user");');
    // 使用者自己掛斷的路徑：關語音模式（點按、選單、指令）、收起對話、手掌。
    const disable = main.slice(main.indexOf("function disableVoiceMode(): void {"), main.indexOf("function disableVoiceMode(): void {") + 200);
    expect(disable).toContain("hangUpRealtime();");
    expect(disable).not.toContain("stopRealtime(");
    const close = main.slice(main.indexOf("function closeConversation(): void {"), main.indexOf("function closeConversation(): void {") + 500);
    expect(close).toContain("hangUpRealtime();");
    expect(close).not.toContain("stopRealtime(");
    const palm = main.slice(main.indexOf("interruptSpeech: () => {"), main.indexOf("onLeave: () => {"));
    expect(palm).toContain('realtimeStarting)) hangUpRealtime();');
    expect(palm).not.toContain("stopRealtime(");
    // 系統結束：人離開、費用防護（背景／鎖定）、連線逾時、通話自己結束。
    const leave = main.slice(main.indexOf("onLeave: () => {"), main.indexOf("setScale: (scale) => {"));
    expect(leave).toContain('stopRealtime(undefined, "system");');
    const lifecycle = main.slice(main.indexOf("const callLifecycle = new CallLifecycle({"), main.indexOf("alive: async (signal) => {"));
    expect(lifecycle).toContain("stopRealtime(reason ?? undefined);");
    expect(main).toMatch(/function stopRealtime\(reason\?: PageEndReason, by: CallStopBy = "system"\): void \{/);
    const callbacks = main.slice(main.indexOf("const realtimeCallbacks: RealtimeCallbacks = {"));
    const closed = callbacks.slice(callbacks.indexOf("onClosed: (reason, code) => {"), callbacks.indexOf("\n};\n"));
    expect(closed).toContain('endCallSurfaces("system");');
    // 「使用者」只出現在 hangUpRealtime 一處。
    expect(main.match(/stopRealtime\([^)]*"user"\)/g)).toHaveLength(1);
  });

  it("4: the idle-input guard keeps an input with a visible error on the Mac, but still closes it on the Pi kiosk", () => {
    const base = { listening: true, draft: "", consent: false, composing: false, callActive: false };
    const mac = new IdleInputGuard();
    for (let t = 0; t <= 10 * IDLE_INPUT_CLOSE_MS; t += 1000) expect(mac.step(t, { ...base, errorShown: true, terminal: false })).toBe(false);
    // 錯誤收起後才開始計時。
    expect(mac.step(10 * IDLE_INPUT_CLOSE_MS + 1000, { ...base, errorShown: false, terminal: false })).toBe(false);
    expect(mac.step(11 * IDLE_INPUT_CLOSE_MS + 1000, { ...base, errorShown: false, terminal: false })).toBe(true);
    const pi = new IdleInputGuard();
    expect(pi.step(0, { ...base, errorShown: true, terminal: true })).toBe(false);
    expect(pi.step(IDLE_INPUT_CLOSE_MS, { ...base, errorShown: true, terminal: true })).toBe(true);
    const sync = main.slice(main.indexOf("function syncMemories(): void {"), main.indexOf("const was = memoriesState.phase;", main.indexOf("function syncMemories(): void {")));
    expect(sync).toContain("errorShown: !commandError.hidden,");
    expect(sync).toContain("terminal: idleInputTerminal,");
    expect(main).toContain("const idleInputTerminal = pageTerminal(location.search, !!window.nousDesktop) !== null;");
  });

  it("5: time spent waiting for the microphone permission does not count toward the connect timeout", async () => {
    vi.useFakeTimers();
    try {
      const fired: number[] = [];
      const w = new ConnectWatch(() => fired.push(Date.now()));
      w.begin();
      vi.advanceTimersByTime(5_000); // 決定路徑、交換前的準備
      let grant!: (s: string) => void;
      const mic = w.excluding(() => new Promise<string>((r) => (grant = r)));
      expect(w.armed).toBe(false);
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS * 3); // 權限提示等了很久
      expect(fired).toHaveLength(0);
      grant("mic");
      expect(await mic).toBe("mic");
      expect(w.armed).toBe(true);
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS - 5_000 - 1);
      expect(fired).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(fired).toHaveLength(1);

      // 等麥克風時被停掉（cancel）或換了一輪（begin）：舊的這次結束不會重新計時。
      w.begin();
      let grant2!: (s: string) => void;
      const mic2 = w.excluding(() => new Promise<string>((r) => (grant2 = r)));
      w.cancel();
      grant2("mic");
      await mic2;
      expect(w.armed).toBe(false);
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS * 2);
      expect(fired).toHaveLength(1);
      w.begin();
      let grant3!: (s: string) => void;
      const mic3 = w.excluding(() => new Promise<string>((r) => (grant3 = r)));
      w.begin(); // 新的一輪（例如改路徑）
      vi.advanceTimersByTime(10_000);
      grant3("mic");
      await mic3;
      vi.advanceTimersByTime(REALTIME_CONNECT_TIMEOUT_MS - 10_000 - 1);
      expect(fired).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(fired).toHaveLength(2); // 只有新一輪自己的時限，舊一輪沒有多排一個
      // 麥克風失敗也恢復計時。
      w.begin();
      await expect(w.excluding(async () => { throw new Error("denied (fixture)"); })).rejects.toThrow("denied");
      expect(w.armed).toBe(true);
      w.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it("5: main.ts wraps getMicrophone on both routes (including the wake lease)", () => {
    expect(main.match(/getMicrophone: micOutsideConnectTimeout\(mic\.getMicrophone \?\? base\.getMicrophone\),/g)).toHaveLength(2);
    expect(main).toContain("return () => connectWatch.excluding(open);");
  });

  it("6: the core log skips an empty hold list and logs an invalid diagnostic once, without its content", () => {
    const lines: string[] = [];
    const log = new MemoriesHoldLog((l) => lines.push(l));
    log.note("rpi4", { memories_hold: [], memories_hold_s: 300 });
    log.note("rpi4", null);
    log.note("rpi4", null);
    log.note("rpi4", { memories_hold: ["input"], memories_hold_s: 300 });
    log.note("rpi4", null);
    expect(lines).toEqual([
      "[memories] terminal=rpi4 invalid memories_hold ignored",
      "[memories] terminal=rpi4 held 300s by: input",
      "[memories] terminal=rpi4 invalid memories_hold ignored",
    ]);
    expect(lines.join("\n")).not.toContain("(none)");
  });
});

describe("review fix 8: task result cards on the Pi close after 5 minutes (George 2026-12-20)", () => {
  const task = { task_id: "task_1", request_id: "req_r1", title: "整理收據（fixture）", status: "succeeded", artifact_id: "art_1", error: null } as unknown as Task;
  /** 真正的 reducer：交辦 → 完成 → 成果卡。 */
  function resultShell(): ShellState {
    const working = reduceShell(initialShell, { type: "task.submitted", task_id: task.task_id, request_id: task.request_id });
    return reduceShell(working, { type: "task.updated", task });
  }

  it("dismisses an artifact or error card TERMINAL_RESULT_DISMISS_MS after it opens on a terminal page", () => {
    expect(TERMINAL_RESULT_DISMISS_MS).toBe(300_000);
    const shell = resultShell();
    expect(shell.surface?.kind).toBe("artifact");
    const d = new TerminalResultDismiss(true);
    expect(d.step(1_000, shell.surface)).toBe(false);
    expect(d.step(1_000 + TERMINAL_RESULT_DISMISS_MS - 1, shell.surface)).toBe(false);
    expect(d.step(1_000 + TERMINAL_RESULT_DISMISS_MS, shell.surface)).toBe(true);
    const failed = reduceShell(reduceShell(initialShell, { type: "task.submitted", task_id: "task_2", request_id: "req_r2" }), { type: "task.updated", task: { ...task, task_id: "task_2", request_id: "req_r2", status: "failed", artifact_id: null, error: "timeout (fixture)" } });
    expect(failed.surface?.kind).toBe("error");
    const e = new TerminalResultDismiss(true);
    e.step(0, failed.surface);
    expect(e.step(TERMINAL_RESULT_DISMISS_MS, failed.surface)).toBe(true);
  });

  it("never dismisses on a non-terminal page (Mac main window)", () => {
    const shell = resultShell();
    const d = new TerminalResultDismiss(false);
    for (let t = 0; t <= 10 * TERMINAL_RESULT_DISMISS_MS; t += 10_000) expect(d.step(t, shell.surface)).toBe(false);
  });

  it("any interaction with the card restarts the 5 minutes; a different card starts its own", () => {
    const shell = resultShell();
    const d = new TerminalResultDismiss(true);
    d.step(0, shell.surface);
    d.touch(200_000);
    expect(d.step(TERMINAL_RESULT_DISMISS_MS, shell.surface)).toBe(false);
    expect(d.step(200_000 + TERMINAL_RESULT_DISMISS_MS - 1, shell.surface)).toBe(false);
    expect(d.step(200_000 + TERMINAL_RESULT_DISMISS_MS, shell.surface)).toBe(true);
    const other = reduceShell(initialShell, { type: "show.artifact", request_id: "req_r3", task_id: "task_3", artifact_id: "art_3" }).surface;
    const e = new TerminalResultDismiss(true);
    e.step(0, shell.surface);
    expect(e.step(TERMINAL_RESULT_DISMISS_MS - 1_000, other)).toBe(false);
    expect(e.step(TERMINAL_RESULT_DISMISS_MS, other)).toBe(false);
  });

  it("dismiss only closes the view: the task is untouched and its result can be opened again", () => {
    const tasks = new Map([[task.task_id, task]]);
    const closed = reduceShell(resultShell(), { type: "dismiss" });
    expect(closed.surface).toBeNull();
    expect(tasks.get(task.task_id)).toEqual(task);
    const reopened = reduceShell(closed, { type: "show.artifact", request_id: "req_r4", task_id: task.task_id, artifact_id: task.artifact_id! });
    expect(reopened.surface).toMatchObject({ kind: "artifact", task_id: task.task_id, artifact_id: "art_1" });
    const tick = main.slice(main.indexOf("const resultDismiss = new TerminalResultDismiss(idleInputTerminal);"), main.indexOf("input.addEventListener(\"compositionstart\""));
    expect(tick).toContain('if (resultDismiss.step(performance.now(), shell.surface)) dispatch({ type: "dismiss" });');
    expect(tick).toContain("if (idleInputTerminal) {");
    expect(tick).toContain("surfaceRoot.addEventListener(type, () => resultDismiss.touch(performance.now()), { capture: true, passive: true });");
    expect(tick).not.toMatch(/cancel|delete/i);
  });

  it("approval/confirm cards, settings, memory, history, search and notices are never auto-dismissed", () => {
    const others: Surface[] = [
      reduceShell(initialShell, { type: "show.confirm", request_id: "apr_1", message: "寄出這封信？（fixture）" }).surface!,
      reduceShell(initialShell, { type: "show.settings", request_id: "req_s" }).surface!,
      reduceShell(initialShell, { type: "show.memory", request_id: "req_m" }).surface!,
      reduceShell(initialShell, { type: "show.history", request_id: "req_h" }).surface!,
      reduceShell(initialShell, { type: "show.search", request_id: "req_q" }).surface!,
      reduceShell(initialShell, { type: "show.notice", request_id: "req_n", message: "n" }).surface!,
      reduceShell(initialShell, { type: "show.progress", request_id: "req_p" }).surface!,
    ];
    for (const surface of others) {
      expect(isTaskResultSurface(surface), surface.kind).toBe(false);
      const d = new TerminalResultDismiss(true);
      for (let t = 0; t <= 10 * TERMINAL_RESULT_DISMISS_MS; t += 10_000) expect(d.step(t, surface), surface.kind).toBe(false);
    }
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
