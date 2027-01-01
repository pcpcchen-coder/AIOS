<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-switches-2027-01-01.md) | [English](duck-memory-switches-2027-01-01.en.md)

# DUCK-MEM-4 驗證：鴨子設定頁的記憶開關

日期：2027-01-01，Asia/Taipei。分支：`claude/duck-memory-switches`（疊在 [DUCK-MEM-3](duck-memory-default-on-2027-01-01.md) 之上）。

**驗證層級：單元測試與本機接線測試（Mac 上跑）。** 接線測試用真的 `startNous`、duck-link hub 與 `MemoryService`；鴨子是 `MockDuck`（fixture），加密盒是假的。沒有真的語音模型、沒有接過真的鴨子。

## 為什麼改

使用者 2027-01-01 要求記憶的設定放上鴨子設定頁、預設打開。鴨子端（Open_Duck_Mini）用選填的 `hello.memory` 送兩個開關；這一批讓 Nous 照著做，並回報結果給設定頁顯示。

## 行為

| 開關 | 關掉時 |
|---|---|
| 在鴨子旁邊使用記憶（`use`） | 立刻停用，帶著記憶的通話撤銷後重建。說「記住…」會念「沒有記住：鴨子的設定頁把記憶關掉了…」。已經記住的不刪；重新打開後從下一次喚醒開始 |
| 可以用說的記住（`write`） | 不能新增或更正，並念出原因；查詢與「忘記…」照常 |

- 兩個開關只管鴨子的通話，Mac 上打字與通話不受影響。
- 鴨子沒有送這個欄位（舊版）時，兩項都當作開，Nous 的 `hello` 也不帶 `memory`。
- 斷線後沿用最後一次收到的值。Nous 重啟後、鴨子還沒連上前，當作開。
- 問句念完之後才關掉開關，再說「確認記住」不會保存，會念出原因。

Nous 在自己的 `hello.memory` 回報套用的值與 `status`，有變就重送：

| `status` | 意思 |
|---|---|
| `ready` | 可以用（全家共用的記憶已同意給至少一條語音路徑） |
| `no_layer` | 這個 Nous 沒有記憶層（`npm start`） |
| `route_off` | `NOUS_DUCK_MEMORY=off` |
| `not_setup`／`disabled` | 記憶還沒設定／總開關關著 |
| `no_account`／`no_consent` | 語音服務沒有帳號／還沒同意 |
| `route_disabled`／`unavailable` | 語音路徑的記憶這次執行被停用／打不開記憶檔或金鑰 |

鴨子送了這個欄位、而且記憶上次是開著時，Nous 在鴨子連上時就先開記憶檔，狀態才報得準。沒開過記憶的不碰金鑰。

**這次沒有替 `npm start` 的 Nous 加記憶層。** 那台會回報 `no_layer`，鴨子還是記不住。

## 測試

- `tests/duck-memory-people.test.ts`：兩個開關在通話中、問句之後切換的結果；念出的原因；模型自稱記住時的更正；`duckStatus`。
- `tests/duck-memory-hello.test.ts`：`startNous` 從 `not_setup`、`no_consent` 到 `ready` 的回報；重啟後的狀態；`no_layer`、`route_off`；舊版鴨子。

全套結果見 PR 說明。

## 還沒做

1. 替 `npm start` 的 Nous 加記憶層。
2. 更新並重啟鴨子連的 Nous、更新鴨子，都要使用者當場同意。
3. 在真的鴨子旁邊切換開關，確認設定頁顯示與說話的結果。
4. `shared/duck-link.v0.schema.json` 只加了 `memory` 這一段；鴨子端其他較新的欄位（例如投影）還沒同步。
