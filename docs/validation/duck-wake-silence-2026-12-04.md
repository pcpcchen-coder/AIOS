<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-wake-silence-2026-12-04.md) | [English](duck-wake-silence-2026-12-04.en.md)

# 鴨子喚醒後等你開口的秒數：預設 10 秒、可設定

日期：2026-12-04，Asia/Taipei。分支：`claude/duck-wake-silence`（基於 main `e04707d`）。接續 [DUCK-2 鴨子當語音終端](duck-voice-terminal-2026-11-26.md)。

## 為什麼

使用者 2026-12-04 22:18 回報：叫醒鴨子，鴨子抬頭說「我在」之後就沒聲音、不能對話。

查到的事實（都是唯讀讀紀錄）：

- 那一通的費用紀錄是 `end_reason: "no_voice"`，連上 5.48 秒就結束；同一晚還有兩通 7 秒的 `no_voice`。
- 鴨子的互動狀態：wake → thinking → listening（+2.5 秒）→ idle（listening 之後 5.4 秒）。
- 核心的 log：這通上游事件 54 則、助理逐字稿 1 則（就是「我在」）、使用者逐字稿 0 則、交辦 0 次。
- 原因在頁面：鴨子喚醒的通話用 `DuckWakeWatch`，秒數寫死 `DEFAULT_WAKE_SILENCE_S`（5 秒），沒有讀任何設定。Mac 那條路徑讀 `settings.wake.wake_silence_s`，可是開發伺服器沒開 `NOUS_WAKE`，那個設定也不會出現在鴨子的頁面上。
- 同一天鴨子加了「從休息姿勢叫醒後抬到對話姿勢」（Nous Duck repo PR #148），抬頭約 4 秒。人會等鴨子抬完頭才開口，5 秒很容易過期。這一點是推論。

**沒查清楚的**：使用者有沒有在那 5 秒內開口，紀錄看不出來（沒有使用者逐字稿；上游的「開口」事件沒有計數）。如果使用者有開口、上游卻沒判成開口（例如抬頭時的舵機聲、麥克風），那是另一個問題，這個修正不會解決。

## 做法

- 鴨子喚醒的通話改用自己的秒數，**預設 10 秒**（`shared/duck-terminal.ts` 的 `DEFAULT_DUCK_WAKE_SILENCE_S`）。Mac 的 5 秒不變。
- **可以設定**：環境變數 `NOUS_DUCK_WAKE_SILENCE_S`，只能是 3、5、8、10、15 或 20（同 Mac 選單的選項，上限 20 秒的理由相同：誤喚醒時麥克風不會外傳太久）。不合法的值啟動時報錯，和 `NOUS_DUCK_TERMINAL` 一樣。
- 核心把秒數放進鴨子終端頁面的 `settings.duck.wake_silence_s`，頁面用它倒數；沒有或不合法時用 10 秒（`duckWakeSilenceMs`），不會退回 5 秒。
- 倒數規則不變：通話進入 listening 開始倒數，Nous 在想或說話時暫停，使用者開口（hearing）或打字後這通不再倒數。
- 全部在 `NOUS_DUCK`（預設關閉）後面；旗標關掉時沒有 `settings.duck`。

## 沒做、列為後續

1. **在鴨子設定頁調**：需要 duck-link `hello` 加一個選填欄位（例如 `wake_silence_s`），由鴨子設定頁（Nous Duck ADR-0019）帶過來，核心優先用它、再用環境變數。這要改協定與鴨子端，這次沒做。
2. **鴨子還在抬頭時不倒數**：duckd 本機知道抬頭中（`duckd-ctl status` 的 `rising`），但 duck-link 的 `state` 沒有帶。要鴨子端在 `state` 加一個選填欄位（例如 `rising: true`），核心轉給頁面，頁面在抬頭中暫停倒數。

## 測試

`tests/duck-terminal.test.ts` 新增 4 項（共 26 項通過）：

| 測什麼 | 結果 |
|---|---|
| `NOUS_DUCK_WAKE_SILENCE_S` 解析 | 沒設定或空白是 10；3、5、8、10、15、20 接受；0、4、30、-5、10.5、ten 等啟動時報錯 |
| 頁面用的倒數毫秒 | 用核心給的值；沒有、不在選項內、型別不對時是 10 秒（不是 5 秒） |
| 假時鐘重演那一通 | 預設 10 秒時，listening 後 5.4 秒還沒結束，使用者開口後不再倒數；真的沒人出聲，10 秒結束一次 |
| 核心接線（`startNous`、假鴨子） | `NOUS_DUCK_WAKE_SILENCE_S=15` 時，鴨子終端頁面的 `settings.duck` 是 `{ terminal: true, wake_silence_s: 15 }`；預設是 10 |

驗證層級：單元測試與 fixture（假鴨子、用 fetch 當頁面）。**頁面沒有在瀏覽器裡跑過、沒有實機、沒有真實語音。** 要在實機確認，需要重啟開發伺服器（頁面在啟動時才 build）並重新整理 Pi 上的鴨子終端頁面，然後叫醒鴨子、等它抬完頭再開口。
