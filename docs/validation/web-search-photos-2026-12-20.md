<!-- bilingual: source=zh-TW -->

> [繁體中文](web-search-photos-2026-12-20.md) | [English](web-search-photos-2026-12-20.en.md)

# 即時語音找照片與查詢結果的代表圖（2026-12-20）

George 2026-12-20 核准：語音查詢的結果以前只有文字。這批加上兩件事。

1. **使用者明確要照片時**（「幫我找黃金獵犬的照片」「show me pictures of…」）：新工具 `search_photos` 讓核心查 **Wikimedia Commons**（免費、不需要金鑰），回最多 6 張真實照片，畫面排成 3 欄 × 2 列的編號方格；助理說「找到 N 張」並問要放大第幾張，使用者說「第三張」就由既有的 `show_search_result` 放大那一張。
2. **一般上網查詢**（既有流程）：候選卡與重點畫面在來源頁有代表圖（`og:image`，沒有就 `twitter:image`）時一併顯示；沒有代表圖就不放圖，不找替代圖。

分支 `claude/web-search-photos`（基於 main）。

**證據層級：** 單元測試、FIXTURE 與無頭 Chromium 截圖（照片與查詢回應都是 **SIMULATED**，截圖裡的「照片」是腳本用 canvas 畫的色塊，不是真照片）。**真實的 Wikimedia Commons 結果、真實新聞網站的 `og:image` 覆蓋率，以及兩條路徑上模型是否照規則說話，都沒有驗證。**

## 1. 做了什麼

