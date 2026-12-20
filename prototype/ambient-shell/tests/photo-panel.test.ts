// 照片結果的畫面與工具註冊（George 2026-12-20）：工具表、共用執行器、畫面狀態與收起計時、呈現與英文。
// 照片是 FIXTURE（不是真的 Commons 結果）；真實語音與真實 Commons 輸出不在這裡驗證。
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildCallerInstructions, liveCallerTools, MAX_HOST_TIMEOUT_MS } from "../server/live-tool-caller.ts";
import { buildLiveInstructions, buildRealtimeTools, PHOTO_SEARCH_RULE, realtimeToolRules } from "../server/realtime.ts";
import { HOST_TIMEOUT_MS } from "../server/realtime-routes.ts";
import { HOST_TOOL_CATALOG } from "../server/integrations/catalog.ts";
import { HOST_TOOL_NAMES } from "../shared/realtime-route.ts";
import { ASK_THE_AI } from "../shared/voice-commands.ts";
import { translate } from "../shared/i18n.mjs";
import { MAX_PHOTOS, PHOTO_ERRORS, PHOTO_SEARCH_TIMEOUT_MS, type SearchPhoto } from "../shared/photo-search.ts";
import { parseCandidates, SEARCH_ERRORS } from "../shared/web-search.ts";
import { executeRealtimeTool, type ToolContext } from "../src/realtime-tools.ts";
import type { RealtimeCallbacks } from "../src/realtime.ts";
import { classifyPhotoError, SEARCH_ERROR_TEXT, SEARCH_TEXT, SearchPanelController } from "../src/search-panel.ts";
import { setLocale } from "../src/i18n.ts";

vi.mock("dompurify", () => ({ default: { addHook: () => {}, sanitize: (html: string) => html } }));

/** FIXTURE：6 張照片，第 4 張沒有作者。 */
const PHOTOS: SearchPhoto[] = [1, 2, 3, 4, 5, 6].map((n) => ({
  n,
  title: `SIMULATED 黃金獵犬 ${n}`,
  author: n === 4 ? null : `SIMULATED 攝影者 ${n}`,
  license: "CC BY-SA 4.0",
  source: "Wikimedia Commons",
  pageUrl: `https://commons.wikimedia.org/wiki/File:Fixture${n}.jpg`,
  imageId: `${n}`.repeat(32).slice(0, 32),
  width: 1280,
  height: 853,
}));

const CANDIDATES = parseCandidates(`fixture\n${JSON.stringify({
  candidates: [
    { title: "A", url: "https://news.example.com/a", points: ["一"] },
    { title: "B", url: "https://example.org/b", points: ["二"] },
  ],
})}`, []).candidates;

function panel(closeS = 8) {
  const closed: number[] = [];
  const controller = new SearchPanelController({ closeAfterMs: () => closeS * 1000, changed: () => {}, autoClose: () => closed.push(Date.now()) });
  return { controller, closed };
}

const shownOk = () => true;

afterEach(() => {
  vi.useRealTimers();
  setLocale("zh-TW");
});

