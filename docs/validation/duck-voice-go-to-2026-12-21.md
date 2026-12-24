<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-go-to-2026-12-21.md) | [English](duck-voice-go-to-2026-12-21.en.md)

# DUCK-8 驗證：用說的叫鴨子去家裡某處（在場版，Nous 端）

日期：2026-12-21，Asia/Taipei。分支：`claude/duck-voice-go-to`（基於 main `9c854c5`）。鴨子端的設計是 Nous Duck repo（pcpcchen-coder/Open_Duck_Mini）的 ADR-0032；協定變更是那邊的 PR #317，Nous 端參考實作是 PR #319。

## 為什麼

使用者在鴨子旁邊用鴨子的喚醒詞叫它「去客廳」「回家」。鴨子本機做在場檢查與路線檢查，受理後先讓 Nous 念一句複誦（「我要去客廳」），念完約 3 秒才出發，使用者隨時可以說「停」。這是 Nous／AIOS 這一半。

## 做了什麼

- **工具只給鴨子終端**（通用機制）：`ToolDefinition.pages` 限定工具只在哪些頁面開始的通話提供。有設定時：
  - 工具表不列（`IntegrationRegistry.functionSpecs(route, locale, page)`），兩條語音路徑都用 `withPage` 把開始通話的頁面綁進說明與工具表；
  - Dispatcher 執行時再擋一次，回 `refused`／`page_not_supported`（新的原因代碼），指令不會送到鴨子；
  - 不知道頁面的呼叫一律當成不符。
- **鴨子的四個工具只給鴨子終端**（`NOUS_DUCK_TERMINAL`，預設 `duck`）：`app.duck.go_to`、`app.duck.return_home`、`app.duck.mission_status`、`app.duck.cancel_mission`。Mac 主視窗與其他終端看不到也叫不動。`places`、`where` 不開：duckd 這一版回 `unsupported`（規劃中）。
- **`confirmed` 的意思**（ADR-0032 b 案）：`go_to`／`return_home` 的 `confirmed`＝鴨子已受理、正在等 Nous 念複誦句，**還沒出發**。要讀回同一個任務 `announcing` 或之後的階段才算；只讀到 `starting` 是 `unconfirmed`。不等 `departing`：語音模型拿到工具結果才會念複誦句，鴨子要等複誦念完才出發，等 `departing` 會兩邊互等。
- **ack 會晚**：duckd 要跑完路線檢查（`tapgo check`）才回 ack，通常 1～3 秒、最長約 20 秒。這兩個指令等 ack 22 秒（其他指令照舊 1.5 秒），工具時限改成 30 秒。說明寫明等結果時不要先說話。指令的 `ttl_ms`（5 秒）是 duckd 收到指令、開始處理前判斷的（duckd `core.py`），檢查跑多久不會變成 `expired`。
- **讀回時已經出發或已經結束**（例如讀回慢了）：仍是 `confirmed`，但訊息換成照實的一句（已經在路上／已經結束，先查結果），不用「正在等你念複誦」那句。
- **能不能出發由鴨子回答**（2026-12-24 修正）：原本送出前要求鴨子有 `walk`，但拆腿版的 `walk` 一律是 `unsupported`，所以對真的鴨子 `go_to`、`return_home` 會在 Nous 端就被擋掉，沒有送出。改成不看能力清單、一律送，照鴨子的回答說原因；`navigation_off` 說「用說的出發還沒打開」。
- **地點叫法只在這台 Mac**：`<NOUS_CONFIG_DIR>/duck-places.json`（`{"places":[{"id":"living_room","names":["客廳","大客廳"]}]}`），不進任何 repo、不傳給鴨子。
  - ID 照 duck-link 的 name 規則；叫法 1～8 個，和具名動作用同一份字元規則；最多 32 個地點；不合格的整筆略過，log 只記筆數。
  - 同一個叫法寫在兩個以上的地點時，每個地點都不用它（全形半形、大小寫、空白不同算同一個），說明叫模型問清楚；log 只記個數（2026-12-24 補）。
  - 有設定地點時，`go_to` 只收清單裡的 ID，其他的不送；完全沒設定時照舊由鴨子判斷（2026-12-24 補）。
  - `go_to` 的說明列出「ID『叫法』」，用「」括起來、標成使用者資料；沒有對照檔時說明叫模型照實說、不要猜 ID。
  - 複誦用的名稱（第一個叫法）放 `data.place_name`；`message` 照慣例是不含使用者內容的固定句。
  - 檔案改了不用重開 Nous（看 mtime 與大小）。
