<!-- bilingual: source=zh-TW -->

> [繁體中文](README.md) | [English](README.en.md)

# Raspberry Pi 4 終端套件（RPI-1）

狀態：**已有指定 Pi 4 的部署與實機紀錄**（2026-11-05）。已確認 SSH 通道、全螢幕、USB 聲音、鏡頭預覽、看著說話、臉部稱名與純聲紋喚醒稱名。這是單一裝置的觀察，不代表其他硬體或長時間穩定度通過。開機自動啟動最近一次實測是 2026-11-03；本晚沒有重測開機。詳見[部署修正與實機驗證](../../docs/validation/rpi-deployment-fixes-2026-11-05.md)。

## 這是什麼

Mac mini 照常開 **Nous App**（Electron），Agent、即時語音後端與資料都留在 Mac 的 App 核心。Raspberry Pi 4 只當終端，使用自己的螢幕、麥克風、喇叭與鏡頭。

```text
Pi Chromium ──http://localhost:<AIOS_PORT>──> Pi 127.0.0.1:<AIOS_PORT>
   ──SSH local forward (autossh)──> Mac 127.0.0.1:<AIOS_PORT> ──> Nous App core
```

- 核心只聽 `127.0.0.1`，不對區域網路開放。Pi 經 SSH 轉送連到 Mac 的 loopback。
- Pi 的 Chromium 開的是 `http://localhost`，屬於安全情境，所以 `getUserMedia`（麥克風、鏡頭）可用。
- `server/http-guard.ts` 只接受 `localhost:<核心實際 port>` 與 `127.0.0.1:<核心實際 port>`。因此 **Pi 本機 port 必須等於 Mac 核心的 port**；套件用同一個設定 `AIOS_PORT` 決定兩端。不要為了連線而關掉或放寬這個檢查。

套件內容：

| 檔案 | 用途 |
|---|---|
| `install.sh` | 一鍵安裝：套件、設定檔、SSH key、主機指紋驗證、systemd --user 服務、桌面自動啟動 |
| `uninstall.sh` | 解除安裝與回復；`--purge` 另刪設定、key 與 Chromium profile |
| `terminal.conf.example` | 設定檔範本，不含私人值 |
| `bin/aios-tunnel` | autossh 通道（`aios-tunnel.service` 執行） |
| `bin/aios-kiosk` | 等核心可用後開 Chromium 全螢幕（`aios-kiosk.service` 執行） |
| `bin/aios-session-start` | 桌面登入時把顯示環境交給 systemd，再啟動 `aios-kiosk.service` 與 `aios-display.service` |
| `bin/aios-display` | 夜間關螢幕：每 2 秒經通道讀核心，照 Pi 頁面的決定開關螢幕；也套用設定裡的「離開全螢幕／回到全螢幕」（存在 `~/.config/aios-terminal/window-mode`，再重開 `aios-kiosk.service`）（`aios-display.service` 執行） |
| `bin/aios-fan` | 夜間關 Pi 風扇：每 2 秒經通道讀核心，夜間而且設定開著時把官方機殼風扇（gpio-fan）關掉，SoC 達 75 °C 時讓風扇轉、降到 65 °C 以下再關；其他情況一律交還 kernel 依溫度控制，並把實際狀態與溫度回報給核心（`aios-fan.service` 執行，停止時 `aios-fan --restore` 交還） |
| `bin/aios-doctor` | 診斷，逐項輸出 PASS／WARN／FAIL／SKIP |
| `systemd/`、`autostart/` | 使用者服務與桌面自動啟動檔 |
| `tests/dry-run.sh` | 容器內可跑的 dry-run 測試（假指令），CI 與 `scripts/verify-aios.mjs` 都會跑 |

## Mac 端準備

1. 開 Nous App，確認在 Mac 上可正常使用（登入、文字、即時語音）。
2. 打開「遠端登入」：系統設定 → 一般 → 共享 → 遠端登入，只允許你自己的帳號。
3. 固定核心 port。編輯 `~/Library/Application Support/Nous/.env`，把 `# PORT=8787` 改成 `PORT=8787`，再重開 App。App 啟動時如果 8787 已被占用（例如另外在跑 `npm start`），核心會自動改用別的空閒 port（`server/nous.ts` 的 `fallbackPort`）。
4. 查核心實際 port，兩種方法擇一：

