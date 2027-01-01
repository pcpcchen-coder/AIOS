import { FAN_STATUS_STALE_MS, SCREEN_STALE_MS, type FanState, type FanWant, type ScreenState, type TerminalFanStatus } from "../shared/day-night.ts";
import { WINDOW_REQUEST_FRESH_MS, type WindowMode } from "../shared/terminal-window.ts";

// DN-3（George 2026-11-08）：終端機頁面回報的螢幕狀態（開／關），給 Pi 套件的 aios-display 讀。
// 只在記憶體記「識別碼 → 狀態與時間」；不寫檔、不記 log。沒收到或太舊一律回「開」（寧可亮著，不卡在黑畫面）。
// FAN-1（George 2026-12-27）：頁面同一次回報也帶風扇要「關」或「自動」，給 aios-fan 讀；沒收到或太舊一律「自動」。
// aios-fan 回報的實際風扇狀態與溫度也只記在記憶體，設定頁經 settings.day_night.fan 顯示（太舊就不顯示）。

export class TerminalDisplay {
  private readonly reports = new Map<string, { screen: ScreenState; fan: FanWant; at: number }>();
  /** WIN-1：頁面要求的全螢幕／視窗模式（最近一次）。 */
  private readonly windows = new Map<string, { mode: WindowMode; at: number }>();
  /** FAN-1：aios-fan 最近一次回報（最新的一筆）。 */
  private fanReport: (TerminalFanStatus & { at: number }) | null = null;
  private fanStaleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: { now?: () => number; staleMs?: number; fanStaleMs?: number; onFanChange?: () => void } = {}) {}

  private get now(): number {
    return (this.options.now ?? Date.now)();
  }

  report(id: string, screen: ScreenState, fan: FanWant = "auto"): void {
    this.reports.set(id, { screen, fan, at: this.now });
  }

  /** WIN-1：頁面要求改成全螢幕或視窗（aios-display 下一次讀到時套用）。 */
  requestWindow(id: string, mode: WindowMode): void {
    this.windows.set(id, { mode, at: this.now });
  }

  /**
   * screen：aios-display 要套用的狀態；fresh：有沒有夠新的頁面回報。
   * window：WINDOW_REQUEST_FRESH_MS 內的全螢幕／視窗請求，沒有時 null（Pi 維持現狀）。
   * fan：aios-fan 要套用的風扇（off＝夜間關；auto＝交給 kernel）；沒有夠新的回報時一律 auto。
   */
  view(id: string): { screen: ScreenState; fresh: boolean; window: WindowMode | null; fan: FanWant } {
    const r = this.reports.get(id);
    const fresh = !!r && this.now - r.at < (this.options.staleMs ?? SCREEN_STALE_MS);
    const w = this.windows.get(id);
    const window = w && this.now - w.at < WINDOW_REQUEST_FRESH_MS ? w.mode : null;
    return { screen: fresh ? r!.screen : "on", fresh, window, fan: fresh ? r!.fan : "auto" };
  }

  /** FAN-1：aios-fan 回報實際狀態。狀態、終端機或整數溫度變了才通知（設定頁更新）；太舊時再通知一次。 */
  reportFan(id: string, state: FanState, tempC: number | null): void {
    const prev = this.fanStatus();
    const next = { terminal: id, state, temp_c: tempC };
    this.fanReport = { ...next, at: this.now };
    const changed = !prev || prev.terminal !== id || prev.state !== state || roundTemp(prev.temp_c) !== roundTemp(tempC);
    if (this.fanStaleTimer) clearTimeout(this.fanStaleTimer);
    const stale = this.options.fanStaleMs ?? FAN_STATUS_STALE_MS;
    this.fanStaleTimer = setTimeout(() => {
      this.fanStaleTimer = null;
      this.options.onFanChange?.();
    }, stale);
    this.fanStaleTimer.unref?.();
    if (changed) this.options.onFanChange?.();
  }

  /** FAN-1：夠新的 aios-fan 回報；沒有或太舊時 null（設定頁不說風扇關了）。 */
  fanStatus(): TerminalFanStatus | null {
    const r = this.fanReport;
    if (!r || this.now - r.at >= (this.options.fanStaleMs ?? FAN_STATUS_STALE_MS)) return null;
    return { terminal: r.terminal, state: r.state, temp_c: r.temp_c };
  }
}

function roundTemp(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}
