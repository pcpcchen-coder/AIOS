<!-- bilingual: source=zh-TW -->

> [繁體中文](11_Stereo_Camera_Interaction_2026-10.md) | [English](11_Stereo_Camera_Interaction_2026-10.en.md)

# Nous 11 — 雙目鏡頭的遠距互動設計（AR0144）

版本：v0.3 · 日期：2026-10-21 · 狀態：四種用法已在原型實作（`prototype/ambient-shell/src/sense/`），v0.3 加上鏡頭畫面與使用者設定；數值仍由廠商規格推算，尚未校正與實測

> 2026-10-24 對照：[目前實作與驗證](Current_Implementation_Status.md) 是全案現況入口。這裡的面向是頭向，非眼動；`AR0144_NOMINAL` 未被真實校正取代。距離／指向／停止的百分比是驗收目標，不能從 fixture 推論達標。Quest 頭手輸入與穿戴融合是 [13 的後續構想](13_Feature_Expansion_Assessment_2026-10-24.md)，不代表這份桌面相機程式已支援 Quest。
關聯：06 §4（視線）、10（18 吋遠距 UI）、this-is-yourX `stereo_camera/` 與 ADR-0002、ADR-0005

---

## 0. 一頁摘要

- **硬體已到手**：Waveshare AR0144 Stereo USB Camera (A)，記錄在 [this-is-yourX/stereo_camera](https://github.com/pcpcchen-coder/this-is-yourX/tree/main/stereo_camera)。雙 global shutter、單眼 1280×720、基線 52 mm、水平視角 65°、USB UVC 免驅動，macOS 上裝置名 `CCB Camera`。
- **使用情境**：使用者在 1.5–3 m 外，碰不到螢幕和鍵盤。鏡頭是語音之外的第二個免手通道。
- **2 m 處能看到什麼**（§1 計算）：臉約 75 px 寬、眼睛約 15 px、手約 95 px；深度每 1 px 視差約 77 mm。
- **結論**：
  1. **眼睛視線做不到**：眼睛只有約 15 px，06 規劃的 webcam 視線指向在這個距離不成立。
  2. **頭部方向只能判斷「有沒有面向螢幕」**：看螢幕左半和右半只差約 5.7° 頭部轉角，分不出要選哪個目標。
  3. **可行的四件事**：在場與距離、是否面向螢幕、手勢（停）、手臂指向（左／中／右三區，待實測）。
- **決定**：
  - **目標選取**：語音編號為主，手臂指向為輔。
  - **任何外部動作**：仍然只認語音固定語句，手勢與指向都不能觸發副作用。
  - **影像處理**：只在本機。Realtime API 雖然能收影像，但不送影像上雲（CLAUDE.md 紅線、ADR-0002）。
- **待 George 決定**：這台鏡頭目前規劃給 Amazing Hand 用，裝在手的斜上方 0.4–0.6 m；Nous 需要裝在螢幕上緣面向使用者。一台不能同時滿足兩種安裝，每次移動都要重新校正（ADR-0005）。見 §6。

---

## 1. 幾何：2 m 處鏡頭看得到多少

取 ADR-0005 推算的 f ≈ 1005 px（65° 水平視角、單眼 1280 px）、基線 B = 52 mm。視差 d = f·B / Z，深度解析度 ΔZ ≈ Z² / (f·B)。

| 距離 | 視差 | 每 1 px 視差的深度變化 | 涵蓋範圍（寬×高） | mm/px | 臉寬 | 眼睛 | 手掌 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1.0 m | 52 px | 19 mm | 1.27 × 0.79 m | 1.0 | 151 px | 30 px | 191 px |
| 1.5 m | 35 px | 43 mm | 1.91 × 1.18 m | 1.5 | 100 px | 20 px | 127 px |
| **2.0 m** | **26 px** | **77 mm** | **2.55 × 1.58 m** | **2.0** | **75 px** | **15 px** | **95 px** |
| 2.5 m | 21 px | 120 mm | 3.19 × 1.97 m | 2.5 | 60 px | 12 px | 76 px |
| 3.0 m | 17 px | 172 mm | 3.82 × 2.36 m | 3.0 | 50 px | 10 px | 64 px |

尺寸假設：臉寬 150 mm、眼部區域 30 mm、手掌長 190 mm。看向 18 吋螢幕半邊所需的頭部轉角：1.5 m 時 7.6°、2.0 m 時 5.7°、2.5 m 時 4.6°。

## 2. 互動通道：可行性與用途

| 通道 | 2 m 可行性 | 用途 | 會觸發副作用？ |
|---|---|---|---|
| **在場與距離** | 高：人體大、深度 ±8 cm 足夠 | 有人進入 0.5–4 m 才喚醒畫面；依實測距離自動縮放字級（10 §2 的 D ÷ 2.0 m）；離開時收起私密內容 | 否 |
| **是否面向螢幕** | 中：臉 75 px，頭部方向可估 | 面向螢幕＋說話才當成對 Nous 說話，可減少喚醒詞；背對時不出現新畫面，改用語音 | 否 |
| **停止手勢**（張開手掌朝螢幕） | 中：手 95 px，手勢分類可行 | 打斷 TTS、暫停播報；等同說「停」 | 否（只停播報） |
| **手臂指向** | 待測：用肩、腕的 3D 點估指向線 | 在 ≤ 3 欄的比較畫面中選「左／中／右」，等同 06 §4.4 的「指向只選定」 | 否 |
| 眼睛視線 | 不可行：眼睛約 15 px | — | — |
| 身分辨識 | 技術可行，近距品質需實測 | 2026-10-24 已整理 [14 家人辨識規劃](14_Family_Recognition_and_Greeting_Plan_2026-10.md)，尚未實作；實作前需 ADR、登記同意與本機資料邊界。2026-11-10 補記：ID-00、ID-01、ID-02 之後已有程式（`src/sense/identity-*.ts`、`src/sense/face/`、`server/identity-service.ts`、`server/identity-store.ts`），門檻未校準，ID-02 的 Mac 驗收部分完成、未放行，見[現況](Current_Implementation_Status.md) | 不作授權依據 |

**手臂指向的估算**：手腕在肩膀前方約 600 mm（2 m 處約 300 px），指向螢幕左右邊緣時，手腕橫向偏移約 ±60 mm（約 ±30 px）。深度雜訊 ±77 mm 換算指向角誤差約 ±0.7°，小於半邊螢幕所需的 5.7°。理論上可以分出三區，必須實測（§7 V3）。

## 3. 與既有規則的對應

- **06 §4.4**：「看＝指向，說＝動作」改為 **「指＝指向，說＝動作」**。指向穩定 450 ms 才高亮；高亮只是選定，不展開、不提交、不刪除。
- **10 §5 與語音確認**：外部動作只認語音固定語句（`src/approval.ts`）。手勢、指向、點頭都不是確認。
- **10 §2 字級**：距離由鏡頭量測後，字級 × (D ÷ 2.0 m)，範圍限制在 1.5–3 m。超出範圍時不放大，改用語音。
- **電子腦圖形**：~~使用相同的距離比例，連動待機與頂端縮略圖的半徑、光環和點擊範圍。~~
  - **2026-10-23 修正（George 決定）**：待機的電子腦改成**靠近時放大**，不再跟字級比例。2.5 m 以外 1 倍，0.6 m 以內放大到使用者設定的最大倍率（設定「靠近時電子腦放大倍率」，1–3 倍、每格 0.1、預設 2 倍，設定畫面與 macOS 選單列都能調），中間依距離線性內插。腦形、光環、軌道、腦區名稱與點擊範圍一起縮放，緩動的時間常數約 0.2 秒（30 fps 時約 0.55 秒到 95%），只由實測距離事件與設定驅動。放大時以腦形（有真實進度環時以進度環）為界，16:9 視窗最多約 2.14 倍；只有淡淡的外圈軌道可以超出視窗。原因：靠近時想和電子腦互動，舊的距離比例在 1.5–2 m 只差 0.75–1 倍，又是走近反而縮小，George 實測看不出變化。
  - **2026-10-25 補記（George 決定）**：上一條的「16:9 最多約 2.14 倍」已改。原位放不下時，電子腦平滑移到畫面正中間，腦形可以用整個視窗高度，下緣可以在「開始語音對話」按鈕、提示字與字幕後面（按鈕疊在 Canvas 之上，仍點得到）。橫式視窗最多約 2.56 倍（h ÷ 1.95），最大時看起來的中心在畫面正中間；2 倍以內不變，有真實進度環時不移動。3 倍在橫式視窗仍放不完整。見 [small-decisions 驗證](validation/small-decisions-2026-10-25.md)。
  - 字級與內容面板仍是 × D ÷ 2.0 m（上一條不變）。頂端縮略圖也維持字級比例，因為內容面板的位置跟著它，放大縮略圖會蓋住面板。
  - 一般視圖更新保留比例與放大倍率；距離為空、鏡頭關閉、錯誤、降級或判定離開時兩者都恢復 1 倍。內容面板原有的 CSS 距離縮放只套用一次。驗證見 [`docs/validation/brain-proximity-zoom-2026-10-23.md`](validation/brain-proximity-zoom-2026-10-23.md)。
- **AC-08（06／07）**：鏡頭拔除、權限拒絕、暗光時清除焦點與在場狀態，語音編號仍能完成相同任務。

## 4. 架構

```
AR0144（2560×720 MJPG 併排）
   │ 只在本機
   ▼
SensePipeline（Electron 隱藏視窗或 Worker，TypeScript）
   ├─ 切左右 1280×720 → 載入 ADR-0005 的雙目校正
   ├─ MediaPipe Tasks Vision（Apache-2.0）：左右各自偵測臉、手、姿勢關鍵點
   ├─ 關鍵點三角化 → 3D（不做全畫面稠密深度，ADR-0005）
   ├─ 只輸出事件，不輸出影像
   └─ 使用者要求時：把縮小的左眼畫面與左右眼差異直接畫到本頁兩個畫布（不交出串流）
        presence { distance_m, confidence }
        attention { facing_screen }
        gesture { kind: "stop" }
        pointing { zone: "left" | "center" | "right", stable_ms }
        sensor { state: "ok" | "degraded" | "off" }
   ▼
Nous Shell（既有狀態機）：PointerProvider 取代 06 的 GazeProvider 介面
```

- **用 TypeScript**：符合 CLAUDE.md「TS 為主，Python 只在 apps/kernel」。MediaPipe Tasks Vision 有 Web 版，可在 Electron 內執行，不需另起 Python 服務。
- **隱私**：
  - 影像不寫檔、不進 trace、不送 Realtime API 或任何雲端。
  - 只有上面列出的事件離開 SensePipeline。
  - 例外：使用者要求「顯示鏡頭畫面」時，管線自己把縮小的畫面（約 256×144）畫到本頁的兩個預覽畫布。不交出 MediaStream，不讀回像素（前端不得使用 `getImageData`、`toDataURL`、`toBlob`、`captureStream`、`createObjectURL`，由靜態測試檢查），不寫檔、不進 trace、不外傳。預覽只給人看，AI 不分析這些畫面，電子腦的視覺區也不因此亮起。
  - 要讓 AI「看一眼」某個畫面時，需另立 ADR，並設計逐張同意的流程。
  - 2026-12-26 補記：鴨子自己鏡頭的單張照片另見 [ADR-0004](adr/ADR-0004-duck-single-photo-to-cloud.md)（提案）。本文件的雙目鏡頭不變：影像仍然只在本機。
- **宿主政策**：`app.ts` 目前的 `Permissions-Policy: camera=()` 需要放寬，但只開放給 SensePipeline 的來源，不開放給生成 UI（CLAUDE.md 紅線）。2026-11-10 補記：已實作在 `server/page-headers.ts`：`NOUS_CAMERA=on` 時主頁面是 `camera=(self)`，關閉時是 `camera=()`；成果紀錄獨立網頁（`/history`）一律 `camera=()`。
- **感測器指示**：鏡頭啟用時畫面角落顯示最小指示（06 `sensor_status`）。說「鏡頭關掉」立即釋放串流。

## 5. 畫面回饋（延續 10 的遠距 UI）

- **在場**：有人靠近，電子腦從待機淡入；無人約 60 秒後回到待機。
- **面向螢幕**：電子腦外環亮一格，表示「我知道你在對我說話」。
- **指向**：被指向的卡片放大 1.04 倍並加亮框，字樣為「已指向」，與 10 的 S06 相同。
- **停止手勢**：播報立即停止，電子腦脈衝停止。
- **鏡頭狀態**：右下角小點。綠色＝運作，琥珀色＝啟動中或降級，紅色＝錯誤；關閉時不顯示。小點與預覽依裝置事件（`sensor`）更新，不依設定開關。
- **鏡頭畫面**（v0.3）：說「顯示鏡頭畫面」、按小點，或在設定按「顯示鏡頭畫面」，小點上方出現兩格：「即時影像（左眼）」與「左右眼差異」（左眼減右眼的絕對值；近處物體會出現雙邊，遠處背景接近黑色，這不是深度圖）。不鏡像，顯示鏡頭實際看到的方向。只在鏡頭運作中（含降級）可開；降級時顯示「影像中斷」。說「收起鏡頭畫面」、再按小點或按 ×，或鏡頭關閉、錯誤、重新啟動、人離開時收起。收起只關畫面，不關鏡頭。預覽不保存，重新整理後一定是收起；標記 `data-visibility-reason="user_request"` 與該次請求 ID。
- **設定**（v0.3）：設定畫面的「鏡頭與手勢」可調整鏡頭開關、看著說話、面向螢幕幾秒後開始對話（0.5–5 秒，預設 1.5）、對話結束後暫停（3–60 秒，預設 10）、手掌停止播報。保存在本機 `camera.json`，說「鏡頭關掉」也會保存，重新連線或重新啟動都不會自己打開。
- **看著說話時先打招呼**（George 2026-10-23：「透過鏡頭啟動即時語音後，請主動打招呼一次」）：新的開關 `look_to_talk_greet`，預設開，在「鏡頭與手勢」緊接在看著說話的秒數之後，也可以說「關閉打招呼」「打開打招呼」。只有看著說話開始的即時語音會打招呼（`startRealtime("look_to_talk")`）；按鈕、語音指令、打字或同意說明後開始的不打。等工作階段真的連上（API key：`session.created`；ChatGPT 方案：麥克風、peer 連線與 `session.started` 都到），再等 `GREETING_SETTLE_MS` = 600 ms（同 OpenClaw FaceTime `talk-driver.ts` 的招呼等待計時器；600 ms 是估計值，尚未實測）才送：API key 路徑送 `response.create`，帶這一輪的 `instructions`（不加假的使用者訊息）；ChatGPT 方案路徑經核心送一段 `session.context.append` speakable（同 OpenClaw quicksilver 的 `triggerGreeting`），核心忽略頁面送來的文字、只送 `shared/sense.ts` 的固定 `LIVE_GREETING_TEXT`（開頭標記「（開場）」，`buildLiveInstructions` 多一行請模型只打招呼、不要念出這段），真的在開著的 sideband 送出才記成已送，每個工作階段最多一次。這段等待內使用者開口（API key：`input_audio_buffer.speech_started`；ChatGPT 方案：使用者逐字稿，含未完成的）、打字、收起或工作階段結束，就不打。一次開始只建一個招呼物件（看著說話開始的一律建立，設定在要送出的那一刻才讀，連線中才打開也有效），改路徑的兩個工作階段共用，所以計費通知之後照樣打招呼、整次最多一次。「連線中」打的字先排隊，連上後合併成一則送出（改路徑時交給 API key 的工作階段；連線失敗或收起時不送）。招呼指示只允許說「我在，有什麼需要幫忙的嗎？」這類話：看著說話只知道使用者面向螢幕，模型看不到畫面，不得說看到使用者或描述長相與環境。驗證見 `docs/validation/look-to-talk-greet-2026-10-23.md`。

## 6. 鏡頭給誰用（已決定：先給 Nous，2026-10-21）

| 選項 | 做法 | 代價 |
|---|---|---|
| A. 先給 Nous | 裝在 18 吋螢幕上緣、面向使用者，做 §7 驗證 | Amazing Hand 的視覺（Phase B–D）延後，或回到舊 webcam |
| B. 先給 Amazing Hand | 維持 ADR-0005 的安裝，Nous 先只用語音 | Nous 的鏡頭互動延後 |
| C. 再買一台同型號 | 兩邊各一台，各自校正 | 多一份硬體；兩台的校正與設定要分開管理 |

George 決定先採 **A**：鏡頭先接到 Nous 使用（雙目）。Amazing Hand 的視覺之後再看是否另購一台（C）。

### 實作對照（v0.2）

| 模組 | 內容 |
|---|---|
| `shared/sense.ts` | 事件與設定型別；`CAMERA_PREFS` 是使用者設定的唯一清單（預設、範圍、標籤、驗證）；只有事件離開感知管線 |
| `server/camera-settings.ts` | 使用者設定的保存（`<configDir>/camera.json`，只存改過的鍵）；優先順序：保存的值 > `.env`（`NOUS_LOOK_TO_TALK`）> 預設 |
| `src/sense/geometry.ts` | 三角化、指向線與螢幕交點、頭部朝向、舉手判斷 |
| `src/sense/trackers.ts` | 時間濾波：在場 0.5 s／離開 60 s、面向遲滯（確認 0.3 s）、停止手勢 0.3 s＋2 s 冷卻、指向穩定 450 ms／清除 1 s、看向即說話（可在設定調整：從面向算起預設 1.5 s，即確認 0.3 s 後再停留 1.2 s；冷卻預設 10 s） |
| `src/sense/processor.ts` | 每幀關鍵點 → 事件 |
| `src/sense/pipeline.ts` | 鏡頭、切左右眼、MediaPipe Pose 與手勢模型（本機 wasm）；使用者要求時畫鏡頭畫面 |
| `src/sense/controller.ts` | 事件 → Shell：字級縮放、電子腦靠近放大（2026-10-23）、看向即說話、停止播報（可關閉）、指向亮框、離開時收起與拒絕待確認動作；鏡頭語音指令 |
| `src/sense/identity-*.ts`（2026-11-10 補列） | 家人辨識（[14](14_Family_Recognition_and_Greeting_Plan_2026-10.md) ID-01、ID-02）：`identity-worker.ts`（module worker，可讀回像素）、`identity-client.ts`（取樣器）、`identity-ambient.ts`（看著說話時同步辨識）、`identity-protocol.ts`（訊息格式）。門檻未校準 |
| `src/sense/face/`（2026-11-10 補列） | YuNet 與 SFace 的前後處理（`yunet.ts`、`sface.ts`）與畫格品質（`quality.ts`），純函式 |
| `src/sense/light-worker.ts`（2026-11-10 補列） | 環境亮度 worker（VOL-2）：把左眼畫格縮成 64×36、算平均亮度後關閉畫格，只回傳一個數字；另一個可讀回像素的檔案。門檻只有一組 Pi 實測值 |

設定與安裝見原型 README〈雙目鏡頭〉與 INSTALL。

## 7. 驗證計畫（建議併入 G2，取代 06 的 webcam 三區驗證）

| # | 項目 | 方法 | 初始門檻 |
|---|---|---|---|
| V1 | 距離量測 | 站在 1.5、2.0、2.5、3.0 m 標記點 | 誤差 < 10% |
| V2 | 是否面向螢幕 | 6 人，各種頭部姿勢 | 判斷正確率 ≥ 90% |
| V3 | 手臂指向三區 | 2 m 處指向左／中／右，各 30 次 | 正確率 ≥ 90%；達不到就降為兩區或只用語音 |
| V4 | 停止手勢 | 播報中舉手；也測一般動作造成的誤觸 | 觸發率 ≥ 95%、誤觸 < 1 次／小時 |
| V5 | 隱私 | 封包擷取與檔案系統檢查 | 無影像外傳、無影像落盤 |
| V6 | 故障 | 拔線、遮鏡頭、關燈 | 1 秒內回報降級，語音流程不受影響 |

所有數值記錄在 `docs/validation/`，並附 experiment ID。實測後若調整門檻，要留下 revision。

## 來源

- [this-is-yourX：stereo_camera README](https://github.com/pcpcchen-coder/this-is-yourX/tree/main/stereo_camera)
- this-is-yourX ADR-0005（AR0144 選用、規格、校正與深度推算）與 ADR-0002（local-only 相機政策）
- [Waveshare AR0144 Stereo USB Camera (A)](https://www.waveshare.com/ar0144-stereo-usb-camera-a.htm)
- 10_Distance_UI_18inch（遠距字級與畫面規則，PR #10）
