// DUCK-3：鴨子終端的頁面在 Nous 說話時，把 Nous 回話的音量（遠端音訊串流的 RMS）回報給核心，
// 核心轉成 duck-link presence 的 speech_level，鴨子才能「說話時跟著音量點頭」。
// - 只量遠端（模型回話）的串流，不碰麥克風；只送一個數字，不保存、不轉送聲音。
// - 只在通話的階段是 speaking 時送；約每 DUCK_LEVEL_INTERVAL_MS 一次，和上一次送出的差夠大才送。
// - 純邏輯，計時器可注入；測試見 tests/duck-terminal.test.ts。
import { DUCK_LEVEL_INTERVAL_MS, DUCK_LEVEL_MIN_DELTA } from "../shared/duck-terminal.ts";

export interface DuckSpeechLevelOptions {
  /** 送出一個 RMS（0～1）。失敗由呼叫端吞掉，不影響通話。 */
  send(rms: number): void;
  intervalMs?: number;
  minDelta?: number;
  /** 測試注入的計時器（預設 setInterval／clearInterval）。 */
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

export class DuckSpeechLevel {
  private timer: unknown = null;
  private latest: number | null = null;
  private lastSent: number | null = null;

  constructor(private readonly options: DuckSpeechLevelOptions) {}

  /** 遠端串流量到的 RMS（browserWatchLevel 每 50 ms 一個）。 */
  feed(rms: number): void {
    if (!Number.isFinite(rms)) return;
    this.latest = Math.min(1, Math.max(0, rms));
  }

  /** 通話的階段（RealtimePhase）。speaking 時開始定時送，其他階段停。 */
  phase(phase: string): void {
    if (phase === "speaking") return this.start();
    this.halt();
  }

  /** 通話結束或串流停止。 */
  stop(): void {
    this.halt();
    this.latest = null;
  }

  private start(): void {
    if (this.timer !== null) return;
    this.lastSent = null;
    const set = this.options.setTimer ?? ((run, ms) => setInterval(run, ms));
    this.timer = set(() => this.tick(), this.options.intervalMs ?? DUCK_LEVEL_INTERVAL_MS);
  }

  private halt(): void {
    if (this.timer === null) return;
    const clear = this.options.clearTimer ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
    clear(this.timer);
    this.timer = null;
    this.lastSent = null;
  }

  private tick(): void {
    const rms = this.latest;
    if (rms === null) return;
    if (this.lastSent !== null && Math.abs(rms - this.lastSent) < (this.options.minDelta ?? DUCK_LEVEL_MIN_DELTA)) return;
    this.lastSent = rms;
    this.options.send(Math.round(rms * 1000) / 1000);
  }
}