describe("search_photos is registered the same way on both routes", () => {
  it("is offered on both routes whether or not web search is available (Commons needs no key)", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      for (const webSearch of [true, false]) {
        expect(buildRealtimeTools({ webSearch, mcp: [] }, locale).map((t) => t.name)).toContain("search_photos");
        expect(liveCallerTools({ webSearch, mcp: [] }, locale).map((t) => ("name" in t ? t.name : t.type))).toContain("search_photos");
      }
    }
    const spec = buildRealtimeTools({ webSearch: false, mcp: [] }).find((t) => t.name === "search_photos") as { parameters: { properties: Record<string, unknown>; required: string[] } };
    expect(Object.keys(spec.parameters.properties)).toEqual(["query", "query_en"]);
    expect(spec.parameters.required).toEqual(["query"]);
  });

  it("every list names it once and the page timeout does not raise the slowest tool wait", () => {
    expect(HOST_TOOL_NAMES.filter((n) => n === "search_photos")).toHaveLength(1);
    expect(HOST_TIMEOUT_MS.search_photos).toBe(PHOTO_SEARCH_TIMEOUT_MS + 2_000);
    expect(MAX_HOST_TIMEOUT_MS).toBe(HOST_TIMEOUT_MS.home_control);
    expect(Object.keys(HOST_TOOL_CATALOG)).toEqual([...HOST_TOOL_NAMES]);
    expect(ASK_THE_AI.search_photos.try).toContain("幫我找黃金獵犬的照片");
  });

  it("the photo rule reaches both routes' instructions and the live voice layer delegates photo requests", () => {
    for (const webSearch of [true, false]) {
      expect(realtimeToolRules({ webSearch, mcp: [] })).toContain(PHOTO_SEARCH_RULE);
      expect(buildCallerInstructions({ webSearch, mcp: [] }, [], new Date(0))).toContain(PHOTO_SEARCH_RULE);
    }
    const live = buildLiveInstructions([], new Date(0), { mcp: [] });
    expect(live).toContain("找照片");
    expect(live).toContain("你看不到圖片內容");
  });

  it("the rule tells the model it cannot see the images and must not describe them", () => {
    expect(PHOTO_SEARCH_RULE).toContain("你看不到圖");
    expect(PHOTO_SEARCH_RULE).toContain("不要描述");
    expect(PHOTO_SEARCH_RULE).toContain("search_photos");
  });
});

describe("executeRealtimeTool search_photos", () => {
  function run(args: unknown, callbacks: Partial<RealtimeCallbacks>) {
    const delivered: Record<string, unknown>[] = [];
    const ctx = {
      callbacks: { onToolActivity: () => {}, ...callbacks } as unknown as RealtimeCallbacks,
      approvals: {} as ToolContext["approvals"],
      generation: 1,
      stale: () => false,
      end: () => {},
      deliver: (o: Record<string, unknown>) => delivered.push(o),
    };
    return executeRealtimeTool("search_photos", JSON.stringify(args), ctx).then(() => delivered[0]);
  }

  it("passes the query and the English query through to the page callback", async () => {
    const seen: [string, string | null][] = [];
    const out = await run({ query: " 黃金獵犬 ", query_en: " golden retriever " }, {
      onSearchPhotos: async (query, queryEn) => {
        seen.push([query, queryEn]);
        return { ok: true, count: 6 };
      },
    });
    expect(seen).toEqual([["黃金獵犬", "golden retriever"]]);
    expect(out).toMatchObject({ ok: true, count: 6 });
  });

  it("no English query is null, not an empty string", async () => {
    const seen: (string | null)[] = [];
    await run({ query: "cat" }, { onSearchPhotos: async (_q, queryEn) => { seen.push(queryEn); return { ok: true }; } });
    expect(seen).toEqual([null]);
  });

  it("missing query, or a page without the callback, is reported honestly", async () => {
    expect(await run({}, { onSearchPhotos: async () => ({ ok: true }) })).toEqual({ ok: false, error: "缺少要找的照片內容" });
    expect(await run({ query: "cat" }, {})).toEqual({ ok: false, error: "這個畫面不能找照片" });
  });

  it("show_search_result accepts 1..6 for a photo grid and still rejects 4..6 for three candidates", async () => {
    const { controller } = panel();
    const pick = (index: number) => {
      const delivered: Record<string, unknown>[] = [];
      const ctx = {
        callbacks: { onToolActivity: () => {}, onShowSearchResult: (i: number) => controller.pick(i, shownOk) } as unknown as RealtimeCallbacks,
        approvals: {} as ToolContext["approvals"],
        generation: 1,
        stale: () => false,
        end: () => {},
        deliver: (o: Record<string, unknown>) => delivered.push(o),
      };
      return executeRealtimeTool("show_search_result", JSON.stringify({ index }), ctx).then(() => delivered[0]);
    };
    controller.photos("黃金獵犬", PHOTOS);
    expect(await pick(6)).toMatchObject({ ok: true, n: 6, title: PHOTOS[5]!.title });
    expect(await pick(7)).toEqual({ ok: false, error: SEARCH_ERRORS.outOfRange });
    expect(await pick(0)).toEqual({ ok: false, error: SEARCH_ERRORS.outOfRange });
    controller.results("台股", CANDIDATES);
    expect(await pick(2)).toMatchObject({ ok: true, n: 2 });
    for (const index of [3, 4, 5, 6]) expect(await pick(index)).toEqual({ ok: false, error: SEARCH_ERRORS.outOfRange });
  });
});

