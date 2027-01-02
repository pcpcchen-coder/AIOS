import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { DuckLinkHub } from "../server/duck/link.ts";
import { createIntegrations } from "../server/integrations/index.ts";
import { startNous, type NousHandle, type NousOptions } from "../server/nous.ts";
import type { IntegrationStatusView } from "../shared/integrations.ts";
import { MockDuck } from "./fixtures/mock-duck.ts";

// DUCK-1：核心啟動時的接線。NOUS_DUCK 關閉（預設）時 /duck-link 不存在、duck adapter 不註冊；
// 打開後標示 mock 的假鴨子連得進來、整合狀態看得到它是模擬。假鴨子（fixture），不是實機驗證。

let core: NousHandle | null = null;
let duck: MockDuck | null = null;
let root: string | null = null;

afterEach(async () => {
  duck?.disconnect();
  await core?.close();
  if (root) rmSync(root, { recursive: true, force: true });
  core = duck = root = null;
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as { port: number }).port;
      probe.close(() => resolve(port));
    });
  });
}

async function boot(env: Record<string, string>, extra: Partial<NousOptions> = {}): Promise<{ handle: NousHandle; logs: string[] }> {
  root = mkdtempSync(join(tmpdir(), "nous-duck-"));
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>Nous</title>");
  const logs: string[] = [];
  core = await startNous({
    envFile: null,
    dataDir: join(root, "data"),
    distDir: dist,
    fallbackPort: true,
    overrides: { NOUS_CONFIG_DIR: join(root, "config"), NOUS_PROVIDER: "mock", PORT: String(await freePort()), NOUS_CAMERA: "off", OPENAI_API_KEY: "", NOUS_WAKE: "off", ...env },
    log: (line) => logs.push(line),
    ...extra,
  });
  return { handle: core, logs };
}

function upgradeStatus(url: string, headers: Record<string, string> = {}): Promise<number | "open" | "error"> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on("open", () => {
      ws.terminate();
      resolve("open");
    });
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? "error"));
    ws.on("error", () => resolve("error"));
  });
}

