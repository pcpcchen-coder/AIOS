import { PLACE_ID, type DuckPlaceName, type DuckPlaceProblem, type DuckPlacesPageView } from "../shared/duck-places.ts";
import { t } from "./i18n.ts";

// 地點叫法編輯頁的資料整理（不碰 DOM，測試直接用）。

export interface PlaceRow {
  id: string;
  names: string[];
  /** saved＝檔案裡有；duck＝只有鴨子回報、還沒設定；manual＝使用者在這頁自己加的 ID。 */
  from: "saved" | "duck" | "manual";
  /** 鴨子的地圖上有沒有這個 ID；null＝拿不到鴨子的清單，不知道。 */
  onDuck: boolean | null;
}

const onDuck = (view: DuckPlacesPageView, id: string): boolean | null => (view.duck.status === "ok" ? view.duck.ids.includes(id) : null);

/** 檔案裡的在前，再接鴨子有回報但還沒設定的。 */
export function rowsOf(view: DuckPlacesPageView): PlaceRow[] {
  const saved = view.places.map((p): PlaceRow => ({ id: p.id, names: [...p.names], from: "saved", onDuck: onDuck(view, p.id) }));
  const known = new Set(saved.map((r) => r.id));
  const extra = view.duck.status === "ok" ? view.duck.ids.filter((id) => !known.has(id)) : [];
  return [...saved, ...extra.map((id): PlaceRow => ({ id, names: [], from: "duck", onDuck: true }))];
}

export function addRow(rows: readonly PlaceRow[], view: DuckPlacesPageView, id: string): { row: PlaceRow } | { error: string } {
  if (!PLACE_ID.test(id)) return { error: t("地點 ID 只能用小寫英文字母、數字和底線，最多 48 個字。") };
  if (rows.some((r) => r.id === id)) return { error: t("清單裡已經有 {0}。", id) };
  return { row: { id, names: [], from: "manual", onDuck: onDuck(view, id) } };
}

/** 要存的內容：空白的格子不算叫法；一個叫法都沒有的地點不存（畫面上有說明）。其他的字一個都不改。 */
export function toSave(rows: readonly PlaceRow[]): DuckPlaceName[] {
  return rows.map((r) => ({ id: r.id, names: r.names.filter((n) => n.trim() !== "") })).filter((p) => p.names.length > 0);
}

export function problemText(p: DuckPlaceProblem): string {
  switch (p.code) {
    case "bad_id": return t("「{0}」不是合格的地點 ID：只能用小寫英文字母、數字和底線，最多 48 個字。", p.id);
    case "duplicate_id": return t("{0} 出現兩次，請合成一個。", p.id);
    case "no_names": return t("{0} 沒有任何叫法。", p.id);
    case "too_many_names": return t("{0} 的叫法太多，最多 8 個。", p.id);
    case "bad_name": return t("{0} 的叫法「{1}」不能用：最多 20 個字，只能有文字、數字和常用標點。", p.id, p.name);
    case "shared_name": return t("「{0}」同時是 {1} 的叫法。鴨子分不出要去哪一個，請只留一個。", p.name, p.ids.join(t("、")));
    case "too_many_places": return t("地點太多，最多 32 個。");
  }
}

export function duckText(view: DuckPlacesPageView): string {
  switch (view.duck.status) {
    case "ok": return (view.duck.ids.length ? t("鴨子連著，回報了 {0} 個地點。", view.duck.ids.length) : t("鴨子連著，但它的地圖上沒有任何地點。")) + (view.duck.mock ? t("（這是合成的測試地圖，不是你家的。）") : "");
    case "disconnected": return t("鴨子沒有連線，看不到它地圖上有哪些地點。下面只有這台 Mac 存過的。");
    case "off": return t("鴨子連著，但它還沒打開回報地點的功能。下面只有這台 Mac 存過的；要加別的，請自己填地點 ID。");
    case "unsupported": return t("鴨子連著，但它現在的程式還不會回報地點。下面只有這台 Mac 存過的；要加別的，請自己填地點 ID。");
    case "map_unreadable": return t("鴨子連著，但讀不了它自己的地圖，所以不知道有哪些地點。");
    case "slow": return t("鴨子連著，但還沒回答有哪些地點，可能還在讀地圖。請稍後按「重新讀取」。");
    case "failed": return t("鴨子連著，但讀地點清單失敗，所以不知道有哪些地點。可以按「重新讀取」再試一次。");
    case "bad_answer": return t("鴨子回報的地點清單看不懂，沒有使用。");
  }
}
