<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-speech-level-2026-11-29.md) | [English](duck-speech-level-2026-11-29.en.md)

# DUCK-3 驗證：Nous 說話的音量送到鴨子（speech_level）

日期：2026-11-29，Asia/Taipei。分支：`claude/duck-speech-level`（基於 main `607db1d`）。接續 [DUCK-2](duck-voice-terminal-2026-11-26.md)。

使用者 2026-11-29 同意：鴨子要能「說話時跟著音量點頭」。鴨子端（duckd）早就會用 duck-link `presence` 的 `speech_level`（0～1）點頭，核心的 `PresenceDriver` 也早就會把 `{ kind: "speech_level", rms }` 轉成 `speech_level`；缺的只有「頁面量到的回話音量送到核心」這一段。

## 做了什麼

- **頁面**（只有鴨子終端的頁面，`settings.duck.terminal`）：在 `trackedPlayRemote` 對**遠端串流**（Nous 的回話）用既有的 `browserWatchLevel` 量 RMS。兩條即時語音路徑都經過這個函式，而且它只拿到遠端串流，**不碰麥克風**。`DuckSpeechLevel`（`src/duck-speech-level.ts`）只在通話階段是 `speaking` 時，每 100 ms 檢查一次，和上一次送出的差 ≥ 0.01 才送。
- **傳送**：沿用 DUCK-2 的 `POST /api/realtime/phase`，`speaking` 時多帶 `rms`（0～1）。帶了 `rms` 的回報只更新音量，不重送階段。驗證與權限沿用：session ticket、通話擁有者、只轉送鴨子終端的頁面。`rms` 不是 0～1 的數字或不是 `speaking` → 400。
- **核心**：`createPresenceBridge` 新增 `{ kind: "level" }`，只收進行中的工作階段，轉成 `{ kind: "speech_level", rms }` 給 `PresenceDriver`。driver 只在 `speaking` 時採用，`rms / 0.2` 夾在 0～1、取到 0.05，變化 ≥ 0.1 才送；送出間隔從 200 ms 改成 100 ms（只在 `server/nous.ts` 的鴨子 driver）。
- **旗標**：`NOUS_DUCK` 關閉時沒有 `/api/realtime/phase`、設定沒有 `duck`，頁面不量也不送；行為不變。

## 隱私

- 送的只有「Nous 自己的回話有多大聲」一個數字。量的是模型回話的遠端串流，不是麥克風。
- 不存檔、不寫 log、不進 trace。
- 鴨子只拿它決定點頭的幅度。

## 測試

| 層級 | 內容 | 結果 |
|---|---|---|
| 單元 | `DuckSpeechLevel`：只在 `speaking` 送、間隔、變化門檻、新的一段重送、`stop` 後不送、非數字忽略、夾在 0～1 | 通過 |
| 單元（假時鐘） | bridge＋driver：還沒開始或已結束的工作階段不理；不是 `speaking` 不採用；`0.1`、`0.2` → `0.5`、`1` | 通過 |
| HTTP（假的語音路徑） | `rms` 只在 `speaking`、只收 0～1、只收擁有者、只轉送鴨子終端；帶 `rms` 不重送階段 | 通過 |
| 端到端（本機，不提交的腳本） | 核心的 HTTP＋真的 `DuckLinkHub`／`PresenceDriver`／bridge（和 `server/nous.ts` 相同的接法），對 Nous Duck repo 的 duckd **模擬身體**（`python -m duckd --body mock --engage`）。模擬一通鴨子終端的對話，`speaking` 時送 8 筆 `rms` | duckd 收到的 `presence`：`speaking` 帶 `speech_level` 0.1、0.4、0.75、1、0.25、0.6、0.9、0.15；`speech_level_seen` 從 0 變 8；設定頁的「讀到了但現在不會動」少了「還沒收到說話音量」那一條 |
| 全套 | `TZ=UTC node scripts/verify-aios.mjs` | 通過（189 個測試檔、3603 項通過、5 項略過） |

## 沒有驗證的

- **頁面端沒有在瀏覽器裡跑過**（只有型別檢查、建置與單元測試）；`browserWatchLevel` 對遠端串流的實際數值範圍沒有量過。滿格值 0.2 沒有校準。
- 沒有實機：鴨子的頭跟著音量點頭的樣子、和「轉向說話的人」會不會打架（屬於鴨子端），要使用者在場試。
- 經 SSH 通道每秒最多約 10 個小 POST 的負載沒有量。
