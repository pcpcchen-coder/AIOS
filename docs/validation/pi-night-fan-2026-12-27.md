<!-- bilingual: source=zh-TW -->

> [繁體中文](pi-night-fan-2026-12-27.md) | [English](pi-night-fan-2026-12-27.en.md)

# FAN-1：夜間關 Pi 風扇與溫度保護（2026-12-27）

狀態：**只有雲端 fixture 與假 sysfs 的測試，沒有在真的 Raspberry Pi 4 上跑過。** 本文件的測試證明程式的決策與寫入的檔案符合設計，不證明真的風扇會停、會再轉，也不證明 Raspberry Pi OS 的 kernel 接受這些寫入。實機步驟見第 6 節，等 George 在家裡跑過才能說實機通過。

## 1. George 的要求

- 夜間模式（George 的夜間時段是 23:00–06:00，已經可以設定）一併關掉 Raspberry Pi 4 的風扇。
- 要在設定頁可以勾選。
- 硬體：**Raspberry Pi 4 官方機殼風扇，接 GPIO14**。依溫度門檻開關風扇已經由 Nous 以外的 `dtoverlay=gpio-fan`（kernel 的 gpio-fan 與 thermal 綁定）做到；**白天的行為必須完全不變**。

## 2. 做了什麼

| 部分 | 檔案 | 內容 |
| --- | --- | --- |
| 設定 | `prototype/ambient-shell/shared/day-night.ts` | `DayNightPrefs.fan_off`，**預設 false**；`parseDayNightPatch` 只收 true／false；舊的 `day-night.json` 沒有這個鍵時用預設 |
| 決策 | `shared/day-night.ts` `fanWanted` | 夜間而且 `fan_off` 開著才是 `off`，其他是 `auto`。用和 `screenWanted` 同一個 `mode`（頁面的 `decideDayNight`：夜間時段、鏡頭量到很暗、手動切換）。和 `screen_off` 一樣不看 `night_effects` |
| 頁面回報 | `src/screen-reporter.ts`、`src/main.ts`、`src/api.ts` | Pi 頁面回報螢幕狀態時一起送 `fan`；只有風扇改變也立即送 |
| 核心 | `server/terminal-display.ts`、`server/app.ts`、`server/nous.ts` | `GET /api/terminal/display` 多一個 `fan`（頁面回報 30 秒內有效，否則 `auto`）；新的 `POST /api/terminal/fan` 收 `aios-fan` 回報的實際狀態與溫度，只放記憶體，30 秒沒更新就不顯示；`settings.day_night.fan` 帶給設定頁 |
| 設定頁 | `src/views.ts`、`src/voice-volume.ts`、`src/messages.en.json` | 「Pi 夜間閒置 5 分鐘關螢幕」下面多一個「夜間關閉 Pi 風扇」開關，旁邊照實顯示 Pi 的回報；中英文都在共用翻譯表 |
| Pi 服務 | `terminals/rpi4/bin/aios-fan`、`systemd/aios-fan.service`、`lib/common.sh` | 每 2 秒讀核心、控制風扇、回報；`ExecStopPost=aios-fan --restore` |
| 安裝 | `terminals/rpi4/install.sh`、`uninstall.sh`、`bin/aios-doctor` | udev 規則 `/etc/udev/rules.d/90-aios-fan.rules`；啟用並重啟服務；解除安裝時停止服務、移除規則；診斷多一行「夜間關風扇」 |

Mac 選單列沒有加：選單列的「日夜間模式」目前只有手動切換，沒有 `screen_off` 等夜間選項，所以照原本的分工只放設定頁。

## 3. 控制風扇的方法與理由

`dtoverlay=gpio-fan` 讓 gpio-fan 驅動註冊一個 thermal 冷卻裝置（`/sys/class/thermal/cooling_deviceN`，`type` 是 `gpio-fan`，`max_state` 1），綁在 CPU 的 thermal zone（Pi 4 只有 `thermal_zone0`）的一個 active 觸發點上，由 `step_wise` governor 依溫度開關。

