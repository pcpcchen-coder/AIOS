import type { Locale } from "../../shared/i18n.mjs";
import { DuckHonesty } from "./duck-voice.ts";
import type { LiveMemoryReason } from "../../shared/realtime-route.ts";
import type { LiveCallerMemory } from "../realtime-contracts.ts";
import type { LiveCallPort, LiveMemoryPort, VoiceRoute } from "./live.ts";

/**
 * 沒有記憶層的 Nous（瀏覽器版、npm start）上，鴨子終端頁面的即時語音（ChatGPT 方案路徑）：不帶任何記憶，只做 DuckHonesty。
 * 對 LiveCall 來說和沒有記憶 port 一樣：connect 照常（block null、active false）、沒有 recall_memory、沒有交辦攔截。
 * API key 路徑不用它：記憶沒開時那條路徑沒有核心旁路，核心聽不到逐字稿（只有 instructions 的規則，見 server/realtime.ts）。
 */
export class DuckNoMemoryPort implements LiveMemoryPort {
  readonly route: VoiceRoute = "live";
  readonly reason: LiveMemoryReason | null = "unavailable";
  readonly usedFacts = 0;
  readonly memoryActive = false;
  private call: LiveCallPort | null = null;
  private ended = false;
  private readonly honesty: DuckHonesty;

  constructor(options: { locale?: Locale; now: () => number }) {
    this.honesty = new DuckHonesty({
      locale: options.locale,
      now: options.now,
      inject: (line) => {
        const call = this.call;
        if (!call?.active || this.ended) return false;
        call.inject("speakable", line);
        return true;
      },
    });
  }

  connect<T extends { closed: Promise<void> }>(run: (block: string | null, signal: AbortSignal | null, active: boolean) => Promise<T>): Promise<T> {
    return run(null, null, false);
  }
  noControl(): void {}
  expectSpoken(_sentence: string): void {}
  bind(call: LiveCallPort): void {
    this.call = call;
    void call.closed.then(() => this.close());
  }
  carriesMemory(): boolean { return false; }
  started(): void {}
  afterGreeting(_named: boolean): void {}
  onUserSpeechStart(_at: number): void {}
  onAssistantAudioDone(_at: number): void {}
  onUserFinal(text: string, at: number): void {
    if (!this.ended) this.honesty.user(text, at, "none");
  }
  onAssistantFinal(text: string, at: number): void {
    if (!this.ended) this.honesty.assistant(text, at, "none");
  }
  callerPort(): LiveCallerMemory | null { return null; }
  close(): void { this.ended = true; }
}
