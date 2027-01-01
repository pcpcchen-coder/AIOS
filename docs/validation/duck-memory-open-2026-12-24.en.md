<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-open-2026-12-24.md) | [English](duck-memory-open-2026-12-24.en.md)

# DUCK-MEM-3 validation: memory works without a link, and "What do you remember about me?" reads the content out

> **Update 2027-01-01**: with `NOUS_DUCK=on` the duck's memory rules are now on by default and `duck` no longer has to be listed; use `NOUS_DUCK_MEMORY=off` to turn them off. See [duck-memory-default-on-2027-01-01](duck-memory-default-on-2027-01-01.en.md). "Off by default" below describes the state at the time.

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-memory-no-limits` (based on main `7d22119`). It uses the existing `duck` value of `NOUS_MEMORY_ROUTES` (with `NOUS_DUCK=on`), **off by default**; when off, everything is as before.

**Validation level: fixture / unit tests (run on the Mac).** No real voice model, microphone or speaker, and it has not run in Nous.app or on the duck. That the model reads the sentence as given is an assumption.

## Why

On 2026-12-24 George decided not to build guest mode (the duck stays at home and only family interacts with it), and then said: 「把斷線不用記憶和不念內容的限制都拿掉」 (remove both limits: no memory while disconnected, and not reading the content out). Both had been added in case outsiders were nearby.

## What changed

| File | Content |
|---|---|
| `server/memory/duck-voice.ts` | `duckMemoryGate` no longer has "unknown": with no link or no `state` yet, memory works as usual. New fixed sentences, and how much is read at once (`inspectBatch`) |
| `server/memory/live.ts` | "What do you remember about me?" on the duck reads the content out. It takes a lease first (like `recall_memory`), so forgetting or withdrawing consent later can still revoke the call |
| `server/memory/service.ts` | `inspect` on the duck returns what may be read: the household's, plus those of the person who said "I am X"; pinned first, then newest first |
| `server/memory/retrieve.ts` | The permission filter is now `permitted()`, shared by reading out and retrieval (person, expiry, consent); retrieval results are unchanged |
| `server/memory/duck-parse.ts` | The duck also understands 「你還記得什麼」, 「你記得哪些事」, 「你記住了什麼」 and similar questions |
| `server/messages.en.json` | The matching English sentences |

## Results

| Scenario | Result |
|---|---|
| No hub, no `state` yet, or disconnected after a connection (real hub and a mock duck): memory can be used | Pass |
| The duck reported `guest` and then disconnected: memory stays off (a disconnect never loosens it) | Pass |
| "What do you remember about me?" reads the household's memories, newest first; Amy's are added only after "I am Amy" | Pass |
| Nothing stored: it says "I found nothing here that you have told me." | Pass |
| Amy has not allowed realtime voice: Amy's memories are not read, the household's still are | Pass |
| Forgetting that memory on the Mac after it was read: the call is revoked | Pass |
| Calls in the Mac main window are unchanged: only the count, not the content | Pass |
| Too much to read at once: only whole memories, the sentence fits one append, and it says how many are left | Pass |
| 「你記得什麼時候要出門」 (do you remember when to leave) is not taken as asking about memory | Pass |

Full suite (Mac, `TZ=UTC`, three parallel shards): 4260 tests passed, 4 skipped, no failures; `npm run typecheck` passes.

## Known limits

- About 140 Chinese characters are read at once. If there is more, it says how many are left and asks the user to ask directly; there is no "keep reading".
- If a person has not allowed this voice route, their memories are not read, and it does not say that some were left out.
- What is read out is sent to the cloud voice model (like `recall_memory`) and cannot be taken back.
- Anyone nearby can hear what is read, including the household's memories before anyone says "I am X". This follows from the decision.
- If the duck reports `guest`, `night` or `full`, memory still stays off. The duck does not send this field today, so this part has no effect and was not removed here.

## Still needed for real use

1. George updates Nous.app, turns on the flags, enables memory and allows realtime voice in Memory…; the duck connects to Nous.app.
2. Ask the real duck "What do you remember about me?" once and check that the model reads it as given and adds nothing.
