/**
 * 地點叫法編輯頁（/duck-places）與核心之間的型別。叫法是使用者在這台 Mac 打的資料，只存在 `<configDir>/duck-places.json`。
 */
export const DUCK_PLACES_PATH = "/duck-places";
export const DUCK_PLACES_API = "/api/duck/places";
/** 頁面鑰匙（網址 # 後面那段）放這個標頭。 */
export const DUCK_PLACES_KEY_HEADER = "x-nous-duck-places-key";
export const MAX_DUCK_PLACES = 32;
export const MAX_PLACE_NAMES = 8;
export const PLACE_ID = /^[a-z0-9_]{1,48}$/;

export interface DuckPlaceName {
  id: string;
  names: string[];
}

/** 一個不合格的地方。index 是送出的 places 的第幾個（從 0 起）。 */
export type DuckPlaceProblem =
  | { code: "bad_id" | "duplicate_id" | "no_names" | "too_many_names"; index: number; id: string }
  | { code: "bad_name"; index: number; id: string; name: string }
  /** 同一個叫法寫在兩個以上的地點；ids 是所有用到它的地點。 */
  | { code: "shared_name"; name: string; ids: string[] }
  | { code: "too_many_places" };

/** 鴨子回報的地點：只有 ok 才有清單，其他都是「不知道」，不能當成「沒有地點」。 */
export type DuckReportedPlaces =
  | { status: "ok"; ids: string[]; mock: boolean }
  /**
   * off＝鴨子端沒打開地點清單；unsupported＝鴨子的程式還不會；map_unreadable＝鴨子讀不了自己的地圖；
   * slow＝還在讀地圖或沒在時限內回答（再試一次可能就有）；failed＝鴨子說讀清單失敗；bad_answer＝回了看不懂的內容。
   */
  | { status: "disconnected" | "off" | "unsupported" | "map_unreadable" | "slow" | "failed" | "bad_answer" };

export interface DuckPlacesPageView {
  /** missing＝還沒有檔案；unreadable＝有檔案但看不懂（places 是空的，不代表沒有設定）。 */
  file: "missing" | "ok" | "unreadable";
  /** 存檔時帶回來：檔案在這之後被別處改過就不蓋掉。 */
  revision: string;
  places: DuckPlaceName[];
  /** 現在檔案裡就不合格的地方（手改檔案造成的）。 */
  problems: DuckPlaceProblem[];
  duck: DuckReportedPlaces;
}

export type DuckPlacesSaveResult =
  | { ok: true; revision: string }
  | { ok: false; why: "invalid"; problems: DuckPlaceProblem[] }
  | { ok: false; why: "changed" | "unreadable" };
