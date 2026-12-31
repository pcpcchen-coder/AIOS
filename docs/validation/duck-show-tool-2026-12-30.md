<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-show-tool-2026-12-30.md) | [English](duck-show-tool-2026-12-30.en.md)

# 請鴨子把畫面投影在地面上

日期：2026-12-30，Asia/Taipei。分支：`claude/duck-show`（基於 main `9d7c09d`）。協定照 Open_Duck_Mini `ee17f3b0` 的「把畫面投影在地面上」段落，schema 與範例原樣複製，`protocol_version` 仍是 `0.1`。

**投影機還沒接過，鴨子端也還沒接進 `duckd`。** 這是先備好的 Nous 端程式，預設關；合併與打開由使用者決定。

## 做了什麼

旗標 `NOUS_DUCK_SHOW`（預設 `off`，只認得 `on`、`off`；另需 `NOUS_DUCK=on` 與整合層的 `duck`）打開時多兩個工具，只在鴨子終端開始的對話提供，effect 都是 `reversible_write`：

| 工具 | 參數 |
|---|---|
| `app.duck.show` | `kind`（`card` 大字卡片、`test` 測試圖）、`title`、`lines`（用換行分行）、`icon` |
| `app.duck.show_off` | 沒有 |

- **第一版不做圖片。** 協定有 `image`，但工具不提供。鴨子拍的照片也不能走這條路。
- **不在鴨子自主行動的清單裡。** 只有使用者開口要求才投影。
- **能不能投、字數上限、可用圖示都看鴨子回報。** 這次連線的 `hello.projector` 有帶才送。上限與圖示會接在工具說明後面，送出前再檢查一次。說明在對話開始時就固定了，對話中途改了設定時以鴨子的 `ack` 為準。
- **字數**是 Unicode code point，跑兩端共用的範例。太長或有畫不出來的字，就請模型改寫，不自動截斷或刪字。
- `app.duck.status` 多 `projector`（鴨子沒有回報是 `null`），帶 `request_id`，看得出正在顯示的是不是剛才那一張。

## 結果

`show`：

| 情形 | 結果 |
|---|---|
| `show_result` 的 `ok: true` | `confirmed`：只說「我把畫面送到投影機了」 |
| `show_result` 的 `ok: false` | `failed`，說原因 |
| 收下了，但沒等到結果（暖機太久、斷線、中止） | `unconfirmed` |

`show_off`：

| 情形 | 結果 |
|---|---|
| `ack` 帶 `applied.on: false`、`state.projector.on` 變成 `false`，或收到 `show_ended` | `confirmed` |
| 收下了，但沒等到關好 | `unconfirmed` |

兩個都一樣：

| 情形 | 結果 |
|---|---|
| 鴨子拒絕、沒有回報可以投影，或內容不對（後兩種不送） | `refused` |
| 送出了，沒等到 `ack` | `unknown` |
| 沒有連線，沒送出 | `failed` |

- **`confirmed` 不代表光照到地上了**，沒有人知道，所以不能那樣說。
- **電源沒關掉**（`power_off_failed`）：`show_off` 仍是 `confirmed`，因為畫面確實關了，但句子固定是「畫面關了，但投影機電源沒關掉」，`data` 也帶 `power_off_failed`。
- **電池電壓偏低**（`low_battery`）：鴨子拒絕、還沒顯示就停下，都固定說「鴨子的電池電壓偏低，現在不能投影」，不說什麼時候會恢復。正在投時鴨子會自己關掉，Nous 不會主動說；使用者問起時，`app.duck.status` 的 `projector` 會帶 `reason: low_battery`。協定文字來自 pcpcchen-coder/Open_Duck_Mini#573。
- **等待時間**：等 `ack` 最多 6.5 秒（比指令的 5 秒時效長）；之後照鴨子說的 `expect_s` 多等 5 秒，最多 53 秒。這些數字是設計值，沒有量過。
  - 53 秒的依據：鴨子端的預設 `expect_s` 會是 50（pcpcchen-coder/Open_Duck_Mini#580，2026-12-31 寫這段時還沒合併；目前是 40），留 3 秒餘裕；加上等 `ack` 的 6.5 秒是 59.5 秒，在這個工具 60 秒的時限內。
  - 仍蓋不到：剛關機又馬上開時，`expect_s` 可能到 58。結果在 53 秒之後才來，就會先回 `unconfirmed`，說可能還在暖機。
- **模擬的投影機**：即使鴨子的其他部分是真的，結果與稽核紀錄也標示「（模擬）」。

## 隱私

標題與內文不進 log、稽核、錯誤訊息或工具結果，log 只記種類。鴨子 `ack` 的 `detail` 也不轉交。測試用特定字串檢查這幾個地方都沒有出現。

卡片的字是模型依對話寫的，所以對話本身照原本的規則處理，這裡沒有改變。投在地上的內容，旁邊的人都看得到。

## 驗證

驗證層級：**單元測試**，對 mock 鴨子與假連線，卡片是合成的字。上面每一種結果、每一個拒絕原因、換畫面、暖機中叫關、電源沒關掉、模擬標示、旗標關閉都有測試。

## 沒有驗證

- 沒有和真的 `duckd` 接起來跑過，沒有真的投影機。
- 沒有用語音試過：模型會不會選對工具、會不會先說一聲、會不會照實說。
- 等最多 53 秒的期間，語音對話的感受沒有試過。

## 啟用前

1. 鴨子端接進 `duckd`，並用模擬的畫面兩端一起測過。
2. 投影機接好，鴨子設定頁打開投影功能。
3. 使用者同意後更新 Nous、設 `NOUS_DUCK_SHOW=on` 並重啟。