describe("panel: photo grid and the enlarged photo", () => {
  it("the grid waits for a pick; the enlarged photo closes like reading mode", () => {
    vi.useFakeTimers();
    const { controller, closed } = panel(8);
    controller.photos("黃金獵犬", PHOTOS);
    expect(controller.state).toMatchObject({ mode: "photos", query: "黃金獵犬" });
    controller.setPhase("speaking");
    controller.setPhase("listening");
    vi.advanceTimersByTime(60_000);
    expect(closed).toHaveLength(0);

    controller.pick(3, shownOk);
    expect(controller.state).toMatchObject({ mode: "photo", photo: { n: 3 } });
    controller.setPhase("speaking");
    vi.advanceTimersByTime(3_000);
    controller.setPhase("listening");
    vi.advanceTimersByTime(7_999);
    expect(closed).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(closed).toHaveLength(1);
  });

  it("the 15 s no-speech fallback applies to the enlarged photo too, and only while listening", () => {
    vi.useFakeTimers();
    const { controller, closed } = panel(8);
    controller.photos("cat", PHOTOS.slice(0, 2));
    controller.pick(2, shownOk);
    controller.setPhase("thinking");
    vi.advanceTimersByTime(60_000);
    expect(closed).toHaveLength(0);
    controller.setPhase("listening");
    vi.advanceTimersByTime(15_000 + 8_000 + 10);
    expect(closed).toHaveLength(1);
  });

  it("a new photo search replaces the grid; picking out of range leaves it alone", () => {
    const { controller } = panel();
    controller.photos("cat", PHOTOS.slice(0, 2));
    const first = controller.revision;
    expect(controller.pick(5, shownOk)).toEqual({ ok: false, error: PHOTO_ERRORS.outOfRange });
    expect(controller.state?.mode).toBe("photos");
    controller.photos("dog", PHOTOS.slice(0, 3));
    expect(controller.revision).toBeGreaterThan(first);
    expect(controller.state).toMatchObject({ mode: "photos", query: "dog" });
    controller.clear();
    expect(controller.pick(1, shownOk)).toEqual({ ok: false, error: SEARCH_ERRORS.none });
  });

  it("zero photos shows nothing; the caller uses the failed panel instead", () => {
    const { controller } = panel();
    expect(controller.photos("nothing", [])).toBeNull();
    expect(controller.state).toBeNull();
    expect(controller.failed("nothing", "no_photos")).toEqual({ mode: "failed", query: "nothing", error: "no_photos" });
  });

  it("a source page image noted later survives picking that candidate; photo results ignore it", () => {
    const { controller } = panel();
    controller.results("台股", CANDIDATES);
    const token = controller.resultsToken;
    expect(controller.noteCandidateImage(token, 2, CANDIDATES[1]!.url, "abc")).toBe(true);
    const shown = controller.state as { mode: "candidates"; candidates: { n: number; image?: { id: string } }[] };
    expect(shown.candidates.map((c) => c.image?.id ?? null)).toEqual([null, "abc"]);
    controller.pick(2, shownOk);
    expect(controller.state).toMatchObject({ mode: "reading", candidate: { n: 2, image: { id: "abc" } } });
    controller.photos("cat", PHOTOS.slice(0, 1));
    expect(controller.noteCandidateImage(controller.resultsToken, 1, CANDIDATES[0]!.url, "zzz")).toBe(false);
    expect(controller.state).toMatchObject({ mode: "photos" });
  });

  it("a second search while the first search's images are still loading never takes the first search's image", () => {
    const { controller } = panel();
    controller.results("台股", CANDIDATES);
    const first = controller.resultsToken;
    // 第二次查詢的第 1 則是另一個網址：第一次查詢晚到的圖不能填到它上面。
    const second = parseCandidates(`fixture\n${JSON.stringify({
      candidates: [{ title: "C", url: "https://later.example.com/c", points: ["三"] }, { title: "D", url: "https://later.example.org/d", points: ["四"] }],
    })}`, []).candidates;
    controller.results("天氣", second);
    expect(controller.resultsToken).not.toBe(first);
    expect(controller.noteCandidateImage(first, 1, CANDIDATES[0]!.url, "stale")).toBe(false);
    const after = controller.state as { mode: "candidates"; candidates: { n: number; image?: { id: string } }[] };
    expect(after.candidates.map((c) => c.image?.id ?? null)).toEqual([null, null]);
    // 同一批結果但網址對不上（編號相同、內容不同）也不收下。
    expect(controller.noteCandidateImage(controller.resultsToken, 1, CANDIDATES[0]!.url, "stale")).toBe(false);
    expect(controller.noteCandidateImage(controller.resultsToken, 1, second[0]!.url, "fresh")).toBe(true);
    expect((controller.state as { candidates: { image?: { id: string } }[] }).candidates[0]!.image).toEqual({ id: "fresh" });
  });

  it("classifies the photo source's own failures with photo-specific sentences", () => {
    expect(classifyPhotoError(504, "找照片逾時（15 秒）。")).toBe("photo_timeout");
    expect(classifyPhotoError(503, "照片來源暫時無法使用（HTTP 429）。")).toBe("photo_source");
    expect(classifyPhotoError(502, "照片來源暫時無法使用（ratelimited）。")).toBe("photo_source");
    expect(classifyPhotoError(409, "找照片未啟用")).toBe("photo_unavailable");
    expect(classifyPhotoError(0, "無法連到本機核心（伺服器未啟動或已停止）")).toBe("network");
    expect(classifyPhotoError(502, "boom")).toBe("photo_generic");
    // 找照片失敗時畫面不說「上網查詢…」：那不是失敗的那件事。
    for (const kind of ["photo_timeout", "photo_unavailable", "photo_generic", "photo_source", "no_photos"] as const) {
      expect(SEARCH_ERROR_TEXT[kind], kind).not.toContain("上網查詢");
    }
  });

  it("there is only one 還沒有結果 sentence for the model (photos have no separate one)", () => {
    const { controller } = panel();
    expect(Object.keys(PHOTO_ERRORS)).toEqual(["outOfRange"]);
    expect(controller.pick(1, shownOk)).toEqual({ ok: false, error: SEARCH_ERRORS.none });
    controller.photos("nothing", []);
    expect(controller.pick(1, shownOk)).toEqual({ ok: false, error: SEARCH_ERRORS.none });
  });
});

