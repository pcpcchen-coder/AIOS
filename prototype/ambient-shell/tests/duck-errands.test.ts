import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CallDirectory, type DirectoryCall } from "../server/call-directory.ts";
import { loadConfig } from "../server/config.ts";
import { DUCK_ERRAND_NOTES, DUCK_ERRAND_REASONS, ERRAND_FILE, ErrandReporter, LOST_MS, OVERDUE_MS, type DuckNotification } from "../server/duck/errand-reporter.ts";
import { DUCK_ERRAND_TEXT as TEXT, DUCK_ERRAND_TEXT_EN } from "../server/duck/errand-text.ts";
import { DRAFT_TTL_MS, ERRAND_TOOL, ErrandTools } from "../server/duck/errand-tools.ts";
import { DuckErrands } from "../server/duck/errands.ts";
import { DuckAdapter } from "../server/integrations/adapters/duck.ts";
import { IntegrationDispatcher } from "../server/integrations/dispatcher.ts";
import { IntegrationRegistry } from "../server/integrations/registry.ts";
import { toWireName, type IntegrationToolId } from "../shared/integrations.ts";
import type { CommandMessage, DuckErrand } from "../shared/duck-link.ts";
import { ctx, FAST, rig, sleep, until, type Rig } from "./fixtures/duck-rig.ts";
import type { MockDuckOptions } from "./fixtures/mock-duck.ts";

// ADR-0035（Open_Duck_Mini）：叫人起床的預約，Nous 端。
// 驗證層級：對 mock 鴨子（記憶體裡的假存檔）、假的 Mac 通知、假的通話。沒有真的 duckd、沒有實機、沒有真的語音模型，
// 也沒有真的跳過 macOS 通知。地點與叫法都是合成的。

const TZ = "Asia/Taipei";
/** 2027-01-04（一）22:00 台北。 */
const NOW = Date.UTC(2027, 0, 4, 14, 0);
const DUE = Date.UTC(2027, 0, 4, 23, 0); // 隔天 07:00
type Data = Record<string, any>;
const data = (r: { data?: unknown }) => r.data as Data;
const errand = (id: string, extra: Partial<DuckErrand> = {}): DuckErrand => ({ errand_id: id, kind: "wake", place: "brother_room", due_at_ms: DUE, state: "active", source: "settings_page", ...extra });
const places = { spokenName: (id: string) => (id === "brother_room" ? "測試房間" : null), allows: (id: string) => id === "brother_room" || id === "living_room" };

let r: Rig | null = null;
let errands: DuckErrands;
let tools: ErrandTools;
let adapter: DuckAdapter;
let now = NOW;
let reporter: ErrandReporter | null = null;
const dirs: string[] = [];

afterEach(async () => {
  reporter?.stop();
  errands?.dispose();
  await r?.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  r = reporter = null;
  now = NOW;
});

async function start(duck: Partial<MockDuckOptions> = {}, before?: () => void) {
  r = await rig({ duck: { errands: {}, ...duck }, connect: false });
  errands = new DuckErrands({ link: r.hub, ackTimeoutMs: 200, retryMs: [30] });
  tools = new ErrandTools({ errands, places, now: () => now, timeZone: () => TZ });
  adapter = new DuckAdapter(r.hub, { timing: FAST, errands: tools });
  before?.();
  await r.duck.connect();
  await until(() => r!.hub.snapshot().connected && r!.hub.snapshot().state !== null);
  if (duck.errands !== undefined || !("errands" in duck)) await until(() => errands.unattended() !== null || !!duck.ackMode || !!duck.rejectWith);
}
const call = (id: IntegrationToolId, args: Data = {}) => adapter.execute(id, args, ctx());
const sent = (action: string) => r!.duck.received.filter((c) => c.action === action);
const readAloud = () => ["speaking", "listening"].forEach((p) => tools.onPhase(p));
async function book(args: Data = { place: "brother_room", time: "07:00" }) {
  const draft = await call(ERRAND_TOOL.prepare, args);
  readAloud();
  return call(ERRAND_TOOL.create, { draft_id: data(draft).draft_id });
}
const registryFor = (a: DuckAdapter) => {
  const registry = new IntegrationRegistry({ enabled: { has: (id) => id === "duck" } });
  registry.register(a);
  return registry;
};
const refuse = (action: string, reason: string, cause: string) => ({ rejectWith: (c: CommandMessage) => (c.action === action ? { reason: reason as "internal", cause } : null) });

