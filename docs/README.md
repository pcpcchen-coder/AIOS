<!-- bilingual: source=zh-TW -->

> [繁體中文](README.md) | [English](README.en.md)

# Nous 文件索引

更新日期：2026-11-01，喚醒詞改為英文 Hello Nous、App 內可喚醒（[WK-00 Mac 試跑](validation/wk-00-mac-2026-10-31.md)）。2026-10-31，HIST-1 與 ID-02 有了 Mac 實機紀錄（見[驗證紀錄索引](validation/README.md)），MEM-0～MEM-5b 與 HIST-1 都已合併到 main，現況以[目前實作與驗證](Current_Implementation_Status.md)為準。2026-10-30 加入家庭記憶 MEM-2（ChatGPT 方案即時語音）與 MEM-3（OpenAI API key 即時語音，記憶預設關閉）雲端驗證入口（Mac gate 都未執行）。2026-10-29 加入本機喚醒詞與家人音色辨認規劃（未實作），同日加入 WK-00 喚醒詞 spike 驗證與 ADR-0003 草案，以及已合併到 main 的家庭記憶 MEM-1 雲端驗證入口（Mac gate 未執行）；2026-10-26 加入家庭記憶設計與 MEM-0 隔離驗證入口。產品方向是「電子腦待機 → 語音提出需求 → 實際工作 → 按需成果 → 指向並追問」。目前已有 Node／TypeScript／Electron 原型，正式 G0–G3 驗收狀態仍需逐項證據。

## 先讀目前狀態，再讀產品規則

