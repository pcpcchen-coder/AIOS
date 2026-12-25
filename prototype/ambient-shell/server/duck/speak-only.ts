import { randomBytes } from "node:crypto";
import { DUCK_SPEAK_REASON, DUCK_SPEAK_TOKEN, isReceiveOnlyOffer, type DuckSpeakAction, type DuckSpeakReport } from "../../shared/duck-speak-only.ts";
import type { Readiness } from "../realtime-contracts.ts";
import type { SpeakOnlyEvents, SpeakOnlyLine } from "../live-route.ts";

// DUCK-12：只播不收的核心端（NOUS_DUCK_SPEAK_ONLY，預設關）。
// 順序：請頁面開連線 → 頁面換 SDP（不是 recvonly 就拒絕，不往上游送）→ 頁面連上、上游開始 → grant（之後接鴨子：這一次讓不讓 Nous 說）
// → 頁面開播放 → 才把句子送給模型 → 頁面聽到聲音又停了 → 掛斷。
// 這條路沒有記憶、沒有工具、不改用 API key 計費；模型要交辦也不理。句子不寫進 log。
// 只有 done 代表「頁面播出聲音、也停了」；句子送出之後才出問題一律是 unknown（可能已經出聲），不當成沒說。

export const SPEAK_ONLY_INSTRUCTIONS =
  "你只負責把系統給你的那一句話，用清楚、有精神的台灣國語原樣念出來一次。只念「」裡面的字，不要加字、不要改字、不要打招呼、不要發問；念完就停，之後不要再說話。";

export const speakOnlyLine = (sentence: string): string => `請念出「${sentence}」`;

export const SPEAK_ONLY_MS = {
  /** 從請頁面開連線，到頁面與上游都好了。 */
  connect: 20_000,
  /** 頁面收到 play 到播放元素開了。 */
  open: 3_000,
  /** 等鴨子回答這一次讓不讓說。 */
  grant: 5_000,
  /** 送出句子到頁面說播完。 */
  speak: 15_000,
  /** 叫頁面停到它說停了。 */
  stop: 2_000,
  /** 播完之後等逐字稿。 */
  words: 1_000,
} as const;

/**
 * 暫定值，沒有依實際用量調過：每一次都會用到 ChatGPT 方案的額度。只算真的向上游連線的次數，連不成的也算。
 * 叫一個人最多 3 次、每 30 秒一次，冷卻要比那個間隔短。只記在記憶體，核心重開就歸零。
 */
export const SPEAK_ONLY_LIMITS = { cooldownMs: 10_000, perHour: 12, perDay: 40 } as const;

const HOUR_MS = 3_600_000;

export interface SpeakOnlyAsk {
  /** 連線好了、出聲之前問一次；不是 true 就不出聲，直接掛斷。 */
  grant(): Promise<boolean>;
  /** 鴨子等多久（duck-link 提案的 reply_within_ms）：這之前沒有連好就不問了，它已經自己叫了。 */
  replyWithinMs?: number;
}

export interface SpeakOnlyResult {
  /**
   * done：頁面播出聲音，也停了。unknown：句子可能已經送出，之後才出問題。
   * not_spoken：句子確定沒送出。不等於沒出聲：模型會不會自己開口，沒打過真的通話前不知道。
   */
  status: "done" | "unknown" | "not_spoken";
  reason: string | null;
  /** 上游回報的念出內容和句子相不相同；沒有逐字稿時 unknown。 */
  words: "match" | "mismatch" | "unknown";
  /** 頁面回報播放與連線都關了。Chromium 之後還會把音效卡多留幾秒，這裡看不到。 */
  page_stopped: boolean;
  /** 開始到可以說話花了多久；沒連上時 null。 */
  ready_ms: number | null;
}

export interface DuckSpeakOnlyOptions {
  terminal: string;
  /** 送 SSE 給鴨子終端的頁面；回傳送到幾個。 */
  request(action: DuckSpeakAction, token: string): number;
  readiness(): Readiness;
  connect(offerSdp: string, instructions: string, events: SpeakOnlyEvents, signal: AbortSignal): Promise<SpeakOnlyLine>;
  /** 有任何通話開著。 */
  busy(): boolean;
  log?: (line: string) => void;
  now?: () => number;
  ms?: Partial<Record<keyof typeof SPEAK_ONLY_MS, number>>;
  limits?: Partial<Record<keyof typeof SPEAK_ONLY_LIMITS, number>>;
}

