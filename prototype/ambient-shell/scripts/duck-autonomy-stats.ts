import { readFileSync } from "node:fs";
import { dailyStats, parseAutonomyLog } from "../server/duck/autonomy/log.ts";

// 影子模式的每日統計（ADR-0036）。只讀一個檔，不連任何服務。
//   npx tsx scripts/duck-autonomy-stats.ts <設定目錄>/duck/autonomy.jsonl

const file = process.argv[2];
if (!file) {
  console.error("用法：npx tsx scripts/duck-autonomy-stats.ts <設定目錄>/duck/autonomy.jsonl");
  process.exit(1);
}
const records = parseAutonomyLog(readFileSync(file, "utf8"));
const show = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join("、") || "無";
const pct = (n: number | null) => (n === null ? "沒有回報" : `${n}%`);
for (const d of dailyStats(records)) {
  console.log(`${d.date}  想了 ${d.rounds} 輪；觸發：${show(d.triggers)}`);
  console.log(`  想做：${show(d.wanted)}`);
  console.log(`  被規則擋下：${show(d.blocked)}；真的執行會被擋：${show(d.would_block)}；失敗：${show(d.errors)}`);
  console.log(`  模型呼叫 ${d.calls} 次，平均 ${d.calls ? Math.round(d.ms / d.calls) : 0} 毫秒；輸入 ${d.input_chars}、輸出 ${d.output_chars} 字元`);
  console.log(`  token：${d.calls_with_tokens} 次有回報，輸入 ${d.input_tokens}、輸出 ${d.output_tokens}`);
  console.log(`  方案額度最高用到（含語音與其他工作）：短窗 ${pct(d.quota_primary_max)}、長窗 ${pct(d.quota_secondary_max)}`);
}
if (records.length === 0) console.log("沒有紀錄");
