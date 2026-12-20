<!-- bilingual: source=zh-TW -->

> [繁體中文](memories-resume-after-call-2026-12-20.md) | [English](memories-resume-after-call-2026-12-20.en.md)

# 通話以道別、錯誤或重連結束後恢復回憶模式

日期：2026-12-20，Asia/Taipei。George 回報 Raspberry Pi 4 kiosk（`?terminal=`）最近兩次在語音對話後沒有回到 MEMO-1 回憶模式（照片輪播）。延續 [2026-11-07 的部分修正](memories-idle-after-call-2026-11-07.md)，那次只處理了閒置與時限結束。

## 根本原因

回憶模式的 `memoriesBusy()`（`src/main.ts`）只要有一個條件成立就一直是 `busy`，閒置倒數不會開始。其中 `shell.listening`（輸入列開著）在 Pi 上沒有人能關：kiosk 沒有鍵盤。

`src/main.ts` 的即時語音 `onClosed` 只在 `code` 為 `idle` 或 `max_duration` 時關掉空白輸入列；其他所有結束都送出 `input.open` 並把原因當錯誤顯示。沒有 `code` 的結束包括：

- **正常道別**（主因）：API key 路徑的 `src/realtime.ts`（播完道別或 1.5 秒後）與 ChatGPT 方案路徑的 `src/live-voice.ts`（`end_conversation` 與本機「再見」備援）都以「對話已結束。」結束，沒有 code。
- 連線中斷（peer failed）、開始失敗、伺服器 `error` 事件、事件串流重連後拿到新的 `client_id`。
- 相似路徑：語音模式閒置關閉（`src/voice.ts`）、非喚醒來源被拒絕開始、記憶撤銷但不重建。

另外三個次要原因會讓回憶卡住或讓「忙碌」看起來合理：

- 通話結束時 `stopRealtime` 沒有收起查詢結果畫面；通話打開的記憶卡、交辦卡只有核心送 `memory_card open:false` 才關。
- 鏡頭凍住（USB 拔掉或卡住）時，`src/sense/pipeline.ts` 只檢查 `readyState` 與 `videoWidth`，兩者都維持正常，`data-facing="yes"` 可能一直留著；`detectForVideo` 丟例外也沒有處理。
- 即時語音「連線中」沒有時限：麥克風或 SDP 交換卡住時 `realtimeStarting` 永遠為 true。照片清單讀取失敗時，好的清單被換成空的；讀取卡住時 `memoriesFetching` 永遠為 true。

## Probe 結果（fixture，不是實機）

Probe 使用真正的 `reduceShell` 與 `stepMemories`，以假時鐘跑 10 分鐘，其他忙碌條件都設為 false，只看輸入列。沒有麥克風、鏡頭、模型或照片。

| 情境 | 修正前 | 修正後 |
|---|---|---|
| 閒置結束（`idle`） | 輸入列關閉，10 分鐘後 `showing` | 相同 |
| 正常道別 | 輸入列開著，10 分鐘後仍是 `busy` | 輸入列關閉，10 分鐘後 `showing` |
| 真正錯誤（沒有 code），沒人操作 | 輸入列開著，永遠 `busy` | 輸入列在 60 秒關閉，120 秒開始 `showing` |

修正後的錯誤情境：安全網在 60 秒關掉輸入列；關閉本身（`dispatch`）會喚醒回憶，所以再等 `idle_s`（這裡 60 秒）才開始播放。

## 各項修正

