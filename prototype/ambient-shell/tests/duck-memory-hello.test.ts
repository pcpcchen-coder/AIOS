import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryService } from "../server/memory/service.ts";
import { MemoryStore } from "../server/memory/store.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import type { MemoryResponse } from "../shared/memory.ts";
import { realLockAvailable, testLockProvider } from "./fixtures/memory-lock.ts";
import { fakeBox } from "./fixtures/memory-service.ts";
import { MockDuck } from "./fixtures/mock-duck.ts";

// 鴨子設定頁的記憶開關（hello.memory）在 startNous 的接線：收開關、回報套用的值與狀態、關掉時通知 MemoryService。
// 驗證層級：真的 startNous、真的 duck-link hub 與 MemoryService；鴨子是 MockDuck（fixture），加密盒是假的，沒有語音模型、沒有實機。

let core: NousHandle | null = null;
let duck: MockDuck | null = null;
let root: string | null = null;
// 正式程式只在 macOS 開記憶檔；Linux CI 用測試鎖跑同一套加密與寫檔。
const openStore = MemoryStore.open.bind(MemoryStore);
beforeEach(() => { vi.spyOn(MemoryStore, "open").mockImplementation((options) => openStore({ ...options, lockProvider: testLockProvider })); });
afterEach(async () => {
  duck?.disconnect();
  await core?.close();
  vi.restoreAllMocks();
  if (root) rmSync(root, { recursive: true, force: true });
  core = duck = root = null;
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const { port } = probe.address() as AddressInfo;
  await new Promise((r) => probe.close(r));
  return port;
}

const key = randomBytes(32);
async function boot(memory: { use: boolean; write: boolean } | undefined, options: { layer?: boolean; env?: Record<string, string> } = {}) {
  root ??= mkdtempSync(join(tmpdir(), "nous-duck-memory-hello-"));
  core = await startNous({
    envFile: null, dataDir: join(root, "data"), distDir: join(root, "no-dist"), fallbackPort: true, log: () => {},
    overrides: { NOUS_CONFIG_DIR: join(root, "config"), NOUS_PROVIDER: "mock", PORT: String(await freePort()), NOUS_CAMERA: "off", NOUS_WAKE: "off", OPENAI_API_KEY: "fixture-not-a-real-key", NOUS_MEMORY_ROUTES: "api_key", NOUS_DUCK: "on", ...options.env },
    ...(options.layer === false ? {} : { memory: { dir: join(root, "memory"), secretBox: fakeBox(key), confirm: async () => true } }),
  });
  duck = new MockDuck({ url: `ws://127.0.0.1:${core.port}/duck-link`, stateIntervalMs: 50, ...(memory ? { memory } : {}) });
  await duck.connect();
}
const reported = () => duck!.nousHellos.map((h) => h.memory);
const until = (want: unknown) => vi.waitFor(() => expect(reported().at(-1)).toEqual(want), { timeout: 3_000, interval: 10 });
const call = (request: Record<string, unknown>, ctx: { userInitiated?: boolean } = {}) => core!.memory!.handle(request, ctx) as Promise<MemoryResponse & Record<string, unknown>>;
async function setup(allow: boolean) {
  const { manage: token } = await call({ op: "list", manage: true }, { userInitiated: true });
  const { targets } = await call({ op: "status" }) as unknown as { targets: { provider: string; account: string }[] };
  const openai = targets.filter((t) => t.provider === "openai_realtime").map(({ provider, account }) => ({ provider, account }));
  const res = await call({ op: "setup", token, enabled: true, subject: { kind: "household" }, allow: allow ? openai : [] });
  expect(res.ok).toBe(true);
}

describe("hello.memory without a memory layer", () => {
  it("reports no_layer with the duck's own values; an older duck gets no memory field at all", async () => {
    await boot({ use: true, write: false }, { layer: false });
    await until({ use: true, write: false, status: "no_layer" });
    const sent = duck!.nousHellos.length;
    duck!.setMemory({ use: true, write: false });
    await new Promise((r) => setTimeout(r, 150));
    expect(duck!.nousHellos.length).toBe(sent);
    duck!.disconnect();
    await core!.close();
    await boot(undefined, { layer: false });
    await new Promise((r) => setTimeout(r, 150));
    expect(reported().every((m) => m === undefined)).toBe(true);
  });
});

describe.skipIf(!realLockAvailable)("hello.memory with a memory layer", () => {
  it("goes from not_setup to no_consent to ready as the user sets memory up; switching off stops memory at once and is read back", async () => {
    const stopped = vi.spyOn(MemoryService.prototype, "duckMemoryStopped");
    await boot({ use: true, write: true });
    await until({ use: true, write: true, status: "not_setup" });
    await setup(false);
    await until({ use: true, write: true, status: "no_consent" });
    await setup(true);
    await until({ use: true, write: true, status: "ready" });
    expect(stopped).not.toHaveBeenCalled();
    duck!.setMemory({ use: false, write: true });
    await until({ use: false, write: true, status: "ready" });
    expect(stopped.mock.calls).toEqual([["setting"]]);
    duck!.setMemory({ use: true, write: false });
    await until({ use: true, write: false, status: "ready" });
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("after a restart, memory that was on is opened when the duck connects, so the status is right before the first wake", async () => {
    await boot({ use: true, write: true });
    await setup(true);
    await until({ use: true, write: true, status: "ready" });
    duck!.disconnect();
    await core!.close();
    await boot({ use: true, write: true });
    await until({ use: true, write: true, status: "ready" });
  });

  it("NOUS_DUCK_MEMORY=off reports route_off and never touches memory", async () => {
    const stopped = vi.spyOn(MemoryService.prototype, "duckMemoryStopped");
    await boot({ use: false, write: true }, { env: { NOUS_DUCK_MEMORY: "off" } });
    await until({ use: false, write: true, status: "route_off" });
    expect(stopped).not.toHaveBeenCalled();
  });
});
