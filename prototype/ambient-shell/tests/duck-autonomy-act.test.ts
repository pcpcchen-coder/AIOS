import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DuckEventName, EventMessage, HelloMessage, StateMessage } from "../shared/duck-link.ts";
import { toolResult, type ToolResult } from "../shared/integrations.ts";
import type { CodexResponses, CodexTurn } from "../server/codex-responses.ts";
import { loadConfig } from "../server/config.ts";
import { duckBusy, EXPRESS_S, startAutonomyAct, type AutonomyActOptions } from "../server/duck/autonomy/act.ts";
import { AUTONOMY_ACT_SYSTEM, AUTONOMY_SYSTEM } from "../server/duck/autonomy/decide.ts";
import { COOLDOWN_MS, EVENTS_PER_HOUR, QUOTA_STOP_PCT, TICK_MS } from "../server/duck/autonomy/gate.ts";
import { ACT_RECORD_KEYS, AUTONOMY_ACT_LOG_FILE, AUTONOMY_LOG_FILE, parseAutonomyLog, type AutonomyActRecord } from "../server/duck/autonomy/log.ts";
import type { AutonomyLink } from "../server/duck/autonomy/triggers.ts";
import { DuckLinkHub, type LinkSnapshot } from "../server/duck/link.ts";
import { createIntegrations } from "../server/integrations/index.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { MockDuck, type MockDuckOptions } from "./fixtures/mock-duck.ts";

// 全部用假模型；沒有任何一個測試會連到 OpenAI，也沒有接真的鴨子。
const NOON = new Date(2026, 11, 25, 12, 0, 0).getTime();
const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "duck-act-"));
  dirs.push(d);
  return d;
};
const saved = (dir: string) => (existsSync(join(dir, AUTONOMY_ACT_LOG_FILE)) ? parseAutonomyLog(readFileSync(join(dir, AUTONOMY_ACT_LOG_FILE), "utf8")) : []) as AutonomyActRecord[];
const reply = (action = "none", extra: Partial<CodexTurn> = {}): CodexTurn => ({ text: "", calls: [{ call_id: "c", name: "choose_action", arguments: JSON.stringify({ action }) }], citations: [], model: "fixture-model", replay: [], usage: { input_tokens: 800, output_tokens: 20 }, ...extra });
type Turn = CodexResponses["turn"];

