import type { CallCloseCode, RealtimePhase } from "./realtime.ts";
import type { Surface } from "./shell-state.ts";

// 通話結束後的收尾（George 2026-12-20：Pi 對話後不回到回憶模式）。純邏輯，main.ts 接線。
// 回憶模式把開著的輸入列、畫面與連線中都當成「電子腦有事」；Pi kiosk 沒有鍵盤，空白輸入列沒人會關。

/** 通話正常結束（不是錯誤）的代碼：費用防護的閒置與每通上限、使用者道別。 */
const QUIET_CALL_ENDS: ReadonlySet<string> = new Set<CallCloseCode>(["idle", "max_duration", "goodbye"]);

/**
 * 通話（或語音模式）結束後的輸入列：正常結束、沒有草稿、沒有開著的畫面 → close（只關空白輸入列，原因留在字幕）；
 * 真正的錯誤（沒有 code）→ open（照實顯示原因，可以打字重試）；有草稿或畫面時不動使用者的東西，也是 open。
 */
export function inputAfterCall(code: string | undefined, draft: string, surface: Surface | null): "close" | "open" {
  return code !== undefined && QUIET_CALL_ENDS.has(code) && !draft.trim() && surface === null ? "close" : "open";
}

/**
 * 通話結束時要收起的畫面：只有這通通話自己打開的記憶卡、交辦卡（request id 在 callRequests 裡）。
 * 使用者在通話之外自己打開的畫面（記憶管理、設定、成果紀錄…）不收。查詢結果畫面由 endSearchPanel 另外收。
 * 「收起」只關視圖，不取消任務。
 */
export function callSurfaceToClose(surface: Surface | null, callRequests: ReadonlySet<string>): boolean {
  return surface !== null && surface.kind === "memory" && callRequests.has(surface.request_id);
}

/**
 * 誰結束通話（審查修正 3）。user：使用者自己掛斷（點按、選單、說「收起」、關語音模式、手掌）——查詢結果留著，
 * 和改版前一樣，使用者可能還在看。system：頁面或環境結束（逾時、沒人出聲、人離開、背景／鎖定／睡眠、服務模式）——
 * 查詢結果收起（Pi 上這時沒人在看）。通話自己打開的記憶卡、交辦卡兩種都收。
 */
export type CallStopBy = "user" | "system";

/** 結束通話時要不要收起查詢結果畫面。 */
export function stopClosesSearch(by: CallStopBy): boolean {
  return by === "system";
}

/**
 * 通話自己打開的記憶卡、交辦卡的世代（審查修正 2）：事件到達時 capture()，卡片內容非同步取回後用 canOpen() 確認
 * 同一通通話還在才打開。通話結束時 end()，之後才回來的卡不再打開（不會在回憶模式前留下一張沒人收的卡）。
 */
export class CallSurfaceGate {
  private epoch = 0;

  capture(): number {
    return this.epoch;
  }

  canOpen(epoch: number, callActive: boolean): boolean {
    return callActive && epoch === this.epoch;
  }

  end(): void {
    this.epoch++;
  }
}

/** 空白輸入列沒有任何操作多久之後自動關掉（安全網）。 */
export const IDLE_INPUT_CLOSE_MS = 60_000;

export interface IdleInputView {
  /** shell.listening：輸入列開著。 */
  listening: boolean;
  /** 輸入框目前的文字。 */
  draft: string;
  /** 同意說明（麥克風／即時語音）正在顯示。 */
  consent: boolean;
  /** 正在組字（輸入法候選中）。 */
  composing: boolean;
  /** 通話、語音模式或開始中：這段時間回憶本來就不播，不需要安全網。 */
  callActive: boolean;
  /** 輸入列下方的錯誤訊息（commandError）正在顯示。 */
  errorShown: boolean;
  /** 終端機頁面（Pi kiosk，?terminal=）：沒有鍵盤，錯誤另外留在字幕。 */
  terminal: boolean;
}

