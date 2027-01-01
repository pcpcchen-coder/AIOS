import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { DUCK_MEMORY_PATH, type DuckMemoryAction, type DuckMemoryActionResult, type DuckMemoryPageView } from "../../shared/duck-memory-page.ts";
import type { MemoryReceiptView, MemoryResponse, MemoryText } from "../../shared/memory.ts";

import { writeAtomic } from "../fs-atomic.ts";
import type { ChatTarget } from "./retrieve.ts";
import type { MemoryConfirmFn, MemoryService } from "./service.ts";

/** 完整網址（含鑰匙）的檔名，放在 configDir，0600。 */
export const DUCK_MEMORY_URL_FILE = "duck-memory-page.url";

const text = (message: string, ...values: string[]): MemoryText => ({ message, values });
type Listed = Extract<MemoryResponse, { op: "list" }>;
type Opened = { list: Listed; token: string } | { reason: MemoryText };

/**
 * 鴨子自己記憶的管理頁後端（ADR-0005）：看清單、忘記、全部忘記、開關、允許現在登入的帳號。
 * 做法和地點叫法編輯頁相同：核心只聽 127.0.0.1，但鴨子經 SSH 通道打得到同一個埠，所以讀寫都要帶這次啟動的鑰匙，
 * 鑰匙只寫進這台 Mac 設定目錄的 0600 檔。實際的改動都交給 MemoryService（同一套票證、墓碑與撤銷）；內容與鑰匙不進 log。
 */
export class DuckMemoryPage {
  private readonly key = randomBytes(32).toString("base64url");
  private confirming = false;

  constructor(private readonly options: { dir: string; memory: () => Pick<MemoryService, "handle"> | null; account: () => ChatTarget | null }) {}

  /** 寫出這次啟動的網址，回檔案路徑。鑰匙放 # 後面：瀏覽器不會把它送進請求網址。 */
  writeUrl(port: number): string {
    const file = join(this.options.dir, DUCK_MEMORY_URL_FILE);
    writeAtomic(file, `http://127.0.0.1:${port}${DUCK_MEMORY_PATH}#${this.key}\n`, { mode: 0o600, chmodTemp: true, mkdir: 0o700, removeTempOnError: true });
    return file;
  }

  allowed(key: unknown): boolean {
    if (typeof key !== "string") return false;
    const digest = (value: string) => createHash("sha256").update(value).digest();
    return timingSafeEqual(digest(key), digest(this.key));
  }

  /** MemoryService 的「要不要真的刪」：只有這一頁上確認過的「全部忘記」才是 true。 */
  readonly confirm: MemoryConfirmFn = async (request) => this.confirming && request.kind === "forget_all" && request.scope === null;

  async view(): Promise<DuckMemoryPageView> {
    const opened = await this.open();
    if ("reason" in opened) return { ok: false, reason: opened.reason };
    const { list } = opened;
    const live = this.options.account();
    return {
      ok: true,
      enabled: list.status.enabled,
      account: !live?.account ? "none" : this.isAllowed(list, live) ? "allowed" : "blocked",
      items: list.facts.map(({ id, revision, text: value, at, expires }) => ({ id, revision, text: value, at, expires })),
    };
  }

  /** null＝body 的形狀不對。 */
  async act(body: Record<string, unknown>): Promise<DuckMemoryActionResult | null> {
    const action = parse(body);
    if (!action) return null;
    const { done, message } = await this.run(action);
    return { done, message, view: await this.view() };
  }

  /** 使用者自己打開這一頁：可以開記憶檔，拿不到金鑰時也再試一次（和 Nous.app 的「記憶…」相同）。 */
  private async open(): Promise<Opened> {
    const memory = this.options.memory();
    if (!memory) return { reason: text("記憶現在不能用") };
    const res = await memory.handle({ op: "list", manage: true, subject: null }, { userInitiated: true });
    if (!res.ok) return { reason: text(res.message) };
    return res.op === "list" && res.manage ? { list: res, token: res.manage } : { reason: text("記憶現在不能用") };
  }

  private isAllowed(list: Listed, target: ChatTarget): boolean {
    return list.consents.some((c) => c.allowed && c.provider === target.provider && c.account === target.account);
  }

  private async run(action: DuckMemoryAction): Promise<{ done: boolean; message: MemoryText }> {
    const opened = await this.open();
    if ("reason" in opened) return { done: false, message: opened.reason };
    const { list, token } = opened;
    const memory = this.options.memory()!;
    if (action.do === "forget") return receipt(await memory.handle({ op: "forget", token, id: action.id, revision: action.revision }), "forgotten");
    if (action.do === "forget_all") {
      if (list.facts.length !== action.count) return { done: false, message: text("清單剛剛變了，沒有刪除。請看過新的清單再試一次") };
      this.confirming = true;
      try {
        return receipt(await memory.handle({ op: "forget", token, all: true, subject: null }), "forgotten");
      } finally {
        this.confirming = false;
      }
    }
    const live = this.options.account();
    if (action.do === "allow" && !live?.account) return { done: false, message: text("還沒登入 ChatGPT 帳號，沒有改動") };
    // setup 會整份換掉同意：原本允許的照舊帶著，「允許」與第一次打開時才加上現在登入的帳號。
    const allow = list.consents.filter((c) => c.allowed).map(({ provider, account }) => ({ provider, account }));
    if (live?.account && !this.isAllowed(list, live) && (action.do === "allow" || (action.enabled && !list.status.setup_done))) allow.push({ provider: live.provider, account: live.account });
    const enabled = action.do === "enable" ? action.enabled : list.status.enabled;
    const res = await memory.handle({ op: "setup", token, enabled, subject: { kind: "household" }, allow });
    if (!res.ok) return { done: false, message: text(res.message) };
    return { done: true, message: text(action.do === "allow" ? "已允許現在登入的帳號用這份記憶" : enabled ? "記憶已開啟" : "記憶已關閉；已存的內容保留") };
  }
}

function receipt(res: MemoryResponse, want: MemoryReceiptView["status"]): { done: boolean; message: MemoryText } {
  if (!res.ok) return { done: false, message: text(res.message) };
  if (!("receipt" in res)) return { done: false, message: text("記憶現在不能用") };
  return { done: res.receipt.status === want, message: text(res.receipt.message, ...res.receipt.values) };
}

function parse(body: Record<string, unknown>): DuckMemoryAction | null {
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  switch (body.do) {
    case "enable": return typeof body.enabled === "boolean" ? { do: "enable", enabled: body.enabled } : null;
    case "allow": return { do: "allow" };
    case "forget": return typeof body.id === "string" && count(body.revision) ? { do: "forget", id: body.id, revision: body.revision } : null;
    case "forget_all": return count(body.count) ? { do: "forget_all", count: body.count } : null;
    default: return null;
  }
}
