import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { duckOwnMemory } from "./memory/duck-own-memory.ts";
import { plainNotify } from "./duck/power-notify.ts";
import { macNotifier } from "./mac-notify.ts";
import { startNous } from "./nous.ts";

// 終端機版（npm start）：.env、data/ 與 dist/ 都在原型資料夾裡。
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const macNotify = macNotifier();

await startNous({
  envFile: join(root, ".env"),
  dataDir: join(root, "data"),
  distDir: join(root, "dist"),
  // NOUS_DUCK=on 時鴨子才有自己的記憶（ADR-0005）；沒開時不建立、不碰鑰匙圈。
  duckMemory: duckOwnMemory,
  // NOUS_DUCK_POWER_NOTIFY=on 才會用到。預約的通知（duckNotify）會帶地點叫法，不走這條路。
  ...(macNotify ? { duckPowerNotify: plainNotify(macNotify) } : {}),
});