describe("photo views and English", () => {
  class El {
    children: (El | string)[] = [];
    readonly attributes = new Map<string, string>();
    readonly listeners = new Map<string, (() => void)[]>();
    readonly classes = new Set<string>();
    constructor(readonly tagName: string) {}
    setAttribute(key: string, value: string) { this.attributes.set(key, value); }
    getAttribute(key: string) { return this.attributes.get(key) ?? null; }
    append(...nodes: (El | string)[]) { this.children.push(...nodes); }
    addEventListener(type: string, fn: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
    fire(type: string) { for (const fn of this.listeners.get(type) ?? []) fn(); }
    get classList() {
      return { add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c), toggle: (c: string, on: boolean) => (on ? this.classes.add(c) : this.classes.delete(c)) };
    }
    get textContent(): string { return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); }
    all(): El[] { return this.children.flatMap((c) => (typeof c === "string" ? [] : [c, ...c.all()])); }
    /** 只認 views.ts 用的那種選擇器（類別加上幾個 [attr="value"]）。 */
    querySelectorAll(selector: string): El[] {
      const classes = [...selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
      const attrs = [...selector.matchAll(/\[([\w-]+)="([^"]*)"\]/g)].map((m) => [m[1]!, m[2]!] as const);
      return this.all().filter((el) => {
        const own = new Set((el.getAttribute("class") ?? "").split(" "));
        return classes.every((c) => own.has(c)) && attrs.every(([key, value]) => el.getAttribute(key) === value);
      });
    }
    querySelector(tag: string): El | null { return this.all().find((el) => el.tagName === tag) ?? null; }
  }
  let views: typeof import("../src/views.ts");
  beforeAll(async () => {
    vi.stubGlobal("document", { createElement: (tag: string) => new El(tag), createElementNS: (_ns: string, tag: string) => new El(tag) });
    views = await import("../src/views.ts");
  });
  afterAll(() => vi.unstubAllGlobals());
  const actions = { dismiss: () => {} } as unknown as import("../src/views.ts").ViewActions;
  const byClass = (root: El, cls: string) => root.all().filter((e) => (e.getAttribute("class") ?? "").split(" ").includes(cls));

  it("grid: six selectable tiles, number badges, alt text, author line and the proxy src", () => {
    const el = views.renderSearch({ mode: "photos", query: "黃金獵犬", photos: PHOTOS }, actions) as unknown as El;
    expect(el.getAttribute("class")).toBe("surface surface--search surface--search-photos");
    const tiles = byClass(el, "search-photo");
    expect(tiles).toHaveLength(MAX_PHOTOS);
    expect(tiles.every((tile) => tile.attributes.has("data-selectable"))).toBe(true);
    expect(byClass(el, "search-badge").map((b) => b.textContent)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(byClass(el, "search-badge")[0]!.getAttribute("aria-label")).toBe("第 1 張");
    const images = byClass(el, "search-photo-img");
    expect(images.map((img) => img.getAttribute("alt"))).toEqual(PHOTOS.map((p) => p.title));
    expect(images[0]!.getAttribute("src")).toBe(`/api/realtime/image?id=${PHOTOS[0]!.imageId}`);
    expect(el.textContent).toContain("找到 6 張照片");
    // Commons 沒有記作者的那一張照實說「作者不明」。
    expect(byClass(el, "search-photo-author").map((p) => p.textContent)).toEqual(PHOTOS.map((p) => p.author ?? "作者不明"));
  });

  it("a tile whose photo fails to load says so and shows nothing else in its place", () => {
    const el = views.renderSearch({ mode: "photos", query: "cat", photos: PHOTOS.slice(0, 2) }, actions) as unknown as El;
    const frames = byClass(el, "search-photo-frame");
    expect(byClass(el, "search-photo-error").map((p) => p.textContent)).toEqual(["照片載入失敗", "照片載入失敗"]);
    expect(frames[0]!.classes.has("is-failed")).toBe(false);
    byClass(el, "search-photo-img")[0]!.fire("error");
    expect(frames[0]!.classes.has("is-failed")).toBe(true);
    expect(frames[1]!.classes.has("is-failed")).toBe(false);
  });

  it("enlarged: title, author, license and Wikimedia Commons as the source", () => {
    const el = views.renderSearch({ mode: "photo", query: "黃金獵犬", photo: PHOTOS[2]! }, actions) as unknown as El;
    expect(el.getAttribute("class")).toBe("surface surface--search surface--search-photo");
    expect(byClass(el, "search-eyebrow")[0]!.textContent).toBe("照片 · 第 3 張");
    expect(byClass(el, "search-photo-title")[0]!.textContent).toBe(PHOTOS[2]!.title);
    expect(byClass(el, "search-host")[0]!.textContent).toBe("作者 SIMULATED 攝影者 3 · CC BY-SA 4.0 · Wikimedia Commons");
    expect(byClass(el, "search-photo-large-img")[0]!.getAttribute("alt")).toBe(PHOTOS[2]!.title);
  });

  it("failed panels say 沒有找到照片 and 照片來源暫時無法使用 (fixed sentences, not the core's raw text)", () => {
    for (const error of ["no_photos", "photo_source"] as const) {
      const el = views.renderSearch({ mode: "failed", query: "黃金獵犬", error }, actions) as unknown as El;
      expect(byClass(el, "search-error")[0]!.textContent).toBe(SEARCH_ERROR_TEXT[error]);
    }
  });

  it("candidate cards and reading mode leave an empty slot until the source image arrives", () => {
    const withImage = { ...CANDIDATES[0]!, image: { id: "a".repeat(32) } };
    const cards = views.renderSearch({ mode: "candidates", query: "台股", candidates: [withImage, CANDIDATES[1]!], token: 7 }, actions) as unknown as El;
    const slots = byClass(cards, "search-image-slot");
    expect(slots).toHaveLength(2);
    expect(slots.map((s) => s.getAttribute("data-search-image"))).toEqual(["1", "2"]);
    expect(slots.map((s) => s.getAttribute("data-search-results"))).toEqual(["7", "7"]);
    expect(byClass(cards, "search-image")).toHaveLength(1);
    expect(byClass(cards, "search-image")[0]!.getAttribute("src")).toBe(`/api/realtime/image?id=${"a".repeat(32)}`);
    const reading = views.renderSearch({ mode: "reading", query: "台股", candidate: withImage, active: null, token: 7 }, actions) as unknown as El;
    expect(byClass(reading, "search-reading-image")).toHaveLength(1);
    expect(byClass(reading, "search-image")[0]!.getAttribute("alt")).toBe(withImage.title);
  });

  it("a source image that arrives after the next search fills no slot on screen", () => {
    const first = views.renderSearch({ mode: "candidates", query: "台股", candidates: CANDIDATES, token: 7 }, actions) as unknown as El;
    const root = new El("div");
    root.append(first);
    views.applySearchImage(root as unknown as ParentNode, 8, 1, "b".repeat(32), "SIMULATED later");
    expect(byClass(root, "search-image")).toHaveLength(0);
    views.applySearchImage(root as unknown as ParentNode, 7, 1, "b".repeat(32), "SIMULATED same search");
    const filled = byClass(root, "search-image");
    expect(filled).toHaveLength(1);
    expect(filled[0]!.getAttribute("alt")).toBe("SIMULATED same search");
    // 同一個位子不會再填第二次（重複抓到同一則時）。
    views.applySearchImage(root as unknown as ParentNode, 7, 1, "c".repeat(32), "SIMULATED again");
    expect(byClass(root, "search-image")).toHaveLength(1);
  });

  it("every photo string has an English entry without Han characters", () => {
    const en = JSON.parse(readFileSync(new URL("../src/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const source of [SEARCH_TEXT.photosEyebrow, SEARCH_TEXT.photoEyebrow, SEARCH_TEXT.photoBadge, SEARCH_TEXT.photoCount, SEARCH_TEXT.photoUnknownAuthor, SEARCH_TEXT.photoAuthorPrefix, SEARCH_TEXT.photoFailed, SEARCH_ERROR_TEXT.no_photos, SEARCH_ERROR_TEXT.photo_source]) {
      expect(en[source], source).toBeTruthy();
      expect(translate(source, "en", 3), source).not.toMatch(/\p{Script=Han}/u);
    }
    setLocale("en");
    const english = PHOTOS.slice(0, 2).map((p) => ({ ...p, title: `Golden retriever ${p.n}`, author: p.n === 2 ? null : "Jane Doe" }));
    const grid = views.renderSearch({ mode: "photos", query: "golden retriever", photos: english }, actions) as unknown as El;
    expect(grid.textContent).not.toMatch(/\p{Script=Han}/u);
    expect(grid.textContent).toContain("2 photos found");
    expect(byClass(grid, "search-photo-author").map((p) => p.textContent)).toEqual(["Jane Doe", "Unknown author"]);
    expect(byClass(grid, "search-photo-error")[0]!.textContent).toBe("Photo failed to load");
    expect(byClass(grid, "search-badge")[0]!.getAttribute("aria-label")).toBe("Photo 1");
    const large = views.renderSearch({ mode: "photo", query: "golden retriever", photo: english[1]! }, actions) as unknown as El;
    expect(large.textContent).not.toMatch(/\p{Script=Han}/u);
    expect(byClass(large, "search-host")[0]!.textContent).toBe("By Unknown author · CC BY-SA 4.0 · Wikimedia Commons");
    for (const error of ["no_photos", "photo_source"] as const) {
      const failed = views.renderSearch({ mode: "failed", query: "golden retriever", error }, actions) as unknown as El;
      expect(failed.textContent).not.toMatch(/\p{Script=Han}/u);
    }
  });
});
