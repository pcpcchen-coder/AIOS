import { chmod, mkdir, open, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

// ADR-0004 §7：送給模型的照片在這台 Mac 上存一份（NOUS_DUCK_SEE_SAVE=on 才建立）。
// - 只有照片，檔名只有拍照時間（模擬的標 mock）。資料夾 0700、檔案 0600，不覆蓋既有的檔案。
// - 不重試，也不會自動刪。log 只有結果與系統錯誤代碼，沒有路徑、檔名或內容。

export interface PhotoCopy {
  jpegB64: string;
  takenAt: Date;
  mock: boolean;
}

export type SaveResult = "saved" | "failed";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** 例如 2026-12-28_081530-042：本機時間，到毫秒。 */
function stem({ takenAt: t, mock }: PhotoCopy): string {
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}_${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}-${pad(t.getMilliseconds(), 3)}${mock ? "_mock" : ""}`;
}

export class PhotoSave {
  constructor(private readonly options: { dir: string; onResult?: (line: string) => void }) {}

  /** 不會丟出例外。 */
  async save(photo: PhotoCopy): Promise<SaveResult> {
    try {
      await this.write(photo);
      this.options.onResult?.("saved");
      return "saved";
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      this.options.onResult?.(`failed${typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? ` ${code}` : ""}`);
      return "failed";
    }
  }

  private async write(photo: PhotoCopy): Promise<void> {
    const { dir } = this.options;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // 資料夾本來就在而且別人看得到時，收緊成只有自己。
    if ((await stat(dir)).mode & 0o077) await chmod(dir, 0o700);
    const { file, path } = await create(dir, stem(photo));
    try {
      await file.writeFile(Buffer.from(photo.jpegB64, "base64"));
      await file.close();
    } catch (err) {
      // 寫到一半失敗（例如磁碟滿了）：不留下壞掉的檔案。
      await file.close().catch(() => undefined);
      await unlink(path).catch(() => undefined);
      throw err;
    }
  }
}

/** 只建立新檔；同一毫秒已經有一張時加編號。 */
async function create(dir: string, name: string) {
  for (let n = 1; ; n += 1) {
    const path = join(dir, `${name}${n > 1 ? `_${n}` : ""}.jpg`);
    try {
      return { file: await open(path, "wx", 0o600), path };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || n >= 100) throw err;
    }
  }
}
