import { readFileSync } from "node:fs";
import { dailyStats, parseAutonomyLog } from "../server/duck/autonomy/log.ts";

// 影子模式的每日統計（ADR-0036）。只讀一個檔，不連任何服務。
//   npx tsx scripts/duck-autonomy-stats.ts <設定目錄>/duck/autonomy.jsonl

/** Haiku 5.5 每百萬 token 的美元價格（2026-12-24 查；10 萬 token 以內的提示）。換模型時這個換算不適用。 */
const PRICE = { model: "claude-haiku-5-5", input: 0.1, output: 0.5 };

const file = process.argv[2];
if (!file) {
  console.error("用法：npx tsx scripts/duck-autonomy-stats.ts <設定目錄>/duck/autonomy.jsonl");
  process.exit(1);
}
const records = parseAutonomyLog(readFileSync(file, "utf8"));
const show = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join("、") || "無";
const priced = records.every((r) => r.model === null || r.model === PRICE.model);
let total = 0;
for (const d of dailyStats(records)) {
  const usd = (d.input_tokens * PRICE.input + d.output_tokens * PRICE.output) / 1e6;
  total += usd;
  console.log(`${d.date}  想了 ${d.rounds} 輪；觸發：${show(d.triggers)}`);
  console.log(`  想做：${show(d.wanted)}`);
  console.log(`  被規則擋下：${show(d.blocked)}；真的執行會被擋：${show(d.would_block)}；失敗：${show(d.errors)}`);
  console.log(`  模型呼叫 ${d.calls} 次，輸入 ${d.input_tokens}、輸出 ${d.output_tokens} token${priced ? `，換算約 ${usd.toFixed(4)} 美元` : ""}`);
}
console.log(records.length === 0 ? "沒有紀錄" : priced ? `合計約 ${total.toFixed(4)} 美元（依公開價格換算，不是帳單）` : "用過其他模型，不換算費用");
