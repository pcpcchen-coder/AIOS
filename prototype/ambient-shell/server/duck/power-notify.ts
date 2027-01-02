import type { EventMessage, StateMessage } from "../../shared/duck-link.ts";
import { voltageFresh } from "./autonomy/snapshot.ts";
import { REST_READING_MAX_S, restReading, type DuckDown } from "./battery-report.ts";
import type { DuckNotification } from "./errand-reporter.ts";
import { isMock } from "./exec.ts";
import type { DuckLink } from "./link.ts";

// 鴨子電量過低的 Mac 通知（NOUS_DUCK_POWER_NOTIFY=on 才建立）。只跳通知：不說話、不送指令給鴨子，白天晚上都一樣。
//
//   1. 沒在充電又低電壓：看 state.battery 的 alert_level 與 charging，不靠事件。事件只在變嚴重時送一次，斷線時不補，
//      「先變低、後來才停止充電」也不會再送；看狀態這三種都補得到。
//   2. 鴨子要自己關機：事件 battery_low 帶 data.action = "power_off"（duck-link README「電量過低要關機」）。
//      這是鴨子的通知，不是請求；取消時鴨子不另外說，過了時間連線還在就是沒有關成。
//
// 斷線時分成兩種：先說過要關機才斷線，或原因不明。前者也只是依先後推斷，不是確認鴨子真的關好了。
// 電壓是舵機電池的，不代表整隻鴨子的電量。紀錄只在記憶體裡：Nous 重新啟動後，還是低電壓就會再通知一次。

/** 等多久才通知（暫定）：沒在充電等一下，讓同時送來的關機事件先到；不知道有沒有在充電就等久一點，剛連上時插座的讀值還沒到。 */
export const LOW_HOLD_MS = 10_000;
export const LOW_UNKNOWN_HOLD_MS = 90_000;
/** 恢復正常、或充電持續這麼久，才算這一次低電壓結束，之後可以再通知（暫定；避免讀值在門檻附近跳動時一直通知）。 */
export const LOW_RESET_MS = 10 * 60_000;
/** 事件裡的電壓超過這麼久就不放進通知（休息時每 3 分鐘量一次，留兩次）。 */
export const EVENT_VOLTAGE_MS = 6 * 60_000;
/** 事件沒說幾秒後關機時用的值。 */
export const POWER_OFF_DEFAULT_S = 60;
/** 對話中鴨子最多多等 5 分鐘，再留 1 分鐘給關機本身。 */
export const POWER_OFF_EXTRA_MS = 6 * 60_000;
/** state 超過這麼久沒更新就不拿來判斷。 */
const STALE_STATE_MS = 5_000;
const TICK_MS = 5_000;
/** macOS 沒收下時隔多久再試。 */
const RETRY_MS = 30_000;

export const DUCK_POWER_NOTES = {
  title: "鴨子",
  mockTitle: "鴨子（模擬）",
  low: "舵機電池偏低，沒有在充電。",
  lowVolts: "舵機電池偏低（{0} 伏），沒有在充電。",
  lowUnknown: "舵機電池偏低，不確定有沒有在充電。",
  lowUnknownVolts: "舵機電池偏低（{0} 伏），不確定有沒有在充電。",
  powerOff: "電量過低，鴨子要自己關機了。",
  powerOffVolts: "電量過低（舵機電池 {0} 伏），鴨子要自己關機了。",
} as const;

export interface DuckPowerNotifierOptions {
  link: Pick<DuckLink, "snapshot" | "onState" | "onEvent" | "onLink">;
  /** macOS 收下通知回 true。沒有給就不跳通知，只分辨斷線。 */
  show?: (note: DuckNotification) => Promise<boolean>;
  log?: (line: string) => void;
  now?: () => number;
  /** 測試用：0 表示不開計時器，由測試自己呼叫 tick()。 */
  tickMs?: number;
}

const volts = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 100 ? Math.round(v * 10) / 10 : null);
const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

export class DuckPowerNotifier {
  private readonly now: () => number;
  private readonly off: (() => void)[];
  private readonly timer: ReturnType<typeof setInterval> | null;
  /** 低電壓而且沒在充電（或不知道）是從什麼時候開始的。 */
  private lowSince: { at: number; charging: false | null } | null = null;
  private lowTold = false;
  /** 正常或在充電是從什麼時候開始的。 */
  private fineSince: number | null = null;
  private eventVolts: { value: number; measuredAt: number } | null = null;
  private powerOff: { until: number; volts: number | null; told: boolean } | null = null;
  private lastDown: DuckDown | null = null;
  private showing = false;
  private retryAt = 0;
  private stopped = false;
  private showProblem = false;

  constructor(private readonly options: DuckPowerNotifierOptions) {
    this.now = options.now ?? Date.now;
    this.off = [
      options.link.onState((state) => this.onState(state)),
      options.link.onEvent((event) => this.onEvent(event)),
      options.link.onLink((change) => (change.up ? this.onUp() : this.onDown())),
    ];
    const every = options.tickMs ?? TICK_MS;
    this.timer = every > 0 ? setInterval(() => void this.tick(), every) : null;
    this.timer?.unref?.();
    options.log?.(options.show ? "電量過低的 Mac 通知：打開" : "電量過低的 Mac 通知：這個版本不能跳通知，只分辨斷線的原因");
  }

  stop(): void {
    this.stopped = true;
    for (const f of this.off) f();
    if (this.timer) clearInterval(this.timer);
  }

  /** 鴨子現在沒有連線的原因；連著、或這次啟動後還沒連過時是 null。 */
  down(): DuckDown | null {
    return this.lastDown;
  }