1. **道別是正常結束**（`src/realtime.ts`、`src/live-voice.ts`、`src/call-end.ts`、`src/main.ts`）。新增頁面用的結束代碼 `goodbye`（型別 `CallCloseCode = PageEndReason | "goodbye"`），兩條路徑的道別都帶它。`inputAfterCall()` 把 `idle`、`max_duration`、`goodbye` 當成正常結束：沒有草稿、沒有開著的畫面時只送 `input.close`，原因留在字幕。真正的錯誤照舊打開輸入列並顯示原因。`goodbye` 不是核心認得的費用紀錄原因，不送 `/api/realtime/end`（核心照舊記 `ended`）。語音模式的閒置關閉也帶 `idle`，走同一個判斷。
2. **空白輸入列安全網**（`IdleInputGuard`，`IDLE_INPUT_CLOSE_MS = 60_000`）。在 `syncMemories` 每秒檢查：輸入列開著、草稿是空的、沒有同意說明、不在輸入法組字、不在通話或語音模式中，而且 60 秒內沒有按鍵、輸入、點按、滾輪或觸控，才送 `input.close`。任何操作都從頭計時，有草稿一律不關，所以不會關掉正在打字的輸入列。**套用在所有頁面（含 Mac 主視窗）**：Mac 的回憶模式被同一個條件擋住；條件是「沒有草稿而且一分鐘沒人操作」，關掉不會丟失任何使用者輸入，重新打開只要一個動作；通話中不啟動，所以不影響通話中的打字。只在回憶模式啟用（每秒的計時器在跑）時保證每秒檢查。
3. **通話結束收起通話自己的畫面**（`callSurfaceToClose()`、`endCallSurfaces()`）。`stopRealtime`（有通話或開始中時）與 `onClosed` 都收起查詢結果畫面，並收起這通通話打開的記憶卡、交辦卡：這些卡在打開時登記 request id，只收登記過的。使用者在通話外打開的畫面（記憶管理、設定、成果紀錄）不收。收起用既有的 `dismiss`，只關視圖，不取消任務。
4. **鏡頭凍住要降級**（`src/sense/pipeline.ts`）。只看事件、旗標與播放時間，不讀新的像素：鏡頭軌道 `ended` 立即降級並維持到關掉重開；`mute` 降級，`unmute` 而且畫面前進後恢復；`video.currentTime` 超過 `FRAME_STALL_MS = 3000` 沒前進就降級（既有的 `STALE_MS = 1000` 仍只用於沒有影像的檢查，3 秒避免 Pi 忙碌時閃動）；偵測連續丟例外 `DETECT_FAILURE_LIMIT = 5` 次降級，成功一次就恢復。降級沿用既有的 `setDegraded`，送出 `attention facing:false`，所以 `data-facing` 會清掉。`tests/camera-privacy.test.ts` 照舊通過。
5. **連線逾時**（`ConnectWatch`，`REALTIME_CONNECT_TIMEOUT_MS = 30_000`）。開始即時語音與每個工作階段（含改路徑的第二個）開始時計時，進入連線中以外的階段就取消。逾時時 `stopRealtime()` 清掉 `realtimeStarting`、中止開始流程，字幕顯示「即時語音連線逾時，已停止連線；請稍後再試。」（已加英文翻譯）。
6. **清單讀取失敗保留舊清單**（`refreshMemoriesItems()`，`MEMORIES_FETCH_TIMEOUT_MS = 20_000`）。失敗或逾時保留之前的清單並標記失敗；逾時會中止請求，`memoriesFetching` 一定會清掉。真的讀到空清單時照實換成空的。
7. **卡住診斷**（`shared/memories-hold.ts`、`server/memories-hold-log.ts`）。`memoriesBusy()` 改由 `memoriesBusyFlags()` 算出成立條件的固定名稱。回憶連續 `busy`，或 `waiting` 但沒有照片，滿 `MEMORIES_HOLD_REPORT_MS = 5 分鐘` 時，終端機頁面在既有心跳（`POST /api/terminal/heartbeat`）帶上可選的 `memories_hold` 與 `memories_hold_s`。核心以允許清單驗證，不合法回 400。

## 診斷 log 格式

名稱只能是：`task`、`realtime`、`realtime_starting`、`conversation`、`voice`、`reply_pending`、`processing`、`surface:<kind>`、`input`、`speech`、`alarm`、`facing`、`sensor:<state>`、`items:<數字>`、`fetch_failed`。從不包含文字、標題、檔名、網址或影像。

```text
[memories] terminal=rpi4 held 300s by: input, items:12, sensor:ok
[memories] terminal=rpi4 held 320s by: input, items:12, sensor:ok, surface:memory
[memories] terminal=rpi4 hold cleared
```