describe("旗標與工具表", () => {
  it("NOUS_DUCK_ERRANDS 預設關，只有 on 才開", () => {
    const at = (v?: string) => loadConfig({ ...(v === undefined ? {} : { NOUS_DUCK_ERRANDS: v }) } as NodeJS.ProcessEnv).duck.errands;
    expect([at(), at("off"), at("1"), at("on")]).toEqual([false, false, false, true]);
  });

  it("沒有給 errands 時沒有這五個工具；有給時，設預約的兩個只在鴨子終端", async () => {
    await start();
    const names = (a: DuckAdapter, page: string) => registryFor(a).functionSpecs("live", "zh-TW", page).map((s) => s.name).filter((n) => n.includes("errand"));
    const wire = (ids: string[]) => ids.map((id) => toWireName(id as IntegrationToolId)).sort();
    expect(names(new DuckAdapter(r!.hub), "duck")).toEqual([]);
    expect(names(adapter, "duck").sort()).toEqual(wire(Object.values(ERRAND_TOOL)));
    expect(names(adapter, "main").sort()).toEqual(wire([ERRAND_TOOL.list, ERRAND_TOOL.cancel, ERRAND_TOOL.off]));
  });

  it("沒有「執行」或「打開總開關」的工具", () => {
    expect(Object.values(ERRAND_TOOL).filter((id) => /_on$|run|start|go/.test(id.split(".")[2]!))).toEqual([]);
  });

  it("固定句在 server/messages.en.json、通知在 desktop/messages.en.json 都有英文", () => {
    const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8")) as Record<string, string>;
    const server = read("../server/messages.en.json");
    const desktop = { ...server, ...read("../desktop/messages.en.json") };
    for (const k of Object.keys(TEXT) as (keyof typeof TEXT)[]) expect(server[TEXT[k]], k).toBe(DUCK_ERRAND_TEXT_EN[k]);
    for (const s of [...Object.values(DUCK_ERRAND_NOTES), ...Object.values(DUCK_ERRAND_REASONS), "不明"]) expect(desktop[s], s).toBeTruthy();
  });
});

