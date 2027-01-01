<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-own-memory-2027-01-01.md) | [English](duck-own-memory-2027-01-01.en.md)

# DUCK-MEM-5 validation: the duck has its own memory in the development build

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-keychain` (stacked on [DUCK-MEM-4](duck-memory-switches-2027-01-01.en.md)). Decisions and costs are in [ADR-0005](../adr/ADR-0005-duck-own-memory-keychain.en.md).

**Validation level: unit tests, local wiring tests, and the real `security` command against a temporary keychain file (run on a Mac).** The login keychain was never touched, no real voice model was involved, and this has never been connected to the real duck.

## The real `security` command

A temporary keychain file was created in a scratch folder and deleted afterwards; the keychain list and the default keychain were the same before and after.

| Situation | Result |
|---|---|
| A memory file exists, the keychain has no key | Refused; no new key was created |
| First use | Created and read back, 36 ms |
| Another instance reads it | The same key, 12 ms; it opens what the first one sealed |

The item's access was also checked in the temporary keychain file: only `/usr/bin/security` is trusted to decrypt it, and no password is needed.

**Not tested**: a locked keychain or a system prompt, because that would open a window on the user's screen. Only a fake `security` covered those cases.

## Automated tests

- `tests/memory-keychain-box.test.ts`: the key never appears on the command line; locked, refused and timed out are not treated as "no key"; an item in another format is left alone; tampered content cannot be opened.
- `tests/duck-memory-people.test.ts`: on by default, only household memory and the current account allowed; waits until signed in; stays off after a restart once the user switched it off; Nous.app's behaviour is unchanged. While nobody answers the keychain window, a conversation starts as usual and the duck says it did not remember; once answered, the next wake can use memory; if the first request was refused, waking the duck 10 minutes later tries again.
- `tests/duck-memory-wiring.test.ts`: `startNous` lets only the duck page use it; other pages and the settings are the same as without a memory layer; when the key cannot be read, or nobody ever answers the window, Nous starts and the duck connects and starts conversations as usual; nothing is created when `NOUS_DUCK` is off, with `NOUS_DUCK_MEMORY=off`, or when Nous.app injects its own memory.

Full-suite results are in the PR description.

## Not verified yet

1. Whether a window appears the first time the development build, started by launchd, reads and writes the login keychain.
2. Remembering something next to the duck and having it answer after being called again.
3. Whether the voice model reads the confirmation sentences as given.