type Mark = DuckSpeakReport | "started" | "words";

interface Run {
  token: string;
  seen: Set<Mark>;
  waiters: Set<() => void>;
  abort: AbortController;
  broken: string | null;
  offered: boolean;
  line: SpeakOnlyLine | null;
  said: string;
}

export class SpeakOnlyRefused extends Error {}

const normalize = (text: string): string => text.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();

export class DuckSpeakOnly {
  private run: Run | null = null;
  /** 向上游連線的時間，只留最近一天。 */
  private dials: number[] = [];
  private readonly limits: Record<keyof typeof SPEAK_ONLY_LIMITS, number>;
  private readonly now: () => number;
  private readonly ms: Record<keyof typeof SPEAK_ONLY_MS, number>;

  constructor(private readonly options: DuckSpeakOnlyOptions) {
    // 單調時鐘：Mac 調時間時冷卻與次數不會亂。
    this.now = options.now ?? (() => performance.now());
    this.limits = { ...SPEAK_ONLY_LIMITS, ...options.limits };
    this.ms = { ...SPEAK_ONLY_MS, ...options.ms };
  }

  get active(): boolean {
    return this.run !== null;
  }

  /** 現在不能再打的原因。 */
  private limited(): string | null {
    const now = this.now();
    this.dials = this.dials.filter((t) => now - t < 24 * HOUR_MS);
    if (now - (this.dials.at(-1) ?? -Infinity) < this.limits.cooldownMs) return "cooldown";
    if (this.dials.filter((t) => now - t < HOUR_MS).length >= this.limits.perHour) return "hour_limit";
    return this.dials.length >= this.limits.perDay ? "day_limit" : null;
  }

  async speak(sentence: string, ask?: SpeakOnlyAsk): Promise<SpeakOnlyResult> {
    const refused = (reason: string): SpeakOnlyResult => ({ status: "not_spoken", reason, words: "unknown", page_stopped: true, ready_ms: null });
    if (this.run || this.options.busy()) return refused("busy");
    const ready = this.options.readiness();
    if (!ready.ready) return refused(ready.reason);
    const limited = this.limited();
    if (limited) return refused(limited);
    const at = this.now();
    const run: Run = { token: `ds_${randomBytes(16).toString("hex")}`, seen: new Set(), waiters: new Set(), abort: new AbortController(), broken: null, offered: false, line: null, said: "" };
    this.run = run;
    let status: SpeakOnlyResult["status"] = "not_spoken";
    let readyMs: number | null = null;
    let pages = 0;
    try {
      pages = this.options.request("open", run.token);
      if (pages !== 1) throw new SpeakOnlyRefused(pages === 0 ? "no_page" : "many_pages");
      await this.wait(run, ["ready", "started"], Math.min(this.ms.connect, ask?.replyWithinMs ?? Infinity), "connect_timeout");
      readyMs = Math.round(this.now() - at);
      if (ask) {
        const answer = await this.until(run, Promise.resolve().then(() => ask.grant()).catch(() => false), this.ms.grant);
        if (answer !== true) throw new SpeakOnlyRefused(answer === null ? "grant_timeout" : "not_granted");
      }
      this.options.request("play", run.token);
      await this.wait(run, ["playing"], this.ms.open, "play_timeout");
      // 先當成可能送出了：分段送到一半丟例外時，前面的可能已經念出來。
      status = "unknown";
      if (!run.line!.say(speakOnlyLine(sentence))) {
        status = "not_spoken";
        throw new SpeakOnlyRefused("connection_lost");
      }
      await this.wait(run, ["played"], this.ms.speak, "speak_timeout");
      status = "done";
      await this.wait(run, ["words"], this.ms.words, "no_words").catch(() => undefined);
    } catch (err) {
      run.broken ??= err instanceof SpeakOnlyRefused ? err.message : "error";
    }
    const reason = status === "done" ? null : run.broken;
    // 收尾：頁面停播、上游掛斷；頁面沒回報就照實說不知道。
    if (pages > 0 && !run.seen.has("stopped")) this.options.request("stop", run.token);
    run.abort.abort();
    run.line?.close();
    run.broken = null;
    const stopped = pages === 0 || (pages === 1 && (await this.wait(run, ["stopped"], this.ms.stop, "stop_timeout").then(() => true, () => false)));
    this.run = null;
    const said = normalize(run.said);
    const result: SpeakOnlyResult = { status, reason, words: said === "" ? "unknown" : said === normalize(sentence) ? "match" : "mismatch", page_stopped: stopped, ready_ms: readyMs };
    this.options.log?.(`只播不收：${result.status}${reason ? `（${reason}）` : ""}，${readyMs === null ? "沒有連上" : `${readyMs} ms 連上`}，念的字${{ match: "相同", mismatch: "不同", unknown: "不知道" }[result.words]}，頁面${stopped ? "已停播" : "沒有回報停播"}`);
    return result;
  }

