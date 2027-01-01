<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-card-2027-01-01.md) | [English](duck-memory-card-2027-01-01.en.md)

# The duck's memory: repeated facts, simplified transcripts and questions in a new call

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-card`. Follows [The duck no longer points people to a confirmation card on a screen](duck-memory-no-screen-2027-01-01.en.md).

## Why

After the update the user tried again and heard "memory was not changed" after saying "confirm remember". The log (codes, times and counts only):

- Two delegations were recognised as memory commands, but the core opened no confirmation card; the three confirmation phrases that followed all had the code `no_question`.
- The lookup at the start was "0 facts (1 left out)": one fact was stored but not brought into the call. `recall_memory` was never called.

Causes reproduced with synthetic data:

1. When the fact is already stored, the core says "already remembered" and does not wait for a confirmation. A user who then says "confirm remember" as usual hears "memory was not changed this time", which sounds like a failure.
2. When the transcript is in simplified Chinese (「请记住…」), the conversion table lacked characters such as 「请」 and 「帮」, so the sentence was treated as ordinary talk and the core stayed silent. 「嗯，請記住…」, 「那你記住…」 and 「可以幫我記住…嗎」 were not recognised either.
3. A new call only brings pinned facts; for the rest the model had to think of looking them up, and a query that shares no words with the fact returned nothing.

The log contains neither what was said nor which sentence the core read, so whether the user met 1 or 2 is an inference.

## What changed

Duck calls only:

- A fact that is already stored is answered with 「這件事我本來就記住了，不用再說一次。」; a confirmation phrase within a minute gets the same sentence.
- More spoken openings and ways of asking are recognised. The content is still read back and only saved after the user says 「確認記住」.
- When the user asks about themselves, the core hands the related facts to the voice model directly, once per call. With nothing related, nothing is handed over.
- When `recall_memory` finds no match it also returns the other usable facts (same limits: 8 facts, 4 KB; the consent and person filters are unchanged).
- Before the tool layer ends quietly it checks that the core really spoke; if not within 2.5 seconds, it says that nothing was remembered and asks the user to say it again.
- One more code in the log: whether no card was opened because the fact was already known or because of another fixed sentence.

Shared by all pages: common one-to-one simplified characters were added to the conversion table.

## Verification

`tests/duck-memory-confirm.test.ts` and `tests/live-tool-caller.test.ts`, **unit tests** with synthetic transcripts.

### Result on the duck (2027-01-01 22:44–22:46)

After the update and restart the user tried two calls next to the duck with a real voice and reported that it remembered. The log (codes, times and counts only):

- First call: repeating a fact that was already stored gave the code `known`; the confirmation phrase that followed was `no_question` and, as designed, was no longer answered with "not changed".
- Same call: a new fact opened a confirmation card and was saved at the first confirmation phrase (`saved`), with no `too_early`.
- Second call (a new one): after the user's question the core handed over 2 facts; `recall_memory` was not called.

This confirms that cause 1 does happen on the duck. It was one user and two calls.

## Not verified

- Simplified transcripts and casual openings (cause 2) were not checked separately on the duck.
- The voice model may already be speaking when the core hands over the facts; the log does not show whether it first said "I don't know".
- Once a call has used memory, background work cannot be delegated in the same call. This is the existing rule and was not changed.