- **拒絕原因**：duck-link 的 `ack.reason` 新增 10 個值（`not_present`、`voice_not_listening`、`no_path`、`forbidden`、`too_far_distance`、`too_far_uncertain`、`dock_not_installed`、`no_dock`、`already_there`、`cancelled`），各有中英固定句，也補進 `server/messages.en.json`。`shared/duck-link.v0.schema.json` 與 `tests/fixtures/duck-link/*.jsonl` 同步正本。
- **充電座**：回充功能還沒開（設定頁 `dock_installed` 關著）時鴨子直接拒絕 `return_home`（`dock_not_installed`，使用者 2026-12-21 決定），Nous 說「充電座還沒設定好，我還不能自己回去充電」，不說已在充電。回充沒接上是 `mission_failed` 的 `dock_failed`，照實說「我沒有接上充電座」，不說到了座前。
- **給人看的指令表**：這四個工具先不列（catalog `hidden`），因為只有鴨子終端能用；模型工具基準檔與指令頁基準檔不變。
- **旗標**：鴨子的工具都在 `NOUS_DUCK` 後面（關閉時沒有鴨子 Adapter）。**但 `pages` 機制改的是共用路徑**（`realtime.ts`、`apikey-call.ts`、`live-tool-caller.ts`、registry、dispatcher 的函式簽名），不在旗標後面；沒有設 `pages` 的工具行為不變：模型看到的工具 JSON 與說明逐位元組比對的既有測試（`tests/capability-catalog.test.ts` 的 gate、`tests/realtime-tool-names.test.ts` 的快照、`tests/skills.test.ts`）照樣通過，基準檔沒有重新產生。
- **讀回是 `preparing`**（導航心跳：`tapgo run` 開了、還沒動）：`departed: false`，訊息是「複誦已經過去、馬上要出發」。

## 測試

| 項目 | 結果 |
|---|---|
| `tests/duck-voice-go-to.test.ts`（新）：工具表依頁面、`withPage`、Dispatcher 擋非鴨子終端、終端 ID 換掉時跟著換、`announcing` 才 confirmed、讀不到 `announcing` 是 unconfirmed、地點對照的格式檢查與熱重讀、說明帶叫法並標成使用者資料、`data.place_name` | 10 passed |
| `tests/integration-duck.test.ts`：go_to 讀回 `announcing`／`departing`、讀回時已出發的訊息、晚到的 ack、10 個新原因的說法與 `duck_reason` | 通過 |
| 全套（`TZ=UTC npx vitest run`） | 3928 passed，4 skipped |

驗證層級：單元與整合測試，對面是標示 mock 的 TypeScript 假鴨子。**沒有對實機鴨子跑、沒有真的語音模型、頁面沒有在瀏覽器裡跑過**。

## 已知缺口

- **到了、失敗、被取消都不會主動講**，只有使用者問了（`mission_status`）才答。核心的 `duckLink.onEvent` 現在只處理 `wake_word`，沒有把任務事件變成一句話的路徑。鴨子本機的失敗表情與音效保留（不關）。

## 建議的「事件 → 對話」設計（後續批次，要使用者決定）

1. 核心收到 `mission_done`／`mission_failed`／`cancelled`（只限語音出發的任務），用固定句組一句話（例如「我到客廳了」「我走不到那裡，停在半路」），不經模型、不帶座標。
2. 如果那通鴨子終端的通話還開著，用既有的「系統通知」訊息請語音模型轉述；通話已經結束時，可以 (a) 只記在任務紀錄、問了才說，或 (b) 在鴨子終端開一通短通話主動說。
3. 要使用者決定：
   - 通話結束後要不要主動開口（b 會讓鴨子的麥克風再開一次，誤喚醒的隱私代價要寫明）；
   - 休息時段（23–06）要不要講；
   - 被取消（使用者自己說「停」）要不要講，還是只講到達與失敗。

## 相關

- 接續 [DUCK-7](duck-speech-emotion-2026-12-04.md)。
- Nous Duck repo：ADR-0032、PR #317（協定）、PR #319（參考實作）。
