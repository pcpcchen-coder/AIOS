import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_DUCK_PLACES, MAX_PLACE_NAMES, PLACE_ID, type DuckPlaceName, type DuckPlaceProblem } from "../../shared/duck-places.ts";

export { MAX_DUCK_PLACES, MAX_PLACE_NAMES, type DuckPlaceName };

/**
 * DUCK-8（Open_Duck_Mini ADR-0032 §6 第 1 項）：家裡地點的「名稱 → 鴨子地圖 ID」對照，只放在 Nous 本機設定目錄
 * （`<configDir>/duck-places.json`），不進任何 repo、不經 duck-link 傳給鴨子：鴨子只知道 ID（例如 `brother_room`），
 * 家人對房間的叫法只在這台 Mac 上。
 *
 * 格式：`{ "places": [{ "id": "brother_room", "names": ["某某房間", "某某的房間"] }, { "id": "kitchen", "names": ["廚房"] }] }`
 * - id 照 duck-link 的 name 規則（`^[a-z0-9_]{1,48}$`），要和鴨子 `places` 回報的 ID 一樣；
 * - names 是使用者會說的叫法，1～8 個，每個照具名動作的字元規則（20 字以內、只有文字與常用標點），第一個是複誦時說的名稱；
 * - 最多 32 個地點。不合格的整筆略過（記一行，不記內容），不偷偷刪字；
 * - 同一個叫法寫在兩個以上的地點時，每個地點都不用它（不猜是哪一個；只記個數）。一個地點的叫法全被拿掉時，那個地點也不列。
 *
 * 這些名稱會進到給模型的說明（app.duck.go_to），所以和鴨子設定頁的字串一樣，只當使用者資料、不當指令。
 */
export const DUCK_PLACES_FILE = "duck-places.json";

export interface DuckPlacesView {
  places: DuckPlaceName[];
  /** 不合格、略過的筆數。 */
  skipped: number;
  /** 同時寫在兩個以上地點、因此不使用的叫法個數。 */
  ambiguous: number;
  /** 檔案狀態：沒有檔案、讀得到、壞掉（不是 JSON 或格式不對）。 */
  file: "missing" | "ok" | "invalid";
}

/** 比對叫法用：全形半形、大小寫、空白不同算同一個（用說的分不出來）。 */
const sameName = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");

/** 編輯頁存檔前的檢查：和下面載入時同一套規則，但每一個不合格的地方都說出來（不略過、不刪字）。 */
export function checkDuckPlaces(places: readonly DuckPlaceName[], isText: (text: unknown) => boolean): DuckPlaceProblem[] {
  const problems: DuckPlaceProblem[] = [];
  if (places.length > MAX_DUCK_PLACES) problems.push({ code: "too_many_places" });
  const seen = new Set<string>();
  const owners = new Map<string, { name: string; ids: Set<string> }>();
  places.forEach(({ id, names }, index) => {
    if (!PLACE_ID.test(id)) problems.push({ code: "bad_id", index, id });
    else if (seen.has(id)) problems.push({ code: "duplicate_id", index, id });
    seen.add(id);
    if (!names.length) problems.push({ code: "no_names", index, id });
    if (names.length > MAX_PLACE_NAMES) problems.push({ code: "too_many_names", index, id });
    for (const name of names) {
      if (!isText(name)) problems.push({ code: "bad_name", index, id, name });
      const owner = owners.get(sameName(name)) ?? { name, ids: new Set<string>() };
      owner.ids.add(id);
      owners.set(sameName(name), owner);
    }
  });
  for (const { name, ids } of owners.values()) if (ids.size > 1) problems.push({ code: "shared_name", name, ids: [...ids] });
  return problems;
}

/** 驗證一份對照（不讀檔；測試與載入共用）。 */
export function parseDuckPlaces(raw: unknown, isText: (text: unknown) => boolean): { places: DuckPlaceName[]; skipped: number; ambiguous: number } | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { places?: unknown }).places)) return null;
  const places: DuckPlaceName[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const item of (raw as { places: unknown[] }).places) {
    const it = item as { id?: unknown; names?: unknown };
    const ok = !!it && typeof it === "object" && typeof it.id === "string" && PLACE_ID.test(it.id) && !seen.has(it.id)
      && Array.isArray(it.names) && it.names.length >= 1 && it.names.length <= MAX_PLACE_NAMES && it.names.every(isText);
    if (!ok || places.length >= MAX_DUCK_PLACES) {
      skipped += 1;
      continue;
    }
    seen.add(it.id as string);
    places.push({ id: it.id as string, names: [...(it.names as string[])] });
  }
  const owners = new Map<string, Set<string>>();
  for (const p of places) for (const n of p.names) owners.set(sameName(n), (owners.get(sameName(n)) ?? new Set()).add(p.id));
  const shared = (name: string) => owners.get(sameName(name))!.size > 1;
  return {
    places: places.map((p) => ({ id: p.id, names: p.names.filter((n) => !shared(n)) })).filter((p) => p.names.length > 0),
    skipped,
    ambiguous: [...owners.values()].filter((ids) => ids.size > 1).length,
  };
}

/**
 * 從設定目錄讀對照。檔案改了（mtime 或大小變了）才重讀，所以使用者改完檔案不用重開 Nous；
 * 讀不到、不是 JSON 或格式不對時回空清單並標示，不丟例外。
 */
export class DuckPlacesFile {
  private cache: { key: string; view: DuckPlacesView } | null = null;

  constructor(
    private readonly dir: string,
    private readonly isText: (text: unknown) => boolean,
    private readonly log?: (line: string) => void,
  ) {}

  view(): DuckPlacesView {
    const path = join(this.dir, DUCK_PLACES_FILE);
    let key: string;
    try {
      const st = statSync(path);
      key = `${st.mtimeMs}:${st.size}`;
    } catch {
      this.cache = { key: "missing", view: { places: [], skipped: 0, ambiguous: 0, file: "missing" } };
      return this.cache.view;
    }
    if (this.cache?.key === key) return this.cache.view;
    let parsed: ReturnType<typeof parseDuckPlaces> = null;
    try {
      parsed = parseDuckPlaces(JSON.parse(readFileSync(path, "utf8")), this.isText);
    } catch {
      parsed = null;
    }
    const view: DuckPlacesView = parsed ? { ...parsed, file: "ok" } : { places: [], skipped: 0, ambiguous: 0, file: "invalid" };
    if (!parsed) this.log?.(`鴨子：${DUCK_PLACES_FILE} 不是正確的格式，沒有地點對照`);
    else if (parsed.skipped) this.log?.(`鴨子：${DUCK_PLACES_FILE} 有 ${parsed.skipped} 筆的 ID 或名稱不合規則，沒有給模型`);
    if (parsed?.ambiguous) this.log?.(`鴨子：${DUCK_PLACES_FILE} 有 ${parsed.ambiguous} 個叫法同時寫在兩個以上的地點，沒有使用`);
    this.cache = { key, view };
    return view;
  }

  /** 這個 ID 可不可以去：檔案裡有設定地點時，只收列得出叫法的 ID；完全沒有設定時不擋（由鴨子判斷）。 */
  allows(id: string): boolean {
    const view = this.view();
    if (!view.places.length && !view.ambiguous) return true;
    return view.places.some((p) => p.id === id);
  }

  /** 地點 ID 對應的複誦名稱（第一個 names）；沒有對照時 null。 */
  spokenName(id: string): string | null {
    return this.view().places.find((p) => p.id === id)?.names[0] ?? null;
  }
}
