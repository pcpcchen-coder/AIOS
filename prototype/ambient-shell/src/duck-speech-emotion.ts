// DUCK-7：鴨子終端的頁面在 Nous 說話時，把「正在說的那句話」的情緒送給核心，核心轉成鴨子的 express（until: speech_end），
// 鴨子的眼睛跟著那句話換表情、說完回到對話狀態的表情（Nous Duck ADR-0023）。
// - 輸入只有兩種真實事件：助理逐字稿的片段（onAssistantPartial／onAssistantTranscript）與通話階段（speaking 開始／結束）。
//   沒有逐字稿就不送；判斷不出情緒的句子不送（鴨子留在「說話」表情）。
// - 對時：逐字稿通常比聲音先到。開始播放（phase 進入 speaking）的那一刻當作第 0 秒，第 k 句在
//   「前面各句估計念多久的總和」時送出（提早 DUCK_EMOTION_LEAD_S），維持「這句估計念多久」。估計沒有用實際聲音校準過。
// - 只送情緒名稱與秒數，不送文字。純邏輯，計時器與時鐘可注入；測試見 tests/duck-speech-emotion.test.ts。
import {
  classifySentence,
  DUCK_EMOTION_LEAD_S,
  DUCK_EMOTION_MAX_S,
  DUCK_EMOTION_MIN_S,
  speechSeconds,
  splitSentences,
  type DuckSpeechEmotion,
} from "../shared/duck-speech-emotion.ts";

export interface DuckSpeechEmotionOptions {
  /** 送出一句話的情緒與維持秒數。失敗由呼叫端吞掉，不影響通話。 */
  send(expression: DuckSpeechEmotion, durationS: number): void;
  now?: () => number;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

interface Sentence {
  /** 這一段回話裡，這句開始的估計秒數。 */
  start: number;
  duration: number;
  emotion: DuckSpeechEmotion | null;
}

export class DuckSpeechEmotionTracker {
  /** 這一段回話已經切好的句子。 */
  private sentences: Sentence[] = [];
  /** 還沒遇到句尾的文字。 */
  private rest = "";
  /** 累積的片段原文（判斷片段是增量還是整段用）。 */
  private seen = "";
  private cursor = 0;
  /** 開始播放的時間（ms）；null＝還沒開始說。 */
  private speakingSince: number | null = null;
  private readonly timers = new Set<unknown>();
  /** 已經排程或送出的句子數。 */
  private scheduled = 0;

  constructor(private readonly options: DuckSpeechEmotionOptions) {}

  /** 助理逐字稿的片段（兩條語音路徑：一條給增量、一條可能給到目前為止的整段，兩種都收）。 */
  partial(text: string): void {
    if (!text) return;
    const delta = this.seen && text.startsWith(this.seen) ? text.slice(this.seen.length) : text;
    this.seen = this.seen && text.startsWith(this.seen) ? text : this.seen + text;
    this.push(delta);
  }

  /** 這一則回話的完整逐字稿到了：沒有句尾標點的最後一句也算一句。 */
  final(): void {
    const tail = this.rest.trim();
    this.rest = "";
    if (tail) this.add(tail);
    this.seen = "";
  }

  /**
   * 通話階段（RealtimePhase）。進入 speaking 開始對時；離開 speaking 就結束這一段回話。
   * 還沒開口就回到 listening／hearing／off／connecting（被插話、手掌停止、本機指令取消，或回話沒有聲音）也結束：
   * 這段回話已經收到的句子不會播出，留著會在下一段回話開口時一起排進去（先顯示上一段的情緒、後面整段往後偏）。
   * 只有 thinking 留著：逐字稿常在開口前、通話階段還是 thinking 時就到了。
   */
  phase(phase: string): void {
    if (phase === "speaking") {
      if (this.speakingSince !== null) return;
      this.speakingSince = this.now();
      this.scheduleFrom(this.scheduled);
      return;
    }
    if (this.speakingSince !== null || phase !== "thinking") this.reset();
  }

  /** 通話結束。 */
  stop(): void {
    this.reset();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private push(delta: string): void {
    const { sentences, rest } = splitSentences(this.rest + delta);
    this.rest = rest;
    for (const s of sentences) this.add(s);
  }

  private add(text: string): void {
    const duration = speechSeconds(text);
    this.sentences.push({ start: this.cursor, duration, emotion: classifySentence(text) });
    this.cursor += duration;
    if (this.speakingSince !== null) this.scheduleFrom(this.scheduled);
  }

  private scheduleFrom(index: number): void {
    const since = this.speakingSince;
    if (since === null) return;
    for (let i = index; i < this.sentences.length; i++) {
      const s = this.sentences[i];
      this.scheduled = i + 1;
      if (!s.emotion) continue;
      const elapsed = (this.now() - since) / 1000;
      const end = s.start + s.duration;
      if (end <= elapsed) continue; // 已經念過了
      const at = Math.max(0, s.start - DUCK_EMOTION_LEAD_S - elapsed);
      const emotion = s.emotion;
      const fire = () => {
        const left = end - (this.now() - since) / 1000; // 從現在到這句估計念完
        this.options.send(emotion, round(Math.min(DUCK_EMOTION_MAX_S, Math.max(DUCK_EMOTION_MIN_S, left))));
      };
      if (at <= 0) {
        fire();
        continue;
      }
      const set = this.options.setTimer ?? ((run, ms) => setTimeout(run, ms));
      const handle = set(() => {
        this.timers.delete(handle);
        if (this.speakingSince === since) fire();
      }, Math.round(at * 1000));
      this.timers.add(handle);
    }
  }

  private reset(): void {
    const clear = this.options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    for (const handle of this.timers) clear(handle);
    this.timers.clear();
    this.sentences = [];
    this.rest = "";
    this.seen = "";
    this.cursor = 0;
    this.scheduled = 0;
    this.speakingSince = null;
  }
}

const round = (s: number) => Math.round(s * 10) / 10;
