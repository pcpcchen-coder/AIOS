<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-moves-2026-11-29.md) | [English](duck-moves-2026-11-29.en.md)

# DUCK-4 驗證：在對話中叫鴨子做動作（具名動作）

日期：2026-11-29，Asia/Taipei。分支：`claude/duck-moves`（基於 main `c15c0e8`）。接續 [DUCK-3](duck-speech-level-2026-11-29.md)。

## 為什麼

使用者要在對話中說「鴨子抬頭」「鴨子看左邊」「鴨子點點頭」就讓鴨子動，而且說法和動作的對應要能在鴨子的設定頁設定。同一天實機（使用者在場，一通對話三句）：

- 「抬頭」：交辦給文字模型，呼叫 `app__duck__look`，鴨子收下，但讀回沒有靠近目標（`unconfirmed`），頭沒抬起來（鴨子端的問題，另案）。
- 「看左邊」「點點頭」：**語音模型沒有交辦**。ChatGPT 方案路徑的語音模型說明列了「需要做事時一律交辦」的清單，清單裡沒有身體動作，說明裡也完全沒提到鴨子。
- 第一次工具呼叫之後 Nous 不再回應；原因沒查到。

對應表放在鴨子（Nous Duck repo 的提案 `nous_adapter/docs/voice-move-mapping-proposal.md`，使用者 2026-11-29 同意）；duck-link 協定加了可省略的 `hello.moves`（Nous Duck repo PR #89，`protocol_version` 不升，仍是 `"0.1"`）。

## 做了什麼

- **協定複本**：`shared/duck-link.v0.schema.json` 和 Nous Duck repo 的正本同步（多了 `hello.moves`：`name`、`label`、`phrases`，沒有角度與時間）。
- **工具說明隨鴨子改變**：整合層的 Adapter 契約加了可選的 `describeTool(toolId, locale)`；`IntegrationRegistry.functionSpecs` 有它就用它的說明。鴨子的 `app.duck.gesture` 說明帶上鴨子回報的具名動作（名稱與使用者會說的話，最多 32 筆），模型不用先查 `status`。鴨子重送 `hello`（對應表改了）之後，下一次給模型的說明就跟著改。
- **具名動作的時效**：`gesture` 的名稱是具名動作時，`ttl_ms` 用 15 秒（具名動作可能有停留）；動作庫的名稱照舊 3 秒。
- **鴨子規則**：有 `app__duck__` 工具時，
  - `realtimeToolRules` 加 `DUCK_RULE`：鴨子是你的身體；說法對得上具名動作就用 `app__duck__gesture`，沒有才用 `app__duck__look`；依 status 照實說。（API key 路徑的語音模型與 ChatGPT 方案路徑的文字模型都拿到這段。）
  - ChatGPT 方案語音模型的說明加一句：叫鴨子做動作，每一句都要交辦。
- **log**：鴨子 Adapter 送出指令時記一行 `鴨子：送出 <action> <參數>`（參數只有角度、時間或名稱，不記對話；`presence` 不記）。
- **診斷**：ChatGPT 方案的通話結束時記一行計數：上游事件數與最後一則距今多久、使用者與助理逐字稿數、交辦次數。只有數字，不記內容。下次重現「不再回應」時，可以分出是上游沒再送使用者逐字稿（聲音沒到）、有逐字稿但沒交辦，還是上游整個沒有事件。
- **旗標**：都在 `NOUS_DUCK` 後面（關閉時沒有鴨子 Adapter，工具表與說明不變；快照測試確認沒有鴨子時說明一個位元組都沒變）。

## 測試

| 層級 | 內容 | 結果 |
|---|---|---|
| 整合（TypeScript mock 鴨子） | `hello.moves` → gesture 說明帶名稱與說法（中英）；沒有 moves 時用原本的說明；其他工具說明不變；重送 hello 後說明跟著改；最多 32 筆 | 通過 |
| 整合（mock 鴨子） | 具名動作 ttl 15 秒、動作庫 3 秒；log 只記名稱與角度；不在清單上的名稱拒絕且不送出 | 通過 |
| 單元 | 有鴨子工具才加 `DUCK_RULE` 與語音模型的交辦句 | 通過 |
| 單元（fixture sideband） | 通話結束的計數只有數字，不含逐字稿內容 | 通過 |
| 全套 | `TZ=UTC node scripts/verify-aios.mjs` | 通過（190 個測試檔、3612 項通過、5 項略過） |

## 沒有驗證的

- **沒有實機**：語音模型這次會不會交辦、文字模型會不會選具名動作，要使用者在場再試。
- 鴨子端（duckd）還沒有 `hello.moves`、還不會執行具名動作（Nous Duck A 線）；設定頁還沒有對應表（E 線）。現在只有 TypeScript 的 mock 鴨子。
- 「第一次工具呼叫後不再回應」只加了診斷，原因沒查到；不知道是 AIOS 既有的問題還是和鴨子有關。
