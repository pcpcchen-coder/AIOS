<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-move-reasons-2026-12-28.md) | [English](duck-move-reasons-2026-12-28.en.md)

# 鴨子不能移動時說真正的原因

日期：2026-12-28，Asia/Taipei。分支：`claude/duck-move-reasons`。改的是 [DUCK-11 用說的短距離移動](duck-voice-move-2026-12-24.md)。

## 起因

使用者 2026-12-28 回報：叫鴨子移動常常聽到「無法移動」，又聽到有 20 公分的上限。Nous 的 log 只有結果，沒有原因；和鴨子端的紀錄對過之後：

- 13 次移動裡 6 次做完、5 次被鴨子拒絕、2 次被 Nous 自己擋下。
- 被鴨子拒絕的 5 次：1 次是 `not_started`，4 次是 `hardware_fault`／`tilt_unknown`（方向感測器沒有讀值）。Nous 沒有 `tilt_unknown` 的句子，只會說「鴨子回報硬體故障」。
- 被 Nous 擋下的 2 次，很可能是往後超過 20 公分。這是推論：當時的 log 沒有記要求的數值。
- 不管為什麼被拒絕，回給模型的資料都附了上限，模型可能因此把上限說成不能動的原因。

## 改了什麼

- **log 記原因**：鴨子拒絕時記 `duck_reason` 和 `cause`；Nous 自己擋下時記代碼、方向、要求的數值和上限。只有代碼和數字，鴨子的 `detail` 文字不記，只有下面三個方向感測器代碼例外。工具參數格式不對時，在更前面就被擋下，不會有這一行。
- **上限只在超過時才附**：鴨子回 `out_of_range`，或 Nous 自己擋下時。往前、往後附兩個方向的公分數，轉身只附度數。數字都是鴨子宣告的 `hello.move_limits`。
- **說上限時分清楚方向**：往前和往後分開說。給模型的規則也改成「只有說超過上限時才提上限」。
- **補上五種說法**：`tilt_unknown`、`tilt`、`estop`、`expired`、`cancelled`。走到一半因為 `tilt`、`tilt_unknown` 停下來，也各有一句。
- **`not_started` 分得出方向感測器的狀況**：鴨子把精確代碼放在 `detail`；`imu_unavailable`、`imu_bias_not_ready`、`imu_calibration_invalid` 各一句，其他的照原本的說法。
- **回給模型的資料一律帶 `cause`**，沒有專屬句子的原因也帶。

沒有改的：能不能動仍由鴨子決定、上限的數值、什麼時候送指令、怎樣才算 `confirmed`。

## 驗證

`tests/duck-voice-move.test.ts`，對 **mock 鴨子**。

## 沒有驗證的

- **沒有實機、沒有真的語音模型**：模型會不會照新的句子說，還沒試過。
- 這次只改說法和紀錄，方向感測器沒有讀值的問題要在鴨子端處理。
