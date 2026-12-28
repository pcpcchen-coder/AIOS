import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "../../fs-atomic.ts";
import { localToday } from "../../local-date.ts";
import type { AutonomyTool, DecideError } from "./decide.ts";
import type { AutonomyTrigger, GateBlock } from "./gate.ts";
import type { ToolResult } from "../../../shared/integrations.ts";

// 自主的紀錄（ADR-0036）：影子模式只在 Nous 本機 <configDir>/duck/autonomy.jsonl，一行一筆，權限 0600，留 30 天。
// at 只供統計（一天幾輪、哪個時段）。沒有人、地點、對話、模型的自由文字、權杖或錯誤訊息原文；
// 以後鴨子送來的人臉資料也不寫進這個檔。要加欄位先改 RECORD_KEYS。

export const AUTONOMY_LOG_FILE = join("duck", "autonomy.jsonl");
/** 新版影子模式（shadow2）用另一個檔，兩版的統計不混在一起。 */
export const AUTONOMY_SHADOW2_LOG_FILE = join("duck", "autonomy-shadow2.jsonl");
/** 真的執行（act.ts）用另一個檔，不混進影子模式的統計。 */
export const AUTONOMY_ACT_LOG_FILE = join("duck", "autonomy-act.jsonl");
export const AUTONOMY_KEEP_DAYS = 30;

export interface AutonomyRecord {
  at: string;
  trigger: AutonomyTrigger;
  gate: "pass" | GateBlock;
  /** 影子模式照想，但真的執行時會被擋的原因。 */
  would_block: "say_limit"[];
  decision: "act" | "none" | "error" | null;
  tool: AutonomyTool | null;
  choice: string | null;
  model: string | null;
  /** 送出與收回的字元數：後端沒回報 token 時用來估算。 */
  input_chars: number | null;
  output_chars: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  /** 這次呼叫後，方案額度兩個窗已用的百分比（含語音與其他工作，不只這個功能）。 */
  quota_primary_pct: number | null;
  quota_secondary_pct: number | null;
  ms: number | null;
  error: DecideError | null;
  /** 同一個觸發因同一個原因連續被擋：第一筆照寫，後面的合成一行，repeats 是併掉幾次。 */
  repeats?: number;
}

export const RECORD_KEYS = ["at", "trigger", "gate", "would_block", "decision", "tool", "choice", "model", "input_chars", "output_chars", "input_tokens", "output_tokens", "quota_primary_pct", "quota_secondary_pct", "ms", "error", "repeats"] as const satisfies readonly (keyof AutonomyRecord)[];

/** 真的執行的紀錄：多了送出後的結果。只有 confirmed 才是有回讀確認（ToolResult 的語意）。 */
export interface AutonomyActRecord extends AutonomyRecord {
  /** 模型想完之後、送出之前又被擋下的原因；沒有被擋是 null。 */
  skipped: GateBlock | "mission" | "not_ready" | "stopped" | null;
  /** 工具結果的狀態與原因種類（不留訊息與 data）；沒有送出是 null。 */
  result: ToolResult["status"] | null;
  result_reason: NonNullable<ToolResult["reason"]> | null;
  /** 結果是模擬的（鴨子或燈）；沒有送出是 null。 */
  result_mock: boolean | null;
}

export const ACT_RECORD_KEYS = [...RECORD_KEYS, "skipped", "result", "result_reason", "result_mock"] as const satisfies readonly (keyof AutonomyActRecord)[];

export interface AutonomyLogOptions {
  dir: string;
  /** 相對於 dir；預設是影子模式的檔。 */
  file?: string;
  now?: () => number;
  log?(message: string): void;
}

function parse(line: string): AutonomyRecord | null {
  try {
    const r = JSON.parse(line) as AutonomyRecord | null;
    return r && typeof r.at === "string" && Number.isFinite(Date.parse(r.at)) && typeof r.gate === "string" && typeof r.trigger === "string" ? r : null;
  } catch {
    return null;
  }
}

/** 讀不懂的行略過。 */
export const parseAutonomyLog = (text: string): AutonomyRecord[] => text.split("\n").flatMap((l) => parse(l) ?? []);

export class AutonomyLog {
  readonly file: string;
  private readonly now: () => number;
  /** 正在合併的被擋紀錄（最後一次的內容；第一筆已經寫進檔案）。 */
  private merged: AutonomyRecord | null = null;
  private lastBlocked: string | null = null;

  constructor(private readonly options: AutonomyLogOptions) {
    this.file = join(options.dir, options.file ?? AUTONOMY_LOG_FILE);
    this.now = options.now ?? Date.now;
  }

  /** 全部紀錄；讀不到檔案是 null，不是「沒有紀錄」。 */
  list(): AutonomyRecord[] | null {
    const text = this.read();
    return text === null ? null : parseAutonomyLog(text);
  }

