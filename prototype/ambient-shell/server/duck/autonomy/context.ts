import type { DuckReportPhase } from "../../../shared/duck-terminal.ts";
import type { SessionLifecycleEvent } from "../../realtime-routes.ts";
import { isAwake } from "./gate.ts";
import { SEND_ITEMS, type SendItem } from "./send-items.ts";

// 新版影子模式（shadow2，ADR-0036）給模型的「做事的理由」。全部是 Nous 自己就知道的結果標籤：
// 沒有對話內容、時間點、人名或記憶。每一項都會離開家裡，所以各自要在 NOUS_DUCK_AUTONOMY_SEND 列出來才送，預設都不送。
// 還沒有資料來源、所以這裡沒有的：聲音方向、有沒有看到臉（要鴨子端先回報）。
// 之後加上時也不能說成「有人在」：電視之類的固定聲源、螢幕裡的臉都會被算進去。

export type Ago = "just_now" | "within_hour" | "hours" | "long";

export interface AutonomyContext {
  /** 距離上次和鴨子對話多久；不知道是 null。 */
  since_talk?: Ago | null;
  /** 今天和鴨子對話多不多；不知道是 null。 */
  talks_today?: "none" | "few" | "many" | null;
  /** 上次想做的事；沒有紀錄是 null。影子模式沒有真的做。 */
  last_action?: { action: string; ago: Ago } | null;
  /** 今天想做過幾次。 */
  actions_today?: number;
}

/** 對話結束後等多久才想（自訂，暫定）：不搶在使用者的下一句前面。 */
export const TALK_SETTLE_MS = 30_000;
/** 醒著時多久沒對話算「很久」；也是這個觸發的間隔（自訂，暫定）。 */
export const LONG_QUIET_MS = 3 * 3_600_000;
/** 一天幾次對話算多（自訂，暫定）。 */
export const MANY_TALKS = 4;
const CHECK_MS = 60_000;

export function ago(ms: number): Ago {
  if (ms < 5 * 60_000) return "just_now";
  if (ms < 60 * 60_000) return "within_hour";
  return ms < 4 * 3_600_000 ? "hours" : "long";
}

const startOfDay = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/**
 * 鴨子終端的對話：什麼時候結束、今天幾次。只放在記憶體，Nous 重開之後不知道的就是 null，不當成 0。
 * 喚醒之後沒人說話就結束的不算對話（頁面沒有回報 thinking）。電視之類的聲音讓模型回話時還是會算進來。
 */
export class TalkTracker {
  private readonly startedAt: number;
  private readonly open = new Map<string, boolean>();
  private ends: number[] = [];
  private last: number | null = null;
  private quietFrom: number;
  private settle: ReturnType<typeof setTimeout> | null = null;
  private readonly timer: ReturnType<typeof setInterval> | null;

  constructor(private readonly o: { page: string; send: ReadonlySet<SendItem>; fire: (trigger: "talk_ended" | "long_quiet") => void; now: () => number }) {
    this.startedAt = this.quietFrom = o.now();
    this.timer = o.send.has("long_quiet") ? setInterval(() => this.checkQuiet(), CHECK_MS) : null;
    this.timer?.unref?.();
  }

  event(e: SessionLifecycleEvent): void {
    if (e.kind === "started" && e.page === this.o.page) {
      this.clearSettle();
      this.open.set(e.sessionId, false);
    } else if (e.kind === "connected" && e.page === this.o.page && !this.open.has(e.sessionId)) {
      // 改路徑或重建後的工作階段沒有 started。
      this.clearSettle();
      this.open.set(e.sessionId, false);
    } else if (e.kind === "ended") {
      const talked = this.open.get(e.sessionId);
      this.open.delete(e.sessionId);
      if (talked) this.ended();
    }
  }

  phase(sessionId: string, phase: DuckReportPhase): void {
    if (phase === "thinking" && this.open.has(sessionId)) this.open.set(sessionId, true);
  }

