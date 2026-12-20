// 回憶模式卡住的診斷 log（shared/memories-hold.ts）：每個終端機只在原因集合改變時記一行，只有固定名稱與秒數。
// 例：[memories] terminal=rpi4 held 300s by: input, items:12, sensor:ok
// 卡住解除（心跳不再帶診斷）時記一行 cleared，下次卡住會再記。只在記憶體保存每個終端機上次的集合，不寫檔。

import type { MemoriesHoldReport } from "../shared/memories-hold.ts";

export class MemoriesHoldLog {
  private readonly last = new Map<string, string>();
  /** 上一拍的診斷不合法的終端機：連續不合法只記一行。 */
  private readonly invalid = new Set<string>();

  constructor(private readonly log: (line: string) => void) {}

  /**
   * 每次心跳呼叫；report 為 undefined 表示這一拍沒有卡住，null 表示診斷不合法（已丟掉）。
   * 不合法時只記固定的一行，不帶收到的內容；空的原因清單當成沒有卡住（不記「by: (none)」）。
   */
  note(terminal: string, report: MemoriesHoldReport | null | undefined): void {
    if (report === null) {
      if (!this.invalid.has(terminal)) this.log(`[memories] terminal=${terminal} invalid memories_hold ignored`);
      this.invalid.add(terminal);
      return;
    }
    this.invalid.delete(terminal);
    if (!report || report.memories_hold.length === 0) {
      if (this.last.delete(terminal)) this.log(`[memories] terminal=${terminal} hold cleared`);
      return;
    }
    const key = report.memories_hold.join(", ");
    if (this.last.get(terminal) === key) return;
    this.last.set(terminal, key);
    this.log(`[memories] terminal=${terminal} held ${report.memories_hold_s}s by: ${key}`);
  }
}
