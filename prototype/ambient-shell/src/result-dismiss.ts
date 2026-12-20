import type { Surface } from "./shell-state.ts";

// 終端機頁面（Pi kiosk）的任務成果卡自動收起（George 2026-12-20 決定，審查修正 8）。純邏輯，main.ts 接線。
// Pi 沒有鍵盤、常常沒人在看：交辦任務完成後打開的成果卡（artifact）或失敗卡（error）會一直開著，回憶模式就一直「忙碌」。
// 「收起」只關視圖：不取消、不刪除任務；成果照常留在成果紀錄，之後可以用平常的方式再打開。

/** 終端機頁面上，任務成果卡打開（或最後一次被操作）多久之後自動收起。 */
export const TERMINAL_RESULT_DISMISS_MS = 300_000;

/**
 * 會自動收起的畫面：任務成果卡與任務失敗卡（帶 task_id）。確認卡（Action Gate）、設定、記憶、家人、成果紀錄、
 * 查詢結果、進度、提示等都不是任務成果，一律不收。
 */
export function isTaskResultSurface(surface: Surface | null): surface is Surface {
  return surface !== null && (surface.kind === "artifact" || surface.kind === "error") && surface.task_id !== null;
}

/**
 * step() 回傳 true 時呼叫端送 dismiss。只在終端機頁面作用（terminal=false 時永遠 false，Mac 主視窗不自動收起）。
 * 同一張卡（surface_id）從打開或最後一次 touch() 起算；換卡重新計時。
 */
export class TerminalResultDismiss {
  private surfaceId: string | null = null;
  private since = 0;

  constructor(
    private readonly terminal: boolean,
    private readonly ms = TERMINAL_RESULT_DISMISS_MS,
  ) {}

  /** 使用者操作這張卡（點按、捲動、按鍵）：重新計時。 */
  touch(now: number): void {
    if (this.surfaceId !== null) this.since = now;
  }

  step(now: number, surface: Surface | null): boolean {
    if (!this.terminal || !isTaskResultSurface(surface)) {
      this.surfaceId = null;
      return false;
    }
    if (surface.surface_id !== this.surfaceId) {
      this.surfaceId = surface.surface_id;
      this.since = now;
      return false;
    }
    if (now - this.since < this.ms) return false;
    this.surfaceId = null;
    return true;
  }
}