| 部分 | 內容 |
|---|---|
| 資料形狀 | `shared/photo-search.ts`：`SearchPhoto {n, title, author, license, source, pageUrl, imageId, width, height}`、`PhotoSearchResult {ok, query, photos}`；純函式 `parseCommonsPhotos`（Commons 回應 → 照片）、`extractPageImage`（HTML → 代表圖網址）、`plainText`／`decodeEntities`／`titleFromFileName`、`photoSearchToolOutput`／`photoPickToolOutput`（交回模型的內容）。`shared/web-search.ts` 的 `SearchCandidate` 多一個選用欄位 `image?: {id}`（核心的解析不填，頁面之後才補） |
| 照片來源 | `server/photo-search.ts`：`action=query&generator=search&gsrnamespace=6&gsrsearch=<q> filetype:bitmap&gsrlimit=12&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=1280&iiextmetadatafilter=Artist|LicenseShortName|ImageDescription|ObjectName`，帶 `User-Agent: Nous-prototype/0.1 (+https://github.com/pcpcchen-coder/AIOS)`（沒有個人信箱）。只留 mime 是 jpeg／png／webp／gif、原圖寬度至少 400 的檔案，依 generator 的 `index` 排序取前 6 張。標題取 `ObjectName`，沒有就 `ImageDescription`（都去掉 HTML、還原實體、最多 60 字），再沒有就用檔名（去掉 `File:` 與副檔名）；作者取 `Artist`（去掉 HTML、最多 40 字），沒有就是 `null`（畫面依介面語言顯示「作者不明」／"Unknown author"）；授權取 `LicenseShortName`，沒有就不寫。有 `query_en` 時先用英文查（Commons 的搜尋以英文最準），沒有結果才用原本的查詢詞；整段時限 15 秒。MediaWiki 回報錯誤時 HTTP 狀態仍是 200、錯誤放在 `{"error":{"code"}}`：`ratelimited`／`maxlag`／`readonly`／`internal_api_error*` 轉成 503「照片來源暫時無法使用」，其餘轉成 502「找照片失敗」，兩次查詢（英文與原查詢詞）都照這樣判，不會被當成「沒有找到照片」。讀回應內容時逾時算 504，不算「回應不是 JSON」 |
| 影像代理 | 頁面的 CSP 是 `img-src 'self' data: blob:`（`server/page-headers.ts`），外部圖片不能直接載入，所以新增 `server/image-proxy.ts` 與 `GET /api/realtime/image?id=<代號>`：核心把自己查到的圖片網址登記成隨機 128 bit 代號（最多 300 筆、30 分鐘過期；超過上限丟最久沒用到的那一筆，讀取會把它排到最後，但不延長 30 分鐘的過期時間），同一個網址重複登記回同一個代號，未知代號一律 404。取圖時限 10 秒、最多跟 3 次轉址、拒絕非 `image/*` 與 `image/svg+xml`、超過 8 MB 就中止；回應帶上游的 content type、`Cache-Control: private, max-age=1800` 與 `X-Content-Type-Options: nosniff` |
| 來源頁代表圖 | 語音回答不等代表圖：查詢結果回來時核心先把候選的來源頁網址登記起來，頁面顯示結果之後才逐則 `POST /api/realtime/page-image {url}`。核心只接受自己從查詢結果登記過的網址（其他 404），抓 HTML（時限 4 秒、最多讀 512 KB），取 `og:image`（`og:image:url`、`og:image:secure_url`）或 `twitter:image`（`twitter:image:src`）：屬性順序不拘（`content` 可以寫在 `property` 之前）、`property` 與 `name` 都認、相對網址依頁面網址解析、HTML 實體還原，找到就登記成代理代號回 `{id}`，否則 `{id: null}`。抓不到就不放圖（代表圖只是裝飾，不顯示錯誤）。每則平行抓；每一批結果有自己的序號，畫面上的空位子帶著 `data-search-results`，晚到的圖要序號與那一則的網址都對得上才填進去，抓圖期間換過查詢也不會把上一次的圖放到新結果上 |
| 新工具 | `search_photos {query, query_en?}`：**兩條路徑都有，而且不受有沒有 OPENAI_API_KEY 影響**（Commons 不需要金鑰），排在 `web_search` 之後。登記在 `REALTIME_TOOLS`、`HOST_TOOL_NAMES`、`HOST_TOOLS`、`HOST_TIMEOUT_MS`（15 秒＋2 秒回覆餘裕＝17 秒，最慢的工具仍是 `home_control` 62 秒）、`RealtimeToolName`、指令表 `ASK_THE_AI` 與能力總表 `HOST_TOOL_CATALOG`（`domain: visual`）。共用執行器 `executeRealtimeTool` 新分支 |
| `show_search_result` 的改變 | 現在也挑照片：`index` 上限由 3 改成 6（說明寫「查詢結果 1 到 3；照片 1 到 6」），而且**不再只在能上網查詢時提供**（照片不需要金鑰）。目前是查詢候選時，4 到 6 由畫面狀態回「沒有這一則」；目前是照片方格時，1 到 6 都可以 |
| 規則 | 新的 `PHOTO_SEARCH_RULE`（兩條路徑共用，一律加）：照片／圖片／長什麼樣子／pictures／photos 的請求用 `search_photos`，不要用 `web_search`；結果回來說「找到 N 張」並問要放大第幾張；選定後用一句話說標題與作者（`author` 是 `null` 時說作者不明），不念授權或網址。**規則明說模型看不到圖片內容、不能描述照片裡有什麼**；`ok` 是 `false` 時照 `error` 說，不改用其他工具補圖。ChatGPT 方案路徑的語音層說明多一條交辦「找照片」，以及「交辦結果是照片時只說張數與標題作者」 |
| 畫面狀態 | `src/search-panel.ts` 的 `SearchPanel` 多兩個模式：`photos`（方格）與 `photo`（放大）。控制器原本的 `candidates` 陣列改成「目前可以選的結果」（候選或照片二選一），所以 `show_search_result` 的編號指哪一種由狀態決定。方格和候選列表一樣**不自動收起**（等使用者挑、說「收起」、下一次查詢或通話結束）；放大的照片用和念重點一樣的收起規則（同一個 `search_close_s` 設定、播放結束後倒數、只在待命時才有 15 秒保底），但沒有跟讀亮起。request id 綁使用者那一句話、revision 重畫 key、確認卡開著時不換畫面等規則都沿用 |
| 畫面 | `.surface--search-photos`：3 欄 × 2 列，每格 88 px 編號圓標（和候選卡同一個 `--badge` token）疊在左上角，`data-selectable`（只指向，不觸發），`alt` 是標題，方格下面是作者（Meta 字級）。方格在 1080p 的安全區內兩列都看得到：方格就是格子本身的大小，照片以 `object-fit: contain` 完整顯示，深色底當上下或左右的留白（不裁切；找來的照片有直式也有橫式）。放大：照片佔走卡片剩下的高度（高度寫成 vh，放不下時由 flex 縮小），同樣 `object-fit: contain`，下面是 Title 字級的標題與一行「作者 · 授權 · Wikimedia Commons」。候選卡的代表圖是標題左邊的小圖（1080p 約 160 px 寬），重點畫面的代表圖在右邊（最多 40% 寬、最高 26vh）。視窗寬度小於 800 px 時方格改成 2 欄、重點畫面的圖改成放在下面 |
| 誠實 | 只顯示真的抓回來的圖，沒有任何 AI 生成或示意圖。某一格載入失敗時那一格顯示固定句「照片載入失敗」／"Photo failed to load"（其他格照常）；一張都沒找到時是失敗畫面「沒有找到照片」；Commons 回 429（Wikimedia 的速率限制）或 5xx 時是「照片來源暫時無法使用」；逾時是「找照片逾時，請稍後再問一次」，未啟用是「找照片目前不可用」，其他失敗是「找照片失敗」——都是照片自己的固定句，不借用上網查詢的句子（失敗的是找照片，不是上網查詢）。連不上本機核心兩種查詢共用同一句。代表圖抓不到時只是沒有圖，不顯示錯誤 |
| 中英文 | 新介面字（含 `aria-label`）、指令表兩列與能力總表的 summary／例句都有英文；測試確認英文介面沒有漢字 |

