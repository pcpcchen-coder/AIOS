import { readFileSync } from "node:fs";
import { join } from "node:path";
import { wallTime } from "../../shared/alarm-schedule.ts";
import type { DuckErrand, DuckErrandUnattended } from "../../shared/duck-link.ts";
import type { CallDirectory } from "../call-directory.ts";
import { writeAtomic } from "../fs-atomic.ts";
import { systemTimeZone } from "../local-date.ts";
import { DUCK_ERRAND_SPEECH } from "./errand-text.ts";
import { errandPhase, type DuckErrands, type ErrandChange } from "./errands.ts";

// ADR-0035 §9：委託單的 Mac 通知（只有 macOS App 注入 show 時才跳），以及叫停之後的一句話。
//   - 設定頁的新預約：跳通知；macOS 收下了才送 errand_notice（「收下」不代表跳出來或有人看到）。沒收下、或鴨子沒回覆就再試。
//   - 結束、總開關打開、鴨子自己關掉總開關：跳通知。
//   - 時間過了鴨子還沒連上、或在路上斷線太久：照實說不知道。
// 斷線時的變動鴨子不補送，連上時由 DuckErrands 讀整份清單，這裡和本機紀錄比對，補跳還沒跳過的。
// 紀錄只在本機 <configDir>/duck/errands.json（0600）：單號、地點 ID、時間、狀態。沒有叫法、沒有姓名。

/** title、body 是中文範本（{0}、{1}…），args 依序填入；App 用自己的介面語言翻譯範本與 args。 */
export interface DuckNotification {
  title: string;
  body: string;
  args: string[];
}

export const ERRAND_FILE = join("duck", "errands.json");
/** duckd 的出發時間窗是 10 分鐘，再留 5 分鐘。 */
export const OVERDUE_MS = 15 * 60_000;
/** 在路上斷線超過這麼久就說（ADR-0035 §7，暫定值）。 */
export const LOST_MS = 2 * 60_000;
const TICK_MS = 30_000;
const KEEP_MS = 8 * 24 * 3600_000;
const MAX_RECORDS = 200;

export const DUCK_ERRAND_NOTES = {
  title: "鴨子",
  created: "鴨子的預約設好了：{0}，{1}，叫人起床。要改或取消請到鴨子的設定頁。",
  createdOff: "鴨子的預約設好了：{0}，{1}，叫人起床。沒人在場時出發的開關現在是關的，時間到了只會提醒。",
  cancelled: "鴨子的預約取消了：{0}，{1}。",
  completed: "鴨子叫過人起床了：{0}，{1}。",
  reminded: "叫人起床的時間到了，鴨子沒有出發：{0}，{1}。原因：{2}。",
  missed: "鴨子錯過了預約，沒有出發：{0}，{1}。原因：{2}。",
  failed: "鴨子沒有完成預約：{0}，{1}。原因：{2}。",
  voided: "鴨子的預約作廢了，需要的話請重新設定：{0}，{1}。原因：{2}。",
  overdue: "預約的時間過了，鴨子沒有連線，不知道有沒有去：{0}，{1}。",
  lost: "鴨子在預約的路上斷線了，不知道走到哪裡：{0}，{1}。",
  switchOn: "鴨子「沒人在場也能自己出發」的開關打開了。要關掉請到鴨子的設定頁，或跟 Nous 說。",
  switchOff: "鴨子自己關掉了「沒人在場也能自己出發」的開關。之後的預約只會提醒，不會出發。",
} as const;

/** 結束原因（duckd 的代碼）→ 說法；沒列到的說原因不明，不猜。 */
export const DUCK_ERRAND_REASONS: Record<string, string> = {
  unattended_off: "沒人在場時出發的開關是關的",
  room_not_ready: "那個房間還沒有練習好",
  prerequisites_not_met: "出發前的條件沒有通過",
  window_passed: "超過可以出發的時間",
  nous_disconnected: "鴨子和 Nous 沒有連線",
  busy: "鴨子正在做別的事",
  switch_checking: "開關還在檢查",
  clock_unsynced: "鴨子還不知道現在幾點",
  duckd_restarted: "鴨子的程式重新啟動了",
  store_write_failed: "鴨子寫不進檔案",
  prepare_failed: "出發前的準備沒有成功",
  departure_not_available: "鴨子還不會自己出發",
  tilt: "鴨子歪了",
  tilt_unknown: "鴨子讀不到自己有沒有歪",
};
export const UNKNOWN_REASON = "不明";

interface ErrandRecord {
  place: string;
  due_at_ms: number;
  state: string;
  /** 新預約的通知 macOS 收下了；鴨子也記下了（或不用再送）。 */
  created?: true;
  notice?: true;
  ended?: true;
  overdue?: true;
  lost?: true;
}

interface Saved {
  version: 1;
  errands: Record<string, ErrandRecord>;
  /** 上次為「打開」跳過通知的 changed_at_ms（只比不同，不比大小）。 */
  switch_on_at_ms: number | null;
}