describe("設預約：先念，使用者說對，才送", () => {
  it("prepare 只算時間、不送指令；念完之後 create 才存，而且用清單讀回", async () => {
    await start({ errands: { unattended: { enabled: true, changed_at_ms: 5 } } });
    const draft = await call(ERRAND_TOOL.prepare, { place: "brother_room", time: "07:00" });
    expect(draft.message).toContain("還沒有設定");
    expect(data(draft)).toMatchObject({ stored: false, place_name: "測試房間", date: "2027-01-05", weekday: "二", time: "07:00", day: "tomorrow", mock: true });
    expect(sent("errand_create")).toHaveLength(0);

    const early = await call(ERRAND_TOOL.create, { draft_id: data(draft).draft_id });
    expect(early).toMatchObject({ status: "refused", data: { sent: false } });
    tools.onPhase("listening"); // 沒有念過，只是在聽
    expect((await call(ERRAND_TOOL.create, { draft_id: data(draft).draft_id })).status).toBe("refused");
    tools.onPhase("speaking"); // 還在念
    expect((await call(ERRAND_TOOL.create, { draft_id: data(draft).draft_id })).status).toBe("refused");
    expect(sent("errand_create")).toHaveLength(0);

    tools.onPhase("listening");
    const done = await call(ERRAND_TOOL.create, { draft_id: data(draft).draft_id });
    expect(done.status).toBe("confirmed");
    expect(done.message).toContain(TEXT.created);
    expect(sent("errand_create").map((c) => c.params)).toEqual([{ kind: "wake", place: "brother_room", due_at_ms: DUE }]);
    // 同一份草稿不能再用。
    expect((await call(ERRAND_TOOL.create, { draft_id: data(draft).draft_id })).status).toBe("refused");
  });

  it("總開關關著：設成了，但要說時間到了只會提醒", async () => {
    await start();
    const done = await book();
    expect(done.status).toBe("confirmed");
    expect(done.message).toContain("只會提醒，不會出發");
  });

  it("時間：今天還沒過就是今天；指定日期；過去、看不懂、不存在的日期都不收", async () => {
    await start();
    const at = async (args: Data) => call(ERRAND_TOOL.prepare, { place: "brother_room", ...args });
    expect(data(await at({ time: "23:30" }))).toMatchObject({ date: "2027-01-04", day: "today" });
    expect(data(await at({ time: "07:00", date: "2027-01-08" }))).toMatchObject({ weekday: "五", day: "later" });
    expect((await at({ time: "07:00", date: "2027-01-04" })).message).toContain(TEXT.past);
    for (const bad of [{ time: "25:00" }, { time: "七點" }, { time: "07:00", date: "2027-02-30" }, { time: "07:00", date: "2027/01/08" }]) expect((await at(bad)).message).toContain(TEXT.badTime);
    expect((await at({ place: "kitchen", time: "07:00" })).message).toContain(TEXT.badPlace);
  });

  it("草稿過期、新的一通、重新 prepare 之後，舊的都不能用", async () => {
    await start();
    const make = async () => data(await call(ERRAND_TOOL.prepare, { place: "brother_room", time: "07:00" })).draft_id as string;
    const old = await make();
    await make();
    readAloud();
    expect((await call(ERRAND_TOOL.create, { draft_id: old })).status).toBe("refused");
    const late = await make();
    readAloud();
    now += DRAFT_TTL_MS + 1;
    expect((await call(ERRAND_TOOL.create, { draft_id: late })).status).toBe("refused");
    const other = await make();
    readAloud();
    tools.dropDraft();
    expect((await call(ERRAND_TOOL.create, { draft_id: other })).status).toBe("refused");
    expect(sent("errand_create")).toHaveLength(0);
  });

  it("已經有同一張：說本來就設好了，不說成失敗", async () => {
    await start({ errands: { list: [errand("a")] } });
    const done = await book();
    expect(done.status).toBe("confirmed");
    expect(done.message).toContain(TEXT.duplicate);
    expect(data(done).errand.errand_id).toBe("a");
  });

  it("鴨子存了但回覆不見了：清單讀得到就算設好；重送同一份草稿不會變兩張", async () => {
    let drop = true;
    await start({ ackMode: (c) => (drop && c.action === "errand_list" ? "silent" : "normal"), ackDelayMs: (c) => (c.action === "errand_create" ? 260 : 0) });
    const draft = data(await call(ERRAND_TOOL.prepare, { place: "brother_room", time: "07:00" })).draft_id;
    readAloud();
    expect((await call(ERRAND_TOOL.create, { draft_id: draft })).status).toBe("unknown");
    drop = false;
    await sleep(150);
    expect((await call(ERRAND_TOOL.create, { draft_id: draft })).status).toBe("confirmed");
    expect(r!.duck.errands.size).toBe(1);
  });

  it.each([
    ["internal", "store_write_failed", "failed", TEXT.notCreated],
    ["internal", "store_unreadable", "refused", TEXT.storeUnreadable],
    ["internal", "places_loading", "refused", TEXT.placesLoading],
    ["internal", "map_unreadable", "refused", TEXT.mapUnreadable],
    ["not_allowed", "errand_full", "refused", TEXT.errandFull],
    ["not_allowed", "errand_clock_unsynced", "refused", TEXT.clockUnsynced],
    ["out_of_range", "errand_too_far", "refused", TEXT.tooFar],
    ["forbidden", "room_not_allowed", "refused", TEXT.roomNotAllowed],
    ["unsupported", "places_off", "refused", TEXT.placesOff],
    ["internal", "something_new", "refused", TEXT.rejected],
  ])("拒絕 %s＋%s", async (reason, cause, status, text) => {
    await start(refuse("errand_create", reason, cause));
    const done = await book();
    expect(done.status).toBe(status);
    expect(done.message).toContain(text);
  });

  it("不在場、地點不認得（沒有 cause）", async () => {
    let reason: "not_present" | "unknown_name" = "not_present";
    await start({ reject: (c) => (c.action === "errand_create" ? reason : null) });
    expect((await book()).message).toContain(TEXT.notPresent);
    reason = "unknown_name";
    expect((await book()).message).toContain(TEXT.placeUnknown);
  });
});

