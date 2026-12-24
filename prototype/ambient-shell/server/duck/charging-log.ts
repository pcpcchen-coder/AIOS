import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "../fs-atomic.ts";
import type { DockPath, DockPowerParams, PlugReading } from "./dock-plug.ts";

// 充電紀錄（ADR-0033 §14.2，批 3）：只在 Nous 本機 <configDir>/duck/charging.jsonl，一行一筆，權限 0600。
// 一筆是一段充電（插座分類 drawing 開始，到 idle／plug_off／讀不到太久／離座結束）的摘要。不重存原始讀值（中控本來就有 30 天歷史）。
// 沒有設備 ID 或名稱。energy_kwh 只在插座有回報累積用電時用頭尾相減；沒有就 null，不用功率自己積分冒充量測。
// 新的一段只加在檔尾，不重寫舊的；只有清掉過期紀錄時才整檔重寫，而且讀不到或讀不懂的內容不動。
// 寫入失敗只記 log，不影響其他功能。門檻與保留天數是設定值、暫定。

export const CHARGING_LOG_FILE = join("duck", "charging.jsonl");
export const CHARGING_KEEP_DAYS = 365;
/** 讀不到（unknown）超過這麼久就結束這一段，記 reading_lost（暫定）。 */
export const CHARGING_LOST_S = 10 * 60;

export type ChargingEndReason = "power_dropped" | "plug_off" | "foreign_load" | "reading_lost" | "undocked" | "still_charging";

export interface ChargingRecord {
  started_at: string;
  ended_at: string;
  duration_s: number;
  end_reason: ChargingEndReason;
  watts_avg: number | null;
  watts_peak: number | null;
  energy_kwh: number | null;
  samples: number;
  max_gap_s: number | null;
  source: DockPath | "mixed" | null;
  confirmed_by: "dock_window" | "plug_only";
  duck_v_start: number | null;
  duck_v_end: number | null;
}

export interface DuckVoltage {
  /** 鴨子 state.battery.voltage_v（舵機那一側）；讀不到是 null。 */
  voltageV: number | null;
}

interface Open {
  startMs: number;
  lastDrawingMs: number;
  wattsSum: number;
  wattsN: number;
  peak: number | null;
  energyStart: number | null;
  energyLast: number | null;
  lastObservedAt: number | null;
  lastSampleMs: number | null;
  maxGapS: number | null;
  sources: Set<DockPath>;
  confirmedBy: "dock_window" | "plug_only";
  vStart: number | null;
  unknownSinceMs: number | null;
}

export interface ChargingLogOptions {
  dir: string;
  now?: () => number;
  log?(message: string): void;
  keepDays?: number;
  lostS?: number;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

function parseRecord(line: string): ChargingRecord | null {
  if (!line.trim()) return null;
  try {
    const r = JSON.parse(line) as ChargingRecord | null;
    return r && typeof r.started_at === "string" && typeof r.ended_at === "string" ? r : null;
  } catch {
    return null;
  }
}

export class ChargingLog {
  readonly file: string;
  private open: Open | null = null;
  /** 最近一次離座的時間；依據比它早的 drawing 是離座前的舊讀值，不開新的一段。 */
  private undockedAtMs: number | null = null;
  private unreadable = false;
  private readonly now: () => number;

  constructor(private readonly options: ChargingLogOptions) {
    this.file = join(options.dir, CHARGING_LOG_FILE);
    this.now = options.now ?? Date.now;
  }

  /** 正在記的這一段從什麼時候開始（epoch ms）。 */
  get since(): number | null {
    return this.open?.startMs ?? null;
  }

  /** 是不是正在記一段充電。 */
  get charging(): boolean {
    return this.open !== null;
  }