  private onUp(): void {
    this.lastDown = null;
    this.lowSince = this.fineSince = null;
  }

  private onDown(): void {
    const at = this.now();
    const p = this.powerOff && at <= this.powerOff.until ? this.powerOff : null;
    this.lastDown = { why: p ? "low_battery_power_off" : "unknown", at, volts: p?.volts ?? null };
    this.lowSince = this.fineSince = null;
    this.options.log?.(p ? "斷線：鴨子先說過電量過低要關機（low_battery_power_off）" : "斷線：原因不明（unknown）");
  }

  private onEvent(event: EventMessage): void {
    if (event.event !== "battery_low") return;
    const data = event.data ?? {};
    const at = this.now();
    const value = volts(data.voltage_v);
    if (value !== null) this.eventVolts = { value, measuredAt: at - (positive(data.reading_age_s) ?? 0) * 1000 };
    // 不認得的 action 當成一般的低電壓，由 state 判斷。
    if (data.action !== "power_off") return;
    if (this.powerOff && at <= this.powerOff.until) return;
    this.powerOff = { until: at + (positive(data.action_in_s) ?? POWER_OFF_DEFAULT_S) * 1000 + POWER_OFF_EXTRA_MS, volts: value, told: false };
    // 關機的通知已經說了電量過低，同一次低電壓不再另外通知。
    this.lowTold = true;
    this.retryAt = 0;
    this.options.log?.("鴨子說電量過低要關機（power_off）");
    void this.tick();
  }

  private onState(state: StateMessage): void {
    const at = this.now();
    const battery = state.battery;
    const level = battery?.alert_level;
    const low = level === "warn" || level === "critical";
    if (level === "ok" || (low && battery?.charging === true)) {
      this.lowSince = null;
      this.fineSince ??= at;
      if (at - this.fineSince >= LOW_RESET_MS) this.lowTold = false;
      return;
    }
    // 沒有等級（舊版鴨子或還沒判斷）：不通知，也不當成恢復。
    this.fineSince = null;
    if (!low) return void (this.lowSince = null);
    const charging = battery?.charging === false ? false : null;
    // 「沒在充電」變成「不知道」或反過來：低電壓是連續的，不重新計時。
    this.lowSince = { at: this.lowSince?.at ?? at, charging };
  }

  /** 跳該跳的通知；沒收下的過一會再試。 */
  async tick(): Promise<void> {
    const at = this.now();
    if (this.powerOff && at > this.powerOff.until) {
      if (this.options.link.snapshot().connected) this.options.log?.("過了關機的時間鴨子還連著：沒有關機（power_off_not_done）");
      this.powerOff = null;
    }
    if (!this.options.show || this.stopped || this.showing || at < this.retryAt) return;
    const off = this.powerOff;
    if (off && !off.told) {
      if (await this.show(off.volts === null ? "powerOff" : "powerOffVolts", off.volts)) off.told = true;
      return;
    }
    const low = this.lowSince;
    if (!low || this.lowTold || at - low.at < (low.charging === false ? LOW_HOLD_MS : LOW_UNKNOWN_HOLD_MS)) return;
    const snapshot = this.options.link.snapshot();
    if (!snapshot.connected || snapshot.stateAt === null || at - snapshot.stateAt > STALE_STATE_MS) return;
    const v = this.currentVolts(snapshot.state, at, snapshot.stateAt);
    const key = low.charging === false ? (v === null ? "low" : "lowVolts") : v === null ? "lowUnknown" : "lowUnknownVolts";
    if (await this.show(key, v)) this.lowTold = true;
  }

  /** 此刻的讀值優先，其次是休息時 10 分鐘內的，最後是事件帶的（舊版鴨子的 state 沒有休息讀值）。 */
  private currentVolts(state: StateMessage | null, at: number, stateAt: number): number | null {
    const b = state?.battery;
    if (b && b.source !== "none" && voltageFresh(state)) {
      const v = volts(b.voltage_v);
      if (v !== null) return v;
    }
    const rest = restReading(b, (at - stateAt) / 1000);
    if (rest && rest.ageS <= REST_READING_MAX_S) return volts(rest.volts);
    return this.eventVolts && at - this.eventVolts.measuredAt <= EVENT_VOLTAGE_MS ? this.eventVolts.value : null;
  }

  private async show(key: Exclude<keyof typeof DUCK_POWER_NOTES, "title" | "mockTitle">, v: number | null): Promise<boolean> {
    this.showing = true;
    let ok = false;
    try {
      const title = isMock(this.options.link.snapshot()) ? DUCK_POWER_NOTES.mockTitle : DUCK_POWER_NOTES.title;
      ok = await this.options.show!({ title, body: DUCK_POWER_NOTES[key], args: v === null ? [] : [v.toFixed(1)] });
    } catch {
      ok = false;
    } finally {
      this.showing = false;
    }
    if (ok) this.options.log?.(`電量過低的 Mac 通知已交給 macOS（${key}）`);
    else {
      this.retryAt = this.now() + RETRY_MS;
      if (!this.showProblem) this.options.log?.("Mac 沒有收下電量過低的通知，稍後再試");
    }
    this.showProblem = !ok;
    return ok;
  }
}

/** npm start 版：把範本填好交給 macOS（只有中文；App 有自己的翻譯）。 */
export const plainNotify = (send: (title: string, body: string) => Promise<boolean>) => (note: DuckNotification): Promise<boolean> =>
  send(note.title, note.body.replace(/\{(\d+)\}/g, (_, i: string) => note.args[Number(i)] ?? ""));
