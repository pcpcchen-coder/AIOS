<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-honest-2026-12-24.md) | [English](duck-memory-honest-2026-12-24.en.md)

# DUCK-MEM-1 驗證：沒有畫面的鴨子終端上，記憶的結果照實念出

> **2027-01-01 更新**：`NOUS_DUCK=on` 時，鴨子的記憶規則改成預設打開，不必再列 `duck`；要關掉用 `NOUS_DUCK_MEMORY=off`。見 [duck-memory-default-on-2027-01-01](duck-memory-default-on-2027-01-01.md)。下文的「預設關閉」是當時的狀態。

日期：2026-12-24，Asia/Taipei。分支：`claude/duck-memory-honest`（基於 main `f3f4566`）。旗標：`NOUS_MEMORY_ROUTES` 新的值 `duck`（而且 `NOUS_DUCK=on`），**預設關閉**。

**驗證層級：fixture／單元測試（Mac 上跑）。** 沒有接真的語音模型、沒有真的麥克風或喇叭、沒有在鴨子上跑過。「模型會照念核心送的句子」是假設：測試驗的是核心送出什麼、什麼時候送。記憶層本身（MEM-1～MEM-5b）的 Mac gate 仍然沒有執行，這一批建在它上面。

## 為什麼

Open_Duck_Mini ADR-0011 §3.2（使用者 2026-11-26 決定）：在鴨子旁邊說「記住…」，只有收到 Nous 核心的保存成功回條才說「記住了」；Nous 沒連上、寫入失敗時照實說，不假裝記住。鴨子終端是 Pi 上沒有螢幕的 Chromium：原本只顯示在畫面上的卡片與通知，沒有人看得到。

N 線 2026-12-24 的盤點（fixture）發現：

- 確認後寫入失敗只發畫面通知「沒有保存，請看畫面。」，語音什麼都不說。
- 確認詞說太早、超過 15 秒、卡片失效，都只有畫面通知。
- 記憶沒開、沒有這條路徑的同意、另一通在用、路徑沒放行時，這通完全沒有記憶規則，模型說「好，我記住了」也沒有人更正。
- 沒有記憶層的 Nous（瀏覽器版、`npm start`）根本沒有記憶 binding，情況一樣。

## 做了什麼（旗標關閉時以下都不生效）

| 檔案 | 內容 |
|---|---|
| `server/config.ts` | `NOUS_MEMORY_ROUTES` 多接受 `duck`；`memoryRoutes.duck` 預設 `false` |
| `server/memory/duck-voice.ts`（新） | 鴨子念的固定句（只說原因的種類，不含記憶內容、筆數或人物名）；`DuckHonesty`（沒有記憶規則的通話：聽到「記住…」念「沒有記住：〈原因〉」，模型自稱記住了念更正） |
| `server/memory/duck-no-memory.ts`（新） | `DuckNoMemoryPort`（沒有記憶層時，ChatGPT 方案路徑上鴨子終端的通話用它） |
| `server/memory/spoken.ts`（新） | `normalizeSpoken`、`confirmLine`、`VoiceAction` 從 `live.ts` 原樣搬過來（`live.ts` 照原名再匯出），避免 `live.ts` ↔ `duck-voice.ts` 的 import 環 |
| `server/memory/live.ts` | binding 選項 `screenless`。開著時：寫入失敗、確認詞沒被採用、超時、卡片失效、另一張確認卡開著、拒絕原因都念出來；「有好幾筆」「你記得我什麼？」改成請使用者到 Mac 上看（不念內容也不念筆數）（2026-12-24 稍晚已改，見 [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.md)）；模型自稱記住了時念「還沒有保存。要保存，請等我問完，再說『確認記住』。」；這通沒有記憶規則時由 `DuckHonesty` 處理，看不到的畫面卡直接作廢。等待確認時又念了一句含確認詞的話，就把那句當成新的問句（`rearm`：要等它念完並播完才收確認詞，避免鴨子自己的聲音被當成確認） |
| `server/memory/service.ts` | `openLive` 的選項型別多 `screenless` |
| `server/realtime.ts` | `screenlessMemory`：記憶開著時記憶規則不提「畫面上也有確認卡」；記憶沒開時多一條「不能說記住了、照實說記不了」。API key 路徑沒有記憶時沒有核心旁路，核心聽不到逐字稿，只能靠這條指示（**沒有核心更正**） |
| `server/nous.ts` | `duckScreenless(page)`＝旗標開著而且頁面是 `NOUS_DUCK_TERMINAL`；只有這時才傳 `screenless`、`screenlessMemory`，沒有記憶層時才用 `DuckNoMemoryPort` |
| `server/messages.en.json` | 新句子的英文 |

沒有改：`server/duck/`、`server/integrations/adapters/duck.ts`、鴨子終端頁面（`src/`）、記憶的寫入規則、確認詞、15 秒時窗、拒絕規則、人物規則。

## 測試

`tests/duck-memory-honest.test.ts`（18 項，fixture）：