  /**
   * 每次插座分類後呼叫（DockPlugMonitor.onReport）。`byWindow` 是回充確認窗確認的（呼叫端知道）；
   * `held` 是還沒確認方向、只保留前一個分類：不開新的一段，也不算進瓦數與結束時間。
   * 讀值的時間用 Nous 時鐘減掉 reading_age_s，不跨機器比牆上時間。
   */
  observe(report: DockPowerParams, reading: PlugReading | null, duck: DuckVoltage, how: { byWindow?: boolean; held?: boolean } = {}): ChargingRecord | null {
    const confirmedByWindow = how.byWindow ?? false;
    const now = this.now();
    const age = report.reading_age_s ?? null;
    const readingMs = age === null ? now : now - age * 1000;
    const o = this.open;
    if (report.state === "drawing" && how.held) {
      if (o) o.unknownSinceMs = null;
      return null;
    }
    if (report.state === "drawing") {
      if (!o) {
        const oldest = report.evidence_age_s ?? age;
        if (this.undockedAtMs !== null && (oldest === null || now - oldest * 1000 <= this.undockedAtMs)) return null;
        this.open = {
          startMs: readingMs,
          lastDrawingMs: readingMs,
          wattsSum: 0,
          wattsN: 0,
          peak: null,
          energyStart: reading?.energyKwh ?? null,
          energyLast: reading?.energyKwh ?? null,
          lastObservedAt: null,
          lastSampleMs: null,
          maxGapS: null,
          sources: new Set(),
          confirmedBy: confirmedByWindow ? "dock_window" : "plug_only",
          vStart: duck.voltageV,
          unknownSinceMs: null,
        };
      }
      this.sample(this.open!, report, reading, readingMs, confirmedByWindow);
      return null;
    }
    if (!o) return null;
    if (report.state === "unknown") {
      o.unknownSinceMs ??= now;
      if (now - o.unknownSinceMs > (this.options.lostS ?? CHARGING_LOST_S) * 1000) return this.close("reading_lost", duck);
      return null;
    }
    o.unknownSinceMs = null;
    if (report.state === "idle") return this.close("power_dropped", duck);
    if (report.state === "plug_off") return this.close("plug_off", duck);
    // 插座上接了別的東西，這一段到此為止（不是鴨子在充，也不是功率掉了）。
    return this.close("foreign_load", duck);
  }

  /** 鴨子回報離座（回充流程或導航）。 */
  undocked(duck: DuckVoltage): ChargingRecord | null {
    this.undockedAtMs = this.now();
    return this.open ? this.close("undocked", duck) : null;
  }

  /** Nous 關閉時還在充：記 still_charging。 */
  shutdown(duck: DuckVoltage): ChargingRecord | null {
    return this.open ? this.close("still_charging", duck) : null;
  }

  private sample(o: Open, report: DockPowerParams, reading: PlugReading | null, readingMs: number, confirmedByWindow: boolean): void {
    o.unknownSinceMs = null;
    if (confirmedByWindow) o.confirmedBy = "dock_window";
    const key = reading?.observedAt ?? null;
    if (key !== null && key === o.lastObservedAt) return; // 同一筆讀值不重複算
    o.lastObservedAt = key;
    o.lastDrawingMs = readingMs;
    if (o.lastSampleMs !== null) {
      const gap = (readingMs - o.lastSampleMs) / 1000;
      o.maxGapS = Math.max(o.maxGapS ?? 0, round(gap, 1));
    }
    o.lastSampleMs = readingMs;
    const watts = report.watts ?? null;
    if (watts !== null) {
      o.wattsSum += watts;
      o.wattsN += 1;
      o.peak = Math.max(o.peak ?? watts, watts);
    }
    if (reading?.energyKwh !== null && reading?.energyKwh !== undefined) {
      o.energyStart ??= reading.energyKwh;
      o.energyLast = reading.energyKwh;
    }
    if (report.source) o.sources.add(report.source);
  }

