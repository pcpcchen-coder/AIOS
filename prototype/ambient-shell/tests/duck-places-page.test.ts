import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { DUCK_PLACES_URL_FILE, DuckPlacesEditor } from "../server/duck/places-editor.ts";
import { checkDuckPlaces, DUCK_PLACES_FILE, DuckPlacesFile } from "../server/duck/places.ts";
import type { CommandOutcome } from "../server/duck/link.ts";
import { isMoveText } from "../server/integrations/adapters/duck.ts";
import { MockExecutor } from "../server/mock-executor.ts";
import { ChatGPTAuth } from "../server/chatgpt-auth.ts";
import { ChatGPTExecutor } from "../server/chatgpt-executor.ts";
import { ProviderManager } from "../server/providers.ts";
import { TaskRunner } from "../server/runner.ts";
import { TaskStore } from "../server/store.ts";
import { DUCK_PLACES_API, DUCK_PLACES_KEY_HEADER, DUCK_PLACES_PATH, type DuckPlacesPageView } from "../shared/duck-places.ts";
import { addRow, duckText, problemText, rowsOf, toSave } from "../src/duck-places-rows.ts";
import { rig } from "./fixtures/duck-rig.ts";

// 地點叫法編輯頁（/duck-places）。叫法全部是合成的，不是任何人家裡的稱呼。鴨子是 mock。

const SAMPLE = { places: [{ id: "living_room", names: ["客廳", "大客廳"] }, { id: "kitchen", names: ["廚房"] }] };
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function configDir(content?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "duck-places-page-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  if (content !== undefined) writeFileSync(join(dir, DUCK_PLACES_FILE), typeof content === "string" ? content : JSON.stringify(content));
  return dir;
}
const answer = (outcome: unknown) => ({ sendCommand: async () => outcome as CommandOutcome });
const OFFLINE = answer({ kind: "not_sent", why: "not_connected" });
const editor = (dir: string, link = OFFLINE) => new DuckPlacesEditor({ dir, isText: isMoveText, link });
const fileText = (dir: string) => readFileSync(join(dir, DUCK_PLACES_FILE), "utf8");

describe("規則檢查（checkDuckPlaces）", () => {
  it("合格的沒有問題；每一個不合格的地方都說出來，不只第一個", () => {
    expect(checkDuckPlaces(SAMPLE.places, isMoveText)).toEqual([]);
    const problems = checkDuckPlaces([
      { id: "Bad-ID", names: ["甲"] }, { id: "hall", names: [] }, { id: "den", names: Array.from({ length: 9 }, (_, i) => `書房${i}`) },
      { id: "porch", names: ["有{括號}"] }, { id: "porch", names: ["乙"] },
    ], isMoveText);
    expect(problems.map((p) => p.code).sort()).toEqual(["bad_id", "bad_name", "duplicate_id", "no_names", "too_many_names"]);
    expect(checkDuckPlaces(Array.from({ length: 33 }, (_, i) => ({ id: `p${i}`, names: [`地點${i}`] })), isMoveText)).toEqual([{ code: "too_many_places" }]);
  });

  it("兩個以上的地點用同一個叫法：說出是哪些地點（全形半形、空白、大小寫不同也算）", () => {
    expect(checkDuckPlaces([{ id: "a", names: ["Den 1"] }, { id: "b", names: ["den1"] }, { id: "c", names: ["DEN 1", "丙"] }], isMoveText)).toEqual([{ code: "shared_name", name: "Den 1", ids: ["a", "b", "c"] }]);
    // 同一個地點自己寫兩次不算。
    expect(checkDuckPlaces([{ id: "a", names: ["甲", "甲"] }], isMoveText)).toEqual([]);
  });

  it("檢查通過的內容，載入時一筆都不會被略過（兩邊是同一套規則）", () => {
    const dir = configDir();
    expect(editor(dir).save({ revision: "missing", places: SAMPLE.places })).toMatchObject({ ok: true });
    expect(new DuckPlacesFile(dir, isMoveText).view()).toEqual({ places: SAMPLE.places, skipped: 0, ambiguous: 0, file: "ok" });
  });
});