```bash
grep 'Nous 原型已啟動' "$HOME/Library/Application Support/Nous/nous.log" | tail -n 1
lsof -nP -iTCP -sTCP:LISTEN -a -c Nous
```

第一行會印出 `http://localhost:<port>`。`lsof` 也可能列出 ChatGPT 登入用的 1455，以 log 裡的網址為準。若不是 8787，查是誰占用：

```bash
lsof -nP -iTCP:8787 -sTCP:LISTEN
```

5. 記下 Mac 的 SSH 主機指紋，安裝時要比對：

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

6. 測試期間讓 Mac 不睡眠（系統設定 → 能源，或執行 `caffeinate -d`）。

## Pi 端安裝

需求：Raspberry Pi OS **64-bit Desktop**、HDMI 螢幕、USB 麥克風、喇叭；建議有線網路、主動散熱、穩定電源。

把 repo（或只要 `terminals/rpi4` 資料夾）放到 Pi 上，用桌面帳號（不是 root）執行：

```bash
cd AIOS/terminals/rpi4
bash install.sh
```

安裝程式會：

1. 以 `sudo apt-get` 安裝 `chromium`（舊映像是 `chromium-browser`）、`autossh`、`openssh-client`、`v4l-utils`、`alsa-utils`、`curl`。
2. 詢問 Mac 使用者、Mac 主機名或 IP、Mac 核心 port、SSH port，寫入 `~/.config/aios-terminal/terminal.conf`（權限 600）。
3. 產生專用 SSH key `~/.config/aios-terminal/id_ed25519`。沒有密碼，因為 autossh 要在無人值守時連線。
4. 用 `ssh-keyscan` 取得 Mac 主機金鑰並顯示指紋。**只有和 Mac 上第 5 步的指紋完全一樣才輸入 `yes`**。通過後寫入專用的 `~/.config/aios-terminal/known_hosts`；之後一律用 `StrictHostKeyChecking=yes`，不使用 `StrictHostKeyChecking=no`。
5. 用 `ssh-copy-id` 把公鑰加到 Mac（會問一次 Mac 密碼），再以免密碼方式驗證登入。
6. 安裝 `aios-tunnel.service` 與 `aios-kiosk.service` 到 `~/.config/systemd/user/`，桌面自動啟動檔到 `~/.config/autostart/aios-kiosk.desktop`，指令連結到 `~/.local/bin/`。
7. 以 `sudo loginctl enable-linger` 讓使用者服務開機就跑（只在原本沒開時才開，並記下是安裝程式開的，解除安裝時才會關回去）。
8. 啟動並設定開機啟動 `aios-tunnel.service`。

無人值守安裝（例如重灌後）可以用環境變數與 `--non-interactive`；指紋必須事先從 Mac 取得：

```bash
AIOS_MAC_USER=george AIOS_MAC_HOST=mac-mini.local AIOS_PORT=8787 \
AIOS_MAC_HOSTKEY_SHA256='SHA256:...' bash install.sh --non-interactive
```

其他選項：`--skip-apt`（不裝套件）、`--skip-copy-id`（公鑰已在 Mac 上）、`--help`。重跑安裝會收斂到同一狀態，不會重複寫入；改了 port 或主機時，安裝程式會重啟通道（kiosk 若在執行也會重啟），新設定立即生效。

### 開機自動進入終端畫面

1. `sudo raspi-config` → System Options → Boot / Auto Login → **Desktop Autologin**。
2. `sudo raspi-config` → Display Options → Screen Blanking → 關閉，避免螢幕自己變黑。
3. 重開機。桌面登入後，自動啟動檔執行 `aios-session-start`，把 `DISPLAY`／`WAYLAND_DISPLAY` 交給 systemd，再啟動 `aios-kiosk.service`。kiosk 會等 `http://localhost:<AIOS_PORT>/api/settings` 回應後才開 Chromium。

`aios-kiosk.service` 沒有設成開機啟動，因為它需要桌面工作階段；Raspberry Pi OS 的 Wayland 桌面不一定會啟動 `graphical-session.target`，所以改由桌面自動啟動檔觸發。兩個服務都設定 `Restart=always`，崩潰會自動重開。

### Chromium 旗標