## 2. 限制與已知取捨

- **模型看不到照片。** 規則只要求它說張數、標題與作者。模型若自己描述畫面內容，那是它編的；這批只用指示約束，沒有辦法強制。
- **Commons 的中文查詢命中率較低**，所以工具請模型填 `query_en`。模型沒填而中文查不到時，結果就是「沒有找到照片」。
- **這個雲端容器被 Wikimedia 以 429 擋下**，所以所有 Commons 回應都是 FIXTURE，沒有打過真實 API。真實結果（標題品質、作者欄的格式、授權字串）要在家裡的機器上看。
- **代理只認核心自己發出去的代號**（隨機 128 bit、300 筆、30 分鐘），頁面不能拿它當成任意網路請求的跳板。但代理本身沒有主機白名單，也沒有擋私有網段：只要網址是核心自己從 Commons 的回應或來源頁的 `og:image` 取得的，代理就會去抓，包含指向區域網路或 `127.0.0.1`、`192.168.x.x` 這類位址的網址（上游的回應必須是 `image/*` 而且不是 SVG，才會回給頁面）。這是刻意的取捨：目前只在家裡使用，功能便利性優先，沒有加網路限制（2026-10-31 使用者指示）。
- 方格在 1080p 的可用高度裡，每一格大約是 516 × 200 CSS px（約 2.6:1；照片畫面比其他查詢畫面往上多用 6vh 高度）。照片完整顯示不裁切，所以 4:3 的照片大約是 267 × 200、直式的大約是 133 × 200，兩側留深色邊；放大的那一張可用高度大約是 400 px。18 吋螢幕 2 m 的實際可讀性沒有量測，這個尺寸是否夠看也還沒有在真機上確認。
- 代表圖現在是三則平行抓（每則時限 4 秒），語音回答不等它；同一次查詢最慢仍要等最慢的那一則，大約 4 秒。
- **核心不快取抓回來的圖**：`Cache-Control: private, max-age=1800` 只讓瀏覽器自己快取，重新整理或換一台裝置時每一張圖都會再向上游抓一次；`POST /api/realtime/page-image` 也不快取，同一個來源頁再查一次就再抓一次 HTML。
- **`POST /api/realtime/search-photos` 不需要工作階段憑證**（上網查詢在 ChatGPT 方案路徑與帶記憶的 API key 通話會帶工作階段憑證）：本機核心上的任何頁面都能請它去查 Commons。Commons 不需要金鑰，所以這裡沒有金鑰外洩的問題，但也沒有速率上的保護。
- 讀來源頁 HTML 時以串流解碼、讀滿 512 KB 就停，中間沒有做最後的 flush：剛好跨在切點上的多位元組字元會被丟掉。`og:image` 都在 `<head>`，目前沒有影響。
- 窄視窗（小於 800 px）改成 2 欄，但列的樣板仍是 2 列，所以 6 張照片會多出一列由內容決定高度的第三列。這個版面沒有截圖驗證。

