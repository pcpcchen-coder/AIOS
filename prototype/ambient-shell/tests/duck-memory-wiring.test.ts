import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DuckOwnMemory } from "../server/memory/duck-own-memory.ts";
import { MemoryService } from "../server/memory/service.ts";
import { MemoryStore, MemoryStoreError } from "../server/memory/store.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { BROWSER_MEMORY_STATUS } from "../shared/memory.ts";
import { writeCredentials } from "./fixtures/fake-chatgpt.ts";
import { realLockAvailable, testLockProvider } from "./fixtures/memory-lock.ts";
import { fakeBox } from "./fixtures/memory-service.ts";
import { MockDuck } from "./fixtures/mock-duck.ts";

// DUCK-MEM-2：startNous 的接線。通話所在的頁面（鴨子終端）要一路傳到真的 MemoryService，任務標題才會看鴨子那一份本次人物。
// 驗證層級：真的 startNous 與 HTTP；兩條語音路徑（API key、ChatGPT 方案）都測；登入是假的，對外連線用假的 fetch 擋掉（一律失敗），沒有語音模型、沒有鴨子。

let core: NousHandle | null = null;
let root: string | null = null;
const streams: AbortController[] = [];
afterEach(async () => {
  for (const s of streams.splice(0)) s.abort();
  await core?.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (root) rmSync(root, { recursive: true, force: true });
  core = root = null;
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const { port } = probe.address() as AddressInfo;
  await new Promise((r) => probe.close(r));
  return port;
}

async function boot(routes: string, route: "api_key" | "live" = "api_key", extra: Record<string, string> = {}, withMemory = true, duckMemory?: (configDir: string) => DuckOwnMemory | null) {
  const real = globalThis.fetch;
  const outside: string[] = [];
  const sent: string[] = [];
  const logs: string[] = [];
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/^http:\/\/(?:localhost|127\.0\.0\.1):/.test(url)) return real(input, init);
    outside.push(url);
    sent.push(typeof init?.body === "string" ? init.body : init?.body instanceof FormData ? [...init.body.values()].map(String).join("\n") : "");
    return new Response("{}", { status: 401 });
  });
  const titles = vi.spyOn(MemoryService.prototype, "taskTitleFilter");
  const voices = vi.spyOn(MemoryService.prototype, "openVoice");
  root = mkdtempSync(join(tmpdir(), "nous-duck-wiring-"));
  if (route === "live") writeCredentials(join(root, "config"));
  core = await startNous({
    envFile: null, dataDir: join(root, "data"), distDir: join(root, "no-dist"), fallbackPort: true, log: (l) => logs.push(l),
    overrides: { NOUS_CONFIG_DIR: join(root, "config"), NOUS_PROVIDER: "mock", PORT: String(await freePort()), NOUS_CAMERA: "off", NOUS_WAKE: "off", OPENAI_API_KEY: route === "api_key" ? "fixture-not-a-real-key" : "", NOUS_REALTIME_ROUTE: route, NOUS_DUCK: "on", NOUS_MEMORY_ROUTES: routes, ...extra },
    ...(duckMemory ? { duckMemory } : {}),
    ...(withMemory ? {
      memory: { dir: join(root, "memory"), secretBox: fakeBox(randomBytes(32)), confirm: async () => false },
      tasks: { secretBox: fakeBox(randomBytes(32)), confirmDeleteBackups: async () => false, lockProvider: testLockProvider },
    } : {}),
  });
  const post = (path: string, page: string, body: unknown) => fetch(`${core!.url}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-nous-terminal": page }, body: JSON.stringify(body) });
  /** 從這個頁面開始一通語音（連線會被假的 OpenAI 拒絕；指示在那之前就組好了）。 */
  const callFrom = async (page: string) => {
    titles.mockClear();
    voices.mockClear();
    // 頁面的 SSE 串流：有它才會有這通的記憶 binding。
    const controller = new AbortController();
    streams.push(controller);
    const reader = (await fetch(`${core!.url}/api/events?terminal=${page}`, { signal: controller.signal })).body!.getReader();
    let hello = "";
    while (!/"client_id":"[^"]+"/.test(hello)) hello += new TextDecoder().decode((await reader.read()).value);
    const client_id = /"client_id":"([^"]+)"/.exec(hello)![1];
    const start = await (await post("/api/realtime/start", page, { source: "user", client_id })).json() as { ok: boolean; session_id: string; owner: string };
    expect(start.ok).toBe(true);
    await post("/api/realtime/call", page, { sdp: "v=0 offer", session_id: start.session_id, owner: start.owner });
    return { route: voices.mock.calls.map(([r]) => r), pages: titles.mock.calls.map(([, page]) => page), screenless: voices.mock.calls.map(([, o]) => o.screenless === true) };
  };
  return { callFrom, outside, sent, logs };
}

describe.skipIf(!realLockAvailable)("DUCK-MEM-2 startNous passes the page of the call down to MemoryService", () => {
  it("the duck terminal's call asks for task titles as the duck page and opens memory as the duck; another page does not", async () => {
    const { callFrom, outside } = await boot("duck,api_key");
    const duck = await callFrom("duck");
    expect(duck.pages.length).toBeGreaterThan(0);
    expect(new Set(duck.pages)).toEqual(new Set(["duck"]));
    expect(duck.screenless).toEqual([true]);
    const other = await callFrom("rpi4");
    expect(new Set(other.pages)).toEqual(new Set(["rpi4"]));
    expect(other.screenless).toEqual([false]);
    expect(outside.every((url) => url.startsWith("https://api.openai.com/"))).toBe(true);
  });

  it("same for the ChatGPT plan route (openLive)", async () => {
    const { callFrom, outside } = await boot("duck", "live");
    const duck = await callFrom("duck");
    expect(duck).toMatchObject({ route: ["live"], screenless: [true] });
    expect(duck.pages.length).toBeGreaterThan(0);
    expect(new Set(duck.pages)).toEqual(new Set(["duck"]));
    const other = await callFrom("rpi4");
    expect(other).toMatchObject({ route: ["live"], screenless: [false] });
    expect(new Set(other.pages)).toEqual(new Set(["rpi4"]));
    expect(outside.length).toBeGreaterThan(0);
  });

  it("NOUS_DUCK=on is enough; NOUS_DUCK_MEMORY=off makes the duck page's call an ordinary call", async () => {
    const on = await boot("api_key");
    expect((await on.callFrom("duck")).screenless).toEqual([true]);
    expect((await on.callFrom("rpi4")).screenless).toEqual([false]);
    await core?.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(root!, { recursive: true, force: true });
    const off = await boot("api_key", "api_key", { NOUS_DUCK_MEMORY: "off" });
    expect((await off.callFrom("duck")).screenless).toEqual([false]);
  });
});

// 8791 這種用 npm start 跑的 Nous：沒有記憶層、沒有設定 NOUS_MEMORY_ROUTES。2027-01-01 使用者說「請記住」之後模型口頭答應，其實沒有存。
describe("DUCK-MEM-3 npm start (no memory layer, NOUS_MEMORY_ROUTES unset)", () => {
  it.each(["live", "api_key"] as const)("%s: the duck's call is told it cannot remember; other pages get the same text as before", async (route) => {
    const { callFrom, sent, logs } = await boot("", route, {}, false);
    const rule = "這台裝置現在不能用記憶：你不能保存記憶";
    await callFrom("duck");
    expect(sent.join("\n")).toContain(rule);
    sent.length = 0;
    await callFrom("rpi4");
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join("\n")).not.toContain(rule);
    expect(logs.some((l) => l.includes("這個 Nous 沒有記憶功能"))).toBe(true);
  });
});

describe.skipIf(!realLockAvailable)("the duck's own memory under npm start (ADR-0005)", () => {
  const key = randomBytes(32);
  let duck: MockDuck | null = null;
  // 正式程式只在 macOS 開記憶檔；Linux CI 用測試鎖跑同一套加密與寫檔。
  const openStore = MemoryStore.open.bind(MemoryStore);
  beforeEach(() => { vi.spyOn(MemoryStore, "open").mockImplementation((options) => openStore({ ...options, lockProvider: testLockProvider })); });
  afterEach(() => { duck?.disconnect(); duck = null; });
  /** 金鑰是假的（fixture），不碰鑰匙圈；prepare 可以換成「使用者沒有允許」。 */
  const own = (prepare: () => Promise<void> = async () => {}) => vi.fn((configDir: string): DuckOwnMemory => ({ dir: join(configDir, "duck-memory"), secretBox: fakeBox(key), prepare, hintFile: join(configDir, "duck-memory-enabled.json") }));
  const status = async (want: string) => {
    duck ??= new MockDuck({ url: `ws://127.0.0.1:${core!.port}/duck-link`, stateIntervalMs: 50, memory: { use: true, write: true } });
    if (!duck.nousHellos.length) await duck.connect();
    await vi.waitFor(() => expect(duck!.nousHellos.at(-1)?.memory).toMatchObject({ status: want }), { timeout: 3_000, interval: 10 });
  };

  it("turns on by itself and only the duck page uses it; other pages and the settings stay as without a memory layer", async () => {
    const make = own();
    const { callFrom, sent, logs } = await boot("", "live", {}, false, make);
    await status("ready");
    expect(make).toHaveBeenCalledTimes(1);
    expect(logs.some((l) => l.includes("鴨子自己的記憶：開著"))).toBe(true);
    expect((await callFrom("duck")).screenless).toEqual([true]);
    expect((await callFrom("rpi4")).route).toEqual([]);
    expect(core!.memory).toBeDefined();
    const settings = await (await fetch(`${core!.url}/api/settings`)).json() as { memory?: unknown };
    expect(settings.memory).toEqual(BROWSER_MEMORY_STATUS);
    expect(sent.length).toBeGreaterThan(0);
  });

  it("not signed in to the voice account: no_account; the keychain refuses: unavailable, and Nous keeps running", async () => {
    await boot("", "api_key", {}, false, own());
    await status("no_account");
    duck!.disconnect();
    duck = null;
    await core!.close();
    vi.unstubAllGlobals();
    await boot("", "live", {}, false, own(async () => { throw new MemoryStoreError("key_unavailable"); }));
    await status("unavailable");
  });

  it("the memory page's API needs this start's key, refuses other sites, and does not exist without the duck's own memory", async () => {
    await boot("", "live", {}, false, own());
    await status("ready");
    const api = `${core!.url}/api/duck/memory`;
    for (const headers of [{}, { "x-nous-duck-memory-key": "wrong" }] as Record<string, string>[]) {
      expect((await fetch(api, { headers })).status).toBe(403);
      expect((await fetch(api, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ do: "enable", enabled: false }) })).status).toBe(403);
    }
    const key = readFileSync(join(root!, "config", "duck-memory-page.url"), "utf8").trim().split("#")[1]!;
    const headers = { "x-nous-duck-memory-key": key, "content-type": "application/json" };
    expect(await (await fetch(api, { headers })).json()).toEqual({ ok: true, enabled: true, account: "allowed", items: [] });
    const post = (body: unknown, more = {}) => fetch(api, { method: "POST", headers: { ...headers, ...more }, body: JSON.stringify(body) });
    expect((await post({ do: "enable", enabled: false }, { origin: "http://evil.example" })).status).toBe(403);
    expect((await post({ do: "nope" })).status).toBe(400);
    // 在這一頁關掉：鴨子的設定頁馬上看得到。
    expect(await (await post({ do: "enable", enabled: false })).json()).toMatchObject({ done: true, view: { enabled: false } });
    await status("disabled");
    await core!.close();
    vi.unstubAllGlobals();
    await boot("", "live", { NOUS_DUCK_MEMORY: "off" }, false, own());
    for (const path of ["/api/duck/memory", "/duck-memory", "/duck-memory.html"]) expect((await fetch(core!.url + path)).status, path).toBe(404);
  });

  it("nobody answers the keychain window: Nous starts, the duck connects and its call starts; only memory is unavailable, and it turns on once answered", async () => {
    let answer = () => {};
    const answered = new Promise<void>((r) => { answer = r; });
    // 第一次（還沒有記憶檔）與之後的啟動（提示檔說記憶開著）都要測。
    for (const again of [false, true]) {
      if (again) vi.spyOn(MemoryService.prototype as unknown as { hint(): boolean }, "hint").mockReturnValue(true);
      const began = Date.now();
      const { callFrom } = await boot("", "live", {}, false, own(() => answered));
      await status("unavailable");
      expect((await callFrom("duck")).screenless).toEqual([true]);
      expect((await fetch(`${core!.url}/api/settings`)).status).toBe(200);
      expect(Date.now() - began).toBeLessThan(10_000);
      if (!again) { duck!.disconnect(); duck = null; await core!.close(); vi.unstubAllGlobals(); }
    }
    answer();
    await status("ready");
  });

  it("is not created when NOUS_DUCK is off, NOUS_DUCK_MEMORY=off, or Nous.app injects its own memory", async () => {
    for (const [extra, withMemory] of [[{ NOUS_DUCK: "off" }, false], [{ NOUS_DUCK_MEMORY: "off" }, false], [{}, true]] as const) {
      const make = own();
      await boot("", "live", extra, withMemory, make);
      expect(make).not.toHaveBeenCalled();
      await core!.close();
      vi.unstubAllGlobals();
    }
  });
});