kiosk 用 `--kiosk --app=http://localhost:<AIOS_PORT>/?terminal=rpi4`（`terminal=rpi4` 讓頁面每 10 秒向核心送心跳，Mac 選單列據此顯示 Pi 是否連線）、獨立 profile（`~/.local/share/aios-terminal/chromium-profile`），以及 `--autoplay-policy=no-user-gesture-required`，讓提示音與回覆不必先點一下就能播放。另加 `--disable-features=WebRtcPipeWireCamera`，避開本次 Wayland／Chromium 的鏡頭列舉卡住問題；這只改攝影機後端，不關閉 PipeWire 音訊，也不自動授權媒體。套件**不使用** `--use-fake-ui-for-media-stream` 之類自動允許鏡頭／麥克風的旗標。第一次使用麥克風時，Chromium 會問一次，請用滑鼠按「允許」；選擇存在獨立 profile 裡。

## 診斷

```bash
aios-doctor
```

逐項輸出 `PASS`、`WARN`、`FAIL` 或 `SKIP`，任何 `FAIL` 時結束碼為 1。檢查項目：設定檔、SSH key 與 known_hosts、`aios-tunnel.service`、Pi 本機 `127.0.0.1:<port>` 是否在聽、核心 `GET /api/settings`（核心沒有 `/api/health`，不印出回應內容）、頁面 `GET /`、Mac SSH port 可否連線、`aios-kiosk.service`、Chromium、麥克風（`arecord -l`）、喇叭（`aplay -l`）、鏡頭（`v4l2-ctl --list-devices`，不計 Pi 內建的 bcm2835／rpivid 編解碼節點，沒有只算 WARN）、溫度（70 °C 起 WARN、80 °C 起 FAIL）、`vcgencmd get_throttled`（目前低電壓或降頻為 FAIL，開機後曾發生為 WARN）、可用記憶體（低於 15% 為 WARN）、預設網路路由。輸出語言跟著 `LANG`，也可設 `AIOS_LANG=en` 或 `AIOS_LANG=zh-TW`。

<a id="service-mode"></a>
## Mac 服務模式

用 Pi 時，在 Mac 選單列選「進入服務模式（給 Pi 使用）」：Mac 電子腦隱藏，Mac 的麥克風、常駐喚醒與鏡頭停止（設定不變），核心、登入與背景任務繼續給 Pi 使用。App 重開後仍維持服務模式。選單列最上面顯示「服務模式：Pi 已連線」或「服務模式：Pi 已斷線」；這只看 Pi 頁面的心跳（25 秒內有心跳才算連線），不看服務模式開關。選「返回 Mac 使用」切回本機，喚醒與鏡頭照原本設定恢復。原始設計與驗收步驟見[服務模式驗證](../../docs/validation/service-mode-2026-11-03.md)。2026-11-05 已在指定 Mac／Pi 組合確認服務模式與 Pi 心跳，見[本次實機紀錄](../../docs/validation/rpi-deployment-fixes-2026-11-05.md)；原始文件的雲端測試結論維持原樣。

<a id="display-performance"></a>
<a id="settings-entry"></a>
## 設定按鈕

Pi 頁面右下角有一個齒輪按鈕，用滑鼠點一下就打開這台 Pi 的設定畫面，再點一下收起。設定畫面打開後會一直留在最上層（人離開、喚醒、開始語音、Esc 都不會關），只有點「收起」或齒輪才關，文字放大 1.5 倍（[2026-11-08 紀錄](../../docs/validation/pinned-settings-2026-11-08.md)）；鏡頭狀態點在它左邊。設定畫面裡有這台 Pi 能用的全部設定：AI 引擎、即時語音、語音、鏡頭與手勢（含「顯示鏡頭畫面」）、聲音、對話音量、畫面效能、主動提醒、時鐘與天氣、家中狀態、回憶模式。家人登記與記憶管理仍只在 Mac 的 App。設定裡的「這台 Pi 的全螢幕」可以離開全螢幕改成一般視窗，或回到全螢幕；需要更新 Pi 套件（重新執行 `install.sh`），見[紀錄](../../docs/validation/pi-exit-fullscreen-2026-11-23.md)。Mac 有選單列，所以 Mac 的視窗沒有這個按鈕。見[驗證紀錄](../../docs/validation/pi-settings-entry-2026-11-07.md)。

## 畫面效能