## 3. 測試

| 指令（`prototype/ambient-shell`） | 結果 |
|---|---|
| `npx tsc --noEmit` | 通過 |
| `npx vitest run` | 195 個檔案；3,821 項通過、5 項略過 |
| `npx vite build` | 通過 |
| `node --check desktop/main.mjs` | 通過 |
| repo 根目錄 `node scripts/verify-aios.mjs` | PASS |
| repo 根目錄 `node scripts/check-bilingual-docs.mjs` | 通過 |

新增的測試檔（檔名與測試名都標 FIXTURE）：

- `tests/photo-search.test.ts`（24 項）：Commons 查詢網址的參數；解析（`Artist`／`ImageDescription` 裡的 HTML 與實體、沒有 `extmetadata`、SVG 與其他格式與太小的圖被丟掉、依 `index` 排序取前 6、壞掉的回應回空陣列）；核心查詢（先英文後原文、沒有結果不是錯誤、429 與 5xx 都是 503「照片來源暫時無法使用」、連線中斷 503、中止 504、空查詢被擋）；`og:image` 的各種情況（優先序、屬性順序、`name` 與 `property`、相對與協定相對網址、實體、沒有或非 http(s) 回 null）；交回模型的內容（張數、看不到圖的提醒、畫面沒有顯示時的說法、沒有照片時 `ok:false`、選定後不含 `imageId`）；HTTP 200 加 `{"error":{code}}` 的分類（`ratelimited`／`maxlag`／`readonly`／`internal_api_error*` 是 503，其餘是 502，成功的回應沒有 `error`）、英文查詢詞那一次就報錯不會再查原查詢詞、讀內容逾時算 504。
- `tests/image-proxy.test.ts`（14 項）：代號格式、未知與過期 404、超過上限丟最久沒用到的（最近讀過的留著）、讀取不延長 30 分鐘的過期時間、同一個網址回同一個代號；來源頁網址的比對；上游 content type 原樣交回；非圖片、SVG、沒有 content type 都拒絕；宣告長度與實際串流都在 8 MB 中止；最多 3 次轉址與轉址迴圈；上游 5xx 與連不上；代表圖只抓登記過的網址、抓到 `og:image` 後代理拿得到那張圖、沒有代表圖或不是 HTML 或 5xx 都回 null。上游是本機起的 HTTP 伺服器，不連外部網站。
- `tests/photo-panel.test.ts`（23 項）：兩條路徑都有 `search_photos`（有沒有金鑰都有）、參數、名單只出現一次、時限不抬高最慢的工具、總表鍵與 `ASK_THE_AI` 一致；規則進了兩條路徑的說明、語音層會交辦找照片、規則明說看不到圖；執行器（查詢詞與英文查詢詞、沒有英文時是 `null`、缺查詢內容、頁面沒有這個 callback）；`show_search_result` 在照片方格接受 1 到 6、在三則候選仍只接受 1 到 3；方格不自動收起、放大的照片依 `search_close_s` 收起、15 秒保底只在待命時；沒有照片時不顯示方格；代表圖記在結果裡、選定後仍帶著；錯誤分類；畫面（6 格、編號圓標與 `aria-label`、`alt`、代理網址、作者與「作者不明」、載入失敗的固定句、放大的標題與「作者 · 授權 · Wikimedia Commons」、候選卡與重點畫面的空位子與填好的圖、英文介面沒有漢字）；代表圖的批次序號（下一次查詢回來後，上一次的圖不會填到新結果上，序號對但網址不對也不收）、畫面上的空位子帶著序號且 `applySearchImage` 只填同一批的位子；照片失敗的固定句不含「上網查詢」；`PHOTO_ERRORS` 只有 `outOfRange` 一個鍵。