| 候選方法 | 結論 | 理由 |
| --- | --- | --- |
| 冷卻裝置 `cur_state`，關的期間把 zone 換成 `user_space` governor | **採用** | 經 kernel 的 thermal 介面，不和驅動搶 GPIO；`user_space` governor 不改冷卻裝置，所以寫入的 0 會留著。critical 觸發點（過熱關機）由 thermal 核心處理，和 governor 無關，仍然有效。換回原本的 governor 就是交還 |
| 冷卻裝置 `cur_state`，governor 維持 `step_wise` | **備案**（kernel 沒有 `user_space` 時） | `step_wise` 只在目標狀態改變（跨過觸發溫度）時才寫冷卻裝置，所以每 2 秒重寫一次 0 可以壓住；跨過觸發溫度那一下風扇最多轉 2 秒 |
| 把 thermal zone 的 `mode` 設成 `disabled` | 不採用 | 整個 zone 停止監控，連 critical 觸發點的過熱關機也停掉 |
| gpio-fan hwmon 的 `pwm1_enable`／`pwm1`／`fan1_target` | 不採用 | thermal 框架的 `set_cur_state` 不看 `pwm1_enable`，governor 改變目標時會蓋掉；`pwm1_enable=0` 還會讓風扇全速 |
| `pinctrl` 直接設 GPIO14 | 不採用 | 繞過驅動，驅動和 thermal 框架以為的狀態和實際不同，交還時也無法保證一致 |

**交還 kernel**：換回原本的 governor（記在執行期資料夾的 `aios-fan-forced`），再依 kernel 自己的觸發點（`cdevN_trip_point` → `trip_point_N_temp`、`trip_point_N_hyst`）寫回 kernel 現在會選的狀態：達觸發溫度寫「轉」，低於觸發溫度減遲滯寫「停」，中間或讀不到時寫「轉」。寫「轉」是安全方向：之後溫度下降時 `step_wise` 會自己關掉。只寫「停」而判斷錯，風扇可能停在高溫，所以不這樣做。

**安裝時偵測**：找 `type` 是 `gpio-fan` 的冷卻裝置，再找哪一個 thermal zone 的 `cdevN` 連結指向它。找不到時 `aios-fan` 記一行「找不到 gpio-fan 冷卻裝置」、回報 `unavailable`、不寫任何東西；`aios-doctor` 顯示 WARN。

**權限**：udev 規則只讓 `gpio` 群組寫兩個屬性：gpio-fan 冷卻裝置的 `cur_state` 與 thermal zone 的 `policy`。不用 sudoers，服務是使用者服務，不需要 root。使用者不在 `gpio` 群組時安裝程式照實提醒；`cur_state` 不能寫時 `aios-fan` 回報 `unavailable` 並說要重跑 `install.sh` 或重新開機。

## 4. 安全門檻與理由

| 名稱 | 值 | 理由 |
| --- | --- | --- |
| `FAN_GUARD_HIGH_C`／`FAN_GUARD_HIGH_MC` | 75 °C | Pi 4 韌體從 80 °C 開始降頻（85 °C 更強）；75 °C 留 5 °C 餘裕，讓風扇在降頻前就轉。也和 `aios-doctor` 的溫度分級一致（70 °C 以上 WARN、80 °C 以上 FAIL） |
| `FAN_GUARD_LOW_C`／`FAN_GUARD_LOW_MC` | 65 °C | 10 °C 遲滯，避免在 75 °C 附近每 2 秒開關一次 |

兩個值寫在 `shared/day-night.ts`（設定頁說明）與 `terminals/rpi4/lib/common.sh`（`readonly`，不能用環境變數改）；`tests/day-night-mode.test.ts` 核對兩邊一致。

失敗時一律交還 kernel：

| 情況 | 結果 |
| --- | --- |
| 白天、選項關閉 | 不碰風扇（`aios-fan` 從沒控制過時連寫都不寫） |
| 讀不到核心（通道斷了）、頁面 30 秒沒回報 | 核心或 `aios-fan` 當成 `auto` → 交還 |
| 溫度讀不到或不是整數 | `auto` → 交還 |
| 服務停止 | `EXIT` trap 交還；`ExecStopPost=aios-fan --restore` 也交還（當掉或 SIGKILL 時也會執行） |
| 重新開機 | sysfs 回到 kernel 預設；標記檔在執行期資料夾，也一起消失 |
| 找不到 gpio-fan、不能寫入 | 什麼都不寫，回報 `unavailable` |

已知限制：如果整台 Pi 的使用者空間卡死（服務沒停、也沒當掉），`user_space` governor 會讓風扇維持關著，這時只剩 critical 觸發點與韌體降頻保護。這是採用 `user_space` 的代價；`aios-fan` 每 2 秒的溫度保護需要它自己在跑。

## 5. 測試結果（雲端容器，2026-12-27）