Pi 畫面不順時，在 Pi 頁面打開「設定」→「這台裝置的畫面效能」，選「完整」「平衡」或「省電」。只調整電子腦動畫與背景模糊，沒有改動收音、播放或語音處理邏輯；實際對話流暢度仍受共同的 CPU 與記憶體負載影響。選擇存在 Pi 的瀏覽器裡，Pi 預設「平衡」。同一段會顯示實測每秒格數與每格繪製時間。細節見[畫面效能驗證](../../docs/validation/pi-performance-2026-11-05.md)（**Pi 實機改善未量測**）。本次已確認三個選項能切換且重新載入後保留，測試裝置最後選擇「省電」。1280×720／60 Hz 的解析度試驗沒有使用者感受到的改善，已恢復原本 1920×1080／約 55.758 Hz，見[實機紀錄](../../docs/validation/rpi-deployment-fixes-2026-11-05.md)。

## 回憶模式

Pi 頁面「設定」→「回憶模式」可以開關（和 Mac 選單列寫入同一個設定）。開啟後 Pi 閒置一段時間會播放 Mac 回憶資料夾裡的照片與影片；照片經 SSH 通道向 Mac 核心取得，Pi 不直接連 Google。播放時電子腦用省電繪製，同時最多一段影片；建議影片用 H.264、照片匯出「大」尺寸。說喚醒詞、面向鏡頭或點照片會立即收起。細節見[回憶模式驗證](../../docs/validation/memories-mode-2026-11-06.md)（**Pi 實機未驗證**）。

通話結束後（說「再見」、閒置、時限，或連線錯誤）Pi 會自己回到回憶模式：正常結束時不留下空白輸入列；交辦任務完成後打開的成果卡或失敗卡會擋住回憶，在 Pi 上打開 5 分鐘沒人操作就自己收起（只關畫面，任務與成果都留著，可以從成果紀錄再打開；操作卡片會重新計時）；錯誤結束留下的空白輸入列約 60 秒沒人操作就關掉；即時語音連線超過 30 秒沒連上會照實停止；鏡頭拔掉或畫面停住時不再算「面向鏡頭」。回憶連續 5 分鐘沒播時，Mac 核心的 log 會出現一行 `[memories] terminal=rpi4 held 300s by: …`，只列出擋住的條件名稱。見[2026-12-20 紀錄](../../docs/validation/memories-resume-after-call-2026-12-20.md)（**修正尚未在 Pi 實機驗證**）。

Google 相簿（MEMO-2）：在 Pi 頁面「設定」→「回憶模式」按「從 Google 相簿挑選…」，畫面顯示 QR code，用手機掃描後在 Google 的畫面挑選。照片下載到 Mac 的快取，Pi 只經 Mac 核心取用。需要先在 Mac 執行 `gog auth add 帳號 --services photospicker`。見 [MEMO-2 驗證](../../docs/validation/memories-google-2026-11-06.md)（**未以真實帳號驗證**）。

## 右上角時鐘與天氣

Pi 畫面右上角預設顯示時間、日期、星期、氣溫與天氣（只是讀數，不能點）。時間用 Mac 核心給的時區（天氣地點的時區，沒有地點時 Mac 的系統時區），不用 Pi 自己的時區；Pi 的時鐘和 Mac 差超過 60 秒時頁面改用 Mac 核心的時間，但仍建議用 `timedatectl status` 確認 Pi 的 NTP 已同步。天氣經 SSH 通道向 Mac 核心取得（Open-Meteo，地點同「主動提醒」的天氣地點），Pi 不直接連 Open-Meteo；查不到時照實顯示「天氣暫時無法取得」。Mac 選單列或設定頁「右上角時鐘與天氣」→「Pi 終端機」可以關掉。細節見[時鐘與天氣驗證](../../docs/validation/pi-clock-weather-2026-11-07.md)（**Pi 實機未驗證**）。

<a id="night-screen-off"></a>
## 夜間關螢幕

2026-11-08 起（DN-3，[驗證](../../docs/validation/day-night-mode-2026-11-08.md)，**Pi 實機未驗證**）：