  /** 有人要用通話了：馬上讓開。 */
  yield(): void {
    if (this.run) this.breakRun(this.run, "call_started");
  }

  /** 頁面換 SDP。每個權杖只能換一次。 */
  async call(token: unknown, page: string, offerSdp: string): Promise<string> {
    const run = this.owned(token, page);
    // 收尾時 broken 會清掉，所以也看 abort：晚到的 /call 不再向上游連線、不多算一次。
    if (!run || run.offered || run.broken || run.abort.signal.aborted) throw new SpeakOnlyRefused("not_current");
    run.offered = true;
    if (!isReceiveOnlyOffer(offerSdp)) {
      this.breakRun(run, "offer_would_send");
      throw new SpeakOnlyRefused("offer_would_send");
    }
    this.dials.push(this.now());
    let line: SpeakOnlyLine;
    try {
      line = await this.options.connect(offerSdp, SPEAK_ONLY_INSTRUCTIONS, {
        started: () => this.mark(run, "started"),
        said: (text) => {
          run.said += text;
          this.mark(run, "words");
        },
        ended: (reason) => this.breakRun(run, reason),
      }, run.abort.signal);
    } catch (err) {
      const reason = (err as { reason?: unknown }).reason;
      this.breakRun(run, typeof reason === "string" && DUCK_SPEAK_REASON.test(reason) ? reason : "upstream");
      throw err;
    }
    if (this.run !== run || run.abort.signal.aborted) {
      line.close();
      throw new SpeakOnlyRefused("not_current");
    }
    run.line = line;
    return line.answerSdp;
  }

  report(token: unknown, page: string, state: DuckSpeakReport, reason?: string): boolean {
    const run = this.owned(token, page);
    if (!run) return false;
    if (state === "failed") this.breakRun(run, reason && DUCK_SPEAK_REASON.test(reason) ? reason : "page_failed");
    else {
      this.mark(run, state);
      // 還沒播完頁面就自己停了（例如開始一般通話）。
      if (state === "stopped" && !run.seen.has("played")) this.breakRun(run, "page_stopped");
    }
    return true;
  }

  private owned(token: unknown, page: string): Run | null {
    if (typeof token !== "string" || !DUCK_SPEAK_TOKEN.test(token) || page !== this.options.terminal) return null;
    return this.run?.token === token ? this.run : null;
  }

  private mark(run: Run, mark: Mark): void {
    run.seen.add(mark);
    for (const wake of [...run.waiters]) wake();
  }

  private breakRun(run: Run, reason: string): void {
    run.broken ??= reason;
    for (const wake of [...run.waiters]) wake();
  }

  /** 都到齊才 resolve；中途壞掉或逾時就 reject。 */
  private wait(run: Run, marks: readonly Mark[], ms: number, timeout: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = (err: string | null) => {
        clearTimeout(timer);
        run.waiters.delete(check);
        if (err === null) resolve();
        else reject(new SpeakOnlyRefused(err));
      };
      const check = () => {
        if (marks.every((m) => run.seen.has(m))) done(null);
        else if (run.broken) done(run.broken);
      };
      const timer = setTimeout(() => done(timeout), ms);
      run.waiters.add(check);
      check();
    });
  }

  /** 等別人回答（grant）時壞掉或逾時就不等了，回 null；晚到的回答不採用。 */
  private until<T>(run: Run, answer: Promise<T>, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      const done = (value: T | null) => {
        clearTimeout(timer);
        run.waiters.delete(check);
        resolve(run.broken ? null : value);
      };
      const check = () => {
        if (run.broken) done(null);
      };
      const timer = setTimeout(() => done(null), ms);
      run.waiters.add(check);
      check();
      void answer.then(done);
    });
  }
}
