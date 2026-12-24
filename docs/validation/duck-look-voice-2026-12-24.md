<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-look-voice-2026-12-24.md) | [English](duck-look-voice-2026-12-24.en.md)

# DUCK-10 驗證：用說的轉頭（向右看、抬頭…），以及轉不動時怎麼說

日期：2026-12-24，Asia/Taipei。分支：`claude/duck-look-voice`（基於 main `b11baae`）。設計在 Open_Duck_Mini 的 ADR-0034（批 1）。

## 起因

使用者說轉頭常失敗：「有時候鴨子會說他沒有頭...有時候說好但沒轉...」。使用者另外決定：「向右看」是**鴨子自己的右邊**。

## 做了什麼

- **方向參數**：`app.duck.look` 多了 `direction`（left／right／up／down／center）、`amount`（a_little／normal／max）和 `degrees`，換算成絕對弧度在 Nous 端做（`server/duck/look.ts`，新檔）。右＝負的 `head_yaw`。原本的弧度參數保留，兩種擇一。
  - 左右 15°／30°／45°，上下 8°／15°／20°。左右這組是使用者 2026-12-24 的決定，上下是建議值（頭往上最多約 17°）；都**未在實機校準**。要改就改 `LOOK_AMOUNT_DEG`、`LOOK_PITCH_DEG`。
- **單純的方向改走 `look`**：原本的規則叫模型優先用具名動作（例如 `look_right`），但 duckd 內建的那幾個動作只停 2 秒就回正。點頭、搖頭、歪頭和使用者自己設定的動作照舊走 `gesture`。
- **頭不能動時說出真正的原因**，不再說「沒有這項能力（硬體沒裝）」：
  - 一律直接送出，由鴨子回答能不能動。鴨子的狀態每秒才一則，憑手上的狀態先拒絕，對話剛開始時容易誤判。
  - 休息時段、正在放下、還沒出力、「對話時讓頭出力」關著：各有一句。
  - 還沒出力時最多等 3 秒，下一則狀態說頭能動了就再送一次。
- **沒到位不算完成**：讀回時還沒到位改成 `unconfirmed`（原本是 `confirmed`）。被夾限時說只轉到幾度（`data.applied_deg`）；指令送出時頭就已經在那裡（用鴨子收到指令後回的第一則狀態判斷，不用手上那則最多舊 1 秒的），就說已經轉到底了。
- **`ttl` 照要轉的距離算**：原本固定 2 秒，轉大角度時頭會停在半路。
- **停留秒數**：`data.hold_s`。鴨子有回報就用它的，沒有就照 duckd 現況估，並標 `hold_estimated`。
- **`mission_id` 檢查**：`mission_status`／`cancel_mission` 只接受鴨子回報過的編號；其他的在 Nous 端拒絕，不送到鴨子。

沒有開 `NOUS_DUCK` 時，這些工具與規則都不存在。

## 驗證

- `tests/duck-look-voice.test.ts`（新檔）加上既有的鴨子測試：對 **mock 鴨子**。
- 模型看到的工具基準檔（`model-tools.baseline.json`）重新產生，差異只有 `app__duck__look`。

## 沒有驗證的

- **沒有實機、沒有真的語音模型**：模型會不會照說明選對參數，還沒試過。
- 鴨子的原因字串是照 Open_Duck_Mini v2 的 duckd 程式比對的；那邊改字串，這裡就會退回一句通用的「頭現在不能動」。之後改讀協定的 `ack.cause`（Open_Duck_Mini #330）。
- **轉到位約 3 秒後頭仍會被鴨子拉回，而且可能只能轉 15°**：這兩點要等新版 duckd（停 10 秒、對話中到 ±45°）。