  private close(reason: ChargingEndReason, duck: DuckVoltage): ChargingRecord {
    const o = this.open!;
    this.open = null;
    const sources = [...o.sources];
    const energy = o.energyStart !== null && o.energyLast !== null && o.energyLast >= o.energyStart ? round(o.energyLast - o.energyStart, 3) : null;
    const record: ChargingRecord = {
      started_at: new Date(o.startMs).toISOString(),
      ended_at: new Date(o.lastDrawingMs).toISOString(),
      duration_s: Math.max(0, Math.round((o.lastDrawingMs - o.startMs) / 1000)),
      end_reason: reason,
      watts_avg: o.wattsN ? round(o.wattsSum / o.wattsN, 1) : null,
      watts_peak: o.peak,
      energy_kwh: energy,
      samples: o.wattsN,
      max_gap_s: o.maxGapS,
      source: sources.length === 0 ? null : sources.length === 1 ? sources[0]! : "mixed",
      confirmed_by: o.confirmedBy,
      duck_v_start: o.vStart,
      duck_v_end: duck.voltageV,
    };
    this.append(record);
    return record;
  }

  private append(record: ChargingRecord): void {
    this.prune();
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      // 上次寫到一半（沒有換行結尾）時先換行，不要把新的一筆接在壞掉的那行後面。
      const text = this.read();
      const gap = text !== null && text !== "" && !text.endsWith("\n") ? "\n" : "";
      appendFileSync(this.file, `${gap}${JSON.stringify(record)}\n`, { mode: 0o600 });
    } catch {
      this.options.log?.("充電紀錄：寫入失敗，這一段沒有記到（舊紀錄沒有動）");
      return;
    }
    try {
      chmodSync(this.file, 0o600); // append 的 mode 只在建檔時有效；既有檔案的權限較寬時收回來
    } catch {
      this.options.log?.("充電紀錄：這一段記到了，但檔案權限收不回只有自己能讀（0600）");
    }
  }

  /** 有過期的紀錄才整檔重寫。讀不到就不動；讀不懂的行原樣留著。 */
  private prune(): void {
    const text = this.read();
    if (!text) return;
    const cutoff = this.now() - (this.options.keepDays ?? CHARGING_KEEP_DAYS) * 86_400_000;
    const lines = text.split("\n").filter((l) => l.trim());
    const kept = lines.filter((l) => {
      const r = parseRecord(l);
      return r === null || !(Date.parse(r.ended_at) < cutoff);
    });
    if (kept.length === lines.length) return;
    try {
      writeAtomic(this.file, kept.length ? `${kept.join("\n")}\n` : "", { mode: 0o600, chmodTemp: true, removeTempOnError: true });
    } catch {
      this.options.log?.("充電紀錄：清掉過期紀錄失敗，舊紀錄沒有動");
    }
  }

  /** 檔案內容；沒有檔案是空字串，讀不到是 null（記一次 log）。 */
  private read(): string | null {
    if (!existsSync(this.file)) return "";
    try {
      const text = readFileSync(this.file, "utf8");
      this.unreadable = false;
      return text;
    } catch {
      if (!this.unreadable) this.options.log?.("充電紀錄：讀不到舊紀錄（不會覆蓋它）");
      this.unreadable = true;
      return null;
    }
  }

  /** 全部紀錄（舊的在前）；讀不到檔案時是 null，不是「沒有紀錄」。讀不懂的行略過（檔案裡還在）。 */
  list(): ChargingRecord[] | null {
    const text = this.read();
    return text === null ? null : text.split("\n").flatMap((l) => parseRecord(l) ?? []);
  }

  /** 最後一段（app.duck.battery 的「上次充電」）。 */
  last(): ChargingRecord | null {
    return this.list()?.at(-1) ?? null;
  }

  /** 最近 days 天：幾段、共幾秒；讀不到檔案時是 null。 */
  summary(days = 7): { sessions: number; total_s: number } | null {
    const all = this.list();
    if (!all) return null;
    const cutoff = this.now() - days * 86_400_000;
    const recent = all.filter((r) => Date.parse(r.ended_at) >= cutoff);
    return { sessions: recent.length, total_s: recent.reduce((s, r) => s + r.duration_s, 0) };
  }
}