/**
 * 安全網：任何原因留下的空白輸入列（錯誤結束、拒絕、撤銷、事件串流重連…），在沒有草稿、沒有同意說明、不在組字、
 * 不在通話，而且 IDLE_INPUT_CLOSE_MS 內沒有任何按鍵、輸入或點按時，回傳 true（呼叫端送 input.close）。
 * 任何操作（touch）都從頭計時，所以正在打字的輸入列不會被關掉；有草稿也一律不關。
 */
export class IdleInputGuard {
  private since: number | null = null;

  constructor(private readonly ms = IDLE_INPUT_CLOSE_MS) {}

  /** 按鍵、輸入、點按、捲動：重新計時。 */
  touch(now: number): void {
    if (this.since !== null) this.since = now;
  }

  step(now: number, view: IdleInputView): boolean {
    // 非終端機頁面（Mac）上有錯誤訊息時不關：使用者回來還要看得到錯誤（審查修正 4）。Pi 照關，錯誤仍在字幕。
    const keepForError = view.errorShown && !view.terminal;
    const eligible = view.listening && !view.draft.trim() && !view.consent && !view.composing && !view.callActive && !keepForError;
    if (!eligible) {
      this.since = null;
      return false;
    }
    if (this.since === null) {
      this.since = now;
      return false;
    }
    if (now - this.since < this.ms) return false;
    this.since = null;
    return true;
  }
}

/** 即時語音從開始到連上（不再是「連線中」）的上限：麥克風或 SDP 交換卡住時不要永遠「連線中」。 */
export const REALTIME_CONNECT_TIMEOUT_MS = 30_000;

export interface ConnectWatchTimers {
  set(run: () => void, ms: number): unknown;
  clear(id: unknown): void;
  now(): number;
}

const realTimers: ConnectWatchTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/**
 * 連線逾時：begin() 開始倒數（開始即時語音、每次開始一個工作階段）；通話進入連線中以外的階段（連上或結束）就取消。
 * 改路徑時（live 失敗、starting 仍為 true 的 off）不取消。逾時呼叫 onTimeout 一次。
 */
export class ConnectWatch {
  private timer: unknown = null;
  private deadline = 0;
  /** 暫停中（等麥克風權限）剩下的時間；null＝沒有暫停。 */
  private pausedLeft: number | null = null;
  /** begin／cancel 都會換；舊一輪的 resume 不會重新計時。 */
  private token = 0;

  constructor(
    private readonly onTimeout: () => void,
    private readonly ms = REALTIME_CONNECT_TIMEOUT_MS,
    private readonly timers: ConnectWatchTimers = realTimers,
  ) {}

  get armed(): boolean {
    return this.timer !== null;
  }

  begin(): void {
    this.cancel();
    this.arm(this.ms);
  }

  /**
   * 等麥克風（權限提示）期間不計時（審查修正 5）：run 進行中暫停倒數，結束後以剩下的時間繼續。
   * 期間被 cancel 或重新 begin 時，舊的這次結束不會重新計時。
   */
  async excluding<T>(run: () => Promise<T>): Promise<T> {
    const token = this.pause();
    try {
      return await run();
    } finally {
      this.resume(token);
    }
  }

  /** starting：頁面的 realtimeStarting（開始流程還沒結束，例如正在改路徑）。 */
  phase(phase: RealtimePhase, starting: boolean): void {
    if (phase === "connecting" || (phase === "off" && starting)) return;
    this.cancel();
  }

  cancel(): void {
    this.token++;
    this.pausedLeft = null;
    if (this.timer === null) return;
    this.timers.clear(this.timer);
    this.timer = null;
  }

  private arm(ms: number): void {
    this.deadline = this.timers.now() + ms;
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.onTimeout();
    }, ms);
  }

  private pause(): number | null {
    if (this.timer === null) return null;
    this.timers.clear(this.timer);
    this.timer = null;
    this.pausedLeft = Math.max(0, this.deadline - this.timers.now());
    return ++this.token;
  }

  private resume(token: number | null): void {
    if (token === null || token !== this.token || this.pausedLeft === null) return;
    const left = this.pausedLeft;
    this.pausedLeft = null;
    this.arm(left);
  }
}
