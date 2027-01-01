import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../server/config.ts";
import { DUCK_TOOL } from "../server/integrations/adapters/duck.ts";
import { claimsMemory, DUCK_SENTENCES, inspectBatch, inspectText, isMemoryWrite } from "../server/memory/duck-voice.ts";
import { DuckNoMemoryPort } from "../server/memory/duck-no-memory.ts";
import { buildLiveInstructions, buildRealtimeInstructions } from "../server/realtime.ts";
import { chunkForAppend } from "../shared/frameless.ts";
import schema from "../shared/duck-link.v0.schema.json" with { type: "json" };
import { advance, DUCK, FakeCall, facts, hear, line, readLast, refused, rememberOnDuck, say, startCall, typedContext } from "./fixtures/duck-memory.ts";
import { ctx as duckCtx, rig } from "./fixtures/duck-rig.ts";
import { realLockAvailable } from "./fixtures/memory-lock.ts";
import { CLAUDE, CODEX, OPENAI_RT, enable, harness, type Harness } from "./fixtures/memory-service.ts";

// DUCK-MEM-1（NOUS_MEMORY_ROUTES 列出 duck）：沒有畫面的鴨子終端上，記憶的結果一律照實念出；沒有記憶時模型不能說記住了。
// 驗證層級：fixture。真 AES-GCM 快照與 Mac／flock 檔案鎖、假時鐘、假通話（FakeCall 只記下送給模型的句子與送給頁面的事件）。
// 「模型照念核心的句子」是假設：這裡驗的是核心送出什麼、什麼時候送，不是真的語音模型會怎麼說。人物與內容全部虛構。

const CANARY = "鴨記憶canary7Q3Z";
let dir: string, key: Buffer;
const open: Harness[] = [];
function make(extra: Partial<Parameters<typeof harness>[0]> = {}): Harness {
  const h = harness({ dir, key, live: CODEX, duckTerminal: DUCK, ...extra });
  open.push(h);
  return h;
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "nous-duck-memory-")); key = randomBytes(32); });
afterEach(async () => { await Promise.all(open.splice(0).map(h => h.close())); rmSync(dir, { recursive: true, force: true }); });

describe("DUCK-MEM-1 flag", () => {
  it("on by default when the duck is on; NOUS_DUCK_MEMORY=off wins; nothing changes without the duck", () => {
    const duck = (env: Record<string, string>) => loadConfig(env).memoryRoutes.duck;
    expect(duck({ NOUS_DUCK: "on" })).toBe(true);
    expect(duck({ NOUS_DUCK: "on", NOUS_MEMORY_ROUTES: "task" })).toBe(true);
    expect(duck({ NOUS_DUCK: "on", NOUS_DUCK_MEMORY: "off" })).toBe(false);
    expect(duck({ NOUS_DUCK: "on", NOUS_MEMORY_ROUTES: "duck", NOUS_DUCK_MEMORY: "off" })).toBe(false);
    expect(() => duck({ NOUS_DUCK: "on", NOUS_DUCK_MEMORY: "maybe" })).toThrow("NOUS_DUCK_MEMORY");
    // 其他路徑的預設不變：打開鴨子不會順便放行背景任務、API key 等。
    expect(loadConfig({ NOUS_DUCK: "on" }).memoryRoutes).toEqual({ api_key: false, task: false, suggest: false, work_summary: false, duck: true });
    expect(duck({})).toBe(false);
    expect(duck({ NOUS_DUCK: "off" })).toBe(false);
    expect(loadConfig({ NOUS_MEMORY_ROUTES: "duck" }).memoryRoutes).toEqual({ api_key: false, task: false, suggest: false, work_summary: false, duck: true });
  });

  it("isMemoryWrite only uses the parser (remember / correct / forget), ordinary talk is not a write", () => {
    expect(isMemoryWrite("記住，我週末不用叫我起床")).toBe(true);
    expect(isMemoryWrite("忘記我喜歡藍色")).toBe(true);
    expect(isMemoryWrite("今天天氣怎樣")).toBe(false);
    expect(isMemoryWrite("沒有記住：現在沒辦法保存，等一下再說一次。")).toBe(false);
  });
});