| 測試 | 結果 |
| --- | --- |
| `bash terminals/rpi4/tests/dry-run.sh`（root） | PASS: 221 checks（改動前 149；新增 72，含 shellcheck） |
| 同上，以一般使用者執行 | PASS: 225 checks（多 4 項：`cur_state` 唯讀時回報 `unavailable`；root 會忽略檔案權限所以跳過） |
| `shellcheck -x`（CI 同一組檔案，ShellCheck 0.12.0） | 乾淨 |
| `tests/day-night-mode.test.ts` 的 FAN-1 區塊 | 7 個測試通過：預設、驗證、舊檔載入；日夜判斷（時段、鏡頭變暗、手動切換、`night_effects` 關閉、選項關閉）；頁面回報；核心轉送與過期；實際狀態的過期與通知；門檻一致 |
| `tests/day-night-mode.test.ts` HTTP 測試 | 擴充：`GET /api/terminal/display` 的 `fan`、不合法 400、舊頁面沒有 `fan` 時 `auto`、`POST /api/terminal/fan` 與 `settings.day_night.fan` |
| `tests/voice-volume.test.ts` | 新增 1 個測試：開關在關螢幕下面、送 `fan_off`、五種狀態文字照實顯示 |

假 sysfs 涵蓋：白天不碰任何檔案；夜間寫 `cur_state` 0、換成 `user_space`、記住原本的 governor；`--restore` 換回 governor，依觸發點寫回（52 °C 在遲滯區寫 1，45 °C 寫 0）；沒有標記時 `--restore` 不碰；讀不到核心時交還並寫 1；76 °C 交還並寫 1、回報 `thermal`；溫度讀不到時不關；沒有 `user_space` 時仍寫 0、不改 governor；沒有 gpio-fan 時只記一行、不寫、不問核心；未知參數結束碼 2。純函式 `fan_decide` 另外驗證遲滯：74.999 °C 關、75 °C 轉、`thermal` 狀態在 65 °C 與 70 °C 繼續轉、64.999 °C 再關。

另外在容器裡用假 sysfs 跑了一次完整迴圈（不在 CI）：50 °C 關、改成 77 °C 轉、70 °C 仍轉、60 °C 再關、把 `cur_state` 改回 1 會在 2 秒內被改回 0、送 SIGTERM 後結束碼 143，governor 換回 `step_wise`、標記檔刪除。

同一輪 `npx vitest run` 有 2 個與本批無關的失敗（`duck-autonomy.test.ts`、`duck-autonomy-act.test.ts` 的「紀錄寫不進去」）：在改動前的 main 上用 root 執行一樣失敗，原因是 root 忽略唯讀權限。

## 6. George 在家的實機測試步驟（尚未執行）

先在 Pi 上更新 repo 並重跑 `bash terminals/rpi4/install.sh`，再執行 `aios-doctor`，「夜間關風扇」一行應該是 `PASS  night fan off: gpio-fan, aios-fan.service active`（或中文的 PASS）。另開一個終端機看紀錄：`journalctl --user -u aios-fan.service -f`。

1. **勾選**：在設定頁打開「夜間關閉 Pi 風扇」。白天時選項旁應該顯示「風扇由系統依溫度控制（xx °C）」，風扇行為和之前一樣。
2. **夜間關風扇**：按「切到夜間」（手動切換）或等到 23:00。2 秒內紀錄出現 `Fan: off for the night`，選項旁顯示「夜間已關閉風扇（xx °C）」，風扇停止。確認：`cat /sys/class/thermal/cooling_device*/cur_state`（gpio-fan 那一個是 0）、`cat /sys/class/thermal/thermal_zone0/policy`（`user_space`，若 kernel 有提供）。
3. **溫度保護**：仍在夜間時讓 Pi 變熱，例如 `sudo apt-get install -y stress-ng` 後 `stress-ng --cpu 4 --timeout 600`，同時看 `vcgencmd measure_temp`。到 75 °C 時紀錄出現 `Fan: reached 75 °C, running as usual`，選項旁顯示「溫度過高，風扇照常轉動（xx °C）」，風扇開始轉。停止壓力測試後，溫度降到 65 °C 以下風扇再停。
4. **停止服務**：夜間風扇關著時執行 `systemctl --user stop aios-fan.service`。紀錄出現 `Fan: handed back to the kernel's temperature control`，`policy` 回到 `step_wise`，風扇依 kernel 的觸發溫度轉或停（Pi 溫度高於 `dtoverlay` 的 `temp` 時會轉）。最後 `systemctl --user start aios-fan.service` 恢復。

請記下：Raspberry Pi OS 版本與 `uname -r`、`cat /sys/class/thermal/thermal_zone0/available_policies`（有沒有 `user_space`）、每一步的溫度與風扇是否真的停或轉。沒有 `user_space` 時第 2 步走備案，跨過 kernel 觸發溫度時風扇可能轉一下再停，這是預期行為。

## 7. 回退

設定頁關掉「夜間關閉 Pi 風扇」就回到原本行為（`aios-fan` 交還後不再碰風扇）。要完全移除：`systemctl --user disable --now aios-fan.service`，或執行 `uninstall.sh`（會移除 udev 規則）。
