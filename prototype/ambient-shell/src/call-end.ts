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
    const eligible = view.listening && !view.draft.trim() && !view.consent && !view.composing && !view.callActive;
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
}

const realTimers: ConnectWatchTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * 連線逾時：begin() 開始倒數（開始即時語音、每次開始一個工作階段）；通話進入連線中以外的階段（連上或結束）就取消。
 * 改路徑時（live 失敗、starting 仍為 true 的 off）不取消。逾時呼叫 onTimeout 一次。
 */
export class ConnectWatch {
  private timer: unknown = null;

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
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.onTimeout();
    }, this.ms);
  }

  /** starting：頁面的 realtimeStarting（開始流程還沒結束，例如正在改路徑）。 */
  phase(phase: RealtimePhase, starting: boolean): void {
    if (phase === "connecting" || (phase === "off" && starting)) return;
    this.cancel();
  }

  cancel(): void {
    if (this.timer === null) return;
    this.timers.clear(this.timer);
    this.timer = null;
  }
}