describe("查清單", () => {
  it("還沒結束的照時間排；不認得的狀態說 unknown；沒有地點以外的欄位；結果放得進 4 KB", async () => {
    const many = Array.from({ length: 30 }, (_, i) => errand(`e${i}`, { due_at_ms: DUE + (30 - i) * 60_000 }));
    await start({ errands: { list: [...many, errand("odd", { state: "teleporting", due_at_ms: DUE - 1000 }), errand("old", { state: "missed", reason: "window_passed", due_at_ms: NOW - 1000 })] } });
    const out = data(await call(ERRAND_TOOL.list));
    expect(out.pending[0]).toMatchObject({ errand_id: "odd", state: "unknown" });
    expect(out.pending[1]!.errand_id).toBe("e29");
    expect(out.pending.length + out.more_pending).toBe(31);
    expect(out.recent_ended).toMatchObject([{ errand_id: "old", state: "missed", reason: "window_passed" }]);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(4_096);
  });

  it("讀不到檔案、沒有回覆、回覆不合協定、斷線、鴨子沒這個功能：都不說成沒有預約", async () => {
    await start(refuse("errand_list", "internal", "store_unreadable"));
    expect((await call(ERRAND_TOOL.list)).message).toContain("不要說沒有預約");
    r!.duck.disconnect();
    await until(() => !errands.connected());
    expect(await call(ERRAND_TOOL.list)).toMatchObject({ status: "failed", reason: "unavailable" });
    await r!.close();
    await start({ ackMode: (c) => (c.action === "errand_list" ? "silent" : "normal") });
    expect(await call(ERRAND_TOOL.list)).toMatchObject({ status: "unknown", reason: "timeout" });
    await r!.close();
    await start();
    (r!.duck as unknown as { unattended: unknown }).unattended = { enabled: "yes" };
    expect((await call(ERRAND_TOOL.list)).status).toBe("unknown");
    await r!.close();
    await start({ errands: undefined });
    expect((await call(ERRAND_TOOL.list)).message).toContain(TEXT.unsupported);
    expect(sent("errand_list")).toHaveLength(0);
  });
});

describe("取消與關總開關", () => {
  it("還沒出發：cancelled 才說取消了；沒查過的單號不送", async () => {
    await start({ errands: { list: [errand("a")] } });
    expect((await call(ERRAND_TOOL.cancel, { errand_id: "guess" })).message).toContain(TEXT.unknownId);
    expect(sent("errand_cancel")).toHaveLength(0);
    expect(await call(ERRAND_TOOL.cancel, { errand_id: "a" })).toMatchObject({ status: "confirmed", data: { errand: { state: "cancelled" } } });
  });

  it("已經在路上：accepted 不等於取消，只說叫它停了", async () => {
    await start({ errands: { list: [errand("a", { state: "running" })] } });
    const out = await call(ERRAND_TOOL.cancel, { errand_id: "a" });
    expect(out).toMatchObject({ status: "unconfirmed", data: { errand: { state: "running" } } });
    expect(out.message).toContain(TEXT.stopping);
  });

  it("寫不進檔案：取消說還沒取消好；關總開關說已經關了但沒存好", async () => {
    await start({ errands: { list: [errand("a")] }, rejectWith: (c) => (c.action === "errand_cancel" || c.action === "errand_unattended_off" ? { reason: "internal", cause: "store_write_failed" } : null) });
    await until(() => errands.get("a") !== null);
    expect(await call(ERRAND_TOOL.cancel, { errand_id: "a" })).toMatchObject({ status: "unconfirmed", message: expect.stringContaining(TEXT.cancelNotSaved) });
    expect(await call(ERRAND_TOOL.off)).toMatchObject({ status: "unconfirmed", message: expect.stringContaining(TEXT.offNotSaved) });
  });

  it("讀不到檔案時不能說叫它停了", async () => {
    await start({ errands: { list: [errand("a", { state: "running" })] }, ...refuse("errand_cancel", "internal", "store_unreadable") });
    await until(() => errands.get("a") !== null);
    const out = await call(ERRAND_TOOL.cancel, { errand_id: "a" });
    expect(out.status).toBe("refused");
    expect(out.message).toContain(TEXT.storeUnreadable);
  });

  it("關總開關：沒有在走、正在走，說法不同", async () => {
    await start({ errands: { unattended: { enabled: true, changed_at_ms: 5 } } });
    expect(await call(ERRAND_TOOL.off)).toMatchObject({ status: "confirmed", message: expect.stringContaining(TEXT.off) });
    r!.duck.setUnattended({ enabled: true, changed_at_ms: 6 });
    r!.duck.setErrand(errand("a", { state: "running" }));
    await until(() => errands.running().length === 1);
    expect(await call(ERRAND_TOOL.off)).toMatchObject({ status: "confirmed", message: expect.stringContaining(TEXT.offRunning) });
  });

  it("經過 Dispatcher 也一樣（逾時、資料大小、頁面限制都照整合層）", async () => {
    await start({ errands: { list: [errand("a")] } });
    const dispatcher = new IntegrationDispatcher(registryFor(adapter));
    const run = (id: IntegrationToolId, args: Data, page: string) => dispatcher.execute({ tool: toWireName(id), args, route: "live", actor: "agent", sessionId: "s", page });
    expect((await run(ERRAND_TOOL.list, {}, "main")).status).toBe("confirmed");
    expect(await run(ERRAND_TOOL.prepare, { place: "brother_room", time: "07:00" }, "main")).toMatchObject({ status: "refused", reason: "page_not_supported" });
  });
});

