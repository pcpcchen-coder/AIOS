<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-no-screen-2027-01-01.md) | [English](duck-memory-no-screen-2027-01-01.en.md)

# The duck no longer points people to a confirmation card on a screen

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-no-screen`. Follows ["Confirm remember" is now saved](duck-memory-confirm-2027-01-01.en.md).

## Why

After the update the user tried again and reported that it still did not remember, and that the duck told them to look at a confirmation card on the screen; the duck has no screen. That day's log (codes, times and counts only):

- The first "confirm remember" was not accepted, with the code `too_early`. The duck had been quiet for about 1.9 seconds.
- The second confirmation was saved (`saved`). The user then asked something, and the tool layer answered directly without calling `recall_memory`.
- After that one more confirmation phrase arrived, with the code `no_question`.

Causes found in the code:

1. The tool layer's instructions said that memory "is handled by the on-screen confirmation card or the phrase the user says", with no version for the duck. The voice model's own instructions had been changed earlier; this copy was missed.
2. "Please remember…" was also delegated to the tool layer, whose answer competed with the core's confirmation question. Delegating the confirmation phrase also produced an extra "the result will be announced separately".
3. After the question was read, the core always waited another 1.8 seconds before accepting the phrase. The page knows when the speaker has finished, but memory did not use it.

The log does not contain what was said, so how 1 and 2 led to that conversation is an inference.

## What changed (duck calls only)

- The tool layer's memory rule has a duck version: the core asks and announces the result itself, the model does not ask for the confirmation phrase, and it looks in memory first when asked about something said before.
- One more rule at the end: the person is facing a duck without a screen, so never tell them to look at a screen, press a button or look at a card. Confirmations for home devices and similar actions now only ask them to say 「確認執行」.
- "Please remember…" and the confirmation phrases are no longer handed to the tool layer; only the core speaks. Corrections, forgetting and ordinary questions are unchanged.
- Once the duck's page reports that playback has finished, the phrase is accepted after 300 ms. While it is still playing, when nothing was reported, or when the report is from before this question, the 1.8 second wait stays. The rule that its own voice must not trigger a save was not relaxed to accept the phrase during playback.

The instructions given to other pages do not change.

## Verification

`tests/live-tool-caller.test.ts` and `tests/duck-memory-confirm.test.ts`, **unit tests** with synthetic transcripts and page states.

## Not verified

- **The corrected version has not been tried with a real voice model and the duck**: whether the model never mentions a screen can only be seen by speaking to it.
- When one sentence asks both to remember and to do something else ("remember…, then move forward"), the whole sentence is treated as what to remember and read back in the question; the second part is not carried out.
- Whether 300 ms after playback is enough to avoid the tail of its own voice has not been measured on the duck.
