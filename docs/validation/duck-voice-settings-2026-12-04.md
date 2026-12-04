<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-settings-2026-12-04.md) | [English](duck-voice-settings-2026-12-04.en.md)

# DUCK-6 驗證：用說的改鴨子的設定與叫表情

日期：2026-12-04，Asia/Taipei。分支：`claude/duck-voice-settings`（基於 main `6c80f60`）。接續 [DUCK-5](duck-move-text-2026-11-29.md)。

## 為什麼

使用者 2026-12-04 要「小聲一點」對應「喇叭音量調小」這類設定，並在鴨子的設定頁每一項旁邊加上「語音辨識詞」，之後可以跟鴨子說話改設定，例如「眼睛給我愛心」。鴨子這端已經做好（Nous Duck repo PR #134，ADR-0021）：設定頁存說法、方向規則在鴨子本機執行、duck-link 加了 `hello.voice_settings`、`hello.voice_expressions`、`settings_get`、`settings_change` 與拒絕原因 `not_allowed`（`protocol_version` 仍是 `"0.1"`）。這是 Nous／AIOS 這一半，做法和 DUCK-4 的具名動作一樣。

## 做了什麼

- **協定複本**：`shared/duck-link.v0.schema.json` 同步 Nous Duck 正本；`shared/duck-link.ts` 加 `settings_get`、`settings_change`、`not_allowed`、`VoiceSetting`、`VoiceExpression`。
- **兩個新工具**（第一階段啟用，工具數 6 → 8）：
  - `app.duck.settings_get`（`read`）：讀目前的值與有沒有生效，只交回值、`effective`、`effect`、`apply`、允許的方向。
  - `app.duck.settings_change`（`reversible_write`）：`key`、`direction`（down／up／off／on）、選填 `value`。「可逆」是人可以在設定頁改回來。
- **工具說明依鴨子動態產生**：
  - `settings_change`：每一項列出 key、名稱、數字的範圍與一格多少（或「開關」）、允許的方向與說法。不允許的方向不列。
  - `express`：列出表情的說法（例如 love「愛心」：「眼睛給我愛心」「愛心眼」），並說 `duration_s` 用 5。
  - 鴨子重送 `hello` 後下一輪就換；清單空了就回到原本的靜態說明。
  - 名稱與說法是使用者在區網開放的設定頁打的：和具名動作用同一份字元規則，不合格（或 key、單位、方向格式不對）整筆略過、log 只記筆數；說明裡用「」括起來、標成使用者資料。
- **回讀**（Nous Duck ADR-0021 §5）：

| 情況 | ToolResult |
|---|---|
| ack `rejected` | `refused`，帶 `duck_reason` 與鴨子的 `detail`：`not_allowed`（這一項語音只能往某個方向改，要改請到設定頁）、`privacy`（隱私只能收緊）、`out_of_range`（不夾限，`detail` 有現在的值與範圍）、`unknown_name`、`unsupported` |
| ack `accepted`，等 `check_after_s`（預設 2 秒、最多 5 秒）後 `settings_get` 讀到 `value === to` 而且 `effective` | `confirmed` |
| 值對了但 `effective` 是 false | `unconfirmed`，帶 `effect`；`restart_needed` 說要重啟才生效，`service_down` 說服務沒在跑 |
| 讀回的值不對 | `unconfirmed` |
| ack 之後的 `settings_get` 沒有回覆或斷線 | `unconfirmed`（ack 已說寫進設定檔了，只是不知道有沒有生效） |
| `settings_change` 本身沒有 ack、逾時、斷線 | `unknown`，不能推定沒改 |

- **語音模型的規則**：`DUCK_RULE` 加上：用說的改設定或叫表情也要呼叫工具，不能說做不到；只有 confirmed 才說改好了；拒絕時照原因說；超出範圍時說現在的值與範圍、問使用者要不要改成邊界的值；不要自己猜目前的值。ChatGPT 方案的語音模型說明加上：這些也要交辦，不能自己說改好了。
- **英文**：新的固定句與 `not_allowed` 的拒絕說明都有英文，也補進 `server/messages.en.json`（順便補上 DUCK-5 改過、當時漏加的 5 句 gesture 固定句，移除 2 句不再使用的）。新加的測試核對每一句。
- **模型工具基準檔**：`tests/fixtures/model-tools.baseline.json`、`commands-page.baseline.json` 與 README 的指令表重新產生；差異只有多了 `app__duck__settings_get` 與 `app__duck__settings_change`。
- **旗標**：都在 `NOUS_DUCK` 後面（關閉時沒有鴨子 Adapter）。

## 測試

| 層級 | 內容 | 結果 |
|---|---|---|
| 整合（TypeScript mock 鴨子，照 duckd 的 `settings_change`／`settings_get`） | 調一格、給目標值、開關關掉 → confirmed；要重啟 → unconfirmed（restart_needed）；服務沒在跑 → unconfirmed（service_down）；回讀沒有回覆 → unconfirmed；`settings_change` 沒有 ack → unknown；`not_allowed`／`privacy`／`out_of_range`／`unknown_name` → refused 帶原因與 detail，值沒變、不回讀；格式不對不送出 | 通過 |
| 整合（mock 鴨子） | 說明帶項目、範圍、一格、方向與說法（中英），不列不允許的方向；express 帶表情說法；重送 hello 後換、清空後沒有殘留；字元規則共用樣本（16 個拒絕）與格式不對的整筆略過，log 只記筆數 | 通過 |
| 整合（mock 鴨子） | 「眼睛給我愛心」走原本的 express，讀回表情才 confirmed；settings_get 只交回需要的欄位 | 通過 |
| 單元 | DUCK_RULE 與 ChatGPT 方案語音說明；每個鴨子固定句都在 `messages.en.json` | 通過 |
| 全套 | `TZ=UTC node scripts/verify-aios.mjs` | 通過（191 個測試檔、3681 項通過、5 項略過） |

## 沒有驗證的

- **沒有實機，也沒有真的語音辨識**：模型聽到「小聲一點」會不會選對工具、key 和方向，要使用者在場試。
- mock 鴨子是照 Nous Duck repo 的 duckd 與 ADR-0021 寫的；真的 duckd 的每一條拒絕路徑由 Nous Duck 的單元測試涵蓋，兩邊沒有一起跑過。
- 「眼睛給我愛心」是否真的顯示，要看鴨子眼睛螢幕的實機。
- 字元規則擋不住語意，殘餘風險同 [DUCK-5](duck-move-text-2026-11-29.md#這一層擋不住的殘餘風險)；另外說法可以搶走正常指令（例如有人把「關燈」設成某項設定的說法）。
