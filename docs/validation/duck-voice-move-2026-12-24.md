<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-move-2026-12-24.md) | [English](duck-voice-move-2026-12-24.en.md)

# DUCK-11 驗證：用說的短距離移動（往前 10 公分、右轉 90 度）與「再往右一點」

日期：2026-12-24，Asia/Taipei。分支：`claude/duck-voice-move`（疊在 `claude/duck-look-voice` `fff79af` 上）。設計在 Open_Duck_Mini 的 ADR-0034（批 4、5 的 Nous 端）。

## 做了什麼

- **協定**：`shared/duck-link.v0.schema.json` 與範例從 Open_Duck_Mini v2 `0ff49076` 原樣複製（含 `move`、`look.relative`、`ack.cause`，也含 ADR-0033 的 `dock_power`；Nous 還沒有送 `dock_power` 的程式）。
  - 這一版 schema 裡 `hello.move_limits` 與 `hello.look_relative` 的 `description` 還是 Open_Duck_Mini #337 之前的文字，寫著只對帶了 `move_limits` 的鴨子送 `move`。程式照 #337 的新規則；兩版的驗證規則相同。
- **新工具 `app.duck.move`**（`server/duck/move.ts`，新檔）：往前、往後（公分），或原地向左、向右轉身（度）。左右是鴨子自己的左右。
  - **只在鴨子終端開始的通話提供**。真正的在場檢查在鴨子本機，不在場回 `not_present`。
  - **上限用鴨子宣告的 `hello.move_limits`**，超過就拒絕並說上限，不自己改小。
  - **鴨子設定頁有開關 `features.voice_move`**（使用者 2026-12-24 決定預設開；寫這份時鴨子端程式的預設還是關，會另外改）。關著時鴨子不宣告上限，但宣告了 `look_relative`（代表這一版認得 `move`），Nous 照送、由鴨子回答，才說得出「還沒打開，請到設定頁打開」。兩個都沒宣告的舊鴨子不送，說還不支援。
  - **不複誦、直接動**（使用者 2026-12-24 的決定）。
  - 沒說數字時：往前後 10 公分、轉身 45 度，「再往右」15 度（使用者 2026-12-24 同意）。未在實機校準。
- **做完才算 `confirmed`**：只看同一個 `request_id` 的 `walk_done`（`kind: move`、`result: done`）。
  - 帶鴨子回報的實際量；和要求差超過 20 %（而且超過 2 公分或 5 度）時，訊息要求照實說實際動了多少。
  - 被叫停或失敗是 `failed`，每個原因各有一句。沒收到回報是 `unconfirmed`；移動中斷線是 `unknown`。
- **等待時間**：等 ack 7 秒，比指令的有效時間（5 秒）長，避免 Nous 說了「結果不明」鴨子才動；等做完最長 50 秒（鴨子端轉身最長約 32 秒；2027-01-01 從 35 秒加長，見[這份紀錄](duck-move-first-time-2027-01-01.md)）。
- **開始前被拒絕**：照鴨子的 `ack.cause` 說真正的原因（開關沒開、聽不到停止口令、電壓太低、履帶沒開起來等），不說成「沒有這項能力」。
- **任務進行中**：鴨子回 `busy_mission` 時說「我正在路上，要先停下來嗎」（使用者 2026-12-24 的決定）。
- **「再往右一點」**：`look` 多了 `more`。鴨子宣告 `look_relative` 就送相對位移；舊的鴨子用目前讀到的角度換算成絕對角度，讀不到就不送。

沒有開 `NOUS_DUCK` 時，這些工具與規則都不存在。

## 驗證

- `tests/duck-voice-move.test.ts`（新檔）加上既有的鴨子測試：對 **mock 鴨子**。
- 模型看到的工具基準檔（`model-tools.baseline.json`）重新產生，差異只有 `app__duck__look`；`app__duck__move` 只給鴨子終端，不在這份基準檔裡。

## 沒有驗證的

- **還沒和真的 duckd 接過**：鴨子端在 Open_Duck_Mini #334（寫這份時還沒合併）。原因代碼照它的程式對過，兩端沒有一起跑過。
- **沒有實機、沒有真的語音模型**：模型分不分得清「向右看」（轉頭）和「向右轉」（轉身），還沒試過。
- 距離是履帶里程，打滑或跳齒量不到；`confirmed` 是「鴨子說做完了」，不是量過的距離。
- 鴨子移動時不看前方，前面有東西會撞上；靠短距離、慢速、有人在旁邊和停止口令。