既有測試依新工具更新：`tests/realtime-tool-names.test.ts` 的六份名單各加一個名稱並重錄 snapshot；`tests/web-search-picker.test.ts` 的 `show_search_result` 位置、範圍與「沒有金鑰也有」；`tests/realtime-bridge.test.ts` 與 `tests/apikey-route.test.ts` 的工具順序與基準快照重建（基準檔本身沒有改，照既有做法把這次的改變插進去：工具 `search_photos` 與 `show_search_result` 接在 `web_search` 之後、規則 `PHOTO_SEARCH_RULE` 接在上網的兩行之後）；`tests/fixtures/model-tools.baseline.json` 與 `commands-page.baseline.json` 用 `scripts/write-model-tools-baseline.ts` 重新產生（刻意改變模型看到的工具表）。`tests/commands-from-catalog.test.ts` 的 CAP-2 前基準仍是原檔：比對前把這次新增的 `search_photos` 與改寫過的 `show_search_result` 兩列拿掉，其餘各列仍逐字相同。

## 4. 截圖（全部 SIMULATED）

`node scripts/verify-search-panel-browser.mjs`（先 `npx vite build`；Playwright 不在專案依賴時用 `PLAYWRIGHT_MODULE` 指向已安裝的 `index.mjs`）在建置後的真實頁面上，以 `page.route` 回 SIMULATED 的查詢與照片結果、直接呼叫頁面的 realtime callbacks，1920 × 1080、deviceScaleFactor 2。**方格裡的「照片」是腳本用 canvas 畫的純色塊，上面寫著 SIMULATED 與編號，不是任何真實照片。**這些色塊刻意用不同形狀（800 × 600 的 4:3、1280 × 540 的寬幅、600 × 900 的直式、1000 × 1000 的正方形、1600 × 900），截圖才看得到真實的留白情況。

| 檔案 | 內容 |
|---|---|
| [`photos-grid.zh-TW.png`](../screenshots/web-search-photos/photos-grid.zh-TW.png) | 6 張照片的 3×2 方格：各種比例都完整顯示、兩側留深色邊（第 4 張「作者不明」） |
| [`photos-grid-one-failed-tile.zh-TW.png`](../screenshots/web-search-photos/photos-grid-one-failed-tile.zh-TW.png) | 第 2 格的圖載入失敗：顯示「照片載入失敗」，其他 5 格照常 |
| [`photo-enlarged.zh-TW.png`](../screenshots/web-search-photos/photo-enlarged.zh-TW.png) | 放大第 3 張（固定圖裡的直式）：整張看得到，下面是標題與「作者 · 授權 · Wikimedia Commons」 |
| [`photos-none.zh-TW.png`](../screenshots/web-search-photos/photos-none.zh-TW.png) | 一張都沒找到：失敗畫面「沒有找到照片」 |
| [`search-candidates-thumbnails.zh-TW.png`](../screenshots/web-search-photos/search-candidates-thumbnails.zh-TW.png) | 一般查詢的 3 則候選，各帶來源頁代表圖的小圖 |
| [`search-reading-image.zh-TW.png`](../screenshots/web-search-photos/search-reading-image.zh-TW.png) | 重點畫面右邊的代表圖 |
| [`photos-grid-one-failed-tile.en.png`](../screenshots/web-search-photos/photos-grid-one-failed-tile.en.png) | 英文介面的方格（"Photo failed to load"、"Unknown author"） |
| [`photo-enlarged.en.png`](../screenshots/web-search-photos/photo-enlarged.en.png) | 英文介面的放大照片（"By … · CC BY-SA 4.0 · Wikimedia Commons"） |

同一支腳本也確認：方格的 6 格都帶 `data-selectable`、只有被擋下的那一格有 `is-failed`，以及既有的查詢結果截圖仍照常產生。另外量測每一格的照片（報告的 `photoFit`）：computed `object-fit` 是 `contain`、圖的版面框完整落在方格內、圖真的解碼成功（`naturalWidth` 大於 0），而且這批固定圖裡一定有一張直式與一張 4:3，截圖才誠實呈現留白。放大的那一張同樣量測，並比對圖的版面框有沒有被外框切掉。量到的實際尺寸：方格 516 × 200 CSS px，4:3 的照片顯示 267 × 200、直式顯示 133 × 200；放大的外框 1604 × 400，直式照片顯示 266 × 400（英文介面因字寬略有不同：方格 516 × 205、放大外框 1604 × 411）。

