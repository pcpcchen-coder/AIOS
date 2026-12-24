import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../server/config.ts";
import { CHARGING_LOG_FILE } from "../server/duck/charging-log.ts";
import type { DockPlugHubClient } from "../server/duck/dock-plug-monitor.ts";
import { startDockPlug, type DockPlugService, type DockPlugServiceOptions } from "../server/duck/dock-plug-service.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { fakePlugDevice } from "./fixtures/dock-plug-hub.ts";
import { MockDuck } from "./fixtures/mock-duck.ts";

// 充電座插座監看的接線。驗證層級：單元測試＋本機假中控（合成 fixture）＋假鴨子（mock）。
// 沒有連過真的中控、插座、Nous 或鴨子。

let core: NousHandle | null = null;
let duck: MockDuck | null = null;
let hub: Server | null = null;
let service: DockPlugService | null = null;
const dirs: string[] = [];

afterEach(async () => {
  duck?.disconnect();
  service?.stop();
  await core?.close();
  await new Promise<void>((r) => (hub ? hub.close(() => r()) : r()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  core = duck = hub = service = null;
});

const until = async (ok: () => boolean, ms = 5_000) => {
  const start = Date.now();
  while (!ok()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

function configDir(plug?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "nous-dock-plug-"));
  dirs.push(dir);
  if (plug !== undefined) {
    mkdirSync(join(dir, "duck"), { recursive: true });
    writeFileSync(join(dir, "duck", "dock-plug.json"), JSON.stringify(plug));
  }
  return dir;
}

/** 合成的設備 ID；故意取一個不會出現在任何 log 前綴或錯誤訊息裡的字，才測得出有沒有外洩。 */
const PLUG_ID = "synthetic-plug-7f3a91c2";

/** 假中控（mock）：記下每一個請求。 */
async function fakeHub(watts: () => number): Promise<{ url: string; calls: string[] }> {
  const calls: string[] = [];
  hub = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    if (!req.url?.startsWith(`/api/v1/devices/${PLUG_ID}`)) return void res.writeHead(404).end("{}");
    res.end(JSON.stringify(fakePlugDevice({ watts: watts(), observedAt: Date.now() / 1000, ageS: 1 })));
  });
  await new Promise<void>((r) => hub!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, calls };
}

