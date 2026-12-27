import type { SessionLifecycleEvent } from "../realtime-routes.ts";
import type { DuckReportPhase } from "../../shared/duck-terminal.ts";
import type { SeeStep } from "./see/see.ts";

// ADR-0004：量「問完到開口」與各段花多久。只有 NOUS_DUCK_SEE=on 時才記，而且只記鴨子終端的通話。
// 一行一個時間點：時刻與固定的步驟名稱。沒有問題、描述、逐字稿、照片或工作階段 ID。

/** 使用者講完是 phase thinking，鴨子開口是 phase speaking；delegation 是交辦開始處理與結束。 */
type Mark = `phase ${DuckReportPhase}` | `delegation ${"started" | "ended"}` | `see ${SeeStep}` | "call ended";

export class SeeTiming {
  /** 鴨子終端進行中的通話（核心的工作階段 ID，只用來比對，不寫出去）。 */
  private session: string | null = null;

  constructor(private readonly options: { log: (line: string) => void; now?: () => number }) {}

  see(step: SeeStep): void {
    this.mark(`see ${step}`);
  }

  /** 頁面回報的階段（app.ts 已確認是鴨子終端與這通的擁有者）。 */
  phase(sessionId: string, phase: DuckReportPhase): void {
    this.session = sessionId;
    this.mark(`phase ${phase}`);
  }

  call(event: SessionLifecycleEvent): void {
    if (event.sessionId !== this.session) return;
    if (event.kind === "delegation") this.mark(event.state === "started" ? "delegation started" : "delegation ended");
    else if (event.kind === "ended") {
      this.session = null;
      this.mark("call ended");
    }
  }

  private mark(mark: Mark): void {
    this.options.log(`計時 ${clock(this.options.now?.() ?? Date.now())} ${mark}`);
  }
}

/** 本機時間 HH:MM:SS.mmm，好和鴨子端的時間對照。 */
function clock(ms: number): string {
  const at = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}.${String(at.getMilliseconds()).padStart(3, "0")}`;
}