const until = async (ok: () => boolean | Promise<boolean>, ms = 3_000) => {
  const start = Date.now();
  while (!(await ok())) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("NOUS_DUCK off (default)", () => {
  it("has no /duck-link endpoint and registers no duck adapter even when listed", async () => {
    const { handle, logs } = await boot({ NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck" });
    expect(await upgradeStatus(`ws://127.0.0.1:${handle.port}/duck-link`)).not.toBe("open");
    const status = (await (await fetch(`${handle.url}/api/integrations/status`)).json()) as IntegrationStatusView;
    expect(status.services.map((s) => s.service)).not.toContain("duck");
    expect(logs.some((l) => l.includes("duck 需要 NOUS_DUCK=on"))).toBe(true);
    expect(logs.some((l) => l.includes("duck-link 已開"))).toBe(false);
  });
});

describe("NOUS_DUCK on", () => {
  it("accepts a duck on /duck-link, rejects browser origins and other paths, and reports the mock duck in integration status", async () => {
    const { handle, logs } = await boot({ NOUS_DUCK: "on", NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck" });
    const url = `ws://127.0.0.1:${handle.port}/duck-link`;
    expect(logs.some((l) => l.includes("duck-link 已開"))).toBe(true);
    expect(await upgradeStatus(url, { Origin: `http://127.0.0.1:${handle.port}` })).toBe(403);
    expect(await upgradeStatus(`ws://127.0.0.1:${handle.port}/other`)).toBe(404);
    expect(await upgradeStatus(url, { Host: `127.0.0.1:${handle.port + 1}` })).toBe(403);

    const statusOf = async () => ((await (await fetch(`${handle.url}/api/integrations/status`)).json()) as IntegrationStatusView).services.find((s) => s.service === "duck");
    expect(await statusOf()).toMatchObject({ mock: false, model_tools: 14 });

    duck = new MockDuck({ url, stateIntervalMs: 50 });
    await duck.connect();
    await until(() => logs.some((l) => l.includes("鴨子已連線")));
    // 健康狀態有 5 秒快取；等它反映「已連線、對面是模擬」。
    await until(async () => (await statusOf())?.health === "available", 8_000);
    expect(await statusOf()).toMatchObject({ mock: true, health: "available", reason: "ok", model_tools: 14 });
    // 既有的 HTTP 路由不受影響。
    expect((await fetch(`${handle.url}/api/settings`)).status).toBe(200);
  }, 15_000);

  it("is not registered as an adapter unless listed in NOUS_AIL_SERVICES, but the endpoint still works", async () => {
    const { handle } = await boot({ NOUS_DUCK: "on" });
    expect(await upgradeStatus(`ws://127.0.0.1:${handle.port}/duck-link`)).toBe("open");
    const res = await fetch(`${handle.url}/api/integrations/status`);
    const services = res.ok ? ((await res.json()) as IntegrationStatusView).services.map((s) => s.service) : [];
    expect(services).not.toContain("duck");
  });
});

describe("through the real Dispatcher (fixture duck)", () => {
  it("runs an enabled duck tool by wire name, refuses a not-yet-enabled one as disabled, and never reaches the duck for it", async () => {
    const hub = new DuckLinkHub({ port: 0, heartbeatMs: 40 });
    const port = await hub.start();
    duck = new MockDuck({ url: `ws://127.0.0.1:${port}/duck-link`, stateIntervalMs: 50, speed: 10 });
    try {
      await duck.connect();
      await until(() => hub.snapshot().state !== null);
      const ail = createIntegrations({ enabled: true, services: ["duck"], soloistPort: 19090 }, () => undefined, undefined, { duck: hub })!;
      // 模型看到的只有第一階段的六個工具。
      expect(ail.registry.functionSpecs("live").map((t) => t.name).sort()).toEqual(["app__duck__battery", "app__duck__express", "app__duck__gesture", "app__duck__look", "app__duck__settings_change", "app__duck__settings_get", "app__duck__status", "app__duck__stop", "app__duck__track"]);
      const signal = new AbortController().signal;
      const look = await ail.dispatcher.execute({ tool: "app__duck__look", args: { head_yaw: 0.2, duration_s: 0.5 }, route: "live", actor: "agent", sessionId: "s1", signal });
      expect(look).toMatchObject({ ok: true, status: "confirmed", data: { mock: true, reached: true } });
      expect(look.message.startsWith("（模擬）")).toBe(true);
      const before = duck.received.length;
      const walk = await ail.dispatcher.execute({ tool: "app__duck__walk", args: { duration_s: 1 }, route: "live", actor: "agent", sessionId: "s1", signal });
      expect(walk).toMatchObject({ ok: false, status: "refused", reason: "disabled" });
      expect(duck.received.length).toBe(before);
      const bad = await ail.dispatcher.execute({ tool: "app__duck__look", args: { head_yaw: "left" }, route: "api_key", actor: "agent", sessionId: "s1", signal });
      expect(bad).toMatchObject({ status: "refused", reason: "invalid_arguments" });
      // status 的 data 要留在 Dispatcher 的大小上限內（超過會被整個丟掉）。
      const status = await ail.dispatcher.execute({ tool: "app.duck.status", args: {}, route: "live", actor: "agent", sessionId: "s1", signal });
      expect(status.status).toBe("confirmed");
      expect(status.data).toBeDefined();
    } finally {
      await hub.stop();
    }
  });
});

describe("NOUS_DUCK_ERRANDS（ADR-0035，預設關）", () => {
  const errand = { errand_id: "a", kind: "wake", place: "brother_room", due_at_ms: Date.now() + 3_600_000, state: "active", source: "settings_page" };
  const connect = async (env: Record<string, string>, extra: Partial<NousOptions> = {}) => {
    const { handle } = await boot({ NOUS_DUCK: "on", NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck", ...env }, extra);
    duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link`, errands: { list: [errand] } });
    await duck.connect();
    await until(() => duck!.nousHellos.length > 0);
    const status = (await (await fetch(`${handle.url}/api/integrations/status`)).json()) as IntegrationStatusView;
    return JSON.stringify(status);
  };

  it("關著：hello 不帶 errands、不送委託單指令、沒有工具", async () => {
    const status = await connect({});
    await new Promise((r) => setTimeout(r, 100));
    expect(duck!.nousHellos[0]).not.toHaveProperty("errands");
    expect(duck!.received.filter((c) => c.action.startsWith("errand_"))).toEqual([]);
    expect(status).not.toContain("errand");
  });

  it("打開：hello 帶 errands、連上就讀清單、通知收下後回報鴨子（假的通知）", async () => {
    const shown: string[] = [];
    await connect({ NOUS_DUCK_ERRANDS: "on" }, { duckNotify: async (n) => (shown.push(n.body), true) });
    expect(duck!.nousHellos[0]).toHaveProperty("errands", {});
    await until(() => duck!.errands.get("a")!.notice_accepted === true);
    expect(shown).toHaveLength(1);
  });
});

describe("NOUS_DUCK_POWER_NOTIFY（預設關）", () => {
  const send = async (env: Record<string, string>) => {
    const shown: string[] = [];
    const { handle } = await boot({ NOUS_DUCK: "on", ...env }, { duckPowerNotify: async (n) => (shown.push(n.body), true) });
    duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link` });
    await duck.connect();
    await until(() => duck!.nousHellos.length > 0);
    duck.emitEvent("battery_low", { data: { level: "critical", action: "power_off", action_in_s: 60 } });
    return shown;
  };
  it("關著：收到關機事件也不通知", async () => {
    const shown = await send({});
    await new Promise((r) => setTimeout(r, 100));
    expect(shown).toEqual([]);
  });
  it("打開：通知一次（假的通知），不送指令給鴨子", async () => {
    const shown = await send({ NOUS_DUCK_POWER_NOTIFY: "on" });
    await until(() => shown.length === 1);
    // presence 是原本連上就會送的對話狀態。
    expect(duck!.received.filter((c) => c.action !== "presence")).toEqual([]);
  });
});

describe("NOUS_DUCK_SEE（ADR-0004，預設關）", () => {
  it("打開才多出兩個模型工具；連上時不送 photo 指令", async () => {
    const tools = async (env: Record<string, string>) => {
      const { handle } = await boot({ NOUS_DUCK: "on", NOUS_AIL: "on", NOUS_AIL_SERVICES: "duck", ...env });
      duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link`, photo: () => null });
      await duck.connect();
      await until(() => duck!.nousHellos.length > 0);
      const status = (await (await fetch(`${handle.url}/api/integrations/status`)).json()) as IntegrationStatusView;
      expect(duck.received.filter((c) => c.action === "photo")).toEqual([]);
      duck.disconnect();
      await handle.close();
      rmSync(root!, { recursive: true, force: true });
      return status.services.find((a) => a.service === "duck")!.model_tools;
    };
    const off = await tools({});
    expect(off).toBeGreaterThan(0);
    expect(await tools({ NOUS_DUCK_SEE: "on" })).toBe(off + 2);
  });
});
