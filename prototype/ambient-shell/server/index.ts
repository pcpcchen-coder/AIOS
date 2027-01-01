import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { duckOwnMemory } from "./memory/duck-own-memory.ts";
import { startNous } from "./nous.ts";

// 終端機版（npm start）：.env、data/ 與 dist/ 都在原型資料夾裡。
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

await startNous({
  envFile: join(root, ".env"),
  dataDir: join(root, "data"),
  distDir: join(root, "dist"),
  // NOUS_DUCK=on 時鴨子才有自己的記憶（ADR-0005）；沒開時不建立、不碰鑰匙圈。
  duckMemory: duckOwnMemory,
});
