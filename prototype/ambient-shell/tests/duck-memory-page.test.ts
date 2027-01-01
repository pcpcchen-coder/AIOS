import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DUCK_MEMORY_URL_FILE, DuckMemoryPage } from "../server/memory/duck-page.ts";
import type { ChatTarget } from "../server/memory/retrieve.ts";
import { MemoryStore, MemoryStoreError } from "../server/memory/store.ts";
import { registerMessages, translate } from "../shared/i18n.mjs";
import type { DuckMemoryPageView } from "../shared/duck-memory-page.ts";
import serverMessages from "../server/messages.en.json" with { type: "json" };
import { realLockAvailable } from "./fixtures/memory-lock.ts";
import { harness, manage, type Harness } from "./fixtures/memory-service.ts";

// 鴨子的記憶管理頁後端（ADR-0005）。真的 MemoryService 與加密檔；金鑰、帳號與記憶內容都是 fixture，不碰鑰匙圈。
const LIVE: ChatTarget = { provider: "codex", account: "fixture-account", label: "fixture" };
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "duck-memory-page-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  let account: ChatTarget | null = LIVE;
  let h: Harness | null = null;
  const logs: string[] = [];
  const page = new DuckMemoryPage({ dir: root, memory: () => h!.service, account: () => account });
  h = harness({
    dir: join(root, "duck-memory"), key: randomBytes(32), confirm: page.confirm, defaultOn: () => account, targets: [], log: (l: string) => logs.push(l),
    get live() { return account ?? undefined; },
  } as Parameters<typeof harness>[0]);
  cleanups.push(() => h!.close());
  const add = async (value: string) => h!.call({ op: "edit", token: await manage(h!), id: null, subject: null, value });
  return { root, page, h, add, logs, signIn: (t: ChatTarget | null) => { account = t; } };
}
const ready = (v: DuckMemoryPageView) => { if (!v.ok) throw new Error(JSON.stringify(v)); return v; };
const texts = (v: DuckMemoryPageView) => ready(v).items.map((i) => i.text);