## 5. 沒有驗證的事

- **真實的 Wikimedia Commons 結果。** 這個雲端容器被 Wikimedia 以 429 擋下，所有 Commons 回應都是 FIXTURE。真實查詢的命中率、標題與作者欄的實際內容、縮圖網址的穩定度都要在家裡的機器上看。
- **真實新聞網站的 `og:image` 覆蓋率與可取得性**（是否有代表圖、是否擋機器人、圖片大小與時間）。
- **兩條路徑上模型是否照規則說話**：照片請求是否真的用 `search_photos` 而不是 `web_search`、是否只說張數與標題作者、會不會自己描述看不到的畫面內容。
- 18 吋螢幕 2 m 看 6 張方格的實際可讀性與 Mac 小視窗的版面（截圖只有 1920 × 1080）。
- 真實照片的載入時間（Commons 的 1280 px 縮圖經本機代理）與方格同時載 6 張的表現。
- 平行抓代表圖在真實網站上的實際延遲與成功率。

## 6. 審查後的修正（2026-12-20）

獨立審查在這個分支上找到下面幾項，已在同一批修掉，每一項都有對應的行為測試。

| 項目 | 問題 | 修法 |
|---|---|---|
| H1 | 代表圖會串批：`fillSourceImages` 只看通話的 epoch（通話結束才加一），又只用編號比對，所以抓圖期間使用者再問一次時，第一次查詢的 `og:image` 會被填到第二次查詢同編號的那一則上 | 每一批結果有自己的序號；每個 await 之後重新核對序號，並且要那一則的網址也相同才收下。畫面上的空位子帶著 `data-search-results`，`applySearchImage` 只填同序號的位子。晚到的結果已經擋得住，所以三則改成平行抓 |
| M1 | 1080p 下方格大約是 3:1，`object-fit: cover` 把真實照片裁掉一大半 | 方格就是格子本身的大小，照片改 `object-fit: contain` 加深色底（留白）。驗證時發現放大的那一張也會被切（`max-height: min(68vh, 100%)` 的百分比在高度不確定的容器裡不成立，900 px 高的直式圖被外框 `overflow: hidden` 切掉），一併改成照片填滿那一塊再 `contain`。截圖腳本新增量測與斷言，固定圖也補上直式與寬幅 |
| M2 | MediaWiki 回報錯誤時 HTTP 仍是 200、錯誤在 `{"error":{code}}`，核心當成沒有照片，畫面說「沒有找到照片」 | 解析後先看 `payload.error`：`ratelimited`／`maxlag`／`readonly`／`internal_api_error*` 回 503「照片來源暫時無法使用」，其餘回 502「找照片失敗」。英文查詢與原查詢詞兩次都適用 |
| L1 | 找照片失敗時畫面顯示上網查詢的句子 | 逾時、未啟用與其他失敗各有照片自己的固定句（中英文都有） |
| L2 | `PHOTO_ERRORS.none`（「還沒有照片結果」）沒有用到 | 刪掉。一張都沒有時走的是「沒有找到照片」的失敗畫面，控制器不會留下空的照片結果，所以那個狀態不會發生；「還沒有結果」只留 `SEARCH_ERRORS.none` 一種說法，對兩種查詢都是對的 |
| L4 | 讀回應內容時逾時被歸成「回應不是 JSON」（502） | catch 裡先看 `signal.aborted`，是的話回 504 逾時 |
| L7 | 註解寫 LRU，但 `get()` 不會把讀過的排到後面；同一個網址重複登記會一直發新代號 | `get()` 讀到就排到最後（過期時間仍從登記算，不因讀取延長）；同一個網址回同一個代號 |
| M3 | 代理沒有主機白名單，可以抓到區域網路的位址 | 依 2026-10-31 的指示（家用、功能便利性優先）**不加網路限制**，只在上面的限制一節照實寫清楚可觸及的範圍 |
