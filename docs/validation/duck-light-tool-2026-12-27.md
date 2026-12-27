<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-light-tool-2026-12-27.md) | [English](duck-light-tool-2026-12-27.en.md)

# 開關鴨子身上的燈

日期：2026-12-27，Asia/Taipei。分支：`claude/duck-light`（基於 main `d74352c`）。協定照 Open_Duck_Mini `c059c39d` 的「鴨子燈」段落，schema 與範例原樣複製，`protocol_version` 仍是 `0.1`。

**燈還沒裝到鴨子上。** 這是先備好的程式，預設關；合併與打開由使用者決定。

## 做了什麼

旗標 `NOUS_DUCK_LIGHT`（預設 `off`，只認得 `on`、`off`；另需 `NOUS_DUCK=on` 與整合層的 `duck`）打開時多一個工具 `app.duck.light`，參數只有 `on`，effect 是 `reversible_write`。任何頁面的對話都能用。只有開和關，沒有亮度；Nous 沒有加時段、時間長度或次數的限制。

**有沒有燈只看鴨子回報**：這次連線的 `hello.light` 有帶才送指令。工具說明會接一句現在有沒有燈、開著還是關著（鴨子沒有連線時說不知道有沒有燈），`app.duck.status` 也多 `light`（沒有燈是 `null`）。開或關看 `state.light`，斷線前的值不沿用。

| 情形 | 結果 | 說法 |
|---|---|---|
| `ack.applied.on` 和要求相同 | `confirmed` | 我把燈打開了（不說燈亮了，鴨子看不到） |
| 收下但沒帶 `applied.on` | `unconfirmed` | 沒有確認 |
| 鴨子沒有回報有燈（不送）、`light_disabled`、`light_closed`、`light_open_failed` | `refused` | 照實說沒有燈、沒有啟用或不能用 |
| `light_write_failed`、`light_readback_mismatch`、其他 `hardware_fault`，或收下但回讀相反 | `failed` | 不確定燈現在是開還是關 |
| 沒等到 `ack`、送出後斷線 | `unknown` | 結果不明 |

- **模擬的燈**：`hello.light.status` 是 `mock` 或 `state.light.mock` 為真時，即使鴨子的其他部分是真的，結果也帶 `data.mock` 並以「（模擬）」開頭。整合層的稽核紀錄新增 `mock`（只在模擬時出現，其他工具也一樣），log 會寫「（模擬）」。
- **只說「開燈」**：規則請模型在鴨子的燈和家電工具都有時問一句是哪一盞；只有其中一種時不用問。

## 鴨子自己開關

同一個旗標打開、而且鴨子回報有燈時，自主的選項多出 `light:on` 與 `light:off`。鴨子說燈現在不能用（`unsupported`）時不列。

- **影子模式**只記下想開或想關，不送指令。
- **真的執行**（`NOUS_DUCK_AUTONOMY_ACT=on`）經同一個工具送出。燈不占用頭，所以任務中也可以；對話中不做。紀錄檔多一欄 `result_mock`。
- 其他規則沒有改：醒著的時段、次數與冷卻是整個自主功能共用的，不是為燈加的。
- **會多送到 OpenAI 的只有 `light.on` 與 `light.mock`**，加上一句固定說明；鴨子回報的原因文字不送。旗標關著或沒有燈時，送出的內容和之前相同。

## 驗證

驗證層級：**單元測試**，對 mock 鴨子、假連線與假模型。上表每一種結果、模擬標示、旗標關閉、說明隨狀態改變、影子模式不送指令，都有測試。

## 沒有驗證

- 沒有和真的 `duckd` 接起來跑過，沒有真的燈。
- 沒有用語音試過：模型會不會選對燈、會不會照實說。
- `confirmed` 只代表 GPIO 輸出是高或低。線鬆了、模組壞了或沒有供電，一樣會是 `confirmed`。

## 啟用前

1. 燈裝好、量過，鴨子端用 `--light gpio` 打開。
2. 使用者同意後更新 Nous、設 `NOUS_DUCK_LIGHT=on` 並重啟。
