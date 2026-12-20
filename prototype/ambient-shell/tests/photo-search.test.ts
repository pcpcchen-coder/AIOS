import { describe, expect, it, vi } from "vitest";
import {
  commonsApiError,
  commonsSearchUrl,
  extractPageImage,
  MAX_PHOTOS,
  parseCommonsPhotos,
  photoPickToolOutput,
  photoSearchToolOutput,
  plainText,
  titleFromFileName,
  WIKIMEDIA_USER_AGENT,
} from "../shared/photo-search.ts";
import { PhotoSearch, PhotoSearchError } from "../server/photo-search.ts";

// 找照片（George 2026-12-20）。Wikimedia 會對雲端容器回 429，所以這裡的 Commons 回應全部是 FIXTURE，
// 不呼叫真實的 Wikimedia API；真實結果要在家裡的機器上驗。

/** FIXTURE：Commons action=query&generator=search 的回應形狀（formatversion=2）。 */
function fixturePage(options: {
  pageTitle: string;
  index: number;
  mime?: string;
  width?: number;
  objectName?: string;
  description?: string;
  artist?: string;
  license?: string;
  extmetadata?: boolean;
}): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  if (options.objectName !== undefined) meta.ObjectName = { value: options.objectName };
  if (options.description !== undefined) meta.ImageDescription = { value: options.description };
  if (options.artist !== undefined) meta.Artist = { value: options.artist };
  if (options.license !== undefined) meta.LicenseShortName = { value: options.license };
  return {
    pageid: options.index + 100,
    ns: 6,
    title: options.pageTitle,
    index: options.index,
    imageinfo: [{
      mime: options.mime ?? "image/jpeg",
      width: options.width ?? 2400,
      height: 1600,
      thumburl: `https://upload.wikimedia.org/thumb/${encodeURIComponent(options.pageTitle)}/1280px.jpg`,
      thumbwidth: 1280,
      thumbheight: 853,
      url: `https://upload.wikimedia.org/${encodeURIComponent(options.pageTitle)}`,
      descriptionurl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(options.pageTitle)}`,
      ...(options.extmetadata === false ? {} : { extmetadata: meta }),
    }],
  };
}

const payload = (pages: Record<string, unknown>[]) => ({ batchcomplete: true, query: { pages } });

describe("FIXTURE: Commons 回應的解析", () => {
  it("查詢網址只搜檔案、排除 SVG 與影片，並帶縮圖寬度與要的 extmetadata 欄位", () => {
    const url = new URL(commonsSearchUrl("golden retriever"));
    expect(url.origin + url.pathname).toBe("https://commons.wikimedia.org/w/api.php");
    expect(url.searchParams.get("gsrsearch")).toBe("golden retriever filetype:bitmap");
    expect(url.searchParams.get("gsrnamespace")).toBe("6");
    expect(url.searchParams.get("formatversion")).toBe("2");
    expect(url.searchParams.get("iiurlwidth")).toBe("1280");
    expect(url.searchParams.get("iiextmetadatafilter")).toBe("Artist|LicenseShortName|ImageDescription|ObjectName");
  });

  it("標題、作者與授權去掉 HTML 並還原實體", () => {
    const photos = parseCommonsPhotos(payload([fixturePage({
      pageTitle: "File:Golden Retriever.jpg",
      index: 1,
      objectName: "Golden &amp; happy <i>retriever</i>",
      artist: '<a href="https://example.org/u" rel="nofollow">Jane &quot;J&quot; Doe</a>',
      license: "CC BY-SA 4.0",
    })]));
    expect(photos).toHaveLength(1);
    expect(photos[0]!.title).toBe("Golden & happy retriever");
    expect(photos[0]!.author).toBe('Jane "J" Doe');
    expect(photos[0]!.license).toBe("CC BY-SA 4.0");
    expect(photos[0]!.source).toBe("Wikimedia Commons");
    expect(photos[0]!.pageUrl).toContain("commons.wikimedia.org/wiki/");
    expect(photos[0]!.imageUrl).toContain("1280px");
  });

  it("沒有 ObjectName 時用 ImageDescription，兩個都沒有就用檔名（去掉 File: 與副檔名）", () => {
    const photos = parseCommonsPhotos(payload([
      fixturePage({ pageTitle: "File:A.jpg", index: 1, description: "A <b>beach</b> at dawn" }),
      fixturePage({ pageTitle: "File:Sunny_day_at_the_park.jpg", index: 2, extmetadata: false }),
    ]));
    expect(photos.map((p) => p.title)).toEqual(["A beach at dawn", "Sunny day at the park"]);
    expect(photos.every((p) => p.author === null && p.license === null)).toBe(true);
  });

  it("SVG、其他非照片格式與太小的圖都丟掉", () => {
    const photos = parseCommonsPhotos(payload([
      fixturePage({ pageTitle: "File:Vector.svg", index: 1, mime: "image/svg+xml" }),
      fixturePage({ pageTitle: "File:Video.webm", index: 2, mime: "video/webm" }),
      fixturePage({ pageTitle: "File:Tiny.jpg", index: 3, width: 320 }),
      fixturePage({ pageTitle: "File:Good.png", index: 4, mime: "image/png" }),
    ]));
    expect(photos.map((p) => p.title)).toEqual(["Good"]);
  });

  it("依 generator 的 index 排序，最多 6 張", () => {
    const pages = [9, 3, 1, 7, 2, 5, 4, 8].map((index) => fixturePage({ pageTitle: `File:P${index}.jpg`, index }));
    const photos = parseCommonsPhotos(payload(pages));
    expect(photos).toHaveLength(MAX_PHOTOS);
    expect(photos.map((p) => p.title)).toEqual(["P1", "P2", "P3", "P4", "P5", "P7"]);
  });

  it("空的或壞掉的回應回空陣列（不補、不猜）", () => {
    expect(parseCommonsPhotos({})).toEqual([]);
    expect(parseCommonsPhotos({ query: { pages: [] } })).toEqual([]);
    expect(parseCommonsPhotos({ query: { pages: [{ title: "File:No info.jpg" }] } })).toEqual([]);
    expect(parseCommonsPhotos(null)).toEqual([]);
  });

  it("MediaWiki 的錯誤格式：成功的回應沒有 error，擋流量與故障的 code 歸 503", () => {
    expect(commonsApiError(payload([fixturePage({ pageTitle: "File:A.jpg", index: 1 })]))).toBeNull();
    expect(commonsApiError({ query: { pages: [] } })).toBeNull();
    expect(commonsApiError(null)).toBeNull();
    expect(commonsApiError({ error: { code: "MaxLag", info: "SIMULATED" } })).toEqual({ code: "MaxLag", status: 503 });
    expect(commonsApiError({ error: { code: "internal_api_error_ReadOnlyError" } })).toEqual({ code: "internal_api_error_ReadOnlyError", status: 503 });
    expect(commonsApiError({ error: { code: "badvalue" } })).toEqual({ code: "badvalue", status: 502 });
    expect(commonsApiError({ error: {} })).toEqual({ code: "", status: 502 });
    // 錯誤的回應裡本來就沒有 pages：解析本身仍回空陣列，分類由 commonsApiError 負責。
    expect(parseCommonsPhotos({ error: { code: "ratelimited" } })).toEqual([]);
  });

  it("純文字化與檔名標題的邊界", () => {
    expect(plainText("  <p>one</p>\n<p>two</p> ")).toBe("one two");
    expect(plainText("&#39;quoted&#x27;")).toBe("'quoted'");
    expect(titleFromFileName("File:Some_photo.JPEG")).toBe("Some photo");
  });
});

describe("FIXTURE: 核心的照片查詢", () => {
  const images = { registerImage: (url: string) => `id-${url.length}` };

  it("先用英文查詢詞；沒有結果才用原本的查詢詞", async () => {
    const urls: string[] = [];
    const headers: Record<string, string>[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      headers.push((init?.headers ?? {}) as Record<string, string>);
      urls.push(String(input));
      const empty = urls.length === 1;
      return new Response(JSON.stringify(empty ? { query: { pages: [] } } : payload([fixturePage({ pageTitle: "File:Dog.jpg", index: 1 })])), { status: 200 });
    });
    const search = new PhotoSearch({ images, fetch: fetchMock as unknown as typeof fetch });
    const result = await search.search("黃金獵犬", "golden retriever");
    expect(urls[0]).toContain("golden+retriever");
    expect(decodeURIComponent(urls[1]!)).toContain("黃金獵犬");
    expect(result.photos.map((p) => p.n)).toEqual([1]);
    expect(result.photos[0]!.imageId).toMatch(/^id-\d+$/);
    expect(headers[0]).toMatchObject({ "User-Agent": WIKIMEDIA_USER_AGENT });
  });

  it("沒有找到照片時回空陣列（不是錯誤）", async () => {
    const search = new PhotoSearch({ images, fetch: (async () => new Response(JSON.stringify({ query: { pages: [] } }), { status: 200 })) as unknown as typeof fetch });
    await expect(search.search("nothing here")).resolves.toEqual({ ok: true, query: "nothing here", photos: [] });
  });

  it("429 與 5xx 都是「照片來源暫時無法使用」（503）", async () => {
    for (const status of [429, 500, 503]) {
      const search = new PhotoSearch({ images, fetch: (async () => new Response("rate limited", { status })) as unknown as typeof fetch });
      await expect(search.search("cat")).rejects.toMatchObject({ status: 503, message: expect.stringContaining("照片來源暫時無法使用") });
    }
  });

  it("連線中斷算 503；中止（逾時）算 504", async () => {
    const search = new PhotoSearch({ images, fetch: (async () => { throw new Error("socket hang up"); }) as unknown as typeof fetch });
    await expect(search.search("cat")).rejects.toMatchObject({ status: 503 });
    // 真正的逾時是 15 秒；測試用已經中止的 signal 走同一條路徑（PHOTO_SEARCH_TIMEOUT_MS 的 signal 也是這樣中止）。
    const aborted = new PhotoSearch({ images, fetch: (async () => { throw new Error("aborted"); }) as unknown as typeof fetch });
    const controller = new AbortController();
    controller.abort();
    await expect(aborted.search("cat", null, controller.signal)).rejects.toMatchObject({ status: 504 });
  });

  it("HTTP 200 加 {\"error\":{code}} 不是「沒有找到照片」：擋流量與故障算 503，其餘算 502", async () => {
    for (const code of ["ratelimited", "maxlag", "readonly", "internal_api_error_DBQueryError"]) {
      const search = new PhotoSearch({ images, fetch: (async () => new Response(JSON.stringify({ error: { code, info: "SIMULATED" } }), { status: 200 })) as unknown as typeof fetch });
      await expect(search.search("cat")).rejects.toMatchObject({ status: 503, message: `照片來源暫時無法使用（${code}）。` });
    }
    for (const code of ["badvalue", "unknown_action"]) {
      const search = new PhotoSearch({ images, fetch: (async () => new Response(JSON.stringify({ error: { code } }), { status: 200 })) as unknown as typeof fetch });
      await expect(search.search("cat")).rejects.toMatchObject({ status: 502, message: `找照片失敗（${code}）。` });
    }
  });

  it("英文查詢詞那一次回 API 錯誤時就照實報，不會再用原查詢詞當成沒有結果", async () => {
    const terms: string[] = [];
    const search = new PhotoSearch({
      images,
      fetch: (async (input: string | URL | Request) => {
        terms.push(String(input));
        return new Response(JSON.stringify({ error: { code: "ratelimited" } }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    await expect(search.search("黃金獵犬", "golden retriever")).rejects.toMatchObject({ status: 503 });
    expect(terms).toHaveLength(1);
  });

  it("讀內容讀到一半逾時算 504，不算「回應不是 JSON」", async () => {
    const controller = new AbortController();
    const search = new PhotoSearch({
      images,
      fetch: (async () => ({
        status: 200,
        ok: true,
        json: async () => {
          controller.abort();
          throw new Error("The operation was aborted");
        },
      })) as unknown as typeof fetch,
    });
    await expect(search.search("cat", null, controller.signal)).rejects.toMatchObject({ status: 504, message: "找照片逾時（15 秒）。" });
  });

  it("空的查詢內容被擋下", async () => {
    const search = new PhotoSearch({ images, fetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch });
    await expect(search.search("   ")).rejects.toBeInstanceOf(PhotoSearchError);
  });
});

describe("FIXTURE: 來源頁的代表圖（og:image）", () => {
  const page = "https://news.example.com/story/123?utm_source=x";

  it("og:image 優先於 twitter:image；屬性順序不拘", () => {
    const html = '<head><meta name="twitter:image" content="https://cdn.example.com/t.jpg"><meta content="https://cdn.example.com/og.jpg" property="og:image"></head>';
    expect(extractPageImage(html, page)).toBe("https://cdn.example.com/og.jpg");
  });

  it("只有 twitter:image 時用它（property 或 name 都認）", () => {
    expect(extractPageImage('<meta property="twitter:image:src" content="https://cdn.example.com/t.jpg">', page)).toBe("https://cdn.example.com/t.jpg");
    expect(extractPageImage("<meta name='twitter:image' content='https://cdn.example.com/n.jpg'>", page)).toBe("https://cdn.example.com/n.jpg");
  });

  it("相對網址依頁面網址解析，實體還原", () => {
    expect(extractPageImage('<meta property="og:image" content="/img/a.jpg?w=1&amp;h=2">', page)).toBe("https://news.example.com/img/a.jpg?w=1&h=2");
    expect(extractPageImage('<meta property="og:image" content="//cdn.example.com/p.jpg">', page)).toBe("https://cdn.example.com/p.jpg");
  });

  it("沒有代表圖、壞掉的網址或非 http(s) 都回 null（不找替代圖）", () => {
    expect(extractPageImage("<html><head><title>no image</title></head></html>", page)).toBeNull();
    expect(extractPageImage('<meta property="og:image" content="">', page)).toBeNull();
    expect(extractPageImage('<meta property="og:image" content="data:image/png;base64,AAAA">', page)).toBeNull();
    expect(extractPageImage('<meta property="og:image" content="javascript:alert(1)">', page)).toBeNull();
  });
});

describe("交回模型的內容：模型看不到圖", () => {
  const photo = { n: 3, title: "Golden retriever", author: "Jane Doe", license: "CC BY 4.0", source: "Wikimedia Commons" as const, pageUrl: "https://commons.wikimedia.org/wiki/File:A.jpg", imageId: "abc", width: 1280, height: 853 };

  it("search_photos 回張數與編號標題，並要求不要描述畫面", () => {
    const out = photoSearchToolOutput({ query: "黃金獵犬", photos: [{ ...photo, n: 1 }, { ...photo, n: 2 }] }, true);
    expect(out.ok).toBe(true);
    expect(out.count).toBe(2);
    expect(String(out.next)).toContain("找到 2 張");
    expect(String(out.next)).toContain("看不到圖片內容");
    expect(String(out.next)).toContain("畫面已排出");
  });

  it("畫面沒有顯示時不能說「畫面已顯示」", () => {
    const out = photoSearchToolOutput({ query: "cat", photos: [{ ...photo, n: 1 }] }, false);
    expect(String(out.next)).toContain("畫面沒有顯示照片");
    expect(String(out.next)).not.toContain("畫面已排出");
  });

  it("沒有照片時 ok 是 false", () => {
    expect(photoSearchToolOutput({ query: "cat", photos: [] }, false)).toEqual({ ok: false, error: "沒有找到照片" });
  });

  it("選了一張：只給標題、作者、授權與來源", () => {
    const out = photoPickToolOutput(photo, true);
    expect(out).toMatchObject({ ok: true, n: 3, title: "Golden retriever", author: "Jane Doe", license: "CC BY 4.0", source: "Wikimedia Commons" });
    expect(out).not.toHaveProperty("imageId");
    expect(String(out.next)).toContain("看不到圖片內容");
  });
});
