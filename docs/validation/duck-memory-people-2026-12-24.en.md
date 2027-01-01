<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-people-2026-12-24.md) | [English](duck-memory-people-2026-12-24.en.md)

# DUCK-MEM-2 validation: who is speaking next to the duck, sentence forms, "remember this", and privacy mode

> **Update 2027-01-01**: with `NOUS_DUCK=on` the duck's memory rules are now on by default and `duck` no longer has to be listed; use `NOUS_DUCK_MEMORY=off` to turn them off. See [duck-memory-default-on-2027-01-01](duck-memory-default-on-2027-01-01.en.md). "Off by default" below describes the state at the time.

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-memory-people` (merged with `main` `cab8efa`, which includes AIOS#172 and #173). Flag: same as DUCK-MEM-1, `duck` listed in `NOUS_MEMORY_ROUTES` together with `NOUS_DUCK=on`, **off by default**.

**Verification level: fixtures / unit tests (run on a Mac).** No real voice model, speech recognition, microphone or speaker; never run with the real Nous.app and never run on the duck. For the wiring in `server/nous.ts`, a test with the real `startNous` checks that the page reaches the memory layer; the rest (the notice of a privacy mode change from the duck link) is only type-checked. All people and content are fictional.

## The user's decisions (2026-12-24)

1. The duck does not reuse the person picked on the Mac. Only when someone next to the duck says "I am X" does it use X's memories; otherwise it uses the household's.
2. "Remember" without saying who is speaking saves to the household, and the confirmation question says so.
3. Saying "確認記住" (confirm remember) stays required.
4. "把這件事記起來" (remember this) is supported: only the user's own previous sentence from the last 30 seconds, always read back before confirming.
5. In guest mode memory is neither used nor written, and the duck says so.

Night mode also blocks memory, like guest mode. The user agreed to this on 2026-12-24. The duck's tightening order is `normal` → `guest` → `night` → `full`, and speech alone can switch from guest to night, so if night allowed memory, one sentence from a guest would open it. Night mode is entered only when someone switches to it, not on a schedule (Open_Duck_Mini#353, ADR-0006 §2.3 and ADR-0011 §3.2). "Night" here is the duck's privacy mode, not the 23:00–06:00 rest period; the duck does not report a privacy mode today, so the rest period does not block memory.

## What was done (none of it takes effect with the flag off)

| File | Content |
|---|---|
| `server/memory/service.ts` | Option `duckTerminal`: the duck terminal has its own current person, independent of the Mac's. Every new wake starts from household; a call rebuilt because the person or the memory changed keeps the same person. Operations that change data (correct, forget, revoke consent and so on) start a new epoch for both. When the Mac and the duck each have a call, receipts, voice cards and candidates go back to their own call. Option `duckGate`: when the duck's privacy mode is not `normal`, or is not known yet, duck calls neither use nor write memory, and a card that is already open cannot be confirmed. Once a conversation has seen a privacy restriction, memory only returns at the next wake |
| `server/memory/duck-parse.ts` (new) | Extra sentence forms the duck understands; everything else goes to the existing `parseMemoryText` (see the next table) |
| `server/memory/live.ts` | Keeps the user's previous sentence (duck terminal only, in memory only) for "remember this" |
| `server/memory/duck-voice.ts` | New fixed sentences; `duckMemoryGate` decides from the link status and the `privacy_mode` reported by the duck: a missing field is an old duck and works as usual; an unknown value counts as the strictest; no link or no `state` yet is "unknown" (changed later on 2026-12-24, see [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.en.md)) |
| `server/memory/parse.ts` | The line that splits text into pieces is now `memoryPieces`; behaviour unchanged |
| `server/realtime.ts`, `server/live-tool-caller.ts` | One more rule for the duck terminal's tool-using models: on an unknown name, look up that name alone in memory first; if nothing is found, ask instead of guessing |
| `server/nous.ts`, `app.ts`, `store.ts`, `realtime-routes.ts`, `identity-service.ts` | Wiring: task titles and voice comparison use the person of the page the call is on |
| `server/messages.en.json` | English for the new sentences |

| Said next to the duck | Before | Now |
|---|---|---|
| 記住，我兒子叫阿哲 (remember, my son's name is A-Zhe) | Saves 「兒子叫阿哲」 | Unchanged |
| 記住，我兒子是阿哲 (remember, my son is A-Zhe) | Refused as third-party talk, without saying what to change | Still not saved, and the duck says to use 「叫」 ("is named") for a name (see "Names of family members" below) |
| 記住，我是阿哲的爸爸 (remember, I am A-Zhe's dad) | Saved the fragment 「是阿哲的爸爸」 | Saves 「我是阿哲的爸爸」 |
| 鴨子，記住…／鴨子記住… (Duck, remember…) | Treated as ordinary talk | Handled |
| 鴨子的充電座在客廳，記住 (the duck's dock is in the living room, remember) | Saves the sentence as said | Saves the sentence as said (the duck is the subject, not someone being called). Same for 「鴨子我是很喜歡的」 (the duck, I do like it) and 「鴨子忘記吃飯」 (the duck forgot to eat) |
| 記起來，…／把這件事記下來：…／你要記得我… | Treated as ordinary talk | Handled |
| 記住這件事 (remember this thing) | Took the words "this thing" as the content | Means the previous sentence |
| 「記住」, 「記一下」 or 「幫我記下來」 alone (remember / note it / note it down for me) | Not saved; 「幫我記下來」 was saved as the fragment 「幫我」 | Means the previous sentence (**on purpose**: same meaning as "remember this", also read back before confirming) |
| (previous sentence is a question, such as 「晚餐吃什麼」, what's for dinner) 把這件事記起來 | — | Not saved; the user is asked to say the content directly. Question words and sentence endings count even without a question mark (什麼, 啥, 是否, 何時, 幾位, 多重, …吧 and so on) |
| 我不喝茶，記住。把這件事記起來 (I don't drink tea, remember. Remember this) | — | Saves 「不喝茶」 and ignores the extra sentence; same in the other order, or joined with commas into one sentence |
| 記住我兒子不喝牛奶 (remember my son doesn't drink milk) | Refused | Still refused (talk about someone else) |

**Names of family members: what is accepted and what is blocked**

- Accepted: 「阿哲是我兒子」 (A-Zhe is my son) and 「我兒子叫阿哲」 (`parse.ts` already accepted both), plus "my son's name is Bob" and "my son is named/called Bob".
- Not accepted: 「我兒子是 X」 or "my son is X", whatever X is. The first version accepted any X of 2–4 Chinese characters, so 「我兒子是憂鬱症」 (my son is depression) and 「我鄰居是小偷」 (my neighbour is a thief) also opened a confirmation card. Rules cannot tell a name from an illness, so the whole form is refused and the user is asked to say 「叫」.
- The refusal of sensitive data (`SENSITIVE` in `parse.ts`) **only blocks fixed words**: password, passcode, token, card number, account, bank, medical record, diagnosis, medical history, prescription, ID card, passport, health insurance card and so on, plus long digit runs. **It does not block names of illnesses.**
- So 「記住我兒子有憂鬱症」 (remember my son has depression) still opens a confirmation card. It did so before this batch, also for typing and calls on the Mac, and this batch does not change it. Blocking it means changing the shared `parse.ts`, which affects the Mac; that is a separate decision.

## Tests

`tests/duck-memory-people.test.ts` 46 tests, `tests/duck-memory-honest.test.ts` 18 tests and `tests/duck-memory-wiring.test.ts` 3 tests, all passing.

| Item | Result |
|---|---|
| With Amy picked on the Mac, a duck call gets none of Amy's memories; "remember" saves to the household and says so; a new conversation on the Mac gets it | Pass |
| After "I am Amy" next to the duck, reads and writes use Amy and the Mac's person does not change; the next wake is back to household | Pass |
| Changing the person on the Mac does not interrupt the duck call; forgetting on the Mac revokes the duck call, and the rebuilt call no longer gets it | Pass |
| 「阿哲是我兒子」 → 20 seconds later 「把這件事記起來」 → content read back → 「確認記住」 → saved | Pass |
| Previous sentence older than 30 seconds, or only the assistant spoke before: says it does not know which thing, saves nothing | Pass |
| Switching to a privacy mode during a call: a call carrying memory is revoked; a call that has not used memory yet continues but can neither look up nor remember, and says why; after switching back the same conversation still has no memory, and it returns at the next wake; the Mac is unaffected | Pass |
| Privacy mode unknown (no link, no `state` yet, or only a `state` from the previous connection): memory stays off and the reason is spoken, without ending the call. "Usable once received, not after disconnecting" is checked with the real hub and a mock duck (changed later on 2026-12-24, see [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.en.md)) | Pass |
| Typing on the Mac interleaved with a duck call (the next one is sent before the previous one finishes): each saves under its own person and gets its own answer | Pass |
| One call on the Mac and one on the duck: clicking a card on the Mac answers only the Mac's call and the duck stays silent; the duck's own card is unaffected | Pass |
| With the Mac's call still open, the duck call is rebuilt and both duck calls end: the Mac's call still gets its results | Pass |
| With the real `startNous`, on both the API key and the ChatGPT plan routes (fake sign-in, outgoing connections blocked): for a call started from the duck page, the page reaches `MemoryService` (task titles and memory binding); another page, or `duck` not listed, is not treated as the duck | Pass |
| Voice comparison: a voice is compared with the current person of the page that heard it (`IdentityService`, fake memory layer) | Pass |
| Sentence forms: every row above, secrets and third-party talk still refused, ordinary talk parsed exactly as before | Pass |
| Without `duckTerminal` (flag off): one current person for the whole of Nous, as before | Pass |

`duck-memory-honest.test.ts` now runs with the new person rule, so the expected question changed from "under Amy" to "for the household".

Full suite (Mac, `TZ=UTC`): `npm run typecheck` passes; `npx vitest run` after merging `main` `b150d51` (with #174 to #177) and the changes from the independent review and its follow-up has 4168 tests passed, 4 skipped, no failures (run as three parallel shards). While another full test run was going on this Mac, an earlier version had 7 timeouts; one of them also timed out with the unmodified `cab8efa` run side by side, and everything passed once the other run had finished. Before the privacy mode rules reached their current form there were two earlier runs with scattered failures: 1 in the first (`live-route.test.ts`, message arrival order) and 3 timeouts in the second (`memory-store.test.ts`, `memory-work-summary.test.ts`). All 4 passed when run on their own; the two files that timed out took the same time as the version before the change (`ffd825a`) when run side by side, so the likely cause is other work on this Mac at the time. The existing `task-redaction.test.ts` was also updated: it compares the wiring in `app.ts` word for word, which now has a `page` argument; it also gained a check that a duck call does not see task titles of the person picked on the Mac.

## Known limits and what was not done

- **With household memory, nobody knows who "I" is.** If 「阿哲是我兒子」 is remembered without "I am X", that exact sentence is stored, and anyone who asks later gets it. To keep them apart, say "I am X" first, or say "A-Zhe is X's son".
- **Guest mode cannot really be used yet.** The duck does not report `privacy_mode` today, so it is treated as an old duck and memory works as usual.
- Memory already sent to the voice model cannot be taken back. Switching to a privacy mode ends that call and starts it again, but what was sent has been sent.
- While the duck is disconnected, conversations next to it cannot use memory; this returns once it reconnects and a `state` arrives. (changed later on 2026-12-24, see [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.en.md))
- The other effects of guest mode (no identity recognition, no looking for people, not entering bedrooms) are not part of this batch, so the fixed sentence only says that this conversation can't use memory.
- Sentences such as 「我兒子叫計程車」 (my son is calling a taxi) are not about a name but are accepted (`parse.ts` already did). The question reads the whole sentence, and the user decides whether to confirm.
- Questions without a question word are not caught, such as 「要喝茶還是咖啡」 (tea or coffee) and 「你要喝茶」 (you want tea): the content is read back for the user to confirm.
- Anything after 「鴨子，」 ("duck," with a comma) counts as calling the duck. In 「鴨子，我養了兩年，記住」 (the duck, I have kept it for two years, remember) the duck is really the topic, and 「養了兩年」 is what gets saved. The question reads the content, and the user decides whether to confirm.
- Question words err on the side of blocking: something like 「誰來都可以」 (anyone may come) is not a question, but the user is still asked to say the content directly.
- 「記住。我不喝茶」 (remember, a pause, then the content) does not take the following sentence as the content; the duck says it does not know which thing to remember.
- Things with a date ("dentist at three tomorrow afternoon") are stored as ordinary content and are not deleted once they have passed.
- "Look up a name on its own first" is only a rule given to the model; it was not checked with a real model.

## To really use it

Besides the steps in [DUCK-MEM-1](duck-memory-honest-2026-12-24.en.md):

1. The protocol now has `privacy_mode` (Open_Duck_Mini#336, merged 2026-12-24); the duck side is not done and must report a mode only once it really enforces it.
2. Measure far-field false-save and missed-save rates on the real device.