describe("the model claiming it remembered", () => {
  it("colloquial claims count", () => {
    for (const text of ["好的，我記住了。", "好，記起來了！", "沒問題，我會記住。", "我幫你記下來。", "我記住囉", "好喔，我會幫你記著", "這件事我記下來了。", "不客氣。我會好好記住的。", "你不吃花生，我會記住。", "別擔心我會記住", "Sure, I'll keep that in mind."]) expect(claimsMemory(text), text).toBe(true);
  });
  it("negations, conditions, questions and other uses do not", () => {
    for (const text of ["我沒辦法幫你記住。", "我現在不能幫你記下來。", "要我幫你記下來嗎？", "如果記憶打開，我會記住。", "打開之後我才會記住。", "設定存好了。", "你記得帶傘。", "今天天氣很好。", "I can't keep that in mind."]) expect(claimsMemory(text), text).toBe(false);
  });
});

describe.skipIf(!realLockAvailable)("DUCK-MEM-1 remember on the duck: only a saved receipt says 「已記住」", () => {
  it("remember → question → 確認記住 → saved as household (DUCK-MEM-2: the person picked on the Mac does not apply) → 「已記住。」; a claim before that is corrected without the screen", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, `記住，我週末不用叫我起床${CANARY}`, h);
    expect(live.call.spoken().at(-1)).toBe(line(`要記住：週末不用叫我起床${CANARY}，記在全家共用。請說『確認記住』。`));
    // 模型搶先說記住了：核心念更正（不提畫面）。
    advance(h, 1000);
    hear(live.binding, "好的，我記住了。", h);
    expect(live.call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.claim));
    expect((await facts(h, null)).length).toBe(0);
    advance(h, 1000);
    hear(live.binding, `要記住：週末不用叫我起床${CANARY}，記在全家共用。請說『確認記住』。`, h);
    advance(h, 2000);
    await say(live.binding, "確認記住", h);
    expect((await facts(h, null)).map(f => f.text)).toEqual([`週末不用叫我起床${CANARY}`]);
    expect(live.call.spoken().at(-1)).toBe(line("已記住。"));
    // 頁面（鴨子的瀏覽器）收到的事件只有卡片 ID、筆數與固定句，沒有內容。
    expect(JSON.stringify(live.call.events)).not.toContain(CANARY);
    expect(JSON.stringify(live.call.events)).not.toContain("週末");
  });

  it("the saved memory is used by a new duck call (recall) and by the Mac main window; after forgetting, neither gets it", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const first = await rememberOnDuck(h, "記住，我週末不用叫我起床");
    expect(first.call.spoken().at(-1)).toBe(line("已記住。"));
    first.call.end();
    advance(h, 60_000);
    // 鴨子終端的新通話：沒有釘選，連線時不帶；模型呼叫 recall_memory 取得到。
    const second = await startCall(h);
    expect(second.active).toBe(true);
    expect(second.block ?? "").not.toContain("週末");
    const recall = await second.binding.callerPort()!.recall("週末要不要叫我起床", new AbortController().signal) as { facts: { text: string }[] };
    expect(recall.facts.map(f => f.text)).toEqual(["週末不用叫我起床"]);
    second.call.end();
    // Mac 主視窗打字的新對話。
    expect(await typedContext(h, "週末要不要叫我起床？")).toEqual(["週末不用叫我起床"]);
    // Mac 主視窗的新通話（不是鴨子：沒有 screenless）。
    const mac = await startCall(h, { page: "main" });
    const macRecall = await mac.binding.callerPort()!.recall("週末要不要叫我起床", new AbortController().signal) as { facts: { text: string }[] };
    expect(macRecall.facts.map(f => f.text)).toEqual(["週末不用叫我起床"]);
    mac.call.end();
    // 忘記之後。
    const forget = await h.turn("忘記我週末不用叫我起床");
    expect((forget.receipts as { status: string }[]).map(r => r.status)).toEqual(["forgotten"]);
    expect(await typedContext(h, "週末要不要叫我起床？")).toEqual([]);
    const third = await startCall(h);
    const after = await third.binding.callerPort()!.recall("週末要不要叫我起床", new AbortController().signal) as { facts: unknown[] };
    expect(after.facts).toEqual([]);
  });
});

