# 鴨子只播不收的一句話（DUCK-12，試播）

[English](duck-speak-only-2026-12-25.en.md)

日期：2026-12-25。旗標：`NOUS_DUCK_SPEAK_ONLY=trial`（預設 `off`，另需 `NOUS_DUCK=on`）。依據：Open_Duck_Mini ADR-0036 §3.4 作法 A。

## 做了什麼

- 核心請鴨子終端的頁面開一條只收聲音的連線，念一句話，念完就掛斷。頁面不開麥克風、不加音軌。
- 核心收到 offer 先檢查：要剛好一段音訊、明寫 `a=recvonly`、沒有宣告音源。不符合就拒絕，不往上游送。
- 這條路不帶記憶、工具、問候，也不改用 API key 計費。模型要交辦時不理。句子不寫進 log。
- 連上之後先不開喇叭。核心可以在這裡問鴨子讓不讓說（`grant`）；不讓就直接掛斷，不出聲。
- 頁面聽到聲音、又安靜 1 秒，就停播、關連線、回報。出錯不會用瀏覽器語音念出來。
- 一般通話開始時，這條路馬上讓開。通話中不會開始。
- 結果有三種：`done`（頁面播出聲音、也停了）、`unknown`（句子送出之後才出問題，可能已經出聲）、`not_spoken`（句子沒有送出）。

目前只有試播會用到，念固定的「起床了」，沒有人名。叫人起床時說名字還沒做，要等 duck-link 的協定。

## 驗證

| 層級 | 內容 | 結果 |
|---|---|---|
| 單元測試 | `tests/duck-speak-only.test.ts`：offer 檢查、頁面、核心、假的上游、旗標關閉時三條路徑都是 404 | 通過 |
| 無頭瀏覽器 | `scripts/verify-duck-speak-only-browser.mjs`：真的建置頁面、真的核心、真的 WebRTC；上游是同一台機器上的另一個頁面 | 通過 |

瀏覽器檢查的數字：`getUserMedia` 要麥克風 0 次、`addTrack` 0 次、送出的音訊封包 0、模型那一端收到 0。同一頁接著開一般通話當對照，同樣的計數器看得到麥克風，也看得到送出的封包。

執行方式（先 `npx vite build`，`PLAYWRIGHT_MODULE` 可以指定 playwright 的位置）：

```bash
node scripts/verify-duck-speak-only-browser.mjs
```

## 還不知道的事

- **上游接不接受只收的連線**：沒有打過真的通話。不接受的話，備案是送程式產生的靜音，同樣不開麥克風。
- 模型會不會照念、連上要多久：都沒有量過。
- Chromium 停播之後，會把音效卡再留約 5 秒（讀 Chromium 原始碼得知）。頁面回報停播，不等於鴨子的本機聲音馬上播得出來。
- 沒有上 Pi，沒有用 `fuser` 看過收音裝置。

## 試播怎麼做

會用到使用者的 ChatGPT 方案和真的語音模型，所以要使用者在場、同意那一次才做。核心要用上面的旗標啟動，鴨子的頁面要連著，而且之前同意過即時語音。

```bash
curl -s -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8791/api/duck/speak/trial
```

同時在 Pi 上看 `/dev/snd/` 的收音裝置有沒有被 Chromium 打開，再用一通正常通話對照。