let running: { stop(): void } | null = null;
afterEach(() => {
  running?.stop();
  running = null;
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

class FakeLink {
  connected = true;
  connectedAt = 0;
  state = this.make();
  private events: ((e: EventMessage) => void)[] = [];
  make(extra: Record<string, unknown> = {}): StateMessage {
    return { protocol_version: 0, type: "state", sent_at_ms: 0, mode: "standing", control_source: "none", capabilities: {}, faults: [], battery: { alert_level: "ok", reading_age_s: 1 }, ...extra } as unknown as StateMessage;
  }
  snapshot = (): LinkSnapshot => ({ connected: this.connected, hello: { gestures: ["nod", "shake"], expressions: ["neutral", "happy"] } as unknown as HelloMessage, state: this.state, stateAt: Date.now(), rttMs: 1, connectedAt: this.connectedAt, counters: {} as never });
  onState = () => () => undefined;
  onEvent = (l: (e: EventMessage) => void) => (this.events.push(l), () => void this.events.splice(this.events.indexOf(l), 1));
  event(event: DuckEventName): void {
    for (const l of [...this.events]) l({ type: "event", event } as unknown as EventMessage);
  }
}

describe("真的執行：規則與紀錄（假連線、假工具）", () => {
  let link: FakeLink;
  let dir: string;
  let logs: string[];
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const execute = vi.fn<(call: { tool: string; args: Record<string, unknown>; signal?: AbortSignal }) => Promise<ToolResult>>();
  const start = (turn: Turn, extra: Partial<AutonomyActOptions> = {}) =>
    (running = startAutonomyAct({ configDir: dir, link: link as AutonomyLink, inCall: () => false, responses: { available: true, turn }, tools: { execute, handles: () => true } as unknown as AutonomyActOptions["tools"], shadow: false, log: (l) => logs.push(l), ...extra }));

  beforeEach(() => {
    vi.useFakeTimers({ now: NOON });
    link = new FakeLink();
    dir = tempDir();
    logs = [];
    execute.mockReset().mockResolvedValue(toolResult("confirmed", "SECRET-MESSAGE", { data: { detail: "SECRET-DATA" } }));
  });

  it("每個選項送出哪個工具與參數；身分是 agent", async () => {
    const cases = [
      ["look:left", "app.duck.look", { direction: "left" }],
      ["look:front", "app.duck.look", { direction: "center" }],
      ["express:happy", "app.duck.express", { expression: "happy", duration_s: EXPRESS_S }],
      ["gesture:nod", "app.duck.gesture", { name: "nod" }],
    ] as const;
    let action = "";
    start(async () => reply(action));
    for (const [choice, tool, args] of cases) {
      action = choice;
      link.event("mission_done");
      await settle();
      expect(execute.mock.lastCall?.[0]).toMatchObject({ tool, args, route: "live", actor: "agent" });
      vi.setSystemTime(Date.now() + COOLDOWN_MS);
    }
    expect(execute).toHaveBeenCalledTimes(cases.length);
  });

  it("什麼都不做、清單外的回覆、說話、移動：都不送", async () => {
    let action = "";
    const turn = vi.fn<Turn>(async () => reply(action));
    start(turn);
    for (action of ["none", "say:mission_done", "move:forward", "look:down"]) {
      link.event("mission_done");
      await settle();
      vi.setSystemTime(Date.now() + 15 * 60_000 + COOLDOWN_MS);
    }
    expect(turn).toHaveBeenCalledTimes(4);
    expect(execute).not.toHaveBeenCalled();
    expect(saved(dir).map((r) => [r.decision, r.error, r.result])).toEqual([["none", null, null], ...Array(3).fill(["error", "invalid", null])]);
    const sent = JSON.stringify(turn.mock.calls[0]![0]);
    expect(sent).not.toMatch(/say:|say speaks/);
    expect(AUTONOMY_ACT_SYSTEM).not.toContain("say speaks");
    expect(AUTONOMY_SYSTEM).toContain("say speaks");
  });

  const withLamp = (snapshot: LinkSnapshot): LinkSnapshot => ({ ...snapshot, hello: { ...snapshot.hello, light: { status: "mock" } } as unknown as HelloMessage });

  it("燈：旗標開著而且鴨子有燈才會開關；任務中也可以，對話中不行；模擬的照記", async () => {
    const plain = link.snapshot;
    link.snapshot = () => withLamp(plain());
    execute.mockResolvedValue(toolResult("confirmed", "x", { data: { mock: true } }));
    let during = () => {};
    start(async () => (during(), reply("light:on")), { light: true });
    link.state = link.make({ mission: { kind: "go_to" }, light: { on: false, mock: true } });
    link.event("mission_done");
    await settle();
    expect(execute.mock.lastCall?.[0]).toMatchObject({ tool: "app.duck.light", args: { on: true }, actor: "agent" });
    expect(saved(dir)[0]).toMatchObject({ tool: "light", choice: "on", result: "confirmed", result_mock: true });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    link.state = link.make({ light: { on: false, mock: true } });
    during = () => { link.state = link.make({ presence: "wake" }); };
    link.event("mission_done");
    await settle();
    expect(saved(dir)[1]).toMatchObject({ skipped: "in_call", result: null, result_mock: null });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("燈的旗標關著：選了也不送，沒有燈的工具照樣能啟動；開著卻沒有工具就不啟動", async () => {
    const plain = link.snapshot;
    link.snapshot = () => withLamp(plain());
    const tools = { execute, handles: (t: string) => t !== "app.duck.light" } as unknown as AutonomyActOptions["tools"];
    expect(start(async () => reply("light:on"), { light: true, tools })).toBeNull();
    expect(start(async () => reply("light:on"), { tools })).not.toBeNull();
    link.event("mission_done");
    await settle();
    expect(execute).not.toHaveBeenCalled();
    expect(saved(dir)[0]).toMatchObject({ error: "invalid", result: null });
  });

  it("沒有定時檢查：放著不管就什麼都不想", async () => {
    const turn = vi.fn<Turn>(async () => reply("look:left"));
    start(turn);
    await vi.advanceTimersByTimeAsync(TICK_MS * 5);
    expect(turn).not.toHaveBeenCalled();
    expect(saved(dir)).toEqual([]);
  });

  it("結果照實記狀態與原因種類，不記訊息與資料；欄位固定、0600、和影子模式不同檔", async () => {
    start(async () => reply("look:left"));
    const results = [toolResult("confirmed", "SECRET"), toolResult("unconfirmed", "SECRET"), toolResult("unknown", "SECRET", { reason: "timeout" }), toolResult("refused", "SECRET", { reason: "unavailable", data: { detail: "SECRET" } })];
    for (const r of results) {
      execute.mockResolvedValueOnce(r);
      link.event("mission_done");
      await settle();
      vi.setSystemTime(Date.now() + 16 * 60_000);
    }
    expect(saved(dir).map((r) => [r.result, r.result_reason])).toEqual([["confirmed", null], ["unconfirmed", null], ["unknown", "timeout"], ["refused", "unavailable"]]);
    expect(execute).toHaveBeenCalledTimes(results.length);
    const file = join(dir, AUTONOMY_ACT_LOG_FILE);
    expect(readFileSync(file, "utf8") + logs.join()).not.toContain("SECRET");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const r of saved(dir)) expect(Object.keys(r).sort()).toEqual(ACT_RECORD_KEYS.filter((k) => k !== "repeats").sort());
    expect(existsSync(join(dir, AUTONOMY_LOG_FILE))).toBe(false);
  });

  it("模型想的時候情況變了：想完也不送", async () => {
    let call = false;
    const changes: [string, () => void, () => void][] = [
      ["in_call", () => { call = true; }, () => { call = false; }],
      ["disconnected", () => { link.connected = false; }, () => { link.connected = true; }],
      ["mission", () => { link.state = link.make({ mission: { kind: "go_to" } }); }, () => { link.state = link.make(); }],
      ["not_ready", () => { link.state = link.make({ mode: "fallen" }); }, () => { link.state = link.make(); }],
      ["in_call", () => { link.state = link.make({ presence: "wake" }); }, () => { link.state = link.make(); }],
    ];
    let change = () => {};
    start(async () => (change(), reply("look:left")), { inCall: () => call });
    for (const [, go, undo] of changes) {
      change = go;
      link.event("mission_done");
      await settle();
      undo();
      vi.setSystemTime(Date.now() + 16 * 60_000);
    }
    expect(execute).not.toHaveBeenCalled();
    expect(saved(dir).map((r) => [r.decision, r.skipped, r.result])).toEqual(changes.map(([why]) => ["act", why, null]));
  });

  it("上一次連線留下的狀態不算數", async () => {
    const turn = vi.fn<Turn>(async () => reply("look:left"));
    start(turn);
    link.connectedAt = Date.now() + 1;
    link.event("mission_done");
    await settle();
    expect(turn).not.toHaveBeenCalled();
    expect(saved(dir)[0]).toMatchObject({ gate: "stale_state" });
  });

  it("通話中、休息時段、一小時上限、額度：不呼叫模型", async () => {
    let call = true;
    let quota: CodexTurn["quota"];
    const turn = vi.fn<Turn>(async () => reply("none", quota ? { quota } : {}));
    start(turn, { inCall: () => call });
    link.event("mission_done");
    await settle();
    call = false;
    vi.setSystemTime(new Date(2026, 11, 25, 23, 0));
    link.event("mission_done");
    await settle();
    expect(turn).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(2026, 11, 26, 12, 0));
    for (let i = 0; i < EVENTS_PER_HOUR; i++) {
      link.event("mission_done");
      await settle();
      vi.setSystemTime(Date.now() + COOLDOWN_MS);
    }
    expect(turn).toHaveBeenCalledTimes(EVENTS_PER_HOUR);
    link.event("mission_done");
    await settle();
    quota = { primary_pct: QUOTA_STOP_PCT.primary, secondary_pct: null };
    vi.setSystemTime(Date.now() + 3_600_000);
    link.event("mission_done");
    await settle();
    link.event("charging_started");
    await settle();
    expect(saved(dir).filter((r) => r.gate !== "pass").map((r) => r.gate)).toEqual(["in_call", "resting", "hourly_limit", "quota"]);
  });

  it("沒有登入方案：只跑規則", async () => {
    const turn = vi.fn<Turn>(async () => reply("look:left"));
    start(turn, { responses: { available: false, turn } });
    link.event("mission_done");
    await settle();
    expect(turn).not.toHaveBeenCalled();
    expect(saved(dir)[0]).toMatchObject({ gate: "pass", error: "no_model", result: null });
  });

  it("影子模式開著、整合層沒有鴨子的工具：不啟動", () => {
    const turn = vi.fn<Turn>(async () => reply());
    expect(start(turn, { shadow: true })).toBeNull();
    expect(start(turn, { tools: null })).toBeNull();
    expect(start(turn, { tools: { execute, handles: (t: string) => t !== "app.duck.look" } as unknown as AutonomyActOptions["tools"] })).toBeNull();
    expect(logs.every((l) => l.includes("沒有啟動"))).toBe(true);
    expect(logs).toHaveLength(3);
  });

  it("紀錄寫不進去就停；停下後取消進行中的事，不再觸發", async () => {
    const turn = vi.fn<Turn>(async () => reply("look:left"));
    start(turn);
    chmodSync(dir, 0o500);
    link.event("mission_done");
    await settle();
    chmodSync(dir, 0o700);
    link.event("charging_started");
    await settle();
    expect(turn).toHaveBeenCalledTimes(1);
    expect(logs.at(-1)).toContain("停止");

    execute.mockClear().mockImplementation(() => new Promise(() => {}));
    start(turn);
    link.event("mission_done");
    await settle();
    running!.stop();
    expect(execute.mock.lastCall![0].signal?.aborted).toBe(true);
  });

  it("鴨子在忙的判斷", () => {
    expect(duckBusy(link.make())).toBeNull();
    expect(duckBusy(link.make({ presence: "idle", mission: null }))).toBeNull();
    for (const mode of ["booting", "walking", "paused", "fallen", "estop"]) expect(duckBusy(link.make({ mode }))).toBe("not_ready");
    for (const presence of ["wake", "listening", "thinking", "speaking", "working"]) expect(duckBusy(link.make({ presence }))).toBe("in_call");
  });
});

describe("真的執行：真的 Dispatcher 與工具，對 mock 鴨子", () => {
  let hub: DuckLinkHub | null = null;
  let duck: MockDuck | null = null;
  afterEach(async () => {
    duck?.disconnect();
    await hub?.stop();
    hub = duck = null;
  });
  const setup = async (action: string, options: Partial<MockDuckOptions> = {}) => {
    const dir = tempDir();
    hub = new DuckLinkHub({ port: 0, heartbeatMs: 40 });
    const port = await hub.start();
    duck = new MockDuck({ url: `ws://127.0.0.1:${port}/duck-link`, stateIntervalMs: 40, speed: 10, ...options });
    await duck.connect();
    await vi.waitFor(() => expect(hub!.snapshot().state).not.toBeNull());
    const ail = createIntegrations({ enabled: true, services: ["duck"], soloistPort: 19090 }, () => undefined, undefined, { duck: hub })!;
    // 只換掉「現在幾點」的小時：這台電腦在晚上跑測試時不能落在休息時段。
    vi.spyOn(Date.prototype, "getHours").mockImplementation(() => 12);
    running = startAutonomyAct({ configDir: dir, link: hub, inCall: () => false, responses: { available: true, turn: async () => reply(action) }, tools: ail.dispatcher, shadow: false, log: () => undefined });
    expect(running).not.toBeNull();
    const run = async () => {
      duck!.emitEvent("mission_done");
      await vi.waitFor(() => expect(saved(dir)).toHaveLength(1), { timeout: 9_000 });
      return saved(dir)[0]!;
    };
    return { run, actions: () => duck!.received.map((c) => c.action) };
  };
  afterEach(() => vi.restoreAllMocks());

  it.each([["look:left", "look"], ["express:happy", "express"], ["gesture:nod", "gesture"]])("%s：做完才是 confirmed，只送一個指令", async (choice, action) => {
    const { run, actions } = await setup(choice);
    expect(await run()).toMatchObject({ decision: "act", skipped: null, result: "confirmed", result_reason: null });
    expect(actions()).toEqual([action]);
  });

  it("動作沒有回報做完：unconfirmed", async () => {
    const { run } = await setup("gesture:nod", { gestureOutcome: "silent" });
    expect((await run()).result).toBe("unconfirmed");
  }, 15_000);

  it("鴨子不回應：unknown，不推定沒做", async () => {
    const { run } = await setup("express:happy", { ackMode: () => "silent" });
    expect((await run()).result).toBe("unknown");
  });

  it("鴨子拒絕：refused，不重送", async () => {
    const { run, actions } = await setup("gesture:nod", { reject: () => "not_allowed" });
    expect((await run()).result).toBe("refused");
    expect(actions()).toEqual(["gesture"]);
  });
});

describe("真的執行：旗標與接線", () => {
  let core: NousHandle | null = null;
  afterEach(async () => {
    await core?.close();
    core = null;
  });
  const boot = async (env: Record<string, string>) => {
    const dir = tempDir();
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist", "index.html"), "<!doctype html><title>Nous</title>");
    const logs: string[] = [];
    core = await startNous({ envFile: null, dataDir: join(dir, "data"), distDir: join(dir, "dist"), fallbackPort: true, overrides: { NOUS_CONFIG_DIR: dir, NOUS_PROVIDER: "mock", PORT: "0", NOUS_CAMERA: "off", OPENAI_API_KEY: "", NOUS_WAKE: "off", ...env }, log: (l) => logs.push(l) });
    return logs.join("\n");
  };
  const ON = { NOUS_DUCK: "on", NOUS_DUCK_AUTONOMY_ACT: "on", NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck" };

  it("預設關；不認得的值報錯；影子模式的旗標不會打開它", () => {
    expect(loadConfig({}).duck.autonomyAct).toBe(false);
    expect(loadConfig({ NOUS_DUCK_AUTONOMY: "shadow" }).duck.autonomyAct).toBe(false);
    expect(loadConfig({ NOUS_DUCK_AUTONOMY_ACT: " On " }).duck.autonomyAct).toBe(true);
    for (const bad of ["true", "live", "shadow"]) expect(() => loadConfig({ NOUS_DUCK_AUTONOMY_ACT: bad })).toThrow("NOUS_DUCK_AUTONOMY_ACT");
  });

  it("沒設旗標：沒有這個服務", async () => {
    const { NOUS_DUCK_AUTONOMY_ACT: _, ...off } = ON;
    expect(await boot(off)).not.toContain("自主");
  });

  it("沒開鴨子：旗標沒有作用", async () => {
    expect(await boot({ ...ON, NOUS_DUCK: "off" })).not.toContain("自主");
  });

  it("打開：啟動", async () => {
    expect(await boot(ON)).toContain("自主（真的執行）：開始");
  });

  it("和影子模式同時打開：只跑影子模式", async () => {
    const logs = await boot({ ...ON, NOUS_DUCK_AUTONOMY: "shadow" });
    expect(logs).toContain("自主（影子模式）：開始");
    expect(logs).toContain("自主（真的執行）：沒有啟動，影子模式開著");
    expect(logs).not.toContain("自主（真的執行）：開始");
  });

  it("整合層沒開：不啟動並說明", async () => {
    expect(await boot({ NOUS_DUCK: "on", NOUS_DUCK_AUTONOMY_ACT: "on" })).toContain("整合層沒有打開鴨子的工具");
  });
});