describe.skipIf(!realLockAvailable)("DUCK-MEM-1 honest failures on the duck (spoken, never 「請看畫面」)", () => {
  it("write failure after the confirmation is spoken (and nothing is saved)", async () => {
    let fail = false;
    const h = make({ wrap: (store) => new Proxy(store, { get(t, p, r) { const v = Reflect.get(t, p, r); if (p === "commit" && typeof v === "function") return async (...a: unknown[]) => (fail ? { status: "unavailable" } : (v as (...x: unknown[]) => unknown).apply(t, a)); return typeof v === "function" ? v.bind(t) : v; } }) });
    await enable(h, "Amy", [CLAUDE, CODEX]);
    fail = true;
    const live = await rememberOnDuck(h, "記住，我週末不用叫我起床");
    expect(live.call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.saveFailed));
    expect(live.call.spoken().some(s => s.includes("已記住") || s.includes("畫面"))).toBe(false);
  });

  it("memory never set up: 「記住…」 → 「沒有記住：Nous 的記憶還沒打開…」; the model's own claim is corrected", async () => {
    const h = make();
    const live = await startCall(h);
    expect(live.active).toBe(false);
    await say(live.binding, "記住，我週末不用叫我起床", h);
    expect(live.call.spoken()).toEqual([refused("Nous 的記憶還沒打開，要在 Mac 的 Nous「記憶…」打開。")]);
    advance(h, 2000);
    hear(live.binding, "沒有記住：Nous 的記憶還沒打開，要在 Mac 的 Nous「記憶…」打開。", h);
    expect(live.call.spoken()).toHaveLength(1);
    advance(h, 20_000);
    hear(live.binding, "好的，我會記得。", h);
    expect(live.call.spoken().at(-1)).toBe(line("更正：剛剛沒有記住。Nous 的記憶還沒打開，要在 Mac 的 Nous「記憶…」打開。"));
    // 一般的話不插任何句子；沒有開過記憶檔。
    await say(live.binding, "今天天氣怎樣", h);
    expect(live.call.spoken()).toHaveLength(2);
    expect(h.opens.count).toBe(0);
  });

  it("memory on but no consent for this voice route: the invisible card is dropped and the reason is spoken; nothing saved", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE]);
    const live = await startCall(h);
    expect(live.active).toBe(false);
    await say(live.binding, "記住，我週末不用叫我起床", h);
    expect(live.call.spoken()).toEqual([refused("這種通話現在不能用記憶。")]);
    expect(live.call.openCards()).toEqual([]);
    await say(live.binding, "確認記住", h);
    expect((await facts(h, null)).length).toBe(0);
  });

  it("another call already carries memory (busy): spoken", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const mac = await startCall(h, { page: "main" });
    expect(mac.active).toBe(true);
    const duck = await startCall(h);
    expect(duck.active).toBe(false);
    await say(duck.binding, "記住，我週末不用叫我起床", h);
    expect(duck.call.spoken()).toEqual([refused("另一通通話正在用記憶，等一下再說一次。")]);
  });

  it("API key route not released (route_off): spoken", async () => {
    const h = make({ apiKey: OPENAI_RT });
    await enable(h, "Amy", [CLAUDE, CODEX, OPENAI_RT]);
    const live = await startCall(h, { route: "api_key" });
    await say(live.binding, "記住，我週末不用叫我起床", h);
    expect(live.call.spoken()).toEqual([refused("這種通話現在不能用記憶。")]);
  });

  it("a confirmation that is too early, a timeout and refusals are spoken; nothing is saved", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, "記住，我週末不用叫我起床", h);
    // 問句還沒念完就說確認詞。
    await say(live.binding, "確認記住", h);
    expect(live.call.spoken().at(-1)).toBe(line("這次沒有改動記憶：要等我問完，再說『確認記住』。"));
    // 念完之後超過 15 秒才說。
    advance(h, 1000);
    hear(live.binding, "要記住：週末不用叫我起床，記在全家共用。請說『確認記住』。", h);
    advance(h, 16_000);
    await say(live.binding, "確認記住", h);
    expect(live.call.spoken().at(-1)).toBe(line(DUCK_SENTENCES.timeout));
    expect(live.call.openCards()).toEqual([]);
    expect((await facts(h, null)).length).toBe(0);
    // 轉述別人的事、敏感資料：念出拒絕的原因。
    advance(h, 10_000);
    await say(live.binding, "記住，媽媽不喝咖啡", h);
    expect(live.call.spoken().at(-1)).toBe(line("沒有記住：這像是轉述別人的事，要請本人自己說。"));
    await say(live.binding, "記住，我的密碼是 hunter2", h);
    expect(live.call.spoken().at(-1)).toBe(line("沒有記住：密碼、卡號、病歷、證件號碼這類資料不能記。"));
    expect(live.call.spoken().some(s => s.includes("畫面"))).toBe(false);
  });

  it("after re-saying a sentence that contains 「確認記住」, a confirmation only counts once that sentence was read and played (no self-echo save)", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, "記住，我週末不用叫我起床", h);
    advance(h, 1000);
    await say(live.binding, "確認記住", h);
    const again = live.call.spoken().at(-1)!;
    expect(again).toBe(line("這次沒有改動記憶：要等我問完，再說『確認記住』。"));
    // 鴨子自己的喇叭剛念完這句，馬上被聽成「確認記住」（句子還沒念完、也還沒播完）：不採用。
    advance(h, 300);
    await say(live.binding, "確認記住", h);
    expect((await facts(h, null)).length).toBe(0);
    // 模型念完這一句、播完之後才說：採用。
    advance(h, 1000);
    readLast(live.binding, live.call, h);
    advance(h, 2000);
    await say(live.binding, "確認記住", h);
    expect((await facts(h, null)).map(f => f.text)).toEqual(["週末不用叫我起床"]);
    expect(live.call.spoken().at(-1)).toBe(line("已記住。"));
  });
});