- **什麼時候關**：夜間模式時（夜間時段、手動切換或鏡頭量到很暗），Pi 頁面 5 分鐘沒人碰，也沒有對話、收音、念話、任務或打開的畫面，就關掉螢幕。
- **怎麼亮回來**：碰一下螢幕、按鍵，或用喚醒詞開始對話，螢幕在 2 秒內亮回來。叫醒螢幕的那一下不算點擊，不會因此開始對話或打開畫面。
- **誰決定、誰執行**：Pi 頁面決定後回報給 Mac 核心；`aios-display` 每 2 秒經 SSH 通道讀 `GET /api/terminal/display?terminal=rpi4` 並照著做。
- **讀不到就亮著**：核心讀不到、頁面 30 秒沒回報、服務停止時，螢幕一律打開，不會卡在黑畫面。
- **開關**：設定頁「Pi 夜間閒置 5 分鐘關螢幕」，預設開，所有畫面共用。

關螢幕的方法依序自動選（也可以在 `aios-display.service` 設 `AIOS_DISPLAY_METHOD=backlight|wlr-randr|xset|none` 指定）：

| 方法 | 螢幕 | 權限 | 觸控叫醒 |
|---|---|---|---|
| `backlight` | 官方 DSI 觸控螢幕（`/sys/class/backlight/*/bl_power`） | `install.sh` 用 sudo 安裝 udev 規則 `/etc/udev/rules.d/90-aios-backlight.rules`，讓 `video` 群組（Raspberry Pi OS 的桌面使用者預設在裡面）可以寫 `bl_power` 與 `brightness` | 可以（只關背光，觸控照常） |
| `wlr-randr` | Wayland（labwc）下的 HDMI 或 DSI | 不需要額外權限 | 不一定：輸出關掉後觸控可能收不到，請用喚醒詞或鍵盤 |
| `xset` | X11 桌面 | 不需要額外權限 | 依螢幕而定 |
| `none` | 找不到上面任何一種 | — | 螢幕一直開著，`aios-doctor` 顯示 WARN |

`aios-doctor` 的「夜間關螢幕」一行顯示用哪一種方法與服務狀態。關螢幕不會結束即時語音（見下一節）。解除安裝會一併移除 udev 規則。

<a id="night-fan-off"></a>
## 夜間關 Pi 風扇

2026-12-27 起（FAN-1，[驗證](../../docs/validation/pi-night-fan-2026-12-27.md)，**Pi 實機未驗證**）。適用 Raspberry Pi 4 官方機殼風扇接 GPIO14，並已在 `/boot/firmware/config.txt` 用 `dtoverlay=gpio-fan,gpiopin=14,temp=<毫度>` 讓 kernel 依溫度開關風扇。

- **開關**：設定頁「夜間關閉 Pi 風扇」，在「Pi 夜間閒置 5 分鐘關螢幕」下面。**預設關**，所有畫面共用。
- **什麼時候關**：夜間模式時（夜間時段、手動切換或鏡頭量到很暗，和夜間關螢幕同一個判斷），不管有沒有人在用。和關螢幕一樣，不看「夜間一併調暗畫面……」那個開關。
- **溫度保護**：SoC 溫度（`/sys/class/thermal/thermal_zone0/temp`）達 **75 °C** 時，`aios-fan` 自己讓風扇轉（不交還 kernel，因為 `dtoverlay` 的觸發溫度常是 80 °C，交還的話 kernel 會把風扇關掉），降到 **65 °C 以下**才再關。服務重新啟動時溫度已在 65 °C 以上，也先讓風扇轉。
- **白天或選項關閉**：`aios-fan` 完全不碰風扇，維持 `dtoverlay=gpio-fan` 原本的溫度門檻行為。
- **一律交還**：核心讀不到、頁面 30 秒沒回報、溫度讀不到、服務停止或當掉（`ExecStopPost` 也會執行）時，交還 kernel 控制：風扇先轉起來，之後由 kernel 依溫度決定何時停。
- **誰決定、誰執行**：Pi 頁面隨螢幕狀態一起回報；`aios-fan` 每 2 秒讀 `GET /api/terminal/display?terminal=rpi4` 的 `fan`（`off` 或 `auto`），照著做，再把實際狀態與溫度送到 `POST /api/terminal/fan`。設定頁在選項旁照實顯示，例如「夜間已關閉風扇（52 °C）」「溫度保護：風扇轉動中，降到 65 °C 以下再關（76 °C）」；寫入後會讀回確認，沒生效時寫「控制不了」而不是「已關閉」；沒有回報時寫「不知道風扇現在的狀態」。

