<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-state-move-2026-12-28.md) | [English](duck-state-move-2026-12-28.en.md)

# 問鴨子狀態時說得出現在能不能移動

日期：2026-12-28，Asia/Taipei。分支：`claude/duck-state-move`，疊在[不能移動時說真正的原因](duck-move-reasons-2026-12-28.md)上。

## 做了什麼

- **協定**：`shared/duck-link.v0.schema.json` 與範例，從 Open_Duck_Mini PR 559 的 `f2279e2a` 原樣複製，寫這份時那個 PR 還沒合併。新增選填的 `state.move`（`ready`、`reason`），不升版號。
- **`app.duck.status` 多了 `data.move`**：鴨子說現在能不能用履帶移動；不能動時帶原因和中英說法。協定列出的 16 個原因各有一句，不認得的說「現在暫時不能移動」，不猜。
- **沒有 `data.move` 就是不知道**：舊的鴨子沒帶，或狀態太舊時都不放，不會說成不能動。
- **不拿來擋指令**：使用者要求移動時照樣送出，以鴨子的回覆為準。狀態最多約 1 秒舊，對話剛開始時頭也可能正在接手。
- 拒絕後不再用它補充原因：鴨子的回覆本身就帶同樣精確或更精確的代碼。

## 驗證

`tests/duck-state-move.test.ts`（新檔）與 `tests/duck-link-schema.test.ts`，對 **mock 鴨子**與合成範例。模型看到的工具基準檔重新產生，差異只有 `app__duck__status` 的說明。

## 沒有驗證的

- **沒有和真的 duckd 接過、沒有實機、沒有真的語音模型**。鴨子端也還沒裝上送這個欄位的版本。