| 文件 | 用途與效力 |
|---|---|
| [目前實作與驗證](Current_Implementation_Status.md) | 現行入口：實際目錄、已實作／待驗收／缺口、測試與實機證據 |
| [13 功能擴充評估](13_Feature_Expansion_Assessment_2026-10-24.md) | Quest、OpenClaw、即時語音、感測與多裝置的構想；F0–F10、Q0–Q4 均未因此實作 |
| [14 家人辨識與稱名問候](14_Family_Recognition_and_Greeting_Plan_2026-10.md) | 利用既有面向 delay 同步辨識，互動後才稱名；ID-00 spike、ID-01 登記與試認、ID-02 看著說話時稱名問候已有程式（ID-02 的 [Mac 實機紀錄](validation/family-id-02-mac-2026-10-31.md)部分完成、未放行，修正待重驗；門檻未校準） |
| [ADR-0001 本機家人辨識（草案）](adr/ADR-0001-local-family-recognition.md) | 資料生命週期、金鑰、雲端語音與身分非授權的邊界；模型授權查核；待 George 決定事項 |
| [15 Companion Mode 功能規格](15_Companion_Mode_Spec_2026-10-24.md) | **待實作提案**：可開關的自然陪聊、四項偏好、背景收音權限與真實狀態、隱私、語音所有權和驗收 |
| [16 Nous 家庭記憶層設計](16_Nous_Memory_Layer_Design_2026-10-26.md) | 設計契約，MEM-0 已有[隔離基礎驗證](validation/memory-mem0-2026-10-26.md)；MEM-1（桌面版一般文字聊天的人物、明示保存／更正／忘記與 Claude／ChatGPT 取用）程式與雲端測試完成，見 [MEM-1 驗證](validation/memory-mem1-2026-10-29.md)；MEM-2（ChatGPT 方案即時語音的取用、用說的確認記住／更正／忘記、撤銷與重建）程式與雲端測試完成，見 [MEM-2 驗證](validation/memory-mem2-2026-10-30.md)；MEM-3（OpenAI API key 即時語音的同一套記憶規則、核心旁路、兩道停止與跨路徑一致性，記憶預設關閉）程式與雲端測試完成，見 [MEM-3 驗證](validation/memory-mem3-2026-10-30.md)；三者 Mac gate 都未執行。MEM-4 拆成 HIST-1（一般任務的成果紀錄，程式與雲端測試完成，見 [HIST-1 驗證](validation/history-hist1-2026-10-30.md)；[Mac 實機紀錄](validation/history-hist1-mac-2026-10-31.md)主要放行條件成立，修正待重驗）、MEM-4a（macOS App 加密全部任務、背景任務自動帶記憶（預設關閉）與撤銷傳播，程式與雲端測試完成，見 [MEM-4a 驗證](validation/memory-mem4a-2026-10-30.md)，Mac gate 未執行）與 MEM-4c（受保護成果的 RAM 倒排索引與記憶體明文生命週期，程式與雲端測試完成，見 [MEM-4c 驗證](validation/memory-mem4c-2026-10-30.md)，Mac gate 未執行）。MEM-4b（語音交辦帶記憶）、MEM-5a（記憶建議）、MEM-5b（工作決定）也已合併、預設關閉，Mac gate 未執行，見[驗證紀錄索引](validation/README.md) |
| [ADR-0002 家庭記憶（草案）](adr/ADR-0002-nous-family-memory.md) | 加密快照與 SQLite 的比較；首版家庭共用普通偏好、雲端同意、背景任務與私密記憶邊界 |
| [ADR-0003 本機喚醒與聲音辨識（草案）](adr/ADR-0003-local-wake-and-voice-recognition.md) | WK-00 交付的草案：取代 ADR-0001 的「沒有背景常駐辨識」、喚醒事件無法由核心驗證的對策、殘餘風險、gallery v2、sherpa-onnx 鎖 2.0.x（1.13.8 靜態連結 GPL 的 espeak-ng）與授權查核表；產品未實作 |
| [ADR-0004 鴨子的單張照片送雲端看圖（提案）](adr/ADR-0004-duck-single-photo-to-cloud.md) | 使用者開口要求時才拍、才送；Nous 不留照片；只用 ChatGPT 方案額度；OpenAI 端的訓練與保留規則 |
| [ADR-0005 鴨子在開發版有自己的記憶](adr/ADR-0005-duck-own-memory-keychain.md) | 和 Nous.app 是兩份；金鑰放 macOS 鑰匙圈；預設打開、保留「確認記住」 |
| [17 本機喚醒詞與家人音色辨認](17_Wake_Word_and_Speaker_Recognition_Plan_2026-10.md) | **喚醒詞已實作（旗標預設關閉）；聲音辨認 SP-01～SP-03a 已有程式**（2026-11-10 補記，原文寫「聲音辨認仍是規劃」：聲音登記、喚醒時認聲音、通話中辨認說話者（預設關閉）與聲音校準都已合併，門檻未校準，Mac 上只有 George 一人的部分試用，SP-03 後半未開始，見[目前實作與驗證](Current_Implementation_Status.md)）。規劃內容（2026-10-29；2026-10-31 喚醒詞改為 Hello Nous）：喚醒詞候選與推薦、引擎與講者模型的授權比較、常駐本機聆聽的隱私與收音指示、聲音註冊、臉聲融合、便利性限制不是授權、與 16 對齊的記憶人物規則；George 2026-10-29 已決定 9 項（含重開後自動恢復常駐聆聽、校準後可只憑聲音稱名問候） |
| [06 電子腦、語音與視線體驗](06_Ambient_Voice_Gaze_Experience.md) | 產品規則、呈現政策與行為要求；目標架構須與現況分開 |
| [07 開發與驗收計畫](07_Ambient_Implementation_and_Acceptance.md) | 正式契約、gate、驗收方法；規劃目錄不是現存程式目錄 |
| [10 遠距 UI](10_Distance_UI_18inch_2026-10.md) | 18 吋與遠距畫面規格，距離縮放已有原型實作，實機可讀性待驗 |
| [11 雙目鏡頭互動](11_Stereo_Camera_Interaction_2026-10.md) | 頭向、距離估計、停止手勢、三區指向及設定已實作；非眼動，雙目未校正 |
| [12 智慧家庭](12_SmartHome_Integration_Plan_2026-10.md) | H0、H1、H1b 有程式；部分家中口頭紀錄；H2–H4 待實作 |
| [18 App Integration Layer 與 Spotify/Pi 4 設計](18_App_Integration_Layer_and_Spotify_2026-11.md) | **AIL-1 起已有程式（旗標 `NOUS_AIL` 預設關閉）；Spotify 語音控制未實作**（2026-11-10 補記，原文寫「規劃／未實作」）：`server/integrations/` 的 Registry、Dispatcher 與政策，以及 AIL-2 家電 Facade、MAIL-1、CAL-1、LGTV-1／2、SP-1（只有 Soloist 健康檢查）等 Adapter 已合併，都只有 fixture 與 mock 驗證，沒有 Mac、Pi 或真實服務驗證；`app.spotify.*` 一律拒絕註冊，Spotify 語音控制待授權。設計內容：核心共用 Adapter/Tool Registry、Spotify 授權邊界、[Pi 4 Soloist 週末實驗](experiments/SPOTIFY_SOLOIST_WEEKEND_TEST_PLAN.md) |
| [19 Voice Command Relay：跨品牌語音命令中繼](19_Voice_Command_Relay_Design_2026-11.md) | **VCR-0、VCR-1（假輸出）與 VCR-2（Mac 實播）已有程式（旗標 `NOUS_VCR` 預設 off）**（2026-11-10 補記，原文寫「設計／未實作」）：只有 fixture 與 mock 驗證，Mac 實播未在真機執行，Pi 實播（VCR-3）未做，沒有辨識率數據；只有 Google Home Mini 的候選模板（待實測），見[目前實作與驗證](Current_Implementation_Status.md)。設計內容：Google／Siri／Alexa／小愛各自查命令模板，每台設備可選 TTS 模型／音色、量測辨識率；[分批實作](development/voice-command-relay-implementation-plan.md)與[實測表](experiments/VOICE_COMMAND_RELAY_TEST_PLAN.md) |
| [20 電視 Netflix 播指定節目](20_TV_Netflix_Playback_Plan_2026-11.md) | **規劃／未實作**：Netflix 送片的社群參數（待在 G3 實測）、找片沒有官方 API；建議做「給網址」加「本機片單」（LGTV-3），開到搜尋頁再評估 |
| [22 Nous 搬到 LG G3 電視（webOS）可行性評估](22_LG_G3_webOS_Port_Assessment_2026-11.md) | **評估中／未實作**（2026-11-09）：webOS 23 的 Web App 是 Chromium 94；官方沒有收音 API、鏡頭 API 已 deprecated，LG 論壇回覆 WebRTC 只給合作夥伴，所以電視當收音／鏡頭終端不可行（待實測）；建議先用 Pi 接電視 HDMI，並用[唯讀檢測頁](../terminals/webos/capability-check.html)做 G-0 實測 |
| [23 架構盤點與重整計畫](23_Architecture_Review_2026-11.md) | **提案、未動程式**（2026-11-09）：原型 241 個檔、66,887 行的模組地圖、六條資料流、85 條 HTTP 路由與 SSE 事件、設定檔與測試覆蓋；11 項架構問題附 file:line 與不改的代價；S0 加 14 步行為不變的小 PR 重整計畫，等 George 同意才開始搬移；數字見[量測紀錄](validation/architecture-review-2026-11-09.md)。2026-11-10 補記：PR #139 已於 2026-11-10 合併；George 同日同意 S1–S5（各自一個 PR）。S6–S14 仍等同意，S6 起沒有同意前不搬移程式。 |
| [24 能力總表與技能目錄](24_Capability_Catalog_and_Skills_2026-11.md) | **提案、未動程式**（2026-11-24）：借鏡 Omarchy 的指令總表與技能目錄，對照既有 AIL 登記表後提出 CAP（工具加上給人看的說明與例句、由登記表產生總表與語音指令表）與 SKL（只有文字、只能用總表上工具的技能）兩組批次；6 項待 George 決定 |

