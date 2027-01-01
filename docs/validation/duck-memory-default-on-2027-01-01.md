<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-default-on-2027-01-01.md) | [English](duck-memory-default-on-2027-01-01.en.md)

# DUCK-MEM-3 驗證：鴨子的記憶規則預設打開，記不了時照實說

日期：2027-01-01，Asia/Taipei。分支：`claude/duck-memory-default-on`（基於 main `9d7c09d`）。

**驗證層級：單元測試與本機接線測試（Mac 上跑）。** 接線測試用真的 `startNous` 與 HTTP，對外連線用假的 `fetch` 擋掉。沒有真的語音模型、麥克風或喇叭，沒有在鴨子上跑過。模型會不會照念核心送的句子仍是假設。

## 為什麼改

使用者 2027-01-01 對鴨子說「請記住」，新的對話裡卻沒有記住。鴨子連的是用 `npm start` 跑的 Nous，它沒有記憶層。「記不了要照實說」的程式（[DUCK-MEM-1](duck-memory-honest-2026-12-24.md)）已經有了，但要在 `NOUS_MEMORY_ROUTES` 列出 `duck` 才會跑，那台沒有設，所以它沒有作用。

使用者同一天要求把記憶功能預設打開。

## 這次改了什麼

| 檔案 | 改動 |
|---|---|
| `server/config.ts` | `NOUS_DUCK=on` 時，鴨子終端的記憶規則預設打開，不必再列 `duck`。新旗標 `NOUS_DUCK_MEMORY=off` 一律關掉；其他值報錯 |
| `server/memory/duck-voice.ts` | `claimsMemory`：鴨子的模型自稱記住了，多認得「記起來了」「我會記住」「幫你記下來」「我記住囉」等說法。否定、條件與問句不算 |
| `server/memory/live.ts` | 鴨子終端的通話改用 `claimsMemory`；主視窗與其他頁面照舊用 `MEMORY_CLAIM` |
| `server/nous.ts` | 鴨子開著、沒有記憶層時，啟動紀錄多一行說明 |
| `.env.example` | 說明 `NOUS_DUCK_MEMORY` |

**這次沒有讓鴨子真的能記住。** 沒有記憶層的 Nous 只會照實說「沒有記住」；替它加記憶層是之後的批次。這次也不會替人打開記憶或產生同意。

## 行為

| 情況 | 結果 |
|---|---|
| `NOUS_DUCK` 沒開 | 完全不變 |
| `NOUS_DUCK=on`，沒有記憶層（`npm start`） | 說「記住…」時念「沒有記住：這個 Nous 沒有記憶功能，記憶只在 Mac 的 Nous App 裡。」；模型自稱記住了就念更正 |
| `NOUS_DUCK=on`，有記憶層（Nous.app） | 等同以前列出 `duck`：鴨子用自己的一份本次人物，結果照實念。記憶沒開或沒有同意時，仍然不會用 |
| `NOUS_DUCK_MEMORY=off` | 等同以前沒列出 `duck` |
| 背景任務、API key、記憶建議、工作決定 | 預設不變，仍是關 |

## 測試

- `tests/duck-memory-honest.test.ts`：預設值、關閉旗標、不合法的值、其他路徑不受影響；自稱記住的說法，以及不該算的否定、條件與問句。
- `tests/duck-memory-wiring.test.ts`：沒有記憶層、沒有設定 `NOUS_MEMORY_ROUTES` 時，鴨子頁面的通話指示帶著「不能說記住了」，其他頁面沒有。ChatGPT 方案與 API key 兩條路徑都測。

全套結果見 PR 說明。

## 已知限制

- 更正是在模型說完之後才念，所以使用者可能先聽到「我記住了」，再聽到更正。
- API key 路徑沒有記憶時，核心聽不到逐字稿，只有給模型的規則，不會念更正。
- 自稱的說法靠固定句型判斷，沒列到的說法仍會漏掉；描述別人的話（例如「他說我會記住」）可能誤判。

## 還沒做

1. 合併後，更新並重啟鴨子連的那個 Nous，要使用者當場同意。
2. 在鴨子旁邊說一次「請記住…」，確認聽到「沒有記住」。
3. 替 `npm start` 的 Nous 加記憶層。
