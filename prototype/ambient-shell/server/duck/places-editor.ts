import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DUCK_PLACES_PATH, type DuckPlaceName, type DuckPlacesPageView, type DuckPlacesSaveResult, type DuckReportedPlaces, PLACE_ID } from "../../shared/duck-places.ts";
import { writeAtomic } from "../fs-atomic.ts";
import type { AckMessage } from "../../shared/duck-link.ts";
import type { DuckLink } from "./link.ts";
import { checkDuckPlaces, DUCK_PLACES_FILE } from "./places.ts";

/** 完整網址（含鑰匙）的檔名，放在 configDir，0600。 */
export const DUCK_PLACES_URL_FILE = "duck-places-page.url";

/**
 * 地點叫法編輯頁的後端。叫法是家人對房間的真實稱呼：只讀寫 `<configDir>/duck-places.json`，不寫 log、不進 trace，
 * 錯誤訊息也不帶內容。
 *
 * 為什麼要鑰匙：核心只聽 127.0.0.1，但鴨子是經 SSH 反向通道連到同一個埠，Pi 上的任何程式看起來都像本機。
 * 每次啟動產生一把隨機鑰匙，只寫進這台 Mac 設定目錄裡的 0600 檔；讀和寫叫法都要帶它。
 */
export class DuckPlacesEditor {
  private readonly key = randomBytes(32).toString("base64url");
  private readonly path: string;

  constructor(private readonly options: { dir: string; isText: (text: unknown) => boolean; link: Pick<DuckLink, "sendCommand">; ackTimeoutMs?: number }) {
    this.path = join(options.dir, DUCK_PLACES_FILE);
  }

  /** 寫出這次啟動的網址，回檔案路徑（鑰匙不進 log）。鑰匙放 # 後面：瀏覽器不會把它送進請求網址。 */
  writeUrl(port: number): string {
    const file = join(this.options.dir, DUCK_PLACES_URL_FILE);
    writeAtomic(file, `http://127.0.0.1:${port}${DUCK_PLACES_PATH}#${this.key}\n`, { mode: 0o600, chmodTemp: true, mkdir: 0o700, removeTempOnError: true });
    return file;
  }

  allowed(key: unknown): boolean {
    if (typeof key !== "string") return false;
    const digest = (text: string) => createHash("sha256").update(text).digest();
    return timingSafeEqual(digest(key), digest(this.key));
  }

  async view(): Promise<DuckPlacesPageView> {
    const duck = await this.reported();
    const { file, revision, places } = this.read();
    return { file, revision, places, problems: checkDuckPlaces(places, this.options.isText), duck };
  }

  /** null＝body 的形狀不對。不合格就整份不存。 */
  save(body: Record<string, unknown>): DuckPlacesSaveResult | null {
    const places = entries(body);
    if (!places || typeof body.revision !== "string") return null;
    const problems = checkDuckPlaces(places, this.options.isText);
    if (problems.length) return { ok: false, why: "invalid", problems };
    const now = this.read();
    // 看不懂的檔案不蓋掉：裡面可能有使用者手打、只差一個逗號的內容。
    if (now.file === "unreadable") return { ok: false, why: "unreadable" };
    if (now.revision !== body.revision) return { ok: false, why: "changed" };
    const text = `${JSON.stringify({ places }, null, 2)}\n`;
    writeAtomic(this.path, text, { mode: 0o600, chmodTemp: true, mkdir: 0o700, removeTempOnError: true });
    return { ok: true, revision: revisionOf(text) };
  }

  private read(): Pick<DuckPlacesPageView, "file" | "revision" | "places"> {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT" ? { file: "missing", revision: "missing", places: [] } : { file: "unreadable", revision: "unreadable", places: [] };
    }
    try {
      const places = entries(JSON.parse(text));
      if (places) return { file: "ok", revision: revisionOf(text), places };
    } catch {
      // 不是 JSON
    }
    return { file: "unreadable", revision: revisionOf(text), places: [] };
  }

  private async reported(): Promise<DuckReportedPlaces> {
    // 平常很快；鴨子剛換地圖後的第一次要等它在背景讀完，所以比一般指令等得久。
    const outcome = await this.options.link.sendCommand("places", undefined, { ttlMs: 5_000, ackTimeoutMs: this.options.ackTimeoutMs ?? 6_000 });
    if (outcome.kind === "not_sent") return { status: outcome.why === "not_connected" ? "disconnected" : "failed" };
    if (outcome.kind === "link_lost") return { status: "disconnected" };
    if (outcome.kind !== "ack") return { status: "slow" };
    if (outcome.ack.status !== "accepted") {
      const cause = (outcome.ack as AckMessage & { cause?: unknown }).cause;
      if (cause === "places_off" || cause === "navigation_off") return { status: "off" };
      if (cause === "map_unreadable") return { status: "map_unreadable" };
      if (cause === "places_timeout") return { status: "slow" };
      return { status: outcome.ack.reason === "unsupported" ? "unsupported" : "failed" };
    }
    const list = (outcome.ack.data as { places?: unknown } | undefined)?.places;
    if (!Array.isArray(list)) return { status: "bad_answer" };
    // duckd 回 { id }（Open_Duck_Mini #342）；其他欄位不看。有一筆不合格就整份不用，不挑著列。
    const ids = list.map((p: unknown) => (p && typeof p === "object" ? (p as { id?: unknown }).id : null));
    if (!ids.every((id): id is string => typeof id === "string" && PLACE_ID.test(id))) return { status: "bad_answer" };
    return { status: "ok", ids: [...new Set(ids)], mock: (outcome.ack.data as { mock?: unknown }).mock === true };
  }
}

const revisionOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** 只看形狀（id 是字串、names 是字串陣列）；內容合不合規則由 checkDuckPlaces 說。 */
function entries(raw: unknown): DuckPlaceName[] | null {
  const list = raw && typeof raw === "object" ? (raw as { places?: unknown }).places : null;
  if (!Array.isArray(list)) return null;
  const out: DuckPlaceName[] = [];
  for (const item of list as unknown[]) {
    const it = item as { id?: unknown; names?: unknown } | null;
    if (!it || typeof it !== "object" || typeof it.id !== "string" || !Array.isArray(it.names) || !it.names.every((n) => typeof n === "string")) return null;
    out.push({ id: it.id, names: [...(it.names as string[])] });
  }
  return out;
}
