<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-see-mail-2026-12-27.md) | [English](duck-see-mail-2026-12-27.en.md)

# 送給模型的照片寄一份給自己

日期：2026-12-27，Asia/Taipei。分支：`claude/duck-see-mail`（基於 main `7668c46`）。決定見 [ADR-0004 §7](../adr/ADR-0004-duck-single-photo-to-cloud.md)。

**還沒有真的寄過信。** 旗標 `NOUS_DUCK_SEE_MAIL` 預設關，另需 `NOUS_DUCK_SEE=on`。

## 做了什麼

- **什麼時候寄**：照片的請求真的送往模型的那一刻，同時寄出副本。沒送模型（沒有登入、不是照片、先中止）就不寄；送了但沒看成，照樣寄。
- **寄什麼**：拍照時間加照片。沒有問題，也沒有模型的回答。模擬的照片標「（模擬）」。
- **寄給誰**：只有本機設定的那個地址，寄件人與收件人相同。模型沒有任何參數可以改。
- **不留副本**：用記憶體裡那一份，不寫檔。寄不出去就沒有了，不重寄。
- **不擋問答**：寄信在背景做。答案好了而信還沒有結果時，最多等 1.5 秒。

| 寄信結果 | 鴨子怎麼說 |
|---|---|
| Gmail 收下 | 不多說 |
| 確定沒寄出 | 照實說沒寄到；密碼不對或還沒設定好會說原因 |
| 信送完才斷線，或答案好了還沒有結果 | 說還不確定 |

log 每張只有一行結果（例如 `鴨子：照片副本寄信 sent`），沒有地址、密碼或伺服器的文字。

## 做法的比較

| | Gmail SMTP＋應用程式密碼（採用） | macOS 郵件 App 代寄 | Gmail API 或 `gog` 授權 |
|---|---|---|---|
| 要裝東西 | 不用 | 不用 | API 不用；`gog` 要裝 |
| 使用者要做 | 產生密碼、放進鑰匙圈 | 登入郵件 App、允許 Nous 控制它 | 建 Google Cloud 專案、設同意畫面、授權 |
| 憑證放哪裡 | macOS 鑰匙圈 | 郵件 App 自己管 | 權杖要另外保存（`gog` 放鑰匙圈） |
| 照片要先存檔 | 不用 | **要**：附件只收檔案路徑 | 不用 |
| 知道寄出了沒 | 知道 Gmail 收下了沒 | 只知道交給了郵件 App | 知道 |
| 憑證的權限 | **比只寄信大**：可以用在整個信箱 | 不經過 Nous | 可以只限寄信 |
| 會失效的情況 | 改 Google 密碼就失效 | 帳號登出 | 專案在「測試」狀態時，授權 7 天到期；改密碼也會失效 |

郵件 App 要先把照片寫進磁碟，違反「不寫檔」，所以不用。Gmail API 的權限最小，但設定步驟最多，測試狀態每 7 天要重新授權。Google 不建議一般情況使用應用程式密碼；這裡選它，是因為步驟最少，而且隨時可以在 Google 帳戶單獨撤銷。

來源：[應用程式密碼](https://support.google.com/accounts/answer/185833)、[OAuth 權杖期限](https://developers.google.com/identity/protocols/oauth2)、[Gmail API 權限](https://developers.google.com/workspace/gmail/api/auth/scopes)、[gog 寄信指令](https://github.com/steipete/gogcli/blob/main/docs/commands/gog-gmail-send.md)。

## 使用者要做的設定

1. Google 帳戶要先開兩步驟驗證，再到 `https://myaccount.google.com/apppasswords` 產生一組應用程式密碼。
2. 在這台 Mac 的終端機執行下面這行，把地址換成自己的。它會問密碼，貼上剛才那組；畫面不會顯示。

   ```bash
   security add-generic-password -U -s nous-duck-photo-mail -a 'you@example.com' -w
   ```

3. 在 Nous 設定目錄放 `duck/photo-mail.json`，內容是 `{ "address": "you@example.com" }`，地址和上一步相同。
4. 設 `NOUS_DUCK_SEE_MAIL=on` 並重啟 Nous。

要停用：關掉旗標並重啟，或在 Google 帳戶撤銷那組密碼。

## 要知道的事

- 照片會留在信箱裡，直到自己刪掉；Google 也會經手。
- 用這種方式放進鑰匙圈的密碼，同一個 Mac 帳號執行的其他程式也可以用 `security` 讀到。
- 寄信途中 Nous 關掉或重啟，那一封就沒了，也不會補寄。

## 驗證

驗證層級：**單元測試**，對本機的假寄信伺服器、假的看圖後端與 mock 鴨子，照片是合成位元組。涵蓋：照片位元組寄出後一模一樣、收件人只有自己、各種失敗與不確定、送了模型才寄、失敗不擋問答、通話結束後照樣寄完、不留檔案。

另外從這台 Mac 連到 Gmail 的寄信伺服器打過招呼：憑證驗證通過，也支援程式用的登入方式。沒有登入，也沒有寄信。

## 沒有驗證

- 沒有真的登入 Gmail、沒有寄過任何一封信（合成圖也沒有），不知道會不會被歸到垃圾信。
- 沒有實際從鑰匙圈讀過密碼，也沒試過由背景服務啟動的 Nous 讀不讀得到。
- 沒有在通話裡聽過寄信失敗時的說法。