  private ended(): void {
    const now = this.o.now();
    this.last = this.quietFrom = now;
    this.ends = [...this.ends.filter((t) => t >= startOfDay(now)), now];
    if (!this.o.send.has("talk_ended")) return;
    this.clearSettle();
    this.settle = setTimeout(() => {
      this.settle = null;
      this.o.fire("talk_ended");
    }, TALK_SETTLE_MS);
    this.settle.unref?.();
  }

  private checkQuiet(): void {
    const now = this.o.now();
    // 休息時段不算進「沒人跟它說話」的時間：早上從醒來重新算。
    if (!isAwake(new Date(now).getHours())) this.quietFrom = now;
    else if (now - this.quietFrom >= LONG_QUIET_MS) {
      this.quietFrom = now;
      this.o.fire("long_quiet");
    }
  }

  sinceTalk(): Ago | null {
    const now = this.o.now();
    if (this.last !== null) return ago(now - this.last);
    // 這次啟動之後沒有對話：開得夠久才能確定是 long。
    return ago(now - this.startedAt) === "long" ? "long" : null;
  }

  talksToday(): "none" | "few" | "many" | null {
    const midnight = startOfDay(this.o.now());
    const n = this.ends.filter((t) => t >= midnight).length;
    if (n >= MANY_TALKS) return "many";
    // 今天才啟動的：之前有沒有對話不知道。
    if (this.startedAt > midnight) return null;
    return n ? "few" : "none";
  }

  private clearSettle(): void {
    if (this.settle) clearTimeout(this.settle);
    this.settle = null;
  }

  stop(): void {
    this.clearSettle();
    if (this.timer) clearInterval(this.timer);
  }
}

/** 只放使用者同意的項目；沒同意的連鍵都沒有。 */
export function contextFor(send: ReadonlySet<SendItem>, talk: Pick<TalkTracker, "sinceTalk" | "talksToday">, acts: readonly { at: number; action: string }[], now: number): AutonomyContext {
  const last = acts.at(-1);
  const midnight = startOfDay(now);
  return {
    ...(send.has("since_talk") ? { since_talk: talk.sinceTalk() } : {}),
    ...(send.has("talks_today") ? { talks_today: talk.talksToday() } : {}),
    ...(send.has("last_action") ? { last_action: last ? { action: last.action, ago: ago(now - last.at) } : null } : {}),
    ...(send.has("actions_today") ? { actions_today: acts.filter((a) => a.at >= midnight).length } : {}),
  };
}

const LINES: Partial<Record<SendItem, string>> = {
  talk_ended: "The trigger talk_ended means a conversation with the duck ended a moment ago.",
  long_quiet: "The trigger long_quiet means nobody has talked with the duck for hours. It does not mean that nobody is home.",
  since_talk: "since_talk is roughly how long ago the last conversation with the duck ended.",
  talks_today: "talks_today is how many conversations the duck had today, roughly.",
  last_action: "last_action is what the duck last chose. Do not pick the same thing again soon after.",
  actions_today: "actions_today is how many times it chose to act today.",
};

/** 新版的說明：大多時候安靜，偶爾可以有小動作。只說明有送出的項目。 */
export function shadow2System(send: ReadonlySet<SendItem>): string {
  return [
    "You decide whether a small home robot duck does something small on its own right now.",
    "You get one JSON status summary and must call choose_action exactly once with one action from its list. Do not write any text.",
    'The duck lives with a family and is calm most of the time, so "none" is often right. Now and then a small movement makes it feel alive: a glance to one side, a look around, or a change of expression. It does not need a special reason for that.',
    "look turns the head, express changes the eyes, gesture plays a short head move, say speaks one fixed sentence that the program writes.",
    ...SEND_ITEMS.flatMap((i) => (send.has(i) && LINES[i] ? [LINES[i]!] : [])),
    "A null value means the reading is not known. Never treat an unknown reading as a problem.",
  ].join("\n");
}