describe("讀與存", () => {
  it("不合格就整份不存，檔案一個字都不變", async () => {
    const dir = configDir(SAMPLE);
    const before = fileText(dir);
    const e = editor(dir);
    const { revision } = await e.view();
    expect(e.save({ revision, places: [{ id: "kitchen", names: ["客廳"] }, { id: "living_room", names: ["客廳"] }] })).toEqual({ ok: false, why: "invalid", problems: [{ code: "shared_name", name: "客廳", ids: ["kitchen", "living_room"] }] });
    expect(fileText(dir)).toBe(before);
    expect(e.save({ revision, places: [{ id: "kitchen", names: [3] }] })).toBeNull();
    expect(e.save({ places: [] })).toBeNull();
  });

  it("頁面打開後檔案被別處改過、或變成看不懂：不蓋掉", async () => {
    const dir = configDir(SAMPLE);
    const e = editor(dir);
    const { revision } = await e.view();
    writeFileSync(join(dir, DUCK_PLACES_FILE), JSON.stringify({ places: [] }));
    expect(e.save({ revision, places: SAMPLE.places })).toEqual({ ok: false, why: "changed" });
    writeFileSync(join(dir, DUCK_PLACES_FILE), '{"places": [oops');
    expect(await e.view()).toMatchObject({ file: "unreadable", places: [] });
    expect(e.save({ revision: (await e.view()).revision, places: SAMPLE.places })).toEqual({ ok: false, why: "unreadable" });
    expect(fileText(dir)).toBe('{"places": [oops');
  });

  it("連續存兩次用新的 revision；檔案權限 0600；沒有留下暫存檔", async () => {
    const dir = configDir();
    const e = editor(dir);
    const first = e.save({ revision: "missing", places: SAMPLE.places });
    expect(first).toMatchObject({ ok: true });
    expect(e.save({ revision: (first as { revision: string }).revision, places: [SAMPLE.places[1]!] })).toMatchObject({ ok: true });
    expect(statSync(join(dir, DUCK_PLACES_FILE)).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual([DUCK_PLACES_FILE]);
  });

  it("手改檔案造成的問題原樣列出來，不藏起來", async () => {
    const view = await editor(configDir({ places: [{ id: "a", names: ["甲"] }, { id: "b", names: ["甲"] }] })).view();
    expect(view.places).toHaveLength(2);
    expect(view.problems).toEqual([{ code: "shared_name", name: "甲", ids: ["a", "b"] }]);
  });
});

describe("鴨子回報的地點", () => {
  const status = async (outcome: unknown) => (await editor(configDir(), answer(outcome)).view()).duck;
  const accepted = (data: unknown) => ({ kind: "ack", ack: { status: "accepted", data } });

  it("拿不到清單時說是哪一種，不當成「沒有地點」", async () => {
    expect(await status({ kind: "not_sent", why: "not_connected" })).toEqual({ status: "disconnected" });
    expect(await status({ kind: "link_lost" })).toEqual({ status: "disconnected" });
    expect(await status({ kind: "no_ack" })).toEqual({ status: "slow" });
    const rejected = (reason: string, cause?: string) => status({ kind: "ack", ack: { status: "rejected", reason, ...(cause ? { cause } : {}) } });
    // duckd 的原因（Open_Duck_Mini #342、#343）。
    expect(await rejected("unsupported", "places_off")).toEqual({ status: "off" });
    expect(await rejected("unsupported")).toEqual({ status: "unsupported" });
    expect(await rejected("internal", "map_unreadable")).toEqual({ status: "map_unreadable" });
    expect(await rejected("internal", "places_timeout")).toEqual({ status: "slow" });
    expect(await rejected("internal", "places_failed")).toEqual({ status: "failed" });
    expect(await status(accepted({ nope: 1 }))).toEqual({ status: "bad_answer" });
    expect(await status(accepted({ places: [{ id: "Bad ID" }] }))).toEqual({ status: "bad_answer" });
    expect(await status(accepted({ places: [] }))).toEqual({ status: "ok", ids: [], mock: false });
  });

  it("只看 id；重複的合成一個；合成地圖標出來", async () => {
    expect(await status(accepted({ places: [{ id: "kitchen" }, { id: "dock" }, { id: "dock" }], mock: true }))).toEqual({ status: "ok", ids: ["kitchen", "dock"], mock: true });
    expect(await status(accepted({ places: [{ id: "kitchen" }, { place: "hall" }] }))).toEqual({ status: "bad_answer" });
  });

  it("navigation 是 degraded（只開清單）或 unsupported 時照樣去問，不先看能力清單", async () => {
    for (const s of ["degraded", "unsupported"] as const) {
      const r = await rig({ duck: { capabilities: { navigation: { status: s, reason: "place list only" } } } });
      cleanups.push(() => r.close());
      await new DuckPlacesEditor({ dir: configDir(), isText: isMoveText, link: r.hub }).view();
      expect(r.duck.received.map((c) => c.action), s).toEqual(["places"]);
    }
  });

  it("對 mock 鴨子：經真的 duck-link 拿到清單，而且只送出 places、沒有帶任何叫法", async () => {
    const r = await rig();
    cleanups.push(() => r.close());
    const view = await new DuckPlacesEditor({ dir: configDir(SAMPLE), isText: isMoveText, link: r.hub }).view();
    expect(view.duck).toEqual({ status: "ok", ids: ["living_room", "brother_room", "dock"], mock: true });
    expect(r.duck.received.map((c) => c.action)).toEqual(["places"]);
    expect(JSON.stringify(r.duck.received)).not.toContain("客廳");
  });
});

describe("頁面的資料整理", () => {
  const view = (over: Partial<DuckPlacesPageView> = {}): DuckPlacesPageView => ({ file: "ok", revision: "r", places: SAMPLE.places, problems: [], duck: { status: "ok", ids: ["kitchen", "study"], mock: false }, ...over });

  it("檔案裡的在前，再接鴨子有回報、還沒設定的；鴨子地圖上沒有的標出來", () => {
    expect(rowsOf(view()).map((r) => [r.id, r.from, r.onDuck])).toEqual([["living_room", "saved", false], ["kitchen", "saved", true], ["study", "duck", true]]);
    expect(rowsOf(view({ duck: { status: "disconnected" } })).map((r) => [r.id, r.onDuck])).toEqual([["living_room", null], ["kitchen", null]]);
  });

  it("空白格子不算叫法、沒有叫法的地點不存；其他的字一個都不改", () => {
    expect(toSave([{ id: "a", names: ["", " 甲 ", "  "], from: "saved", onDuck: true }, { id: "b", names: [""], from: "duck", onDuck: true }])).toEqual([{ id: "a", names: [" 甲 "] }]);
  });

  it("自己加的 ID 照規則擋，重複的不加", () => {
    const rows = rowsOf(view());
    expect(addRow(rows, view(), "Living Room")).toHaveProperty("error");
    expect(addRow(rows, view(), "kitchen")).toHaveProperty("error");
    expect(addRow(rows, view(), "garage")).toEqual({ row: { id: "garage", names: [], from: "manual", onDuck: false } });
  });

  it("說明：同名時說是哪兩個；沒連線、不支援時不說成沒有地點", () => {
    expect(problemText({ code: "shared_name", name: "大廳", ids: ["hall", "lobby"] })).toContain("hall、lobby");
    expect(duckText(view({ duck: { status: "disconnected" } }))).toContain("沒有連線");
    expect(duckText(view({ duck: { status: "unsupported" } }))).toContain("還不會回報");
  });
});

describe("HTTP：鑰匙與旗標", () => {
  async function serve(places?: DuckPlacesEditor): Promise<string> {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const dir = configDir();
    const dist = configDir();
    writeFileSync(join(dist, "index.html"), "<main>主畫面</main>");
    writeFileSync(join(dist, "duck-places.html"), "<main>編輯頁</main>");
    const store = new TaskStore(null);
    const auth = new ChatGPTAuth({ dir, callbackPort: 0, onChange: () => {} });
    const providers = new ProviderManager({ claude: null, chatgpt: new ChatGPTExecutor(auth, { model: null }), mock: new MockExecutor(1), auth, dir, preferred: "mock", onChange: () => {} });
    const server: Server = createApp({ store, runner: new TaskRunner(store, providers), settings: providers, auth, chat: providers, port, devPort: 5173, distDir: dist, ...(places ? { duckPlaces: places } : {}) });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => server.close(r)));
    return `http://127.0.0.1:${port}`;
  }
  const keyOf = (dir: string) => readFileSync(join(dir, DUCK_PLACES_URL_FILE), "utf8").trim().split("#")[1]!;

  it("NOUS_DUCK 關閉（沒有編輯器）：頁面與 API 都是 404，不落到主畫面", async () => {
    const base = await serve();
    for (const path of [DUCK_PLACES_PATH, `${DUCK_PLACES_PATH}.html`, DUCK_PLACES_API]) expect((await fetch(base + path)).status, path).toBe(404);
  });

  it("沒有鑰匙（例如經通道連來的 Pi）：讀和存都是 403，回應沒有叫法；頁面本身也沒有", async () => {
    const dir = configDir(SAMPLE);
    const e = editor(dir);
    const before = fileText(dir);
    const base = await serve(e);
    for (const headers of [{}, { [DUCK_PLACES_KEY_HEADER]: "wrong" }] as Record<string, string>[]) {
      const get = await fetch(base + DUCK_PLACES_API, { headers });
      expect(get.status).toBe(403);
      expect(await get.text()).not.toContain("客廳");
      const post = await fetch(base + DUCK_PLACES_API, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ revision: "x", places: [] }) });
      expect(post.status).toBe(403);
    }
    expect(fileText(dir)).toBe(before);
    // 沒帶、帶錯、設定檔不存在：拒絕的回應一模一樣，看不出有沒有這個檔。
    const refusal = async (at: string, headers: Record<string, string>) => { const res = await fetch(at + DUCK_PLACES_API, { headers }); return [res.status, await res.text(), [...res.headers.keys()].sort()]; };
    const missing = await serve(editor(configDir()));
    const expected = await refusal(base, {});
    expect(await refusal(base, { [DUCK_PLACES_KEY_HEADER]: "wrong" })).toEqual(expected);
    expect(await refusal(missing, {})).toEqual(expected);
    expect(await refusal(missing, { [DUCK_PLACES_KEY_HEADER]: "wrong" })).toEqual(expected);
    const page = await fetch(base + DUCK_PLACES_PATH);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("form-action 'none'");
    expect(await page.text()).toContain("編輯頁");
  });

  it("鑰匙檔 0600、每次啟動不同；帶對鑰匙才讀得到、存得進去，422／409 帶回原因", async () => {
    const dir = configDir(SAMPLE);
    const e = editor(dir);
    e.writeUrl(1234);
    const file = join(dir, DUCK_PLACES_URL_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toMatch(/^http:\/\/127\.0\.0\.1:1234\/duck-places#[\w-]{43}\n$/);
    expect(editor(dir).allowed(keyOf(dir))).toBe(false);
    const base = await serve(e);
    const headers = { [DUCK_PLACES_KEY_HEADER]: keyOf(dir), "Content-Type": "application/json" };
    const view = (await (await fetch(base + DUCK_PLACES_API, { headers })).json()) as DuckPlacesPageView;
    expect(view.places).toEqual(SAMPLE.places);
    const post = (body: unknown) => fetch(base + DUCK_PLACES_API, { method: "POST", headers, body: JSON.stringify(body) });
    expect((await post({ revision: view.revision, places: [{ id: "x", names: [] }] })).status).toBe(422);
    expect((await post({ revision: "old", places: [] })).status).toBe(409);
    expect((await post({ revision: view.revision })).status).toBe(400);
    expect((await post({ revision: view.revision, places: [SAMPLE.places[1]] })).status).toBe(200);
    expect(JSON.parse(fileText(dir))).toEqual({ places: [SAMPLE.places[1]] });
  });

  it("別的網站：Host 或 Origin 不對就擋（DNS rebinding、跨站寫入），帶對鑰匙也一樣", async () => {
    const dir = configDir(SAMPLE);
    const e = editor(dir);
    e.writeUrl(1);
    const base = await serve(e);
    const status = await new Promise<number>((resolve, reject) => {
      request(base + DUCK_PLACES_API, { headers: { host: "evil.example", [DUCK_PLACES_KEY_HEADER]: keyOf(dir) } }, (res) => { res.resume(); resolve(res.statusCode!); }).on("error", reject).end();
    });
    expect(status).toBe(403);
    const cross = await fetch(base + DUCK_PLACES_API, { method: "POST", headers: { origin: "http://evil.example", [DUCK_PLACES_KEY_HEADER]: keyOf(dir), "Content-Type": "application/json" }, body: "{}" });
    expect(cross.status).toBe(403);
  });

  it("寫檔失敗回 500，不顯示假成功；錯誤與 console 都沒有叫法", async () => {
    const dir = configDir();
    const e = editor(join(dir, "blocked"));
    writeFileSync(join(dir, "blocked"), "這是檔案，不是資料夾");
    const lines: string[] = [];
    for (const m of ["log", "warn", "error"] as const) {
      const spy = vi.spyOn(console, m).mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
      cleanups.push(() => spy.mockRestore());
    }
    expect(() => e.save({ revision: "unreadable", places: SAMPLE.places })).not.toThrow();
    const ok = configDir();
    const e2 = editor(ok);
    e2.writeUrl(1);
    const base = await serve(e2);
    const headers = { [DUCK_PLACES_KEY_HEADER]: keyOf(ok), "Content-Type": "application/json" };
    vi.spyOn(e2, "save").mockImplementation(() => { throw new Error("EACCES"); });
    const res = await fetch(base + DUCK_PLACES_API, { method: "POST", headers, body: JSON.stringify({ revision: "missing", places: SAMPLE.places }) });
    expect(res.status).toBe(500);
    const seen = (await res.text()) + lines.join("\n");
    expect(seen).not.toContain("客廳");
    expect(seen).not.toContain(keyOf(ok));
    expect(existsSync(join(ok, DUCK_PLACES_FILE))).toBe(false);
  });
});
