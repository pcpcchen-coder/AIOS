import type { DuckReportPhase } from "../shared/duck-terminal.ts";
import type { Locale } from "../shared/i18n.mjs";

// DUCK-9：進行中的即時語音通話名冊（只登記有核心控制連線、可以送一句話進去的通話）。
// 給核心裡「不是由通話本身觸發」的事情用，例如鴨子任務的結果（server/duck/mission-speech.ts）。
// 只有 NOUS_DUCK 打開時 nous.ts 才建立並傳給兩條路徑；沒有傳時兩條路徑的行為和之前完全一樣。

/** 名冊裡的通話只用到這三樣（LiveCall 與 ApiKeyCall 都已經有）。 */
export interface DirectoryCall {
  readonly closed: Promise<void>;
  readonly active: boolean;
  inject(channel: "speakable" | "commentary", text: string): void;
  /** DUCK-MEM-8：鴨子頁面回報的語音狀態（記憶的確認要等喇叭播完）。 */
  pagePhase?(phase: DuckReportPhase): void;
}

export interface DirectoryEntry {
  sessionId: string;
  page: string;
  locale: Locale;
  call: DirectoryCall;
}

export class CallDirectory {
  private readonly entries = new Map<string, DirectoryEntry>();

  /** 通話開始時登記；通話的所有結束路徑都會 resolve closed，屆時自動移除。 */
  add(entry: DirectoryEntry): void {
    this.entries.set(entry.sessionId, entry);
    void entry.call.closed.then(() => {
      if (this.entries.get(entry.sessionId) === entry) this.entries.delete(entry.sessionId);
    });
  }

  /** 這個頁面上還開著（active）的通話；同一頁面有兩通時取最後登記的。 */
  activeOnPage(page: string): DirectoryEntry | null {
    let found: DirectoryEntry | null = null;
    for (const entry of this.entries.values()) if (entry.page === page && entry.call.active) found = entry;
    return found;
  }

  /** 有沒有任何頁面的通話還開著（ADR-0036：Mac 在通話時鴨子也不主動做事）。 */
  anyActive(): boolean {
    return [...this.entries.values()].some((entry) => entry.call.active);
  }

  /** 頁面回報語音狀態 → 那一通通話。 */
  pagePhase(sessionId: string, phase: DuckReportPhase): void {
    const call = this.entries.get(sessionId)?.call;
    if (call?.active) call.pagePhase?.(phase);
  }

  get size(): number {
    return this.entries.size;
  }
}
