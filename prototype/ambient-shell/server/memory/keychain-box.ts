import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { MemoryStoreError, type MemorySecretBox } from "./store.ts";

// 開發版（npm start）的記憶金鑰：放在 macOS 登入鑰匙圈（使用者 2027-01-01：「放鑰匙圈」；ADR-0005）。
// Nous.app 用 Electron safeStorage，這裡沒有 Electron，改用系統內建的 /usr/bin/security。兩邊的金鑰與記憶檔互不相通。
//
// - 鑰匙圈裡只有一把隨機的 256 位元金鑰；記憶檔每次寫入用新的資料金鑰，再用這把包起來。
// - 金鑰只經 stdin／stdout 傳，不放在指令列（ps 看得到），不寫 log、不寫檔。
// - 鑰匙圈鎖著、使用者不允許、逾時：一律當作不能用，不退回明文，也不另外產生金鑰。
// - 記憶檔已經在、鑰匙圈卻沒有金鑰：不產生新的（新的也打不開舊檔）。

export const KEYCHAIN_SERVICE = "Nous duck memory (npm start)";
export const KEYCHAIN_ACCOUNT = "memory-key-v1";
const SECURITY = "/usr/bin/security";
/** security 找不到項目（errSecItemNotFound）的結束碼。 */
const NOT_FOUND = 44;
/** 系統可能跳視窗等使用者按；等不到就放棄，這次當作不能用。 */
export const KEYCHAIN_TIMEOUT_MS = 60_000;
const KEY_HEX = /^[a-f0-9]{64}$/;
const AAD = Buffer.from("nous.duck-memory.wrap.v1");

/** 跑 security：回結束碼（逾時或無法啟動是 null）與 stdout。 */
export type SecurityRunner = (args: readonly string[], stdin?: string) => Promise<{ code: number | null; stdout: string }>;

export function securityRunner(timeoutMs = KEYCHAIN_TIMEOUT_MS): SecurityRunner {
  return (args, stdin) => new Promise((resolve) => {
    const child = spawn(SECURITY, [...args], { stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: code === null ? "" : stdout });
    };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(null); }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { if (stdout.length < 4096) stdout += chunk; });
    child.stdin.on("error", () => {});
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
    child.stdin.end(stdin ?? "");
  });
}

export interface KeychainBoxOptions {
  run?: SecurityRunner;
  platform?: NodeJS.Platform;
  /** 記憶檔在不在：在的話，找不到金鑰時不產生新的。 */
  storeExists: () => boolean;
  /** 只給手動驗證用：指定鑰匙圈檔，不碰登入鑰匙圈。 */
  keychain?: string;
}

/** 先 load()（非同步，可能等使用者），之後 seal／open 同步使用記憶體裡的金鑰。 */
export class KeychainSecretBox implements MemorySecretBox {
  private key: Buffer | null = null;
  private loading: Promise<void> | null = null;
  private readonly run: SecurityRunner;
  private readonly supported: boolean;

  constructor(private readonly options: KeychainBoxOptions) {
    this.run = options.run ?? securityRunner();
    this.supported = (options.platform ?? process.platform) === "darwin" && (!!options.run || existsSync(SECURITY));
  }

  /** 這台機器有沒有辦法用；鑰匙圈給不給要到 load() 才知道。 */
  available(): boolean { return this.supported; }

  /** 取得金鑰，第一次使用時產生。拿不到丟 key_unavailable；下次呼叫會再試。 */
  load(): Promise<void> {
    if (this.key) return Promise.resolve();
    this.loading ??= this.fetch().finally(() => { this.loading = null; });
    return this.loading;
  }

  private async fetch(): Promise<void> {
    if (!this.supported) throw new MemoryStoreError("key_unavailable");
    const found = await this.find();
    if (found) { this.key = found; return; }
    if (this.options.storeExists()) throw new MemoryStoreError("key_unavailable");
    const item = `-s "${KEYCHAIN_SERVICE}" -a "${KEYCHAIN_ACCOUNT}"`;
    const where = this.options.keychain ? ` "${this.options.keychain}"` : "";
    // 不加 -U：已經有的項目絕不覆蓋。寫完一律讀回來，以鑰匙圈裡的那一把為準。
    await this.run(["-i"], `add-generic-password ${item} -w ${randomBytes(32).toString("hex")}${where}\n`);
    this.key = await this.find();
    if (!this.key) throw new MemoryStoreError("key_unavailable");
  }

  /** null＝確定沒有這個項目；其他讀不到的情況一律丟錯（不能當成沒有而去產生新的）。 */
  private async find(): Promise<Buffer | null> {
    const out = await this.run(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w", ...(this.options.keychain ? [this.options.keychain] : [])]);
    if (out.code === NOT_FOUND) return null;
    const hex = out.stdout.trim();
    if (out.code !== 0 || !KEY_HEX.test(hex)) throw new MemoryStoreError("key_unavailable");
    return Buffer.from(hex, "hex");
  }

  seal(plain: string): Buffer {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.held(), nonce);
    cipher.setAAD(AAD);
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  }

  open(sealed: Buffer): string {
    if (sealed.length < 28) throw new MemoryStoreError("key_unavailable");
    const decipher = createDecipheriv("aes-256-gcm", this.held(), sealed.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString("utf8");
  }

  private held(): Buffer {
    if (!this.key) throw new MemoryStoreError("key_unavailable");
    return this.key;
  }
}
