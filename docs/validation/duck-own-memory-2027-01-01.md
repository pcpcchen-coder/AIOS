<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-own-memory-2027-01-01.md) | [English](duck-own-memory-2027-01-01.en.md)

# DUCK-MEM-5 驗證：鴨子在開發版有自己的記憶

日期：2027-01-01，Asia/Taipei。分支：`claude/duck-memory-keychain`（疊在 [DUCK-MEM-4](duck-memory-switches-2027-01-01.md) 之上）。決定與代價見 [ADR-0005](../adr/ADR-0005-duck-own-memory-keychain.md)。

**驗證層級：單元測試、本機接線測試，加上用臨時鑰匙圈檔跑真的 `security` 指令（Mac 上跑）。** 沒有碰過登入鑰匙圈，沒有真的語音模型，沒有接過真的鴨子。

## 真的 `security` 指令

在暫存資料夾建一個臨時鑰匙圈檔，用完刪掉；前後的鑰匙圈清單與預設鑰匙圈相同。

| 情況 | 結果 |
|---|---|
| 有記憶檔、鑰匙圈沒有金鑰 | 拒絕，沒有產生新的 |
| 第一次使用 | 產生並讀回，36 ms |
| 另一個實例再讀 | 同一把，12 ms，打得開前一個封的內容 |

另外查了臨時鑰匙圈檔裡這個項目的權限：解密只信任 `/usr/bin/security`，而且不需要密碼。

**沒有測**：鑰匙圈鎖著或系統跳詢問視窗的情況，因為會在使用者的螢幕上跳視窗。這部分只有假的 `security` 測過。

## 自動測試

- `tests/memory-keychain-box.test.ts`：金鑰不出現在指令列；鎖住、拒絕、逾時不會被當成「沒有金鑰」；格式不對的項目不動它；竄改過的內容打不開。
- `tests/duck-memory-people.test.ts`：預設打開、只允許全家共用與目前的帳號；還沒登入時等待；使用者關掉後重啟仍然關著；Nous.app 的行為不變。鑰匙圈的視窗沒人按時，對話照常開始並說沒有記住，按了之後下一次叫醒就能用；第一次被拒絕時，隔 10 分鐘叫醒會再試。
- `tests/duck-memory-wiring.test.ts`：`startNous` 只讓鴨子頁面用到；其他頁面與設定和沒有記憶層時一樣；拿不到金鑰、或視窗一直沒人按時，Nous 照常啟動，鴨子照常連線與開始對話；`NOUS_DUCK` 沒開、`NOUS_DUCK_MEMORY=off`、或 Nous.app 已經注入記憶時不建立。

全套結果見 PR 說明。

## 還沒驗證

1. 開發版由 launchd 啟動時，第一次讀寫登入鑰匙圈會不會跳視窗。
2. 在鴨子旁邊記住一件事，重新叫一次後問得出來。
3. 語音模型會不會照念確認的句子。