describe("Mac 通知與鴨子的紀錄", () => {
  let shown: DuckNotification[] = [];
  let accept = true;
  const configDir = () => {
    const d = mkdtempSync(join(tmpdir(), "nous-errands-"));
    dirs.push(d);
    return d;
  };
  const report = (dir: string, extra: Partial<ConstructorParameters<typeof ErrandReporter>[0]> = {}) => {
    reporter = new ErrandReporter({ errands, configDir: dir, placeName: places.spokenName, now: () => now, timeZone: () => TZ, tickMs: 1e9, show: async (n) => (accept ? (shown.push(n), true) : false), ...extra });
  };
  const bodies = () => shown.map((n) => n.body);
  const reset = () => {
    shown = [];
    accept = true;
  };

  it("設定頁的新預約：macOS 收下了才對鴨子回報；沒收下就再試，同一張只跳一次", async () => {
    reset();
    accept = false;
    const dir = configDir();
    await start({ errands: { list: [errand("a")], unattended: { enabled: true, changed_at_ms: 5 } } }, () => report(dir));
    await sleep(60);
    expect(sent("errand_notice")).toHaveLength(0);
    accept = true;
    await reporter!.tick();
    await until(() => r!.duck.errands.get("a")!.notice_accepted === true);
    expect(shown.find((n) => n.body === DUCK_ERRAND_NOTES.created)!.args).toEqual(["01/05 07:00", "測試房間"]);
    await reporter!.tick();
    expect(bodies().filter((b) => b === DUCK_ERRAND_NOTES.created)).toHaveLength(1);
    expect(sent("errand_notice")).toHaveLength(1);
    // 本機紀錄：0600、沒有叫法。
    const file = join(dir, ERRAND_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("測試房間");
  });

  it("鴨子沒回覆 errand_notice：再送，但不再跳一次通知", async () => {
    reset();
    let silent = true;
    await start({ errands: { list: [errand("a")] }, ackMode: (c) => (silent && c.action === "errand_notice" ? "silent" : "normal") }, () => report(configDir()));
    await until(() => sent("errand_notice").length === 1);
    await sleep(250);
    silent = false;
    await reporter!.tick();
    expect(sent("errand_notice")).toHaveLength(2);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.body).toBe(DUCK_ERRAND_NOTES.createdOff);
  });

  it("沒有通知能力（瀏覽器版）：不寫檔、不對鴨子說 Mac 收下了", async () => {
    reset();
    const dir = configDir();
    const logs: string[] = [];
    await start({ errands: { list: [errand("a")] } }, () => report(dir, { show: undefined, log: (l) => logs.push(l) }));
    await sleep(60);
    expect(sent("errand_notice")).toHaveLength(0);
    expect(() => statSync(join(dir, ERRAND_FILE))).toThrow();
    expect(logs.join()).toContain("不能跳 Mac 通知");
  });

  it("用說的設的不跳「設好了」；結束時跳一次，帶原因；不認得的原因不猜", async () => {
    reset();
    await start({ errands: { list: [errand("v", { source: "voice" }), errand("w", { source: "voice" })] } }, () => report(configDir()));
    r!.duck.setErrand(errand("v", { source: "voice", state: "missed", reason: "nous_disconnected" }));
    r!.duck.setErrand(errand("w", { source: "voice", state: "failed", reason: "brand_new_reason" }));
    await until(() => shown.length === 2);
    r!.duck.setErrand(errand("v", { source: "voice", state: "missed", reason: "nous_disconnected" }));
    await sleep(40);
    expect(shown.map((n) => [n.body, n.args[2]])).toEqual([[DUCK_ERRAND_NOTES.missed, DUCK_ERRAND_REASONS.nous_disconnected], [DUCK_ERRAND_NOTES.failed, "不明"]]);
  });

  it("不認得的狀態不通知，也不當成完成；修改時舊的作廢不另外通知", async () => {
    reset();
    await start({ errands: { list: [errand("a", { source: "voice" })] } }, () => report(configDir()));
    r!.duck.setErrand(errand("a", { source: "voice", state: "teleporting" }));
    r!.duck.setErrand(errand("b", { source: "voice", state: "voided", reason: "replaced" }));
    await sleep(60);
    expect(shown).toEqual([]);
  });

  it("斷線期間結束的，連回來補跳；第一次啟動看到的舊單子不補", async () => {
    reset();
    const dir = configDir();
    await start({ errands: { list: [errand("a", { source: "voice" }), errand("ancient", { state: "missed", due_at_ms: NOW - 1000 })] } }, () => report(dir));
    await sleep(40);
    expect(shown).toEqual([]);
    r!.duck.disconnect();
    await until(() => !errands.connected());
    r!.duck.setErrand(errand("a", { source: "voice", state: "completed" }), true);
    r!.duck.setErrand(errand("c", { source: "voice", state: "reminded", reason: "unattended_off" }), true);
    await r!.duck.connect();
    await until(() => shown.length === 2);
    expect(bodies().sort()).toEqual([DUCK_ERRAND_NOTES.completed, DUCK_ERRAND_NOTES.reminded].sort());
  });

  it("過了時間還沒連上、在路上斷線：說不知道，各一次；Nous 重開也記得", async () => {
    reset();
    const dir = configDir();
    await start({ errands: { list: [errand("a", { source: "voice" }), errand("b", { source: "voice", state: "running" })] } }, () => report(dir));
    await until(() => errands.get("b") !== null);
    r!.duck.disconnect();
    await until(() => !errands.connected());
    reporter!.stop();
    report(dir);
    await reporter!.tick();
    expect(shown).toEqual([]);
    now += LOST_MS;
    await reporter!.tick();
    expect(bodies()).toEqual([DUCK_ERRAND_NOTES.lost]);
    now = DUE + OVERDUE_MS;
    await reporter!.tick();
    await reporter!.tick();
    expect(bodies()).toEqual([DUCK_ERRAND_NOTES.lost, DUCK_ERRAND_NOTES.overdue]);
  });

  it("總開關：打開跳一次（changed_at_ms 不同才再跳，變小也算）；鴨子自己關掉才通知", async () => {
    reset();
    const dir = configDir();
    await start({ errands: { unattended: { enabled: true, changed_at_ms: 100 } } }, () => report(dir));
    const set = async (enabled: boolean, changed_at_ms: number, reason?: string) => {
      r!.duck.setUnattended({ enabled, changed_at_ms, ...(reason ? { reason } : {}) });
      await sleep(40);
    };
    await until(() => shown.length === 1);
    await set(false, 100); // 重開後先送 false 再送 true，changed_at_ms 相同
    await set(true, 100);
    expect(bodies()).toEqual([DUCK_ERRAND_NOTES.switchOn]);
    await set(false, 200, "settings_page");
    await set(true, 50);
    await set(false, 300, "nous");
    expect(bodies()).toEqual([DUCK_ERRAND_NOTES.switchOn, DUCK_ERRAND_NOTES.switchOn]);
    await set(false, 400, "stopped_tilt");
    expect(bodies().at(-1)).toBe(DUCK_ERRAND_NOTES.switchOff);
  });

  it("叫停之後的結果：鴨子終端的通話還開著才說，照真正的狀態說", async () => {
    reset();
    const said: string[] = [];
    const calls = new CallDirectory();
    let end!: () => void;
    const fake: DirectoryCall = { active: true, closed: new Promise<void>((res) => (end = res)), inject: (_c, t) => void said.push(t) };
    calls.add({ sessionId: "s", page: "duck", locale: "zh-TW", call: fake });
    await start({ errands: { list: ["a", "b", "c"].map((id) => errand(id, { state: "running", source: "voice" })) } }, () => report(configDir(), { calls, terminal: "duck" }));
    await until(() => errands.running().length === 3);
    await call(ERRAND_TOOL.cancel, { errand_id: "a" });
    r!.duck.setErrand(errand("a", { state: "voided", reason: "tilt" }));
    r!.duck.setErrand(errand("b", { state: "failed" })); // 沒有人叫停：不插話
    await until(() => said.length === 1);
    expect(said[0]).toContain("作廢");
    await call(ERRAND_TOOL.cancel, { errand_id: "c" });
    end();
    await sleep(10);
    r!.duck.setErrand(errand("c", { state: "cancelled" }));
    await sleep(40);
    expect(said).toHaveLength(1);
  });
});

