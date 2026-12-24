<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-move-2026-12-24.md) | [English](duck-voice-move-2026-12-24.en.md)

# DUCK-11 驗證：用說的短距離移動（往前 10 公分、右轉 90 度）與「再往右一點」

日期：2026-12-24，Asia/Taipei。分支：`claude/duck-voice-move`（疊在 `claude/duck-look-voice` `fff79af` 上）。設計在 Open_Duck_Mini 的 ADR-0034（批 4、5 的 Nous 端）。

## 做了什麼

- **協定**：`shared/duck-link.v0.schema.json` 與範例從 Open_Duck_Mini v2 `4c87f42` 原樣複製（含 `move`、`look.relative`、`ack.cause`，也含 ADR-0033 的 `dock_power`；Nous 還沒有送 `dock_power` 的程式）。
- **新工具 `app.duck.move`**（`server/duck/move.ts`，新檔）：往前、往後（公分），或原地向左、向右轉身（度）。左右是鴨子自己的左右。
  - **只在鴨子終端開始的通話提供**。真正的在場檢查在鴨子本機，不在場回 `not_present`。
  - **上限用鴨子宣告的 `hello.move_limits`**，超過就拒絕並說上限，不自己改小。沒宣告的鴨子（舊版）不送，說還不支援。
  - **不複誦、直接動**（使用者 2026-12-24 的決定）。
  - 沒說數字時：往前後 10 公分、轉身 45 度。這是 B 線定的預設值，使用者沒有另外決定，也未在實機校準。
- **做完才算 `confirmed`**：只看同一個 `request_id` 的 `walk_done`（`kind: move`、`result: done`）。
  - 帶鴨子回報的實際量；和要求差超過 20 %（而且超過 2 公分或 5 度）時，訊息要求照實說實際動了多少。
  - 被叫停或失敗是 `failed`，每個原因各有一句。沒收到回報是 `unconfirmed`；移動中斷線是 `unknown`。
- **任務進行中**：鴨子回 `busy_mission` 時說「我正在路上，要先停下來嗎」（使用者 2026-12-24 的決定）。
- **「再往右一點」**：`look` 多了 `more`。鴨子宣告 `look_relative` 就送相對位移；舊的鴨子用目前讀到的角度換算成絕對角度，讀不到就不送。

沒有開 `NOUS_DUCK` 時，這些工具與規則都不存在。

## 驗證

- `tests/duck-voice-move.test.ts`（新檔）加上既有的鴨子測試：對 **mock 鴨子**。
- 模型看到的工具基準檔（`model-tools.baseline.json`）重新產生，差異只有 `app__duck__look`；`app__duck__move` 只給鴨子終端，不在這份基準檔裡。

## 沒有驗證的

- **鴨子端還沒有**：duckd 的 `move` 與 `look.relative` 還在做。現在對真的鴨子說「往前 10 公分」，只會得到「還不支援」。
- **沒有實機、沒有真的語音模型**：模型分不分得清「向右看」（轉頭）和「向右轉」（轉身），還沒試過。
- 距離是履帶里程，打滑或跳齒量不到；`confirmed` 是「鴨子說做完了」，不是量過的距離。
- 等 `walk_done` 的時間最長 25 秒，轉身用每秒 10 度估；實際轉速要等鴨子端定案。
