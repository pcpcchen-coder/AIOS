import type { MemoryText } from "./memory.ts";

/** 鴨子自己記憶的管理頁（/duck-memory）與核心之間的型別（ADR-0005）。只有 npm start 的鴨子記憶才有這一頁。 */
export const DUCK_MEMORY_PATH = "/duck-memory";
export const DUCK_MEMORY_API = "/api/duck/memory";
/** 頁面鑰匙（網址 # 後面那段）放這個標頭。 */
export const DUCK_MEMORY_KEY_HEADER = "x-nous-duck-memory-key";

export interface DuckMemoryItem {
  id: string;
  revision: number;
  text: string;
  /** 記下的時間（ISO）。 */
  at: string;
  /** 到期時間；null＝一直留著。 */
  expires: string | null;
}

export type DuckMemoryPageView =
  | {
      ok: true;
      enabled: boolean;
      /** 現在登入的 ChatGPT 帳號：none 沒有登入；blocked 還沒允許用這份記憶（例如換了帳號）。 */
      account: "none" | "allowed" | "blocked";
      items: DuckMemoryItem[];
    }
  /** 記憶檔打不開（例如鑰匙圈鎖著）。 */
  | { ok: false; reason: MemoryText };

export type DuckMemoryAction =
  | { do: "enable"; enabled: boolean }
  /** 允許現在登入的帳號用這份記憶。 */
  | { do: "allow" }
  | { do: "forget"; id: string; revision: number }
  /** count 是畫面上看到的筆數；和現在不一樣就不刪。 */
  | { do: "forget_all"; count: number };

export interface DuckMemoryActionResult {
  /** 真的做到了才是 true。 */
  done: boolean;
  message: MemoryText;
  view: DuckMemoryPageView;
}