// duckd（Open_Duck_Mini #399）的三個行為：事件比 ack 早到；排隊過期回 expired，但取消與關總開關晚了也照做；排隊太多回 internal、沒有 cause。
describe("duckd 排隊處理指令", () => {
  it.each([
    [{ reason: "internal" as const, cause: "places_loading" }, TEXT.placesLoading],
    [{ reason: "expired" as const }, TEXT.expired],
    [{ reason: "internal" as const }, TEXT.rejected],
  ])("建立被拒 %o：同一份草稿可以再試，不會一直拿到上次的拒絕", async (refusal, text) => {
    let refuseNow = true;
    await start({ rejectWith: (c) => (refuseNow && c.action === "errand_create" ? refusal : null) });
    const draft = data(await call(ERRAND_TOOL.prepare, { place: "brother_room", time: "07:00" })).draft_id;
    readAloud();
    const first = await call(ERRAND_TOOL.create, { draft_id: draft });
    expect(first).toMatchObject({ status: "refused", message: expect.stringContaining(text) });
    refuseNow = false;
    expect((await call(ERRAND_TOOL.create, { draft_id: draft })).status).toBe("confirmed");
    expect(r!.duck.errands.size).toBe(1);
  });

  it("沒有回覆時重送用同一個 request_id", async () => {
    await start({ ackMode: (c) => (c.action === "errand_create" ? "silent" : "normal") });
    const draft = data(await call(ERRAND_TOOL.prepare, { place: "brother_room", time: "07:00" })).draft_id;
    readAloud();
    await call(ERRAND_TOOL.create, { draft_id: draft });
    await call(ERRAND_TOOL.create, { draft_id: draft });
    const ids = sent("errand_create").map((c) => c.request_id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it("取消與關總開關超過等待時間才做：先說不確定，之後的事件會更新狀態", async () => {
    await start({ errands: { list: [errand("a")], unattended: { enabled: true, changed_at_ms: 5 } }, ackDelayMs: (c) => (c.action === "errand_cancel" || c.action === "errand_unattended_off" ? 260 : 0) });
    await until(() => errands.get("a") !== null);
    expect(await call(ERRAND_TOOL.cancel, { errand_id: "a" })).toMatchObject({ status: "unknown", message: expect.stringContaining(TEXT.unknown) });
    await until(() => errands.get("a")!.state === "cancelled");
    expect(errands.takeStopping("a")).toBe(true);
    expect((await call(ERRAND_TOOL.off)).status).toBe("unknown");
    await until(() => errands.unattended()!.enabled === false);
  });
});

describe("連線", () => {
  it("連上時清單讀不到會再試；重連再讀一次", async () => {
    let fails = 2;
    await start({ errands: { list: [errand("a")] }, rejectWith: (c) => (c.action === "errand_list" && fails-- > 0 ? { reason: "internal", cause: "store_unreadable" } : null) });
    await until(() => errands.get("a") !== null);
    expect(sent("errand_list")).toHaveLength(3);
    r!.duck.disconnect();
    await until(() => !errands.connected());
    r!.duck.setErrand(errand("b"), true);
    await r!.duck.connect();
    await until(() => errands.get("b") !== null);
  });
});
