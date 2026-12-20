// 即時語音找照片（George 2026-12-20）：查 Wikimedia Commons（免費、不需要金鑰），回最多 6 張真實照片。
// 只在本機核心執行；圖片本身由 server/image-proxy.ts 代為取回（頁面的 CSP 不允許外部圖片）。
// 不產生圖、不描述內容：標題、作者與授權都照 Commons 的 extmetadata，沒有就說沒有。

import {
  commonsApiError,
  commonsSearchUrl,
  MAX_PHOTOS,
  parseCommonsPhotos,
  PHOTO_SEARCH_TIMEOUT_MS,
  WIKIMEDIA_USER_AGENT,
  type CommonsPhoto,
  type PhotoSearchResult,
  type SearchPhoto,
} from "../shared/photo-search.ts";
import type { ImageProxy } from "./image-proxy.ts";

export class PhotoSearchError extends Error {
  constructor(message: string, readonly status: number, options?: ErrorOptions) {
    super(message, options);
  }
}

export interface PhotoSearchOptions {
  images: Pick<ImageProxy, "registerImage">;
  fetch?: typeof fetch;
}

export class PhotoSearch {
  private readonly fetch: typeof fetch;

  constructor(private readonly options: PhotoSearchOptions) {
    this.fetch = options.fetch ?? fetch;
  }

  /**
   * 查照片。Commons 的搜尋對英文最準，所以有 queryEn 時先用它，沒有結果才用原本的查詢詞。
   * 整個 PHOTO_SEARCH_TIMEOUT_MS 涵蓋兩次查詢。沒有找到照片時回空陣列（不是錯誤，畫面另外顯示「沒有找到照片」）。
   */
  async search(query: string, queryEn?: string | null, signal?: AbortSignal): Promise<PhotoSearchResult> {
    const q = query.trim();
    if (!q) throw new PhotoSearchError("缺少查詢內容。", 400);
    const deadline = AbortSignal.timeout(PHOTO_SEARCH_TIMEOUT_MS);
    const terms = [queryEn?.trim(), q].filter((term): term is string => !!term);
    let found: CommonsPhoto[] = [];
    for (const term of terms) {
      found = parseCommonsPhotos(await this.query(term, signal ? AbortSignal.any([signal, deadline]) : deadline));
      if (found.length) break;
    }
    const photos: SearchPhoto[] = found.slice(0, MAX_PHOTOS).map(({ imageUrl, ...photo }, i) => ({
      ...photo,
      n: i + 1,
      imageId: this.options.images.registerImage(imageUrl),
    }));
    return { ok: true, query: q, photos };
  }

  private async query(term: string, signal: AbortSignal): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetch(commonsSearchUrl(term), { headers: { "User-Agent": WIKIMEDIA_USER_AGENT, Accept: "application/json" }, signal });
    } catch (err) {
      if (signal.aborted) throw timedOut(err);
      throw new PhotoSearchError("找照片失敗：連不上 Wikimedia Commons。", 503, { cause: err });
    }
    // 429 是 Wikimedia 的速率限制（雲端容器常遇到）；5xx 是對方暫時故障。兩者都照實說「照片來源暫時無法使用」。
    if (res.status === 429 || res.status >= 500) throw new PhotoSearchError(`照片來源暫時無法使用（HTTP ${res.status}）。`, 503);
    if (!res.ok) throw new PhotoSearchError(`找照片失敗（HTTP ${res.status}）。`, 502);
    let payload: unknown;
    try {
      payload = await res.json();
    } catch (err) {
      // 讀內容讀到一半逾時也會從這裡出來：先看 signal，不然會說成「回應不是 JSON」。
      if (signal.aborted) throw timedOut(err);
      throw new PhotoSearchError("照片來源的回應不是 JSON。", 502, { cause: err });
    }
    const apiError = commonsApiError(payload);
    if (apiError) {
      const code = apiError.code || "unknown";
      throw new PhotoSearchError(apiError.status === 503 ? `照片來源暫時無法使用（${code}）。` : `找照片失敗（${code}）。`, apiError.status);
    }
    return payload;
  }
}

function timedOut(cause: unknown): PhotoSearchError {
  return new PhotoSearchError(`找照片逾時（${PHOTO_SEARCH_TIMEOUT_MS / 1000} 秒）。`, 504, { cause });
}
