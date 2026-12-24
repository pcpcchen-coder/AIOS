<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-mission-speech-2026-12-24.md) | [English](duck-mission-speech-2026-12-24.en.md)

# DUCK-9 驗證：用說的叫鴨子出發之後，到了、失敗、被叫停怎麼說

日期：2026-12-24，Asia/Taipei。分支：`claude/duck-mission-speech`（基於 main `9f764e4`，也就是 DUCK-8 合併之後）。接續 [DUCK-8](duck-voice-go-to-2026-12-21.md) 的「已知缺口」。

## 使用者的決定（2026-12-23）

1. **通話已結束時**：不主動開口，記在任務紀錄，問了才說。
2. **休息時段（23:00–06:00）**：跟白天一樣講。
3. **使用者自己說「停」取消任務時**：講一句，例如「好，我停了」。

## 做了什麼

- **任務播報**（`server/duck/mission-speech.ts`，新檔）：
  - 收鴨子的 `mission_done`／`mission_failed`，只處理語音出發任務（`go_to`／`return_home`）。
  - 照事件組一句固定句（`server/duck/text.ts` 的 `DUCK_MISSION_SPEECH`，中英），不經模型、不帶座標。
  - **鴨子終端的通話還開著**：用通話既有的 `inject("speakable", …)` 送「（鴨子任務）＋那句話」，請語音模型轉告。
  - **沒有鴨子終端的通話**：不講、不另開通話（不會再開一次鴨子的麥克風），只記在任務紀錄。Mac 主視窗有通話也不送。
  - **不看時間**：休息時段照講。
  - **使用者對鴨子說「停」**（`cancelled`＋`cause: local_voice`）：「好，我停了。」
  - **Nous 自己的 `stop`／`cancel_mission`**（`cause: stop`／`cancel_mission`）：工具結果已經讓模型說過，不再講，紀錄標成已告訴。
- **固定句**：

  | 情況 | 說法 |
  |---|---|
  | `go_to` 到了 | 我到〈地點的名稱〉了。（沒有名稱：我到了。） |
  | `return_home` 完成、`data.docked: true` | 我回到充電座了。 |
  | `return_home` 完成、沒有 `docked: true` | 我回來了，但沒有確認接上充電座。 |
  | `cancelled`＋`local_voice` | 好，我停了。 |
  | `voice_not_listening` | 我聽不到停止的指令，所以先停下來了，這次沒有走完。 |
  | `mission_not_started`、`conversation_ended`、`announce_timeout`、`nav_start_failed`（後兩個 2026-12-24 補：複誦沒播完不出發、導航開不起來） | 這次沒有出發。 |
  | 其他 `cancelled` | 任務被取消了，我停下來了。 |
  | `dock_failed` | 我沒有接上充電座。 |
  | `undock_failed`（2026-12-24 補，Open_Duck_Mini #324：出座時開滿時間上限還沒開出去，`data.detail: undock_timeout`） | 我沒能從充電座開出來，先停著了。 |
  | `blocked`／`lost`／`timeout` | 路被擋住了…／我不確定自己在哪裡…／走太久還沒到… |
  | 其他失敗 | 這次沒有走到〈名稱〉，我先停下來了。 |

  都不說「已在充電」，也不說「到了座前」（測試檢查）。
- **任務紀錄**：最近 10 筆，只在記憶體（Nous 重啟就沒了），只放代碼與地點 ID。`app.duck.mission_status` 讀回成功時附 `data.voice_missions`（`sentence`、`spoken`、`told`），模型讀過就算告訴了。說明寫明 `told: false` 的要照實說。
- **追蹤**：鴨子 Adapter 在 `go_to`／`return_home` 拿到 `mission_id` 就交給任務播報。工具結果本身是失敗的，之後的事件不再講；結束事件比工具結果早到的，只記下、不講（工具結果的訊息會請模型去查）。同一個 `mission_id` 只算一次。
- **通話名冊**（`server/call-directory.ts`，新檔）：登記有核心控制連線、可以送一句話進去的通話，通話結束（`closed`）自動移除。

## 不在旗標後面的部分（合併前請注意）

- `LiveRouteOptions` 與 `ApiKeyRouteOptions`／`ConnectApiKeyOptions` 多一個選填的 `calls`。`server/live-route.ts` 與 `server/apikey-call.ts` 在通話建立時呼叫 `calls?.add(…)`。
- `nous.ts` 只在 `NOUS_DUCK` 打開（有 duck-link hub）時才建立名冊並傳進去；關閉時沒有傳，兩條路徑和之前一樣。
- 佐證：既有測試全部照樣通過，模型工具基準檔與指令頁基準檔沒有重新產生。

## 限制

- **API key 路徑沒有旁路的通話**（記憶沒開或旁路接不上）不能送話進去，所以不在名冊裡。這種通話裡任務結束也只記在任務紀錄、問了才說。ChatGPT 方案（live）路徑一律有 sideband，可以送。
- live 路徑是 `session.context.append`，API key 路徑是「用一句話轉告使用者」，都是請模型轉述，**不保證逐字**。
- 任務紀錄不存檔。

## 驗證

| 項目 | 結果 |
|---|---|
| `npx tsc --noEmit -p .` | 通過 |
| `tests/duck-mission-speech.test.ts`（新，13 項） | 通過 |
| `TZ=UTC npx vitest run`（全套） | 3941 passed，4 skipped |
| `TZ=UTC node scripts/verify-aios.mjs` | PASS |

新測試涵蓋：
- 通話開著時送哪一句；
- local_voice 的「好，我停了」；
- Nous 自己叫停不重講；
- dock_failed 的說法；
- 各種失敗原因；
- 英文；
- 台灣時間 02:30 照講；
- 沒有通話或只有主視窗通話時不講、`mission_status` 帶紀錄、讀過就算告訴；
- 重複事件與非語音任務不理；
- 事件早到只記不講；
- 名冊的移除。

**驗證層級**：對 mock 鴨子（`tests/fixtures/mock-duck.ts`，標示 mock）與假的通話（只記 `inject`）。**沒有實機、沒有真的語音模型，頁面沒有在瀏覽器裡跑過。**
