// 即時語音找照片（George 2026-12-20）：使用者明確要照片時，核心向 Wikimedia Commons 查最多 6 張真實照片，
// 畫面排成 3×2 編號方格，使用者說「第三張」放大那一張。這個檔只有資料形狀與純函式（解析 Commons 的回應、
// 取出來源頁的代表圖、交回模型的內容），不呼叫網路、不猜內容，也不產生任何圖。

/** Commons 查詢的總時限（含重試英文查詢詞）。 */
export const PHOTO_SEARCH_TIMEOUT_MS = 15_000;
/** 畫面一次最多 6 張（3 欄 × 2 列）。 */
export const MAX_PHOTOS = 6;
/** 向 Commons 要幾筆（過濾 mime 與尺寸後才取前 6 張）。 */
export const COMMONS_SEARCH_LIMIT = 12;
/** 最小寬度（原圖）：太小的圖在 18 吋螢幕上看不清楚。 */
export const MIN_PHOTO_WIDTH = 400;
/** 畫面用的縮圖寬度（Commons 代為縮圖）。 */
export const PHOTO_THUMB_WIDTH = 1280;

const MAX_TITLE_CHARS = 60;
const MAX_AUTHOR_CHARS = 40;

/**
 * Wikimedia 的 API 禮節要求可辨識的 User-Agent（不放個人信箱，只放專案與 repo）。
 * https://meta.wikimedia.org/wiki/User-Agent_policy
 */
export const WIKIMEDIA_USER_AGENT = "Nous-prototype/0.1 (+https://github.com/pcpcchen-coder/AIOS)";

export const COMMONS_API = "https://commons.wikimedia.org/w/api.php";

/** 只接受這些點陣格式；SVG 一律排除（CSP 不允許、而且不是照片）。 */
const PHOTO_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/** 畫面顯示的一張照片。imageId 是核心影像代理的不透明代號（頁面的 CSP 不允許外部圖片）。 */
export interface SearchPhoto {
  /** 1 到 MAX_PHOTOS。 */
  n: number;
  title: string;
  /** null：Commons 沒有記作者（畫面依介面語言顯示「作者不明」）。 */
  author: string | null;
  license: string | null;
  source: "Wikimedia Commons";
  /** Commons 的檔案說明頁（授權與作者的出處）。 */
  pageUrl: string;
  imageId: string;
  width: number;
  height: number;
}

export type PhotoSearchResult = { ok: true; query: string; photos: SearchPhoto[] };

/** Commons 回應解析出來的一張照片，還沒有編號與代理代號。 */
export type CommonsPhoto = Omit<SearchPhoto, "n" | "imageId"> & { imageUrl: string };

/**
 * Commons 的查詢網址。gsrnamespace=6 只搜檔案、filetype:bitmap 排除 SVG 與影片；
 * generator=search 的結果帶 index（相關程度的順序），排序依它。
 */
export function commonsSearchUrl(query: string): string {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrnamespace: "6",
    gsrsearch: `${query} filetype:bitmap`,
    gsrlimit: String(COMMONS_SEARCH_LIMIT),
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: String(PHOTO_THUMB_WIDTH),
    iiextmetadatafilter: "Artist|LicenseShortName|ImageDescription|ObjectName",
  });
  return `${COMMONS_API}?${params.toString()}`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTML 實體還原（Commons 的 extmetadata 是 HTML 片段）。 */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** 去掉標籤、還原實體、收斂空白：Commons 的作者欄常是 `<a href="…">名字</a>`。 */
