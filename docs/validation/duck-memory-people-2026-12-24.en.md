<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-people-2026-12-24.md) | [English](duck-memory-people-2026-12-24.en.md)

# DUCK-MEM-2 validation: who is speaking next to the duck, sentence forms, "remember this", and guest mode

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-memory-people` (stacked on `claude/duck-memory-honest` `ffd825a`). Flag: same as DUCK-MEM-1, `duck` listed in `NOUS_MEMORY_ROUTES` together with `NOUS_DUCK=on`, **off by default**.

**Verification level: fixtures / unit tests (run on a Mac).** No real voice model, speech recognition, microphone or speaker; never run with the real Nous.app and never run on the duck. The wiring in `server/nous.ts` is only type-checked and has no dedicated test. All people and content are fictional.

## The user's decisions (2026-12-24)

1. The duck does not reuse the person picked on the Mac. Only when someone next to the duck says "I am X" does it use X's memories; otherwise it uses the household's.
2. "Remember" without saying who is speaking saves to the household, and the confirmation question says so.
3. Saying "確認記住" (confirm remember) stays required.
4. "把這件事記起來" (remember this) is supported: only the user's own previous sentence from the last 30 seconds, always read back before confirming.
5. In guest mode memory is neither used nor written, and the duck says so.

## What was done (none of it takes effect with the flag off)

| File | Content |
|---|---|
| `server/memory/service.ts` | Option `duckTerminal`: the duck terminal has its own current person, independent of the Mac's. Every new wake starts from household; a call rebuilt because the person or the memory changed keeps the same person. Operations that change data (correct, forget, revoke consent and so on) start a new epoch for both. Option `duckGuest`: in guest mode duck calls neither use nor write memory, and a card that is already open cannot be confirmed |
| `server/memory/duck-parse.ts` (new) | Extra sentence forms the duck understands; everything else goes to the existing `parseMemoryText` (see the next table) |
| `server/memory/live.ts` | Keeps the user's previous sentence (duck terminal only, in memory only) for "remember this" |
| `server/memory/duck-voice.ts` | New fixed sentences; `duckGuestMode` reads the `privacy_mode` reported by the duck |
| `server/memory/parse.ts` | The line that splits text into pieces is now `memoryPieces`; behaviour unchanged |
| `server/realtime.ts`, `server/live-tool-caller.ts` | One more rule for the duck terminal's tool-using models: on an unknown name, look up that name alone in memory first; if nothing is found, ask instead of guessing |
| `server/nous.ts`, `app.ts`, `store.ts`, `realtime-routes.ts`, `identity-service.ts` | Wiring: task titles and voice comparison use the person of the page the call is on |
| `server/messages.en.json` | English for the new sentences |

| Said next to the duck | Before | Now |
|---|---|---|
| 記住，我兒子是阿哲 (remember, my son is A-Zhe) | Refused as third-party talk | Saves 「我兒子是阿哲」 |
| 記住，我是阿哲的爸爸 (remember, I am A-Zhe's dad) | Saved the fragment 「是阿哲的爸爸」 | Saves 「我是阿哲的爸爸」 |
| 鴨子，記住… (Duck, remember…) | Treated as ordinary talk | Handled |
| 記起來，…／把這件事記下來：…／你要記得我… | Treated as ordinary talk | Handled |
| 記住這件事 (remember this thing) | Took the words "this thing" as the content | Means the previous sentence |
| 記住我兒子是醫生 (remember my son is a doctor) | Refused | Still refused (a fact about someone else, not a name) |

## Tests

`tests/duck-memory-people.test.ts` 27 tests and `tests/duck-memory-honest.test.ts` 18 tests, all passing.

| Item | Result |
|---|---|
| With Amy picked on the Mac, a duck call gets none of Amy's memories; "remember" saves to the household and says so; a new conversation on the Mac gets it | Pass |
| After "I am Amy" next to the duck, reads and writes use Amy and the Mac's person does not change; the next wake is back to household | Pass |
| Changing the person on the Mac does not interrupt the duck call; forgetting on the Mac revokes the duck call, and the rebuilt call no longer gets it | Pass |
| 「阿哲是我兒子」 → 20 seconds later 「把這件事記起來」 → content read back → 「確認記住」 → saved | Pass |
| Previous sentence older than 30 seconds, or only the assistant spoke before: says it does not know which thing, saves nothing | Pass |
| Guest mode: a call carrying memory is revoked; a call that has not used memory yet continues but can neither look up nor remember, and says why; the Mac is unaffected; turning it off restores memory | Pass |
| Sentence forms: every row above, secrets and third-party talk still refused, ordinary talk parsed exactly as before | Pass |
| Without `duckTerminal` (flag off): one current person for the whole of Nous, as before | Pass |

`duck-memory-honest.test.ts` now runs with the new person rule, so the expected question changed from "under Amy" to "for the household".

Full suite (Mac, `TZ=UTC`): `npm run typecheck` passes. `npx vitest run` has 201 files and 3990 tests (5 skipped). The final code went through two complete runs and **neither was fully green**: 1 failure in the first (`live-route.test.ts`, message arrival order) and 3 timeouts in the second (1 in `memory-store.test.ts`, 2 in `memory-work-summary.test.ts`). All 4 pass when run on their own, and no test failed in both runs. The two files that timed out were run side by side with the version before the change (`ffd825a`) and took the same time (`memory-work-summary` 9.96 / 9.90 s, `memory-store` 47.81 / 48.05 s), so the likely cause is other work on this Mac at the time. `task-redaction.test.ts` was also updated: it compares the wiring in `app.ts` word for word, which now has a `page` argument; it also gained a check that a duck call does not see task titles of the person picked on the Mac.

## Known limits and what was not done

- **With household memory, nobody knows who "I" is.** If 「阿哲是我兒子」 is remembered without "I am X", that exact sentence is stored, and anyone who asks later gets it. To keep them apart, say "I am X" first, or say "A-Zhe is X's son".
- **Guest mode cannot really be used yet.** The duck does not report `privacy_mode` today and the protocol has no such field. A missing field is treated as normal mode. Night mode is not part of this batch.
- After Nous restarts, until the duck's first `state` arrives, Nous does not know whether the duck is in guest mode.
- Sentences such as 「我兒子是小王子」 (my son is a little prince) look like a name and may be accepted. The question reads the whole sentence, and the user decides whether to confirm.
- Things with a date ("dentist at three tomorrow afternoon") are stored as ordinary content and are not deleted once they have passed.
- "Look up a name on its own first" is only a rule given to the model; it was not checked with a real model.

## To really use it

Besides the steps in [DUCK-MEM-1](duck-memory-honest-2026-12-24.en.md):

1. The duck reports `privacy_mode`, and the protocol gains that field.
2. Measure far-field false-save and missed-save rates on the real device.