describe.skipIf(!realLockAvailable)("the duck's memory page", () => {
  it("lists what is remembered and forgets one; a stale revision or unknown id deletes nothing", async () => {
    const { page, h, add, logs } = setup();
    await h.service.duckOpen();
    await add("阿哲是我兒子");
    await add("週三倒垃圾");
    const view = ready(await page.view());
    expect(view).toMatchObject({ enabled: true, account: "allowed" });
    expect(texts(view)).toEqual(expect.arrayContaining(["阿哲是我兒子", "週三倒垃圾"]));
    const item = view.items.find((i) => i.text === "週三倒垃圾")!;
    expect(await page.act({ do: "forget", id: item.id, revision: item.revision + 1 })).toMatchObject({ done: false });
    expect(await page.act({ do: "forget", id: "mem_0000000000000000", revision: 1 })).toMatchObject({ done: false });
    const done = await page.act({ do: "forget", id: item.id, revision: item.revision });
    expect(done).toMatchObject({ done: true });
    expect(texts(done!.view)).toEqual(["阿哲是我兒子"]);
    expect(logs.join("\n")).not.toMatch(/阿哲|垃圾/);
  });

  it("forget everything works only from this page and only for the number the user saw", async () => {
    const { page, h, add } = setup();
    await h.service.duckOpen();
    await add("阿哲是我兒子");
    await add("週三倒垃圾");
    // 別的呼叫端（沒有經過這一頁的確認）：不刪。
    expect(await h.call({ op: "forget", token: await manage(h), all: true, subject: null })).toMatchObject({ receipt: { status: "cancelled" } });
    expect(await page.act({ do: "forget_all", count: 1 })).toMatchObject({ done: false });
    expect(texts(await page.view())).toHaveLength(2);
    const done = await page.act({ do: "forget_all", count: 2 });
    expect(done).toMatchObject({ done: true });
    expect(texts(done!.view)).toEqual([]);
    expect(await page.confirm({ kind: "forget_all", scope: null, count: 0 })).toBe(false);
  });

  it("turning off keeps the contents and the account; turning on again makes the duck ready", async () => {
    const { page, h, add } = setup();
    await h.service.duckOpen();
    await add("阿哲是我兒子");
    const off = await page.act({ do: "enable", enabled: false });
    expect(off).toMatchObject({ done: true, view: { enabled: false, account: "allowed" } });
    expect(texts(off!.view)).toEqual(["阿哲是我兒子"]);
    expect(h.service.duckStatus()).toBe("disabled");
    expect(await page.act({ do: "enable", enabled: true })).toMatchObject({ done: true });
    expect(h.service.duckStatus()).toBe("ready");
  });

  it("another ChatGPT account is blocked until the user allows it here; turning memory on does not allow it silently", async () => {
    const { page, h, signIn } = setup();
    await h.service.duckOpen();
    signIn({ ...LIVE, account: "another-fixture-account" });
    expect(await page.view()).toMatchObject({ account: "blocked" });
    expect((await page.act({ do: "enable", enabled: true }))!.view).toMatchObject({ account: "blocked" });
    expect(h.service.duckStatus()).toBe("no_consent");
    expect(await page.act({ do: "allow" })).toMatchObject({ done: true, view: { account: "allowed" } });
    expect(h.service.duckStatus()).toBe("ready");
    signIn(null);
    expect(await page.view()).toMatchObject({ account: "none" });
    expect(await page.act({ do: "allow" })).toMatchObject({ done: false });
    signIn(LIVE);
    expect(await page.view()).toMatchObject({ account: "allowed" });
  });

  it("the key cannot be read: says why, does nothing, and works on reload once it can", async () => {
    const { page } = setup();
    const open = vi.spyOn(MemoryStore, "open").mockRejectedValue(new MemoryStoreError("key_unavailable"));
    expect(await page.view()).toMatchObject({ ok: false, reason: { message: expect.stringContaining("鑰匙圈") } });
    expect(await page.act({ do: "enable", enabled: true })).toMatchObject({ done: false, view: { ok: false } });
    open.mockRestore();
    expect(await page.view()).toMatchObject({ ok: true });
  });

  it("unknown or malformed actions are refused; account ids never reach the page", async () => {
    const { page, h } = setup();
    await h.service.duckOpen();
    for (const body of [{}, { do: "pin" }, { do: "enable" }, { do: "enable", enabled: "yes" }, { do: "forget", id: "x" }, { do: "forget_all" }, { do: "forget_all", count: -1 }]) expect(await page.act(body), JSON.stringify(body)).toBeNull();
    expect(JSON.stringify(await page.view())).not.toContain("fixture-account");
  });
});

describe("the page's key and text", () => {
  it("the address file is 0600 and the key changes with every start", () => {
    const { root, page } = setup();
    page.writeUrl(1234);
    const file = join(root, DUCK_MEMORY_URL_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const address = readFileSync(file, "utf8");
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:1234\/duck-memory#[\w-]{43}\n$/);
    const key = address.trim().split("#")[1];
    expect(page.allowed(key)).toBe(true);
    for (const wrong of [undefined, "", "wrong", [key]]) expect(page.allowed(wrong)).toBe(false);
    expect(new DuckMemoryPage({ dir: root, memory: () => null, account: () => null }).allowed(key)).toBe(false);
  });

  it("every fixed sentence in the page and its backend has an English text", () => {
    registerMessages(serverMessages);
    const pageText = JSON.parse(readFileSync(new URL("../src/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    registerMessages(pageText);
    for (const file of ["../src/duck-memory-page.ts", "../server/memory/duck-page.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "");
      const found = [...source.matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map((m) => m[1]!);
      expect(found.length).toBeGreaterThan(3);
      expect(found.filter((s) => translate(s, "en") === s), file).toEqual([]);
    }
  });
});