describe.skipIf(!realLockAvailable)("「你記得我什麼？」 on the duck reads the content out (George 2026-12-24)", () => {
  const ASK = "你記得我什麼？";
  const read = (list: string) => line(`你們交代過的事有：${list}。`);

  it("household facts, newest first; the person's own facts only after 「我是 Amy」 on the duck", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    await h.turn("記住，我不吃香菜");
    (await rememberOnDuck(h, "記住，我週末不用叫我起床")).call.end();
    advance(h, 60_000);
    (await rememberOnDuck(h, "請記住，阿哲是我兒子")).call.end();
    advance(h, 60_000);
    const live = await startCall(h);
    await say(live.binding, ASK, h);
    expect(live.call.spoken()).toEqual([read("阿哲是我兒子；週末不用叫我起床")]);
    advance(h, 60_000);
    await say(live.binding, "我是 Amy", h);
    live.call.end();
    const amy = await startCall(h, { rebuild: true });
    advance(h, 60_000);
    await say(amy.binding, ASK, h);
    expect(amy.call.spoken().at(-1)).toBe(read("阿哲是我兒子；週末不用叫我起床；不吃香菜"));
  });

  it("nothing stored: says so", async () => {
    const h = make();
    await enable(h, null, [CLAUDE, CODEX]);
    const live = await startCall(h);
    await say(live.binding, ASK, h);
    expect(live.call.spoken()).toEqual([line(DUCK_SENTENCES.inspectNone)]);
  });

  it("a person who has not allowed this voice route is left out; the household facts are still read", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    await h.turn("記住，我不吃香菜");
    (await rememberOnDuck(h, "請記住，阿哲是我兒子")).call.end();
    advance(h, 60_000);
    // 記憶管理：只把 Amy 那一份的即時語音同意拿掉，全家共用的留著。
    await enable(h, "Amy", [CLAUDE]);
    const live = await startCall(h);
    await say(live.binding, "我是 Amy", h);
    live.call.end();
    const amy = await startCall(h, { rebuild: true });
    advance(h, 60_000);
    await say(amy.binding, ASK, h);
    expect(amy.call.spoken().at(-1)).toBe(read("阿哲是我兒子"));
    expect(JSON.stringify(amy.call.injected)).not.toContain("香菜");
  });

  it("the read content is bound to a lease: forgetting it revokes the call", async () => {
    const h = make();
    await enable(h, null, [CLAUDE, CODEX]);
    (await rememberOnDuck(h, "請記住，阿哲是我兒子")).call.end();
    advance(h, 60_000);
    const live = await startCall(h);
    await say(live.binding, ASK, h);
    expect(live.call.spoken().at(-1)).toBe(read("阿哲是我兒子"));
    expect(live.call.revokes).toHaveLength(0);
    const [fact] = await facts(h, null);
    expect(fact!.text).toBe("阿哲是我兒子");
    const forget = await h.turn("忘記阿哲是我兒子");
    expect((forget.receipts as { status: string }[]).map(r => r.status)).toEqual(["forgotten"]);
    await vi.waitFor(() => expect(live.call.revokes).toHaveLength(1));
  });

  it("the main window is unchanged: only the count, never the content", async () => {
    const h = make();
    await enable(h, "Amy", [CLAUDE, CODEX]);
    await h.turn("記住，我不吃香菜");
    const mac = await startCall(h, { page: "main", screenless: false });
    await say(mac.binding, ASK, h);
    expect(JSON.stringify(mac.call.injected)).toContain("已在畫面列出 1 筆記憶");
    expect(JSON.stringify(mac.call.injected)).not.toContain("香菜");
  });

  it("batching: whole facts only, the first one always, and the sentence fits one append", () => {
    const facts = Array.from({ length: 12 }, (_, i) => ({ text: `第${i}件：${"字".repeat(25)}` }));
    const batch = inspectBatch(facts);
    expect(batch.length).toBeGreaterThan(1);
    expect(batch).toEqual(facts.slice(0, batch.length));
    const sentence = DUCK_SENTENCES.inspectMore.replace("{0}", inspectText(batch)).replace("{1}", String(facts.length - batch.length));
    expect(chunkForAppend(line(sentence))).toHaveLength(1);
    const long = { text: "長".repeat(400) };
    expect(inspectBatch([long, facts[0]!])).toEqual([long]);
    expect(inspectText([{ text: "他說「好」。" }, { text: "不喝咖啡" }])).toBe("他說『好』；不喝咖啡");
  });
});

