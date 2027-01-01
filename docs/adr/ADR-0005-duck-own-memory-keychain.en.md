<!-- bilingual: source=zh-TW -->

> [繁體中文](ADR-0005-duck-own-memory-keychain.md) | [English](ADR-0005-duck-own-memory-keychain.en.md)

# ADR-0005: The duck has its own memory in the development build, with the key in the macOS keychain

Status: **decided** (2027-01-01). The direction, where the key lives and "on by default" are the user's decisions (§1); the details are the developers' (marked in §2). Validated by unit tests and local wiring tests only; the Nous the duck connects to has not been updated yet.

Related: [16 Family memory layer](../16_Nous_Memory_Layer_Design_2026-10-26.en.md), [ADR-0002](ADR-0002-nous-family-memory.en.md), and ADR-0011 §11.2 in the Nous Duck repo.

## 1. Background and the user's decisions

The duck connects to a Nous started with `npm start` (the development build below). Only Nous.app had a memory layer, so when the user told the duck "please remember", a new conversation did not remember it.

The following are the user's words on 2027-01-01, relayed by the integration development session:

| Question | The user's answer |
|---|---|
| Should memory be on | 「幫我把記憶功能預設打開」 ("turn the memory feature on by default for me") |
| Connect to Nous.app instead, or make a separate copy for the development build | 「另做一份」 ("make a separate one") |
| Key in the keychain, in a private folder, or behind a small separate program | 「放鑰匙圈」 ("put it in the keychain") |
| No separate consent window after the update; saying 「記住」 and then 「確認記住」 saves to household memory; content used later is sent to the ChatGPT plan's voice model. Is that OK | 「可以」 ("yes") |

## 2. Decision

1. **Two memories that do not share anything.** The development build keeps its memory in `duck-memory/` inside the config directory; Nous.app's stays as it is. Telling one to remember or forget something does not tell the other.
2. **The key is in the login keychain.** The development build has no Electron, so it uses the built-in `/usr/bin/security`. The keychain holds one random 256-bit key; the memory file's format and encryption are the same as Nous.app's.
3. **On by default, without asking.** This happens once: when the key is first obtained and the ChatGPT plan voice account is signed in, memory is switched on and **the account signed in at that moment** may use **household** memory. If the user later switches it off, it is not switched on again automatically.
4. **「確認記住」 ("confirm remember") stays** (the user's decision of 2026-12-24).
5. **Only the duck can use it.** Other web pages and the Pi terminal in the development build have no memory, as before.
6. **Nous.app does not change** and still needs first-time consent.

The developers chose the following; the user may change them:

- **No key, no memory.** A locked keychain, a refusal, or no answer within 60 seconds all mean memory is unavailable now, and the duck says so. It never falls back to plaintext. It tries again in the background when the duck is woken or reconnects, at least 10 minutes apart, so that windows do not keep appearing; no restart is needed.
- **Nothing waits for the keychain.** While a window is unanswered, Nous starts and the duck connects and talks as usual. A conversation waits at most 0.3 seconds for memory; after that it has no memory, and the duck says it did not remember what it was asked to.
- **Nothing is overwritten or made up.** If the memory file exists but the keychain has no key, no new key is created, because a new one could not open the old file.
- **Another ChatGPT account is not allowed automatically.** Consent belongs to an account. After switching accounts the duck's memory stops until the user presses "Allow this account" on the management page (§5).
- **Without macOS there is no such memory**, and the duck says it cannot remember.

## 3. What this replaces

- [Document 16](../16_Nous_Memory_Layer_Design_2026-10-26.en.md) §4 "first-time consent": the duck's own copy is an exception, for the reason in the last row of §1. Nous.app is unchanged.
- Document 16 §9 and ADR-0002, "the browser version states that memory is unavailable": now "still unavailable in browser pages; in the development build only calls on the duck can use it".

## 4. Costs

- **It protects less than Nous.app.** The key is created by `security`, so other programs run by the same macOS user can also read it with `security`, and the system may not ask. It keeps out other users and anyone who only has the memory file; it does not keep out programs already running under this account.
- If the keychain item is deleted, the memory cannot be opened and there is no fallback.
- When the keychain is locked the system may show a window, which the user has to answer in person (see §4.1).
- The memory folder is excluded from Time Machine, so if the Mac is lost, so is the memory.
- **A conversation that used memory cannot hand over background work** (an existing rule in document 16 §9). The duck has no screen with a card to press, so it asks the user to call it again and then hand over the work. Controlling the duck and home devices is not affected.

### 4.1 The keychain window, a refusal, and a lost key

- **When it appears**: normally it is not expected to. The item is created and read only by the system's `/usr/bin/security`, and its access is set to "do not ask" (checked on this Mac with a temporary keychain file). Only when the login keychain is locked does the system ask to unlock it.
- **What it looks like**: expected to be a system window saying that `security` wants to use the login keychain and asking for the keychain password (usually the Mac login password); press "OK". **This window has not been seen, so the wording and buttons may differ.**
- **Whether it appears again**: restarting Nous or upgrading node makes no difference, because the system's `security` reads the key, not node. It may appear again if the keychain is locked again.
- **Cancelled, or not answered within 60 seconds**: only memory is unavailable; everything else works and nothing is deleted. To try again, unlock the keychain and wake the duck at least 10 minutes later, or open the management page (§5) or restart Nous, which try at once.
- **The key is lost**: the stored memory cannot be opened or recovered. Nous neither deletes the old file nor starts over by itself, and the duck says memory is unavailable. To start over, the user moves `duck-memory/` out of the config directory and restarts, which creates a new key and an empty memory.

## 5. Managing it and switching it off

- **The memory management page**: on this Mac run `open "$(cat ~/.config/nous/duck-memory-page.url)"` (use your own config directory if it differs). It lists what is remembered, forgets one item or everything, switches memory on and off, and allows the signed-in account. The address contains a key that changes every time Nous starts; the duck's tunnel can reach this port too, so nothing can be read without the key.
- "Use memory next to the duck" on the duck's settings page: stops at once and keeps what is stored.
- `NOUS_DUCK_MEMORY=off`: after a restart this memory is not created and the keychain is not touched.

## 6. Not done yet

1. Update and restart the Nous the duck connects to, which reads and writes the real login keychain for the first time. This needs the user's go-ahead at that moment.
2. A test next to the duck: remember, call it again, have it answer, and forget.