export function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 檔名當標題：去掉 `File:` 前綴與副檔名，底線換空白。 */
export function titleFromFileName(fileTitle: string): string {
  return fileTitle.replace(/^(File|Image|檔案|文件):/i, "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/_/g, " ").trim();
}

interface CommonsPage {
  title?: unknown;
  index?: unknown;
  imageinfo?: unknown;
}

function metaValue(extmetadata: unknown, key: string): string {
  const field = (extmetadata as Record<string, unknown> | null | undefined)?.[key];
  const value = (field as { value?: unknown } | null | undefined)?.value;
  return typeof value === "string" ? plainText(value) : "";
}

/**
 * Commons 的回應 → 照片清單。只留 PHOTO_MIME、原圖寬度至少 MIN_PHOTO_WIDTH 的檔案，依 generator 的 index 排序，
 * 最多 MAX_PHOTOS 張。標題取 ObjectName，沒有就取 ImageDescription，再沒有就用檔名；作者取 Artist（沒有為 null）。
 * 解析不出任何照片時回空陣列（不補、不猜）。
 */
export function parseCommonsPhotos(payload: unknown): CommonsPhoto[] {
  const pages = (payload as { query?: { pages?: unknown } } | null | undefined)?.query?.pages;
  if (!Array.isArray(pages)) return [];
  const kept: { photo: CommonsPhoto; index: number }[] = [];
  for (const raw of pages as CommonsPage[]) {
    if (!raw || typeof raw !== "object") continue;
    const info = Array.isArray(raw.imageinfo) ? (raw.imageinfo[0] as Record<string, unknown> | undefined) : undefined;
    if (!info) continue;
    const mime = typeof info.mime === "string" ? info.mime.toLowerCase() : "";
    if (!PHOTO_MIME.has(mime)) continue;
    const width = typeof info.width === "number" ? info.width : 0;
    const height = typeof info.height === "number" ? info.height : 0;
    if (width < MIN_PHOTO_WIDTH) continue;
    const imageUrl = typeof info.thumburl === "string" ? info.thumburl : typeof info.url === "string" ? info.url : "";
    const pageUrl = typeof info.descriptionurl === "string" ? info.descriptionurl : "";
    if (!/^https:\/\//i.test(imageUrl) || !/^https?:\/\//i.test(pageUrl)) continue;
    const fileTitle = typeof raw.title === "string" ? raw.title : "";
    const named = metaValue(info.extmetadata, "ObjectName") || metaValue(info.extmetadata, "ImageDescription") || titleFromFileName(fileTitle);
    const author = metaValue(info.extmetadata, "Artist");
    const license = metaValue(info.extmetadata, "LicenseShortName");
    kept.push({
      index: typeof raw.index === "number" ? raw.index : Number.MAX_SAFE_INTEGER,
      photo: {
        title: clip(named, MAX_TITLE_CHARS) || titleFromFileName(fileTitle),
        author: author ? clip(author, MAX_AUTHOR_CHARS) : null,
        license: license || null,
        source: "Wikimedia Commons",
        pageUrl,
        imageUrl,
        width: typeof info.thumbwidth === "number" ? info.thumbwidth : width,
        height: typeof info.thumbheight === "number" ? info.thumbheight : height,
      },
    });
  }
  kept.sort((a, b) => a.index - b.index);
  return kept.slice(0, MAX_PHOTOS).map((k) => k.photo);
}

/**
 * MediaWiki 回報錯誤時 HTTP 狀態仍是 200，錯誤放在 `{"error":{"code":…}}`：不先看它就會把擋流量與故障
 * 當成「沒有找到照片」。這幾個 code 是對方暫時擋流量或故障（照片來源暫時無法使用，503），其餘是請求本身的問題（502）。
 * https://www.mediawiki.org/wiki/API:Errors_and_warnings
 */
const COMMONS_UNAVAILABLE_CODE = /^(ratelimited|maxlag|readonly|internal_api_error)/;

/** Commons 回應裡的 API 錯誤；沒有錯誤時回 null。 */
export function commonsApiError(payload: unknown): { code: string; status: number } | null {
  const error = (payload as { error?: unknown } | null | undefined)?.error;
  if (!error || typeof error !== "object") return null;
  const raw = (error as { code?: unknown }).code;
  const code = typeof raw === "string" ? raw.trim() : "";
  return { code, status: COMMONS_UNAVAILABLE_CODE.test(code.toLowerCase()) ? 503 : 502 };
}

// ---- 來源頁的代表圖（og:image）----

/** 讀來源頁 HTML 時最多讀這麼多（代表圖的 meta 都在 <head>）。 */
export const PAGE_IMAGE_READ_LIMIT = 512 * 1024;
/** 讀來源頁 HTML 的時限：語音回答不能等它。 */
export const PAGE_IMAGE_TIMEOUT_MS = 4_000;

const IMAGE_META_KEYS = ["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"];

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-z_:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    out[m[1]!.toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
  }
  return out;
}

/**
 * 來源頁的代表圖：og:image，沒有就 twitter:image。屬性順序不拘（content 可能寫在 property 之前），
 * property 與 name 都看；相對網址依頁面網址解析。找不到或不是 http(s) 時回 null（不找替代圖）。
 */
export function extractPageImage(html: string, pageUrl: string): string | null {
  const found = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(m[0]);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (!IMAGE_META_KEYS.includes(key) || !attrs.content) continue;
    if (!found.has(key)) found.set(key, attrs.content.trim());
  }
  for (const key of IMAGE_META_KEYS) {
    const value = found.get(key);
    if (!value) continue;
    try {
      const url = new URL(value, pageUrl);
      if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
    } catch {
      // 壞掉的網址：當作沒有代表圖。
    }
  }
  return null;
}

// ---- 交回語音模型的內容 ----

/** 模型看不到圖：只能說張數、標題與作者，不能描述畫面內容。 */
const NO_VISION_NOTE = "你看不到圖片內容，只能說標題與作者，不要描述照片裡有什麼。";

// 一張都沒有的時候畫面走的是失敗畫面（SEARCH_ERROR_TEXT.no_photos），控制器也不會留下空的照片結果，
// 所以「還沒有結果」只有 SEARCH_ERRORS.none 一種說法（照片沒有自己的版本）。
export const PHOTO_ERRORS = { outOfRange: "沒有這一張" } as const;

/** search_photos 交回模型的內容：張數與編號標題；shown 為 false 時不能說「畫面已顯示」。 */
export function photoSearchToolOutput(result: Pick<PhotoSearchResult, "query" | "photos">, shown: boolean): Record<string, unknown> {
  const list = result.photos.map(({ n, title, author }) => ({ n, title, author }));
  if (!result.photos.length) return { ok: false, error: "沒有找到照片" };
  const ask = `說「找到 ${result.photos.length} 張」，再問使用者要放大第幾張；使用者選了之後呼叫 show_search_result，index 填那個編號。${NO_VISION_NOTE}`;
  return { ok: true, query: result.query, count: result.photos.length, photos: list, next: shown ? `畫面已排出編號的照片。${ask}` : `畫面沒有顯示照片，用說的告訴使用者。${ask}` };
}

/** show_search_result 選了一張照片時交回模型的內容。 */
export function photoPickToolOutput(photo: SearchPhoto, shown: boolean): Record<string, unknown> {
  const say = `用一句話說標題與作者（作者是 null 時說作者不明），不要念授權或網址。${NO_VISION_NOTE}`;
  return {
    ok: true,
    n: photo.n,
    title: photo.title,
    author: photo.author,
    license: photo.license,
    source: photo.source,
    next: shown ? `畫面已放大這一張。${say}` : `畫面沒有顯示這一張，用說的告訴使用者。${say}`,
  };
}