describe("DUCK-MEM-1 no memory layer at all (browser build / npm start): DuckNoMemoryPort", () => {
  it("connects without memory; 「記住…」 and the model's claim are answered honestly; ordinary talk is untouched", async () => {
    let now = Date.parse("2026-12-24T02:00:00Z");
    const port = new DuckNoMemoryPort({ now: () => now });
    const call = new FakeCall();
    let active: boolean | null = null;
    await port.connect(async (block, signal, a) => { expect(block).toBeNull(); expect(signal).toBeNull(); active = a; port.bind(call); return call; });
    expect(active).toBe(false);
    expect(port.callerPort()).toBeNull();
    expect(port.carriesMemory()).toBe(false);
    port.onUserFinal("今天天氣怎樣", now);
    expect(call.spoken()).toEqual([]);
    port.onUserFinal("記住，我週末不用叫我起床", now);
    expect(call.spoken()).toEqual([refused("這個 Nous 沒有記憶功能，記憶只在 Mac 的 Nous App 裡。")]);
    // 連說第二次（8 秒內）不重念。
    now += 1000;
    port.onUserFinal("記住，我週末不用叫我起床", now);
    expect(call.spoken()).toHaveLength(1);
    // 模型照念核心的句子不算自稱；自己說「記住了」才更正。
    port.onAssistantFinal("沒有記住：這個 Nous 沒有記憶功能，記憶只在 Mac 的 Nous App 裡。", now);
    expect(call.spoken()).toHaveLength(1);
    now += 40_000;
    port.onAssistantFinal("好，我記住了！", now);
    expect(call.spoken().at(-1)).toBe(line("更正：剛剛沒有記住。這個 Nous 沒有記憶功能，記憶只在 Mac 的 Nous App 裡。"));
    call.end();
    await Promise.resolve();
    port.onUserFinal("記住，我不喝咖啡", now + 60_000);
    expect(call.spoken()).toHaveLength(2);
  });
});

describe.skipIf(!realLockAvailable)("DUCK-MEM-1 off: same as before (no screenless)", () => {
  it("passive, no-consent and failures stay silent like MEM-2 when the binding is not screenless (main window or flag off)", async () => {
    const h = make();
    const off = await startCall(h, { screenless: false });
    await say(off.binding, "記住，我週末不用叫我起床", h);
    hear(off.binding, "好的，我記住了。", h);
    expect(off.call.injected).toEqual([]);
    expect(off.call.events).toEqual([]);
    off.call.end();
    await enable(h, "Amy", [CLAUDE]);
    const noConsent = await startCall(h, { screenless: false });
    await say(noConsent.binding, "記住，我週末不用叫我起床", h);
    expect(noConsent.call.injected).toEqual([]);
    expect(noConsent.call.openCards()).toHaveLength(1);
  });

  it("instructions: without screenlessMemory the text is unchanged; with it, no 「畫面」 in the memory rules", () => {
    const now = new Date("2026-12-24T02:00:00Z");
    for (const memory of [false, true]) {
      const plain = buildLiveInstructions([], now, { mcp: [], memory });
      expect(buildLiveInstructions([], now, { mcp: [], memory, screenlessMemory: false })).toBe(plain);
      const duck = buildLiveInstructions([], now, { mcp: [], memory, screenlessMemory: true });
      expect(duck).not.toBe(plain);
      expect(duck).not.toContain("畫面上也有確認卡");
      expect(duck).toContain("不能說「記住了」");
      const apiPlain = buildRealtimeInstructions([], now, { webSearch: false, mcp: [], memory });
      expect(buildRealtimeInstructions([], now, { webSearch: false, mcp: [], memory, screenlessMemory: false })).toBe(apiPlain);
      const apiDuck = buildRealtimeInstructions([], now, { webSearch: false, mcp: [], memory, screenlessMemory: true });
      expect(apiDuck).not.toContain("畫面上也有確認卡");
      expect(apiDuck).toContain("不能說「記住了」");
    }
  });
});