  /** 寫不進去回 false：呼叫端要停下來，不能繼續用額度卻沒有紀錄。 */
  add(record: AutonomyRecord): boolean {
    const key = record.gate === "pass" ? null : `${record.trigger}/${record.gate}`;
    if (key !== null && key === this.lastBlocked) {
      this.merged = { ...record, repeats: (this.merged?.repeats ?? 0) + 1 };
      return true;
    }
    const ok = this.flush() && this.append(record);
    this.lastBlocked = ok ? key : null;
    return ok;
  }

  /** 把合併中的那一行寫出去（換了原因、放行，或 Nous 關閉時）。 */
  flush(): boolean {
    const m = this.merged;
    this.merged = null;
    this.lastBlocked = null;
    return m === null || this.append(m);
  }

  /** 清掉過期的行；讀不懂的行原樣留著。 */
  prune(): void {
    const text = this.read();
    if (!text) return;
    const cutoff = this.now() - AUTONOMY_KEEP_DAYS * 86_400_000;
    const lines = text.split("\n").filter((l) => l.trim());
    const kept = lines.filter((l) => {
      const r = parse(l);
      return r === null || Date.parse(r.at) >= cutoff;
    });
    if (kept.length === lines.length) return;
    try {
      writeAtomic(this.file, kept.length ? `${kept.join("\n")}\n` : "", { mode: 0o600, chmodTemp: true, removeTempOnError: true });
    } catch {
      this.options.log?.("自主：清掉過期紀錄失敗，舊紀錄沒有動");
    }
  }

  private append(record: AutonomyRecord): boolean {
    this.prune();
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const text = this.read();
      const gap = text && !text.endsWith("\n") ? "\n" : "";
      appendFileSync(this.file, `${gap}${JSON.stringify(record)}\n`, { mode: 0o600 });
      chmodSync(this.file, 0o600);
      return true;
    } catch {
      return false;
    }
  }

  private read(): string | null {
    if (!existsSync(this.file)) return "";
    try {
      return readFileSync(this.file, "utf8");
    } catch {
      return null;
    }
  }
}

export interface AutonomyDay {
  date: string;
  /** 放行的輪數（不論有沒有模型）。 */
  rounds: number;
  /** 被閘門擋下的次數（含合併掉的）。 */
  blocked: Record<string, number>;
  triggers: Record<string, number>;
  /** 模型想做什麼：「look:left」→ 次數；none 也算。 */
  wanted: Record<string, number>;
  errors: Record<string, number>;
  would_block: Record<string, number>;
  /** 呼叫模型的次數、字元數與總耗時；token 只加有回報的（calls_with_tokens 次）。 */
  calls: number;
  input_chars: number;
  output_chars: number;
  ms: number;
  calls_with_tokens: number;
  input_tokens: number;
  output_tokens: number;
  /** 當天看到的方案額度最高百分比（含其他工作的用量）。 */
  quota_primary_max: number | null;
  quota_secondary_max: number | null;
}

/** 每日統計（本機時區）。 */
export function dailyStats(records: readonly AutonomyRecord[]): AutonomyDay[] {
  const days = new Map<string, AutonomyDay>();
  const bump = (into: Record<string, number>, key: string, by = 1) => (into[key] = (into[key] ?? 0) + by);
  const max = (a: number | null, b: number | null | undefined) => (b === null || b === undefined ? a : Math.max(a ?? b, b));
  for (const r of records) {
    const date = localToday(new Date(r.at));
    const d = days.get(date) ?? { date, rounds: 0, blocked: {}, triggers: {}, wanted: {}, errors: {}, would_block: {}, calls: 0, input_chars: 0, output_chars: 0, ms: 0, calls_with_tokens: 0, input_tokens: 0, output_tokens: 0, quota_primary_max: null, quota_secondary_max: null };
    days.set(date, d);
    if (r.gate !== "pass") {
      bump(d.blocked, r.gate, r.repeats ?? 1);
      continue;
    }
    d.rounds += 1;
    bump(d.triggers, r.trigger);
    if (r.decision === "none") bump(d.wanted, "none");
    if (r.decision === "act") bump(d.wanted, `${r.tool}:${r.choice}`);
    if (r.error) bump(d.errors, r.error);
    for (const w of r.would_block) bump(d.would_block, w);
    if (r.input_chars !== null) {
      d.calls += 1;
      d.input_chars += r.input_chars;
      d.output_chars += r.output_chars ?? 0;
      d.ms += r.ms ?? 0;
    }
    d.quota_primary_max = max(d.quota_primary_max, r.quota_primary_pct);
    d.quota_secondary_max = max(d.quota_secondary_max, r.quota_secondary_pct);
    if (r.input_tokens !== null && r.output_tokens !== null) {
      d.calls_with_tokens += 1;
      d.input_tokens += r.input_tokens;
      d.output_tokens += r.output_tokens;
    }
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
