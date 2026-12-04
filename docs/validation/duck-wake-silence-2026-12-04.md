<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-wake-silence-2026-12-04.md) | [English](duck-wake-silence-2026-12-04.en.md)

# 鴨子喚醒後等你開口的秒數：預設 10 秒、可在鴨子設定頁調（10～60 秒）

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

- 鴨子喚醒的通話改用自己的秒數，**預設 10 秒**（`shared/duck-terminal.ts` 的 `DEFAULT_DUCK_WAKE_SILENCE_S`）。Mac 那條路徑的選項（3～20 秒）與 5 秒預設不變。
- **可以設定，合法值是 10～60 的整數**（使用者 2026-12-04：「讓我可以調整 10-60 秒」）。來源先到先用：
  1. **鴨子設定頁**：鴨子 duck-link `hello` 的選填欄位 `wake_silence_s`（鴨子端由 Nous Duck repo 實作）。
  2. 環境變數 `NOUS_DUCK_WAKE_SILENCE_S`（值不合法時啟動報錯，和 `NOUS_DUCK_TERMINAL` 一樣）。
  3. 預設 10 秒。
  鴨子帶來的值不合法（例如 5、61、小數、字串）時不用，log 記一行，改用 2 或 3。
- **改了值，下一通就生效**：鴨子重送 `hello` 時，核心重算秒數；值變了就記一行 log（「喚醒後等使用者開口 N 秒（鴨子設定頁）」），並推 `settings.updated` 給鴨子終端的頁面。頁面在每一通喚醒開始時讀 `settings.duck.wake_silence_s`，不是只在載入時讀一次，所以不用重新整理頁面。
- 頁面收到的值沒有或不合法時用 10 秒（`duckWakeSilenceMs`），不會退回 5 秒。
- 倒數規則不變：通話進入 listening 開始倒數，Nous 在想或說話時暫停，使用者開口（hearing）或打字後這通不再倒數。
- 全部在 `NOUS_DUCK`（預設關閉）後面；旗標關掉時沒有 `settings.duck`。

## 代價：超過 20 秒

Mac 的上限是 20 秒，理由是誤喚醒時麥克風不會外傳太久（17 §5.7）。鴨子這條路徑放寬到 60 秒，是使用者自己的決定。代價是：誤喚醒（例如電視裡的聲音觸發）而沒有人說話時，這通最多要 60 秒才會自己結束，這段時間鴨子的麥克風聲音持續送到即時語音服務，也持續計費。設成 10～20 秒時，和原本的風險相同。

## 鴨子設定頁怎麼知道 Nous 有沒有用這個值（回讀）

照鴨子端的機制（Nous Duck repo PR #153；`hello.wake_silence_s` 兩端都可以帶）：

- Nous 自己的 `hello` 帶**現在在用的秒數**。連線時送的那一則帶當時的值；收到鴨子的 `hello` 後，如果在用的值和鴨子上次從 Nous 收到的不同，Nous 就**重送自己的 `hello`**（`DuckLinkHub.setHelloFields`、`resendHello`）。
- 鴨子設定頁只有在 Nous 回報的值等於鴨子送出的值時，才顯示「已生效」。Nous 的 `hello` 沒帶這個欄位，表示是舊版 Nous。
- 新值從**下一通喚醒**開始用；正在進行的通話不變，因為頁面只在通話開始時讀這個值。
- 鴨子帶 10～60 以外的值時，整則 `hello` 會被 schema 擋下（兩端用同一份 schema），Nous 繼續用原本的值。核心另外還有「不合法就不用、記一行」的防護。
- AIOS 的 `shared/duck-link.v0.schema.json` 與 `tests/fixtures/duck-link/*.jsonl` 從 PR #153（`c999fd2`）同步。差異只有這個欄位，以及 4 筆新範例（1 筆鴨子 hello、1 筆 Nous hello 帶 25、2 筆不合法）。

## 沒做、列為後續

- **鴨子還在抬頭時不倒數**：duckd 本機知道抬頭中（`duckd-ctl status` 的 `rising`），但 duck-link 的 `state` 沒有帶。要鴨子端在 `state` 加一個選填欄位（例如 `rising: true`），核心轉給頁面，頁面在抬頭中暫停倒數。

## 測試

`tests/duck-terminal.test.ts` 新增 7 項（共 29 項通過）；假鴨子（`tests/fixtures/mock-duck.ts`）可以帶 `wake_silence_s`、重送 `hello`，並記下收到的 Nous hello：

| 測什麼 | 結果 |
|---|---|
| `NOUS_DUCK_WAKE_SILENCE_S` 解析 | 沒設定或空白是 10；10、11、30、45、60 接受；0、3、5、9、61、-5、10.5、ten 等啟動時報錯 |
| 頁面用的倒數毫秒 | 用核心給的值（15、60）；沒有、5、9、61、12.5、字串時是 10 秒（不是 5 秒） |
| 來源優先順序 | 鴨子的 30 勝過環境變數的 15；沒有、5、61、20.5、字串時用環境變數 |
| 假時鐘重演那一通 | 預設 10 秒時，listening 後 5.4 秒還沒結束，使用者開口後不再倒數；真的沒人出聲，10 秒結束一次 |
| 核心接線（`startNous`、假鴨子） | `NOUS_DUCK_WAKE_SILENCE_S=15` 時，鴨子終端頁面的 `settings.duck` 是 `{ terminal: true, wake_silence_s: 15 }`；預設是 10 |
| 鴨子設定頁的值與回讀（`startNous`、假鴨子） | 鴨子 `hello` 帶 30、環境變數 15：頁面拿到 30；Nous 的 hello 依序帶 15（連線時）、30（收到後重送）；鴨子重送 45：頁面馬上收到 `settings.updated` 45，Nous 重送 45；鴨子不帶：回到 15，Nous 重送 15；值沒變的 hello（動作清單改了）：不重推設定、不重送 hello |
| schema | 鴨子 hello 帶 10、25、60 通過；5、9、61、12.5 被拒；Nous hello 帶 25 通過 |

驗證層級：單元測試與 fixture（假鴨子、用 fetch 當頁面）。**頁面沒有在瀏覽器裡跑過、沒有實機、沒有真實語音。** 鴨子端（PR #153）還沒合併、沒部署；這裡是照它的協定說明對假鴨子測的，**沒有和真的 duckd 對接過**。要在實機確認，需要：鴨子端實作並部署；重啟開發伺服器（頁面在啟動時才 build）；重新整理 Pi 上的鴨子終端頁面。然後在設定頁改秒數，叫醒鴨子、等它抬完頭再開口。
