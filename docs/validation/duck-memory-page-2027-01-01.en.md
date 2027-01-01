<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-page-2027-01-01.md) | [English](duck-memory-page-2027-01-01.en.md)

# DUCK-MEM-6 validation: the duck's memory management page (/duck-memory)

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-page` (stacked on [DUCK-MEM-5](duck-own-memory-2027-01-01.en.md)). Decisions are in [ADR-0005](../adr/ADR-0005-duck-own-memory-keychain.en.md).

**Validation level: unit tests, local wiring tests and a headless browser (run on a Mac).** The memory contents, key and accounts are synthetic; the login keychain was not touched, and this has never been connected to the real duck.

## What changed

- A new page, `/duck-memory`: list, forget one item, forget everything, switch memory on and off, and allow the signed-in ChatGPT account. When the duck has no memory of its own, the page and the API both return 404.
- Reading and changing need this start's key, as on the [place names page](duck-places-page-2026-12-24.en.md). The full address is in `duck-memory-page.url` in the config directory (0600).
- "Forget all" needs confirmation on the page and deletes only when the number matches what the user saw.
- The page does not show account IDs; contents and the key are not logged.
- The duck used to send people to 「Mac 的 Nous『記憶…』」 (a menu in Nous on the Mac), which the development build does not have; it now says 「Mac 的記憶管理」 (memory management on the Mac). When a new account has not been allowed yet, it says 「現在登入的帳號還沒允許用記憶，要在 Mac 的記憶管理允許」 (the signed-in account is not allowed to use memory yet; allow it in memory management on the Mac). Only calls on the duck speak these sentences; the text shown in Nous.app is unchanged.

## Results

| Test | Result |
|---|---|
| `tests/duck-memory-page.test.ts` (8 tests): list, forget, nothing deleted when the number differs, no forget-all from elsewhere, on and off, another account, key unavailable, malformed requests, the key, and complete English text | Passed |
| `tests/duck-memory-wiring.test.ts`: 403 without the key and from another site; switching off on the page reaches the duck's settings page at once; 404 with the flag off | Passed |
| Headless browser: cancelling deletes nothing, forget one, switch off, forget all, switch to English, no sideways scrolling at phone width (375 px), allow the account, and no contents without the key | Passed |

## Not verified yet

1. Opening this page with the real key from the keychain, and what happens when the keychain shows a window.
2. Something remembered next to the duck appearing in the list.
