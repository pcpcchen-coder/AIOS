// 回憶模式卡住的診斷 log（shared/memories-hold.ts）：每個終端機只在原因集合改變時記一行，只有固定名稱與秒數。
// 例：[memories] terminal=rpi4 held 300s by: input, items:12, sensor:ok
// 卡住解除（心跳不再帶診斷）時記一行 cleared，下次卡住會再記。只在記憶體保存每個終端機上次的集合，不寫檔。

import type { MemoriesHoldReport } from "../shared/memories-hold.ts";

export class MemoriesHoldLog {
  private readonly last = new Map<string, string>();

  constructor(private readonly log: (line: string) => void) {}

  /** 每次心跳呼叫；report 為 undefined 表示這一拍沒有卡住。 */
  note(terminal: string, report: MemoriesHoldReport | undefined): void {
    if (!report) {
      if (this.last.delete(terminal)) this.log(`[memories] terminal=${terminal} hold cleared`);
      return;
    }
    const key = report.memories_hold.join(", ");
    if (this.last.get(terminal) === key) return;
    this.last.set(terminal, key);
    this.log(`[memories] terminal=${terminal} held ${report.memories_hold_s}s by: ${key || "(none)"}`);
  }
}