async function boot(env: Record<string, string>, plug?: unknown): Promise<{ handle: NousHandle; logs: string[]; dir: string }> {
  const dir = configDir(plug);
  const dist = join(dir, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>Nous</title>");
  const logs: string[] = [];
  core = await startNous({
    envFile: null,
    dataDir: join(dir, "data"),
    distDir: dist,
    fallbackPort: true,
    overrides: { NOUS_CONFIG_DIR: dir, NOUS_PROVIDER: "mock", PORT: "0", NOUS_CAMERA: "off", OPENAI_API_KEY: "", NOUS_WAKE: "off", ...env },
    log: (line) => logs.push(line),
  });
  return { handle: core, logs, dir };
}

const plugCalls = (calls: string[]) => calls.filter((c) => c.includes(PLUG_ID));
const sentTo = (d: MockDuck) => d.received.filter((c) => c.action === "dock_power").map((c) => c.params as Record<string, unknown>);

describe("NOUS_DUCK_DOCK_PLUG", () => {
  it("預設關，只有 on 才開", () => {
    expect(loadConfig({}).duck.dockPlug).toBe(false);
    expect(loadConfig({ NOUS_DUCK_DOCK_PLUG: "1" }).duck.dockPlug).toBe(false);
    expect(loadConfig({ NOUS_DUCK_DOCK_PLUG: " ON " }).duck.dockPlug).toBe(true);
  });

  it("關著時：就算設定檔寫好了，也不碰插座、不送 dock_power、不記 log、不寫檔", async () => {
    const h = await fakeHub(() => 13);
    const { handle, logs, dir } = await boot({ NOUS_DUCK: "on", SMARTHOME_URL: h.url, SMARTHOME_TOKEN: "test-token" }, { device_id: PLUG_ID });
    duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link`, stateIntervalMs: 50, dockPower: true });
    await duck.connect();
    await until(() => logs.some((l) => l.includes("鴨子已連線")));
    await new Promise((r) => setTimeout(r, 300));
    expect(plugCalls(h.calls)).toEqual([]);
    expect(sentTo(duck)).toEqual([]);
    expect(logs.some((l) => l.includes("充電座插座"))).toBe(false);
    expect(existsSync(join(dir, CHARGING_LOG_FILE))).toBe(false);
  });

  it("只開 NOUS_DUCK_DOCK_PLUG、沒開 NOUS_DUCK：沒有作用", async () => {
    const h = await fakeHub(() => 13);
    const { logs } = await boot({ NOUS_DUCK_DOCK_PLUG: "on", SMARTHOME_URL: h.url, SMARTHOME_TOKEN: "test-token" }, { device_id: PLUG_ID });
    await new Promise((r) => setTimeout(r, 200));
    expect(plugCalls(h.calls)).toEqual([]);
    expect(logs.some((l) => l.includes("充電座插座"))).toBe(false);
  });

  it("打開後：鴨子連上就收到讀值，對中控只有讀設備；log 沒有設備 ID 與權杖", async () => {
    const h = await fakeHub(() => 0);
    const { handle, logs } = await boot({ NOUS_DUCK: "on", NOUS_DUCK_DOCK_PLUG: "on", SMARTHOME_URL: h.url, SMARTHOME_TOKEN: "test-token" }, { device_id: PLUG_ID });
    duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link`, stateIntervalMs: 50, dockPower: true });
    await duck.connect();
    await until(() => sentTo(duck!).length > 0);
    expect(sentTo(duck)[0]).toMatchObject({ source: "lan", watts: 0 });
    expect(new Set(plugCalls(h.calls))).toEqual(new Set([`GET /api/v1/devices/${PLUG_ID}`]));
    expect(logs.some((l) => l.includes("充電座插座：開始監看"))).toBe(true);
    expect(logs.join("\n")).not.toContain(PLUG_ID);
    expect(logs.join("\n")).not.toContain("test-token");
  });

  it("舊的鴨子（hello 沒有 dock_power）：不送", async () => {
    const h = await fakeHub(() => 13);
    const { handle, logs } = await boot({ NOUS_DUCK: "on", NOUS_DUCK_DOCK_PLUG: "on", SMARTHOME_URL: h.url, SMARTHOME_TOKEN: "test-token" }, { device_id: PLUG_ID });
    duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link`, stateIntervalMs: 50 });
    await duck.connect();
    await until(() => logs.some((l) => l.includes("鴨子已連線")));
    await new Promise((r) => setTimeout(r, 300));
    expect(sentTo(duck)).toEqual([]);
  });

  it("沒寫設備 ID 或沒設定中控：告訴鴨子 unknown，不連中控", async () => {
    const h = await fakeHub(() => 13);
    const { handle, logs } = await boot({ NOUS_DUCK: "on", NOUS_DUCK_DOCK_PLUG: "on", SMARTHOME_URL: h.url, SMARTHOME_TOKEN: "test-token" });
    duck = new MockDuck({ url: `ws://127.0.0.1:${handle.port}/duck-link`, stateIntervalMs: 50, dockPower: true });
    await duck.connect();
    await until(() => sentTo(duck!).length > 0);
    expect(sentTo(duck)[0]).toMatchObject({ state: "unknown", watts: null });
    expect(plugCalls(h.calls)).toEqual([]);
    expect(logs.some((l) => l.includes("還沒設定好") && l.includes("device_id"))).toBe(true);
  });
});

