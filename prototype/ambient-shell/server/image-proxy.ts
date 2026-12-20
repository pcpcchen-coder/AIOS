// 外部圖片的本機代理（George 2026-12-20）。頁面的 CSP 是 img-src 'self' data: blob:（server/page-headers.ts），
// 外部圖片不能直接載入，所以照片與來源頁代表圖都經 GET /api/realtime/image?id=… 由核心取回。
// 代理只認「核心自己發出去的代號」：代號是隨機 128 bit、最多 300 筆、30 分鐘過期，其他一律 404，
// 所以頁面（或任何人）不能拿它當成任意網路請求的跳板。

import { randomBytes } from "node:crypto";
import { extractPageImage, PAGE_IMAGE_READ_LIMIT, PAGE_IMAGE_TIMEOUT_MS, WIKIMEDIA_USER_AGENT } from "../shared/photo-search.ts";

/** 代號與來源頁網址各自的上限（LRU：超過就丟最久沒用到的）。 */
export const IMAGE_REGISTRY_MAX = 300;
export const IMAGE_REGISTRY_TTL_MS = 30 * 60_000;
/** 取圖的時限與大小上限。 */
export const IMAGE_FETCH_TIMEOUT_MS = 10_000;
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const IMAGE_MAX_REDIRECTS = 3;
/** 回給頁面的快取時間（私人快取；和 TTL 一致）。 */
export const IMAGE_CACHE_CONTROL = "private, max-age=1800";

export class ImageProxyError extends Error {
  constructor(message: string, readonly status: number, options?: ErrorOptions) {
    super(message, options);
  }
}

export interface ImageBody {
  contentType: string;
  body: Buffer;
}

interface ImageProxyOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

/** 代號 → 網址（LRU＋TTL）。 */
class Registry<V> {
  private readonly map = new Map<string, { value: V; at: number }>();

  constructor(private readonly now: () => number, private readonly max = IMAGE_REGISTRY_MAX) {}

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, { value, at: this.now() });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  get(key: string): V | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (this.now() - entry.at > IMAGE_REGISTRY_TTL_MS) {
      this.map.delete(key);
      return null;
    }
    // 讀過的排到最後（超過上限時丟最久沒用到的那一筆）。過期時間仍從登記時算，讀取不會延長它。
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  get size(): number {
    return this.map.size;
  }
}

export class ImageProxy {
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly images: Registry<string>;
  /** 網址 → 已經發出去的代號（同一張圖再登記時不另外發代號，免得 300 筆的位子被同一張圖佔掉）。 */
  private readonly imageIds: Registry<string>;
  private readonly pages: Registry<true>;

  constructor(options: ImageProxyOptions = {}) {
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.images = new Registry<string>(this.now);
    this.imageIds = new Registry<string>(this.now);
    this.pages = new Registry<true>(this.now);
  }

  /** 登記一個核心自己查到的圖片網址，回傳頁面要用的代號；同一個網址回同一個代號。 */
  registerImage(url: string): string {
    const known = this.imageIds.get(url);
    // 反查表可能先被丟掉或過期，所以要回頭確認那個代號現在還指著同一個網址。
    if (known && this.images.get(known) === url) return known;
    const id = randomBytes(16).toString("hex");
    this.images.set(id, url);
    this.imageIds.set(url, id);
    return id;
  }

  /** 登記一則查詢結果的來源頁網址：之後頁面才能請核心去抓它的代表圖。 */
  registerPage(url: string): void {
    this.pages.set(pageKey(url), true);
  }

  hasPage(url: string): boolean {
    return this.pages.get(pageKey(url)) === true;
  }

  /** 診斷用（測試與設定頁都沒有用到實際網址）。 */
  get counts(): { images: number; pages: number } {
    return { images: this.images.size, pages: this.pages.size };
  }

  /** 代號 → 真的把圖抓回來。未知代號、非圖片、SVG、過大或逾時都丟 ImageProxyError。 */
  async image(id: string): Promise<ImageBody> {
    const url = /^[0-9a-f]{32}$/.test(id) ? this.images.get(id) : null;
    if (!url) throw new ImageProxyError("找不到這張圖片", 404);
    return this.download(url);
  }

  /**
   * 來源頁的代表圖：只接受核心自己從查詢結果登記過的網址，讀 HTML 的開頭找 og:image／twitter:image，
   * 找到就登記成代理代號。沒有代表圖、抓不到或不是圖片時回 null（代表圖只是裝飾，不顯示錯誤）。
   */
  async pageImage(pageUrl: string): Promise<string | null> {
    if (!this.hasPage(pageUrl)) throw new ImageProxyError("這個網址不是這次查詢的來源", 404);
    let html: string;
    try {
      const res = await this.fetch(pageUrl, {
        redirect: "follow",
        headers: { "User-Agent": WIKIMEDIA_USER_AGENT, Accept: "text/html" },
        signal: AbortSignal.timeout(PAGE_IMAGE_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const type = res.headers.get("content-type") ?? "";
      if (type && !/^text\/html|^application\/xhtml/i.test(type.trim())) return null;
      html = await readText(res, PAGE_IMAGE_READ_LIMIT);
    } catch {
      return null;
    }
    const image = extractPageImage(html, pageUrl);
    return image ? this.registerImage(image) : null;
  }

  /** 最多跟 IMAGE_MAX_REDIRECTS 次轉址（fetch 的 follow 無法限制次數，所以自己跟）。 */
  private async download(url: string): Promise<ImageBody> {
    let target = url;
    for (let hop = 0; hop <= IMAGE_MAX_REDIRECTS; hop++) {
      const res = await this.request(target);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        if (!location) throw new ImageProxyError("圖片來源沒有給轉址位置", 502);
        if (hop === IMAGE_MAX_REDIRECTS) throw new ImageProxyError("圖片來源轉址太多次", 502);
        target = new URL(location, target).toString();
        continue;
      }
      if (!res.ok) throw new ImageProxyError(`圖片來源回應 ${res.status}`, 502);
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!contentType.startsWith("image/") || contentType === "image/svg+xml") {
        await res.body?.cancel().catch(() => undefined);
        throw new ImageProxyError("來源回的不是圖片", 502);
      }
      const declared = Number(res.headers.get("content-length") ?? NaN);
      if (Number.isFinite(declared) && declared > IMAGE_MAX_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        throw new ImageProxyError("圖片太大", 502);
      }
      return { contentType, body: await readBytes(res, IMAGE_MAX_BYTES) };
    }
    throw new ImageProxyError("圖片來源轉址太多次", 502);
  }

  private async request(url: string): Promise<Response> {
    try {
      return await this.fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": WIKIMEDIA_USER_AGENT, Accept: "image/*" },
        signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new ImageProxyError("抓不到這張圖片", 504, { cause: err });
    }
  }
}

/** 比對來源頁網址時忽略 # 與結尾斜線（頁面送回來的是結果裡的那一個網址）。 */
function pageKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return url;
  }
}

/** 超過上限就中止（不是讀完再判斷）。 */
async function readBytes(res: Response, limit: number): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) throw new ImageProxyError("圖片來源沒有內容", 502);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new ImageProxyError("圖片太大", 502);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function readText(res: Response, limit: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (total >= limit) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return text;
}