// ─── 記憶內容不進 duck-link（canary） ───

const SERVER = join(import.meta.dirname, "..", "server");
function tsFiles(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((name) => tsFiles(join(path, name))).filter((f) => f.endsWith(".ts"));
}

describe("DUCK-MEM-1 memory content never goes onto duck-link", () => {
  it("the duck modules (server/duck, the duck adapter, shared/duck-*) never import the memory layer", () => {
    const files = [...tsFiles(join(SERVER, "duck")), join(SERVER, "integrations", "adapters", "duck.ts"),
      ...readdirSync(join(SERVER, "..", "shared")).filter((f) => f.startsWith("duck") && f.endsWith(".ts")).map((f) => join(SERVER, "..", "shared", f))];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(readFileSync(file, "utf8"), file).not.toMatch(/from\s+["'][^"']*memory\//);
    // 反過來，鴨子終端的記憶語音也不碰 duck-link。
    for (const name of ["duck-voice.ts", "duck-no-memory.ts", "spoken.ts"]) expect(readFileSync(join(SERVER, "memory", name), "utf8"), name).not.toMatch(/from\s+["'][^"']*duck\//);
  });

  it("every free-text field Nous can send in a command is pinned: only mission_id (core-issued), everything else is an enum, a pattern or a number", () => {
    const free: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) { node.forEach((n, i) => walk(n, `${path}[${i}]`)); return; }
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.type === "string" && !("enum" in n || "pattern" in n || "const" in n || "format" in n || "$ref" in n)) free.push(path.split("/").at(-1)!);
      for (const [k, v] of Object.entries(n)) walk(v, `${path}/${k}`);
    };
    walk((schema as { $defs: Record<string, unknown> }).$defs.command, "command");
    // 新增任何可以放自由文字的 command 欄位，這個測試就會失敗：要先確認記憶內容不會經由它送到鴨子。
    expect([...new Set(free)]).toEqual(["mission_id"]);
    const name = (schema as { $defs: { name: { pattern: string } } }).$defs.name.pattern;
    expect(new RegExp(name).test(CANARY)).toBe(false);
  });

  it.skipIf(!realLockAvailable)("a whole duck-page memory conversation with a canary sends nothing containing it to a (mock) duck", async () => {
    const r = await rig();
    try {
      const h = make();
      await enable(h, "Amy", [CLAUDE, CODEX]);
      const live = await rememberOnDuck(h, `記住，我喜歡${CANARY}`);
      expect(live.call.spoken().at(-1)).toBe(line("已記住。"));
      const recall = await live.binding.callerPort()!.recall(`我喜歡${CANARY}嗎`, new AbortController().signal);
      expect(JSON.stringify(recall)).toContain(CANARY);
      // 同一段對話裡模型會用的鴨子工具（狀態、表情、轉頭）。
      for (const [tool, args] of [[DUCK_TOOL.status, {}], [DUCK_TOOL.express, { name: "happy" }], [DUCK_TOOL.look, { head_yaw: 0.1, duration_s: 0.3 }]] as const) {
        await r.adapter.execute(tool, { ...args }, duckCtx());
      }
      const sent = JSON.stringify([r.duck.received, r.duck.nousHellos]);
      expect(r.duck.received.length).toBeGreaterThan(0);
      expect(sent).not.toContain(CANARY);
      expect(sent).not.toContain("喜歡");
      expect(r.logs.join("\n")).not.toContain(CANARY);
    } finally {
      await r.close();
    }
  });
});
