<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-dock-plug-2026-12-24.md) | [English](duck-dock-plug-2026-12-24.en.md)

# 從充電座的智慧插座知道鴨子有沒有在充電

日期：2026-12-24，Asia/Taipei。分支：`claude/duck-dock-plug-classify`（基於 main `cab8efa`）。設計與規則在 Nous Duck repo 的 ADR-0033；這是其中的批 3（Nous 端）。

## 為什麼

使用者 2026-12-24 的要求：充電座的變壓器插在智慧插座上，從插座的用電知道鴨子有沒有接上充電。鴨子身上沒有量充電電流的硬體，插座的功率是目前唯一的訊號。

## 做什麼

- 旗標 `NOUS_DUCK_DOCK_PLUG`（預設關，而且要 `NOUS_DUCK=on`）。關著時不建立監看、不碰插座、不寫檔，其他行為不變。
- 打開後，核心每 10 秒向家庭中控讀一次那顆插座的狀態，分成五種：`drawing`（在供電）、`idle`（沒在供電）、`plug_off`（插座關著）、`foreign_load`（功率太大，不像鴨子）、`unknown`（不知道）。結果用 duck-link 的 `dock_power` 送給鴨子；鴨子的 `hello` 沒有宣告 `dock_power: true` 就不送。
- **只讀**：對中控只有 `GET /api/v1/devices/{id}` 與 `POST /api/v1/devices/{id}/refresh`（請中控立刻重讀插座）。沒有開關插座、改設定或排程的程式。測試固定了這兩個端點。
- 鴨子回充時會開一個確認窗，窗內 Nous 每 15 秒請中控重讀一次（區網最多 4 次、雲端最多 8 次），到鴨子回報結果、要重試或窗到期為止。
- 讀不到、讀值過期、中控連不上，一律是「不知道」，不說在充電，也不說沒在充電。安全判斷（低電壓、過熱、斷線）都在鴨子本機，不看這個訊號。
- 充電紀錄寫在本機設定目錄的 `duck/charging.jsonl`（權限 0600，留 365 天）：一段充電一行，有起訖時間、瓦數、結束原因、讀值來源，以及鴨子舵機側的電壓。鴨子重送「開始充電」不會多記一段；離座前的舊讀值也不會。
- 裝置 ID 只從本機設定檔讀，不進 log、不進 repo。

## 要自己做的設定

這些步驟由使用者自己做；權杖不要貼進對話。

1. **中控權杖**：如果 Nous 已經能查家裡的感測器，`SMARTHOME_URL` 與 `SMARTHOME_TOKEN` 就設定好了，跳過這步。沒有的話照 `.env.example` 的說明設定。
2. **找插座的裝置 ID**：用瀏覽器打開中控的網頁，開啟開發者工具的「網路」（Network）分頁，再點開那顆插座的用電曲線。請求網址長這樣，`devices/` 與 `/readings` 中間那一段就是裝置 ID：

```text
/devices/<DEVICE_ID>/readings?metric=...
```

3. **寫設定檔**：在 Nous 的設定目錄（預設 `~/.config/nous`；啟動 log 的「憑證與設定目錄」那一行會寫）建立 `duck/dock-plug.json`：

```json
{ "device_id": "<DEVICE_ID>" }
```

4. **打開旗標**：在 Nous 的 `.env` 加兩行（第一行可能已經有了）：

```dotenv
NOUS_DUCK=on
NOUS_DUCK_DOCK_PLUG=on
```

5. **重開 Nous**，看 log：
   - 「充電座插座：開始監看（只讀，不開關插座）」：設定完成。
   - 「還沒設定好（缺 …）」：照它寫的補上。這時鴨子收到的是「不知道」。
   - 「沒有啟動，…」：設定檔寫錯，後面有原因。
   - 「鴨子沒有收下 dock_power（…）」：鴨子端拒絕了，後面有原因。
   - 鴨子端的程式還沒支援時不會送，也不會有錯誤；Nous 本機的充電紀錄照常記。

要關掉，把 `NOUS_DUCK_DOCK_PLUG` 那行拿掉或改成 `off`，再重開 Nous。

## 可以調的數字（全部暫定、未量測）

`duck/dock-plug.json` 除了 `device_id` 都可以不寫。寫了不合理的值時整個功能不啟動，不會偷偷換成別的值。

| 欄位 | 預設 | 意思 |
|---|---|---|
| `drawing_min_w` | 2.0 | 高於或等於這個瓦數算在供電 |
| `idle_max_w` | 1.0 | 低於或等於這個瓦數算沒在供電 |
| `foreign_load_w` | 20 | 高於這個瓦數，不像鴨子的充電器 |
| `consecutive` | 2 | 要連續幾筆一樣才換狀態 |
| `between_hold_s` | 60 | 瓦數落在中間時，最多沿用上一個狀態幾秒 |
| `valid_s` | 區網 90、雲端 360 | 讀值多久後就不算數 |
| `confirm_window_s` | 區網 60、雲端 120 | 鴨子沒給窗長時用的確認窗秒數 |
| `window_max_refresh` | 區網 4、雲端 8 | 一個確認窗最多請中控重讀幾次 |
| `cloud_charging_refresh_s` | 35 | 走雲端、充電中時多久重讀一次 |
| `suspend_s` | 1800 | 雲端拒絕或連續讀不到時，停多久再重讀 |
| `max_refresh_per_day` | 1000 | 一天最多請中控重讀幾次 |

使用者看曲線的觀察是充電約 13 W、沒在充 0 W、約 30 秒一點。這是概略值，不是量測。鴨子快充飽時功率會降，**降到多少沒有量過**；低於 `idle_max_w` 時會被當成沒在充電。

## 測試

| 測什麼 | 檔案 |
|---|---|
| 分類規則、讀值年齡、連續筆數 | `tests/duck-dock-plug.test.ts` |
| 輪詢、確認窗補讀、退讓、每日上限、只有兩個端點 | `tests/duck-dock-plug-monitor.test.ts` |
| 充電紀錄 | `tests/duck-charging-log.test.ts` |
| 設定檔 | `tests/duck-dock-plug-config.test.ts` |
| 接進 Nous：旗標關著時對插座零請求、打開後鴨子收到讀值、舊鴨子不送、缺設定時送 `unknown`、停止後不再讀、log 沒有裝置 ID 與權杖 | `tests/duck-dock-plug-service.test.ts` |

驗證層級：**單元測試，加上本機的假中控與假鴨子（都是 mock）**。沒有做過的：

- 沒有連過真的中控或插座，也沒有在正在使用的 Nous 上打開。
- 沒有和真的 duckd 對接；鴨子端收 `dock_power` 的程式（ADR-0033 批 2）還沒完成。
- 找裝置 ID 的步驟是讀中控網頁程式寫出來的，沒有在畫面上走過一次。
- 沒有人把鴨子推上充電座量過功率。

## 還沒做

- 問「鴨子電量多少」時完整回報舵機電壓、Pi 供電與充電狀態（ADR-0033 批 4，另一個 PR）。
- 使用者在場時的量測：上座、離座、快充飽時的功率，以及從上座到讀值變化要多久。量完再調上面的數字。