**做法**：gpio-fan 驅動在 kernel 裡是一個 thermal 冷卻裝置（`/sys/class/thermal/cooling_deviceN`，`type` 是 `gpio-fan`）。要控制風扇時（夜間關、溫度保護時轉），`aios-fan` 先把原本的 governor 寫進標記檔，再把風扇所屬的 thermal zone 換成 `user_space` governor（kernel 有提供時；這樣 `step_wise` 不會再改風扇），然後寫冷卻裝置的 `cur_state` 並讀回確認。標記檔寫不進去時不控制風扇。交還時換回原本的 governor，並一律把風扇寫成「轉」，由 `step_wise` 決定何時關（交還後風扇可能比平常多轉一段時間）。kernel 沒有 `user_space` governor 時，每 2 秒重寫一次 `cur_state`（`step_wise` 只在跨過觸發溫度時改風扇，最多轉 2 秒）。不改 thermal zone 的 `mode`（那會連過熱關機的 critical 觸發點一起停掉），也不直接動 GPIO（會和驅動搶腳位）。

**`user_space` 的副作用**：控制期間 kernel 每次評估這個 thermal zone 都會送 uevent（udev 一直收到事件），同一個 zone 的 passive 觸發點（cpufreq 降頻）也不會被 kernel 驅動；Pi 4 的過熱降頻由韌體執行，影響應該很小（實機未確認）。白天發現 zone 停在 `user_space` 卻沒有標記時，`aios-fan` 換回 `step_wise`（`step_wise` 可用、且 kernel 預設不是 `user_space` 時）。

**權限**：`install.sh` 用 sudo 安裝 udev 規則 `/etc/udev/rules.d/90-aios-fan.rules`，讓 `gpio` 群組（Raspberry Pi OS 的桌面使用者預設在裡面）只能寫 gpio-fan 冷卻裝置的 `cur_state` 與 thermal zone 的 `policy`。使用者不在 `gpio` 群組時，安裝程式會照實提醒。找不到 gpio-fan 時，`aios-fan` 記一行原因、不控制風扇，設定頁顯示「找不到風扇」；有風扇但不能寫入或寫入沒生效時，設定頁顯示「找到 Pi 的風扇，但 aios-fan 控制不了」。

`aios-doctor` 的「夜間關風扇」一行顯示有沒有 gpio-fan、能不能寫入與服務狀態。查看紀錄：`journalctl --user -u aios-fan.service -n 50`（只記狀態改變）。解除安裝會停止服務（交還風扇）並移除 udev 規則。

<a id="realtime-cost-guard"></a>
## 即時語音費用防護

2026-11-06 起（[驗證](../../docs/validation/realtime-cost-guard-2026-11-06.md)，**只有雲端 fixture，Pi 上未驗證**）：Pi 頁面沒有 Mac App 的電源事件，所以在 Pi 上即時語音會在這些時候結束：頁面在背景超過 30 秒（切到別的視窗、最小化 Chromium）或頁面關閉、重新整理；一段時間沒有說話（選單列「即時語音閒置多久自動結束」，預設 2 分鐘）；到每通上限（預設 20 分鐘，前 1 分鐘提醒）。頁面每 15 秒經通道向 Mac 核心報到，通道斷了 45 秒內核心會結束這通並掛斷。**關掉 Pi 螢幕不會結束通話**（Chromium 不會因此變成背景），請照上面的建議關閉螢幕自動變黑，並靠閒置與上限結束。Mac 鎖定不會結束 Pi 的通話，Mac 睡眠會。Pi 右上角的指示與 Mac 選單列都會顯示通話時間與約略 tokens（頁面回報，不是帳單）。

## 日常操作

```bash
systemctl --user status aios-tunnel.service aios-kiosk.service
systemctl --user restart aios-tunnel.service aios-kiosk.service
journalctl --user -u aios-tunnel.service -u aios-kiosk.service -n 100
```

Mac 核心 port 改了：編輯 `~/.config/aios-terminal/terminal.conf` 的 `AIOS_PORT`，再重啟兩個服務。

在本次 Raspberry Pi OS／labwc 桌面，`Ctrl+Alt+Delete` 會開關機選單，`Ctrl+Alt+T` 會開終端機。要離開 Nous 全螢幕，先執行以下指令；只按 `Alt+F4` 會因服務重啟設定而再開啟。

```bash
systemctl --user stop aios-kiosk.service
# Resume Nous after desktop adjustments.
systemctl --user start aios-kiosk.service
```

