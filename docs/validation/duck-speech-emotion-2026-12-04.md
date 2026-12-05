<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-speech-emotion-2026-12-04.md) | [English](duck-speech-emotion-2026-12-04.en.md)

# DUCK-7 驗證：鴨子說話時，眼睛跟著那句話的情緒換表情

日期：2026-12-04，Asia/Taipei。分支：`claude/duck-speech-emotion`（基於 main `284d0ff`）。接續 [DUCK-6](duck-voice-settings-2026-12-04.md)。

## 為什麼

使用者 2026-12-04：「鴨子講話的時候，會對應眼睛的圖案變化，做好！」鴨子這端在 Nous Duck repo PR #145（ADR-0023）：duck-link 加了 `hello.speech_emotions` 與 `express` 的 `until: "speech_end"`（`protocol_version` 仍是 `"0.1"`）；duckd 收到後在 Nous 說話期間顯示那個表情，說完回到對話狀態的表情。這是 Nous／AIOS 這一半：**決定每一句話是什麼情緒、什麼時候送**。

## 做法

- **鴨子終端的頁面判斷**（`src/duck-speech-emotion.ts`）：收 Nous 回話的逐字稿片段（兩條即時語音路徑共用的 `onAssistantPartial`／`onAssistantTranscript`），切句，每句用關鍵詞規則判斷情緒（`shared/duck-speech-emotion.ts`）。判斷不出來就不送（鴨子留在「說話」表情）。
- **對時**：開始播放（通話階段進入 `speaking`，OpenAI 路徑是 `output_audio_buffer.started`）是第 0 秒；第 k 句在「前面各句估計念多久的總和」時送（提早 0.2 秒），`duration_s` 是到這句估計念完的時間（至少 1.2 秒）。念字速度是**未校準的估計**：中文每秒 4.5 字、英文每秒 2.7 字、每個標點 0.25 秒。逐字稿晚到時，念過的句子不送，正在念的那句馬上送剩下的時間。離開 `speaking` 就取消還沒送的。
- **只送情緒名稱與秒數，不送文字**：`POST /api/realtime/phase` 帶 `phase: "speaking"`、`emotion`、`duration_s`（0～30 秒，只收 11 個說話情緒，不和 `rms` 一起）。只轉送鴨子終端頁面、進行中那通的回報。
- **核心**（`sendDuckSpeechEmotion`）：鴨子的 hello 宣告了 `speech_emotions` 而且列了那個表情才送 `express {expression, until: "speech_end", duration_s}`；舊版鴨子（會拒收 `until`）不送。結果照 ToolResult：讀回表情才 `confirmed`。失敗只記一行，不重送（下一句會再送）。
- 全部在 `NOUS_DUCK`（預設關閉）後面：旗標關掉時沒有鴨子終端頁面，也沒有這條路由。**模型看到的工具與說明沒有改**（`app.duck.express` 照舊給使用者明講的「眼睛給我愛心」用）。

## 為什麼不讓模型自己叫表情

即時語音模型呼叫工具後要等結果才開口：每句有情緒的回話多一次往返（變慢）、模型不一定每次都叫、一段回話只能有一個表情，還多花 token。逐字稿是真實事件，判斷在頁面本機做，不增加延遲。缺點是關鍵詞有漏判與誤判、時間點是估計。

## 測試

驗證層級：單元測試（假時鐘）與對 TypeScript mock 鴨子的整合測試。**沒有瀏覽器、沒有真的語音模型、沒有實體鴨子。**

| 測試 | 內容 |
|---|---|
| `tests/duck-speech-emotion.test.ts`（新，32 項） | 關鍵詞（中文、英文、「不開心」不算開心、英文要整個字、沒有情緒詞回 null）；切句（3.5 不斷）；念多久；追蹤器：逐字稿先到（第一句一開口就送、第三句提早 0.2 秒）、晚到（念過的不送、正在念的送剩下的）、整段型片段、太短的句子至少 1.2 秒、被打斷取消；核心只對宣告了的鴨子送 `until`；presence bridge 只轉送鴨子終端進行中那通 |
| `tests/duck-terminal.test.ts`（多 1 項） | `/api/realtime/phase` 的 `emotion`：只在 `speaking`、只收說話情緒、`duration_s` 0～30、不和 `rms` 一起、擁有者才收、只轉送鴨子終端 |
| `tests/duck-link-schema.test.ts` | schema 與範例從 Nous Duck repo 複製（範例更新成目前的全部） |

結果：`npm run typecheck` 通過；`npx vitest run` 3737 passed、4 skipped、10 failed，失敗的 10 項都是「模型看到的文字逐位元組相同」的基準檔，原因是這台 Mac 的時區（Asia/Taipei，基準檔是 UTC）；用 `TZ=UTC` 重跑那 4 個檔案全部通過（122 項），和這次改動無關。

## 實機要怎麼驗（待做）

1. Nous Duck PR #145 合併並部署 duckd；確認鴨子的 hello 有 `speech_emotions`。
2. 合併這個 PR、更新 Nous（`NOUS_DUCK=on`），Pi 上的 Chromium 終端重新載入。
3. 「Hey 鴨子」之後問會讓 Nous 道歉、報好消息、驚訝的話，看眼睛換的時間點與說完是否回到「聽」。
4. 記下判斷錯的句子與時間點明顯不準的情況，調詞表與 `DUCK_EMOTION_CJK_PER_S`。

## 補修（2026-12-04，合併後）：還沒開口就被取消的回話不留句子

合併後讀程式時發現：追蹤器只在「離開 `speaking`」時清掉這段回話的句子。兩條語音路徑都有「逐字稿片段已經進來、聲音還沒開始播就結束」的情況：

- OpenAI 路徑：`response.created`（thinking）之後 `response.output_audio_transcript.delta` 就陸續到了，`output_audio_buffer.started` 之前被插話（`speech_started` → hearing）、手掌停止或本機指令（→ listening）取消；本機指令那一輪連 `transcript.done` 都不轉出。
- Gemini 路徑：本機指令靜音時聲音沒有大到算「說話」，通話階段回到 listening，但助理片段照樣轉給 `onAssistantPartial`。

這些句子會留到下一段回話開口時一起排進去：眼睛先顯示上一段的情緒，後面的時間點整段往後偏。修法：還沒開口就回到 `listening`／`hearing`／`off`／`connecting` 也結束這段回話；只有 `thinking` 留著（逐字稿常在開口前、還是 thinking 時就到）。測試：`tests/duck-speech-emotion.test.ts` 多 2 項（被取消後下一段回話只送自己的情緒、從第 0 秒開始；thinking 時到的逐字稿留到開口）。新測試在修正前的程式上會失敗。

殘餘：Gemini 路徑本機指令靜音期間（已經回到 listening）才到的片段，要等下一次使用者開口（hearing）才清；如果下一輪是打字輸入（listening → thinking），還是會留著。

## 還沒做

- 詞表寫在程式裡，使用者不能改。
- 念字速度沒有用實際聲音校準。
- 沒有單獨的開關（只能用 `NOUS_DUCK` 整個關掉）。