describe("startDockPlug", () => {
  type Link = DockPlugServiceOptions["link"];
  function fakeLink(): { link: Link; event(name: string, data?: Record<string, unknown>): void } {
    const listeners = new Set<Parameters<Link["onEvent"]>[0]>();
    return {
      link: {
        snapshot: () => ({ connected: true, hello: { dock_power: true }, state: { battery: { voltage_v: 7.6 } } }) as never,
        sendCommand: async () => ({ kind: "ack", ack: { status: "accepted" } }) as never,
        onEvent: (l) => (listeners.add(l), () => listeners.delete(l)),
        onLink: () => () => {},
      },
      event: (name, data) => {
        for (const l of listeners) l({ event: name, data } as never);
      },
    };
  }
  /** 假中控，每次讀都是新的一筆。 */
  const client = (plug: { watts: number }): DockPlugHubClient => {
    let n = 0;
    const read = async () => ({ kind: "ok" as const, body: fakePlugDevice({ watts: plug.watts, observedAt: 1_000 + ++n, ageS: 0 }) });
    return { getDevice: read, refresh: read };
  };

  it("設定檔不合理：不啟動，記一行原因", () => {
    const logs: string[] = [];
    const s = startDockPlug({ configDir: configDir({ device_id: PLUG_ID, drawing_min_w: -1 }), link: fakeLink().link, hub: { url: null, token: null }, log: (l) => logs.push(l) });
    expect(s).toBeNull();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("沒有啟動");
  });

  it("一段充電記一筆；回充流程確認的記 dock_window，離座結束", async () => {
    const plug = { watts: 13 };
    const l = fakeLink();
    service = startDockPlug({ configDir: configDir({ device_id: PLUG_ID }), link: l.link, hub: { url: null, token: null }, client: client(plug), pollMs: 10, log: () => {} })!;
    await until(() => service!.charging.charging);
    l.event("docked", { docked: true, charging_signal: "dock_plug" });
    await new Promise((r) => setTimeout(r, 50));
    l.event("undocked");
    expect(service.charging.last()).toMatchObject({ end_reason: "undocked", confirmed_by: "dock_window", duck_v_start: 7.6, duck_v_end: 7.6 });
  });

  it("連上時的輪詢丟出錯誤：記 log，不會變成沒人接的 rejection；log 沒有設備 ID", async () => {
    const logs: string[] = [];
    const l = fakeLink();
    let linkUp: ((c: { up: boolean }) => void) | null = null;
    const link = { ...l.link, onLink: (f: (c: { up: boolean }) => void) => ((linkUp = f), () => {}) } as unknown as Link;
    const broken = async (): Promise<never> => { throw new Error("boom"); };
    const rejections: unknown[] = [];
    const onRejection = (e: unknown) => rejections.push(e);
    process.on("unhandledRejection", onRejection);
    try {
      service = startDockPlug({ configDir: configDir({ device_id: PLUG_ID }), link, hub: { url: null, token: null }, client: { getDevice: broken, refresh: broken }, pollMs: 60_000, log: (x) => logs.push(x) })!;
      await until(() => logs.some((x) => x.includes("輪詢失敗")));
      linkUp!({ up: true });
      await until(() => logs.some((x) => x.includes("連上時的輪詢失敗")));
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      process.off("unhandledRejection", onRejection);
    }
    expect(rejections).toEqual([]);
    expect(logs.join("\n")).not.toContain(PLUG_ID);
  });

  it("停止時還在充：記 still_charging，之後不再讀、不再記", async () => {
    let reads = 0;
    const inner = client({ watts: 13 });
    const l = fakeLink();
    service = startDockPlug({ configDir: configDir({ device_id: PLUG_ID }), link: l.link, hub: { url: null, token: null }, client: { getDevice: (id) => (reads++, inner.getDevice(id)), refresh: inner.refresh }, pollMs: 10, log: () => {} })!;
    await until(() => service!.charging.charging);
    service.stop();
    service.stop();
    await new Promise((r) => setTimeout(r, 30));
    const after = reads;
    await new Promise((r) => setTimeout(r, 60));
    expect(reads).toBe(after);
    expect(service.charging.list()).toHaveLength(1);
    expect(service.charging.last()).toMatchObject({ end_reason: "still_charging", confirmed_by: "plug_only" });
  });
});