## 歷史藍圖與決策

| 文件 | 閱讀方式 |
|---|---|
| [01 完整技術藍圖](01_Complete_Technical_Blueprint.md) | 七模組目標架構與原 12 個月方案；不能當成目前能力表 |
| [02 OSS 元件對應](02_OSS_Component_Map.md) | 整合策略與當時選型；版本、價格、授權採用前另查 |
| [03 三個月路線](03_3Month_Accelerated_Roadmap.md) | 舊週級排程；不代表目前進度或承諾日期 |
| [04 生成式互動](04_Generative_Interaction_System.md) | 基礎互動設計；06–07 覆蓋舊常駐 Dashboard／側欄敘述 |
| [05 進度與下一步](05_Progress_and_Next_Steps.md) | 原始進度快照及需求演進 |
| [08 2026-10 匯總](08_Consolidation_and_Update_2026-10.md) | 2026-10-07 歷史現況、ADR 提案與舊排程；「當時尚無程式」不是今日現況 |

編號 09「Spoken Brief 交辦單」是既有 Project 外部文件參照，未隨 repo 提供。此索引沒有宣稱 repo 已包含該文件。

## 中英文版本與介面

每份文件頂端提供語言切換，新增或修改文件須依[雙語規範](BILINGUAL.md)同步兩版。[App／網頁語言支援](development/localization.md)說明切換、保存、英文指令與維護；[怎麼加一個 Adapter 或工具](development/adding-an-adapter.md)說明能力總表欄位與英文翻譯；[驗證紀錄](validation/bilingual-2026-10-26.md)區分程式／畫面證據與待實機事項。

## 執行、開發與證據

- [根目錄設定入口](../SETUP.md)、[原型操作說明](../prototype/ambient-shell/README.md)、[安裝指南](../prototype/ambient-shell/INSTALL.md)、[macOS 桌面指南](../prototype/ambient-shell/desktop/README.md)。
- [開發規則](../CLAUDE.md)、[Agent 工作流程](../AGENTS.zh-TW.md)、[pstack 指南](development/pstack.md)。
- [Companion Mode 分批實作計畫](development/companion-mode-implementation-plan.md)：CM-P1～P4、Agent 任務 Prompt、驗收與回報格式（尚未實作）。
- [對話模組設計](development/chatgpt-conversation-design.md)、[六區動畫](development/brain-regions.md)，各自說明所涵蓋批次。
- [驗證紀錄索引](validation/README.md)，區分 fixture、使用者口頭回報、本次程式測試與待實機事項。

目前實作以程式及對應驗證紀錄為準。產品規則以 CLAUDE.md、06–07 及明確日期的專題決定為依據；新功能評估不自動修改既有規則或讓 gate 通過。若新舊文件不一致，先核對其日期、作用範圍與證據，保留歷史內容並更正現況入口。