export interface ErrandReporterOptions {
  errands: DuckErrands;
  configDir: string;
  /** macOS 收下通知回 true。沒有給（終端機／瀏覽器版）就不跳、不寫檔，也不對鴨子說 Mac 收下了。 */
  show?: (note: DuckNotification) => Promise<boolean>;
  placeName?: (place: string) => string | null;
  calls?: Pick<CallDirectory, "activeOnPage">;
  terminal?: string;
  log?: (line: string) => void;
  now?: () => number;
  timeZone?: () => string;
  tickMs?: number;
}

export class ErrandReporter {
  private readonly now: () => number;
  private readonly file: string;
  private saved: Saved;
  /** 還沒有紀錄檔：第一次讀到的已結束單子只記下，不補跳。 */
  private firstRun: boolean;
  private readonly live = new Map<string, DuckErrand>();
  private switchOn: DuckErrandUnattended | null = null;
  private switchOffPending = false;
  private disconnectedAt: number | null;
  private pumping = false;
  private again = false;
  private stopped = false;
  private showProblem = false;
  private readonly off: () => void;
  private readonly timer: ReturnType<typeof setInterval> | null;

  constructor(private readonly options: ErrandReporterOptions) {
    this.now = options.now ?? Date.now;
    this.file = join(options.configDir, ERRAND_FILE);
    const loaded = options.show ? this.load() : null;
    this.firstRun = loaded === null;
    this.saved = loaded ?? { version: 1, errands: {}, switch_on_at_ms: null };
    this.disconnectedAt = options.errands.connected() ? null : this.now();
    this.off = options.errands.onChange((change) => this.onChange(change));
    this.timer = options.show ? setInterval(() => void this.tick(), options.tickMs ?? TICK_MS) : null;
    this.timer?.unref?.();
    if (!options.show) options.log?.("這個版本的 Nous 不能跳 Mac 通知：預約有變動不會通知，鴨子設定頁會顯示通知還沒送到 Mac");
  }

  stop(): void {
    this.stopped = true;
    this.off();
    if (this.timer) clearInterval(this.timer);
  }

  /** 定時檢查：補試沒收下的通知、過了時間還沒連上、在路上斷線。 */
  async tick(): Promise<void> {
    const connected = this.options.errands.connected();
    this.disconnectedAt = connected ? null : (this.disconnectedAt ?? this.now());
    await this.pump();
  }

  private onChange(change: ErrandChange): void {
    if (change.kind === "errand") this.speakStopped(change.errand);
    if (!this.options.show) return;
    if (change.kind === "unattended") this.noteSwitch(change.unattended);
    else if (change.kind === "errand") this.note(change.errand);
    else {
      this.disconnectedAt = null;
      this.live.clear();
      for (const e of change.list.errands) this.note(e, false);
      // 鴨子說清單一定有全部還沒結束的：不在上面的不知道結果，不再等它。
      for (const [id, r] of Object.entries(this.saved.errands)) if (!this.live.has(id) && errandPhase(r.state) === "pending") delete this.saved.errands[id];
      this.noteSwitch(change.list.unattended);
      this.firstRun = false;
      this.save();
    }
    void this.pump();
  }

  private noteSwitch(s: DuckErrandUnattended): void {
    if (s.enabled) this.switchOffPending = false;
    // 人在設定頁或用說的關掉的，本人知道；鴨子自己關的才通知。
    else if (s.reason && s.reason !== "settings_page" && s.reason !== "nous") this.switchOffPending = true;
    this.switchOn = s.enabled ? s : null;
  }

  private note(e: DuckErrand, save = true): void {
    this.live.set(e.errand_id, e);
    const old = this.saved.errands[e.errand_id];
    const r: ErrandRecord = { ...old, place: e.place, due_at_ms: e.due_at_ms, state: e.state };
    if (e.notice_accepted) r.created = r.notice = true;
    // 沒跳過「設好了」的取消、修改（舊的作廢、新的另有通知），以及第一次啟動時看到的舊單子：只記下。
    if (errandPhase(e.state) === "ended" && ((e.state === "cancelled" && !old) || (e.state === "voided" && e.reason === "replaced") || (this.firstRun && !old))) r.ended = true;
    this.saved.errands[e.errand_id] = r;
    if (save) this.save();
  }

  /** 依序跳出該跳的；一次只跑一輪，途中有新的變動就再跑一輪。 */
  private async pump(): Promise<void> {
    if (!this.options.show || this.stopped) return;
    if (this.pumping) return void (this.again = true);
    this.pumping = true;
    try {
      do {
        this.again = false;
        await this.round();
      } while (this.again && !this.stopped);
    } finally {
      this.pumping = false;
    }
  }