| 項目 | 結果 |
|---|---|
| 鴨子終端說「記住〈含 canary〉」→ 問句 → 「確認記住」→ 存在選定的人名下 → 「已記住。」；在這之前模型自稱記住了 → 更正（不提畫面）；送給頁面的事件不含內容 | 通過 |
| 存好之後：鴨子終端的新通話（連線時不帶，`recall_memory` 取得到）、Mac 主視窗打字、Mac 主視窗的通話都取得到；忘記之後都取不到 | 通過 |
| 確認後寫入失敗 → 念「沒有保存：這次沒有寫進記憶，等一下再說一次。」；沒有「已記住」也沒有「畫面」 | 通過 |
| 記憶從沒開過 → 念「沒有記住：Nous 的記憶還沒打開…」；模型自稱記住了 → 念更正；一般的話不插句子；沒有開記憶檔 | 通過 |
| 記憶開著但沒有這條路徑的同意 → 念原因、畫面卡作廢、說確認詞也不會存 | 通過 |
| 另一通正在用記憶（busy）、API key 路徑沒放行（route_off）→ 念原因 | 通過 |
| 確認詞說太早、超過 15 秒、轉述別人的事、敏感資料 → 都念出來，沒有「畫面」 | 通過 |
| 重念含確認詞的句子之後：鴨子自己的聲音（還沒念完、播完）被聽成「確認記住」→ 不採用；念完、播完之後才說 → 採用 | 通過 |
| 「你記得我什麼？」→ 不念內容也不念筆數，請使用者到 Mac 上看（2026-12-24 稍晚已改，見 [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.md)） | 通過 |
| 沒有記憶層（`DuckNoMemoryPort`）：照常連線、不帶記憶；「記住…」→ 念原因（8 秒內不重念）；照念核心句子不算自稱；自稱記住了 → 更正；通話結束後不再送 | 通過 |
| 旗標關（binding 沒有 `screenless`）：記憶沒開、沒有同意時和 MEM-2 一樣什麼都不念 | 通過 |
| 指示：沒有 `screenlessMemory` 時文字和之前相同；有的時候記憶規則不提畫面、多「不能說記住了」 | 通過 |
| canary：`server/duck/`、鴨子 adapter、`shared/duck-*` 不 import 記憶層；command 訊息裡可以放自由文字的欄位只有 `mission_id`（新增任何自由文字欄位，這個測試就會失敗）；整段鴨子終端的記憶對話＋鴨子工具呼叫之後，假鴨子收到的訊息與 hub 的 log 裡沒有 canary | 通過 |

既有測試只改了一處：`tests/apikey-route.test.ts` 的 `memoryRoutes` 期望值多 `duck: false`。

全套（Mac，`TZ=UTC`）：`npm run typecheck` 通過；`npx vitest run` 200 檔、3958 項通過、5 項略過。不設 `TZ` 時，本機時區 Asia/Taipei 會讓逐位元組基準裡的「今天日期（…，UTC）」不同，`realtime-tool-names`、`capability-catalog`、`commands-from-catalog` 三檔失敗；這幾項與這一批無關，設 `TZ=UTC` 後全部通過。

## 已知限制與沒做的

- **API key 路徑、記憶沒開**：沒有核心旁路，核心聽不到逐字稿，只有指示裡的規則；模型會不會照做沒有驗證。
- **鴨子終端的頁面仍然收得到逐字稿**（`LiveCoreEvent` 的 `transcript`），模型念出的記憶內容會以文字經過 Pi 上 Chromium 的記憶體（不寫檔）。聲音本來就從鴨子的喇叭出來。這是設計上的事實，不是這一批造成的。
- **`mission_id` 是唯一能放自由文字的 command 欄位**，模型呼叫 `app.duck.mission_status`／`cancel_mission` 時可以自己填（最多 64 字）。理論上模型可以把記憶內容塞進去；要擋要在鴨子 adapter 驗格式（不在這一批，已告訴 B 線）。
- 人物規則（本次人物整個 Nous 共用一個、沒選人時存成全家共用）、「把這件事記起來」這類句型、訪客模式，都等使用者決定後另外做。
- 沒有在 Mac 上用真的 Nous.app 跑過，也沒有在鴨子上跑過。

## 要真的能用

1. 鴨子要連 **Nous.app**：記憶層只在 macOS App 裡；`npm start` 的開發實例沒有記憶，這一批只會讓它照實說「這個 Nous 沒有記憶功能」。
2. 在 Nous.app 的 `.env` 自己加 `NOUS_DUCK=on` 與 `NOUS_MEMORY_ROUTES=duck`（API key 語音要再加 `api_key`）。
3. 在「記憶…」打開記憶，允許那條即時語音路徑。
4. 實機量：遠場誤存率、漏存率（Open_Duck_Mini ADR-0011 D10），以及鴨子喇叭念完問句到開口的時間是否夠（`CONFIRM_AFTER_MS` 1.8 秒）。