每個終端機只在名稱集合改變時記一行；卡住解除時記一次 `hold cleared`。秒數是集合改變那一刻的連續卡住時間。Mac 主視窗（App）沒有這個診斷：主視窗不送終端機心跳，現有的 IPC 狀態回報要改 preload 的欄位過濾，成本不低，所以這次略過。

## 回歸測試（fixture）

新增或擴充的測試在修正前的程式上都會失敗（已實際把產品檔換回修正前版本重跑確認：新測試檔 9 項失敗、11 項為新模組本身的純函式測試；其他檔案的 7 項新測試全部失敗）：

- `tests/memories-resume-after-call.test.ts`（20 項）：道別與錯誤的輸入列判斷、安全網、通話畫面、連線逾時、清單讀取、診斷的允許清單與計時、核心 log，以及經 `startNous` 的真實 HTTP 心跳（合法時記 log，含中文標題的名稱回 400 且不進 log）。
- `tests/realtime-voice.test.ts`、`tests/live-voice.test.ts`：兩條路徑的道別都帶 `goodbye`，真正的斷線沒有 code，`goodbye` 不送核心。
- `tests/sense-pipeline.test.ts`：畫面停住、短暫延遲不閃動、軌道 ended、mute／unmute、連續偵測失敗、舊軌道事件被忽略。

修改既有斷言：`tests/terminal-identity.test.ts` 的心跳接線字串加上 `memoriesHold.report(...)` 參數；`tests/realtime-cost-guard.test.ts` 只把收集陣列的型別從 `PageEndReason` 改成 `CallCloseCode`，斷言不變。

驗證結果：`npx tsc --noEmit` 通過；`npx vitest run` 193 個檔案、3788 項通過、6 項略過（修正前 192 個檔案、3758 項）；`npx vite build` 通過；`node --check desktop/main.mjs` 通過；`node scripts/verify-aios.mjs` PASS；`node scripts/check-pstack.mjs` 通過；`git diff --check` 無輸出。

## George 的 Pi 家中測試

以下都**尚未在 Pi 實機執行**；上面的結果全部是 fixture 或隔離 mock。先在 Mac 更新核心並讓 Pi 重新載入頁面，回憶模式開啟、照片資料夾有照片。

1. **說「再見」結束通話**：開始一通即時語音，說「再見」，等 Nous 道別。確認輸入列沒有打開、字幕顯示「對話已結束。」。離開鏡頭前，等設定的 `idle_s` 秒，照片應該開始播放。
2. **通話中拔掉 USB 鏡頭**：鏡頭狀態應在約 3 秒內變成「鏡頭訊號中斷（可能被拔除）」或「鏡頭畫面停住了」，不再算面向鏡頭；離開後回憶照常倒數。插回後需要在設定重新開關鏡頭（軌道結束後不會自動重開）。
3. **連線中斷網**：在說喚醒詞或開始語音後、連上之前拔掉網路。最多約 30 秒，字幕應顯示「即時語音連線逾時，已停止連線；請稍後再試。」，「連線中」消失；恢復網路、等 `idle_s` 秒後照片恢復。
4. **讀核心 log**：如果回憶仍然 5 分鐘以上沒播，在 Mac 核心的 log 找 `[memories] terminal=rpi4 held …s by: …`，把那一行（只有名稱與數字）回報；`input` 表示輸入列、`facing` 表示鏡頭仍判斷為面向、`surface:<kind>` 表示有畫面開著。

## 未驗證與限制

- 沒有在 Pi 實機或真實語音通話驗證；鏡頭降級、連線逾時、安全網的實際時間未量測。
- 鏡頭軌道 `ended` 之後不會自動重開，要在設定重新開關鏡頭（沿用既有設計）。
- 降級時不送「人離開」：避免把鏡頭故障當成人離開而結束通話；降級期間不會觸發新的看著說話。
- 錯誤結束仍然打開輸入列並顯示原因，最多約 60 秒後由安全網關掉，再等 `idle_s` 才播放。
- 核心強制結束（例如核心的每通上限）仍沒有 code，由安全網處理。
- Mac 主視窗沒有卡住診斷 log（見上）。