  private async round(): Promise<void> {
    const on = this.switchOn;
    if (on && this.saved.switch_on_at_ms !== on.changed_at_ms && (await this.show("switchOn", []))) {
      this.saved.switch_on_at_ms = on.changed_at_ms;
      this.save();
    }
    if (this.switchOffPending && (await this.show("switchOff", []))) this.switchOffPending = false;
    for (const id of Object.keys(this.saved.errands)) {
      if (this.stopped) return;
      await this.one(id);
    }
  }

  private async one(id: string): Promise<void> {
    const r = this.saved.errands[id];
    if (!r) return;
    const phase = errandPhase(r.state);
    const args = [this.when(r.due_at_ms), this.options.placeName?.(r.place) ?? r.place];
    const done = (key: "created" | "notice" | "ended" | "overdue" | "lost") => {
      const now = this.saved.errands[id];
      if (now) now[key] = true;
      this.save();
    };
    if (phase === "ended" && !r.ended) {
      const e = this.live.get(id);
      const reason = (e?.reason && DUCK_ERRAND_REASONS[e.reason]) || UNKNOWN_REASON;
      if (await this.show(r.state as "completed", [...args, reason])) done("ended");
      return;
    }
    if (phase !== "pending") return;
    const e = this.live.get(id);
    if (e?.source === "settings_page" && this.options.errands.connected()) {
      if (!r.created && (await this.show(this.options.errands.unattended()?.enabled === false ? "createdOff" : "created", args))) done("created");
      if (this.saved.errands[id]?.created && !this.saved.errands[id]?.notice && (await this.options.errands.notice(id)) !== "retry") done("notice");
    }
    // 剛啟動或剛斷線先等一下，鴨子通常很快就會連回來。
    if (this.disconnectedAt === null || this.now() - this.disconnectedAt < LOST_MS) return;
    if (r.state === "running") {
      if (!r.lost && (await this.show("lost", args))) done("lost");
    } else if (!r.overdue && this.now() - r.due_at_ms >= OVERDUE_MS && (await this.show("overdue", args))) done("overdue");
  }

  private async show(key: Exclude<keyof typeof DUCK_ERRAND_NOTES, "title">, args: string[]): Promise<boolean> {
    let ok = false;
    try {
      ok = await this.options.show!({ title: DUCK_ERRAND_NOTES.title, body: DUCK_ERRAND_NOTES[key], args });
    } catch {
      ok = false;
    }
    if (!ok && !this.showProblem) this.options.log?.("Mac 沒有收下鴨子預約的通知，稍後再試");
    this.showProblem = !ok;
    return ok;
  }

  private when(due: number): string {
    const w = wallTime(due, this.options.timeZone?.() ?? systemTimeZone());
    return `${w.date.slice(5).replace("-", "/")} ${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
  }

  /** 使用者叫停過、結果剛出來：鴨子終端的通話還開著就請模型說一句；沒開就不主動開口。 */
  private speakStopped(e: DuckErrand): void {
    if (errandPhase(e.state) !== "ended" || !this.options.errands.takeStopping(e.errand_id)) return;
    const words = DUCK_ERRAND_SPEECH[e.state];
    const entry = this.options.terminal ? this.options.calls?.activeOnPage(this.options.terminal) : null;
    if (!words || !entry) return;
    entry.call.inject("speakable", entry.locale === "en" ? `(Duck plan) ${words[1]}` : `（鴨子預約）${words[0]}`);
  }

  private load(): Saved | null {
    try {
      const v = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Saved> | null;
      if (v?.version !== 1 || !v.errands || typeof v.errands !== "object") throw new Error("format");
      const errands = Object.fromEntries(Object.entries(v.errands).filter(([, r]) => r && typeof r.place === "string" && typeof r.due_at_ms === "number" && typeof r.state === "string"));
      return { version: 1, errands, switch_on_at_ms: typeof v.switch_on_at_ms === "number" ? v.switch_on_at_ms : null };
    } catch (e) {
      if ((e as { code?: string }).code !== "ENOENT") this.options.log?.("預約的通知紀錄讀不懂，從頭開始記");
      return null;
    }
  }

  private save(): void {
    const old = this.now() - KEEP_MS;
    for (const [id, r] of Object.entries(this.saved.errands)) if (r.due_at_ms < old) delete this.saved.errands[id];
    const extra = Object.entries(this.saved.errands).sort((a, b) => a[1].due_at_ms - b[1].due_at_ms).filter(([, r]) => errandPhase(r.state) !== "pending");
    for (const [id] of extra.slice(0, Math.max(0, Object.keys(this.saved.errands).length - MAX_RECORDS))) delete this.saved.errands[id];
    try {
      writeAtomic(this.file, JSON.stringify(this.saved), { mode: 0o600, mkdir: 0o700, chmodTemp: true, removeTempOnError: true });
    } catch {
      this.options.log?.("預約的通知紀錄寫不進去，重開後可能重複通知");
    }
  }
}