手動停止 kiosk 不會取消下次桌面登入的自動啟動。搬動前從關機選單正常關機，等畫面熄滅與活動燈停止閃爍後再斷電。

## 解除安裝與回復

```bash
bash uninstall.sh
bash uninstall.sh --purge
```

`uninstall.sh` 停用並移除兩個服務、自動啟動檔、指令連結與安裝的腳本；若 linger 是安裝程式開的就關回去。設定、key 與 Chromium profile 預設保留，`--purge` 才刪除。它不移除 apt 套件，也不碰 Mac：畫面會印出移除套件的指令，以及從 Mac 的 `~/.ssh/authorized_keys` 刪掉含這台 Pi 公鑰那一行的指令（以公鑰內容比對，不用註解，因為每台 Pi 預設主機名都是 `raspberrypi`）。Mac 端要回復，另外在「共享」關掉遠端登入，並把 `.env` 的 `PORT` 改回註解。

<a id="known-limitations"></a>
## 已知限制與裝置邊界

- **加密成果內容、記憶管理只給 App 主視窗。** 這些內容只經 Electron 主視窗的 IPC 傳送；SSE 與 `/api/*` 只給外殼。Pi 頁面可以交辦任務、看到進度外殼與即時語音，但看不到受保護成果的內容，也不能管理記憶或打字聊天帶記憶。
- **家人辨識：Pi 能認人，登記在 Mac。** Pi 頁面用 Pi 的鏡頭與麥克風算特徵，經 `/api/terminal/identity` 送 Mac 核心比對。登記、刪除與校正仍只在 Mac 的 App。本次指定裝置已確認臉部稱名，以及不看鏡頭、只喊喚醒詞的純聲紋稱名，見[部署實機紀錄](../../docs/validation/rpi-deployment-fixes-2026-11-05.md)。[原始 Pi 家人辨識驗證](../../docs/validation/pi-family-recognition-2026-11-05.md)保留其雲端 fixture 範圍。
- **Pi 鏡頭設定只作用在這台 Pi。** 沒有 App preload 且網址只有一個 `terminal=rpi4` 時，`terminal-camera.ts` 在該 Chromium profile 的 `localStorage` 保存鏡頭偏好，初次預設關閉。使用者可在 Pi 開關自己的鏡頭，Chromium 仍負責權限提示。Mac 的安裝啟用狀態、鏡頭標籤與幾何設定仍由核心提供。Mac 的原生開啟限制與 HTTP `active: true` 的 403 保留；Pi 的本機開關不呼叫全域開啟 API，也不要求打開 Mac 鏡頭。
- **辨識可用性依來源頁面判斷。** Pi 的辨識不再被 Mac 的鏡頭關閉狀態擋住；設定的 HTTP 回應及 SSE 初始／更新事件都保留來源。Pi 本機關閉鏡頭仍停止臉部辨識。終端 ambient 證據間隔與有效期限各為 2000 ms，Mac／管理流程維持 500／1000 ms；仍需三格同人物證據，沒有降低相似度門檻。
- **聲紋登記要用實際使用的麥克風試認。** 本次原有聲紋在 Mac 的 reSpeaker 登記，Pi 的 EMEET 一直回 `unknown`；用同一支 USB EMEET 在 Mac 重錄並試認後，接回 Pi 的純聲紋喚醒稱名成功。重錄前先備份加密家人資料；現有流程會替換該人物的聲紋，不是同時新增第二組裝置模板。操作與證據見[實機紀錄](../../docs/validation/rpi-deployment-fixes-2026-11-05.md)。
- **喚醒聆聽的開關只在 Mac 的 App 選單**，但每個頁面各自用自己的麥克風聽（2026-11-05 更正）：開關存在核心，經設定事件推給所有頁面，Pi 頁面收到後就用 Pi 的麥克風在 Pi 本機偵測「Hello Nous」／「Hey Nous」，喚醒後在 Pi 開始通話。2026-11-05 起 Pi 頁面喚醒時也會經 `/api/terminal/identity` 認聲音（見上面的家人辨識）。
- **Mac 主視窗與 Pi 頁面同時連同一個核心**（依程式碼閱讀，未經實機確認）：
  - SSE：任務事件廣播給兩邊；設定事件依來源投影辨識狀態，各自更新畫面。
  - 即時語音，依路徑不同：
    - ChatGPT 方案的通話進行中：另一邊開始任何通話都會被拒絕，開始的回應是 HTTP 200 加上 `ok: false` 與「忙線」（`session_busy`）。
    - 帶記憶規則的 API key 通話進行中：同樣拒絕。
    - 不帶記憶的 API key 通話進行中：另一邊再開始 API key 通話時，核心會**直接結束原本那通**，不顯示忙線；另一邊若開始 ChatGPT 方案通話，兩通可能同時進行。
    - 每通由開始它的頁面擁有，回覆聲音只在那個頁面播放。
  - Mac 沒進服務模式時，Mac 與 Pi 會同時聽喚醒詞，說一次可能兩邊都被叫醒、搶同一通語音；Mac 上的「看著說話」也可能從 Mac 開始一通。
  - 記憶撤銷時的強制靜音只作用在 Mac 主視窗。
  - 建議：用 Pi 時在 Mac 進入[服務模式](#service-mode)，Mac 就不會收音、喚醒或開始語音。
- Pi 端不跑 Agent、不存任務資料。Mac 睡眠或 App 結束時，Pi 畫面就沒有核心可連。kiosk 只在開 Chromium 之前等核心；Chromium 已經開著時不會自己結束，恢復要靠頁面本身的重新連線，必要時執行 `systemctl --user restart aios-kiosk.service`。
- **藍牙尚未支援。** 目前 eMeet M0 Plus 用 USB 線接；改用藍牙的規劃（通話模式音質、配對、診斷與實測清單）見 [RPI-BT 規劃](../../docs/experiments/RPI4_BLUETOOTH_EMEET_PLAN.md)，還沒實作。
- `aios-doctor` 的喇叭檢查只看有沒有播放裝置；接著 HDMI 的 Pi 一定有 HDMI 聲音裝置，所以 PASS 不代表 USB 喇叭已接上或已選為輸出，請看輸出裡列出的裝置名稱。

<a id="rpi-2-draft"></a>
## RPI-2 規劃草案：受信任的 Pi 終端配對（未實作）

目標：讓 Pi 頁面在 George 明確配對後，取得目前只給 App 主視窗的功能，而不放寬 `http-guard.ts` 或讓核心聽區域網路。

1. **配對碼。** George 在 Mac App 選單選「配對終端…」，核心產生一次性 6 位數配對碼（例如 2 分鐘有效、錯 5 次作廢），Mac 視窗顯示碼與終端名稱欄位。Pi 頁面輸入配對碼後，核心以原生對話框請 George 在 Mac 上再確認一次。
2. **可撤銷的終端憑證。** 配對成功後核心發一個隨機終端憑證（只存雜湊，綁定終端名稱與建立時間），Pi 存在 kiosk 專用 profile。每個請求或 SSE 連線帶憑證。App 選單列出已配對終端，可個別撤銷；撤銷後立即斷開該終端的 SSE 與通話。
3. **經核心的權限。** 依 George 選擇逐項授權，預設全部關閉：
   - 記憶：讓已配對終端經核心 HTTP（而非 IPC）讀寫記憶，沿用同意、本次人物、撤銷與停播規則；停播靜音需改成通知該終端頁面。
   - 加密成果：核心在已配對終端請求時解密並只回該終端，沿用 MEM-4c 的明文生命週期。
   - 鏡頭：讓終端在 Mac 確認後打開「自己的」鏡頭，影像只在 Pi 瀏覽器內分析；原始影像不寫檔、不外傳的紅線不變。
   - 喚醒：讓終端在 Mac 確認後開啟 Pi 麥克風的常駐喚醒聆聽。
4. **主視窗與終端的協調。** 決定同一時間由哪個裝置收音與播報（例如最後一個有人在場的裝置優先），避免兩邊同時開始語音。
5. **George 要決定的事：**
   - 終端能不能用記憶與加密成果，或只開鏡頭與喚醒。
   - 配對碼有效時間、憑證是否要定期過期。
   - Mac 主視窗與 Pi 同時在場時誰優先。
   - 家人辨識（臉、聲音）要不要在 Pi 上做，模型與 runtime 是否要搬到 Pi。
   - 是否接受 Pi 上的 kiosk profile 存放終端憑證（Pi 遺失時要從 Mac 撤銷）。
