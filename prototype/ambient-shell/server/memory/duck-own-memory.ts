import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { KeychainSecretBox } from "./keychain-box.ts";
import { MEMORY_FILE, type MemorySecretBox } from "./store.ts";

/** 鴨子自己的記憶（ADR-0005）：只有 npm start 用，和 Nous.app 的記憶是兩份。 */
export interface DuckOwnMemory {
  dir: string;
  secretBox: MemorySecretBox;
  /** 開記憶檔之前先拿金鑰（可能要等使用者在系統視窗上按）。 */
  prepare: () => Promise<void>;
  /** 上次執行時記憶是否開著（一個布林值）；檔名和 Nous.app 的不同，共用設定目錄也不會互相蓋掉。 */
  hintFile: string;
  excludeFromBackup?: (dir: string) => Promise<void>;
}

/** 這台機器不能安全保存（不是 macOS）時回 null：沒有記憶層，鴨子照實說記不了。 */
export function duckOwnMemory(configDir: string): DuckOwnMemory | null {
  const dir = join(configDir, "duck-memory");
  const box = new KeychainSecretBox({ storeExists: () => existsSync(join(dir, MEMORY_FILE)) });
  if (!box.available()) return null;
  return {
    dir,
    secretBox: box,
    prepare: () => box.load(),
    hintFile: join(configDir, "duck-memory-enabled.json"),
    excludeFromBackup: (path) => new Promise((resolve, reject) => { execFile("/usr/bin/tmutil", ["addexclusion", path], (err) => (err ? reject(err) : resolve())); }),
  };
}
