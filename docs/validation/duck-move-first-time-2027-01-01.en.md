<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-move-first-time-2027-01-01.md) | [English](duck-move-first-time-2027-01-01.en.md)

# Moving the duck the first time it is asked

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-move-first-time`. This changes [DUCK-11 short moves by voice](duck-voice-move-2026-12-24.en.md).

## Why

On 2027-01-01 the user reported that, when asked to move, the duck often says it has no legs and no tracks and cannot move, and only moves after being told again and again to check.

Live voice on the ChatGPT plan has two layers: the voice model has no tools of its own and must "delegate" a request to the tool layer before any tool is called.

- **The voice model's instructions did not mention moving.** They only said "the duck is your body" and listed raising, turning, nodding, shaking and tilting the head. They did not say the body has tracks, nor that forward, backward and turning must be delegated.
- **The tool layer knows how to move**, and the move tool's description mentions the tracks. The tool depends only on whether the call was started at the duck terminal, so every such call has it without checking the status first. Without a delegation, however, that layer is never asked.
- The word `legless` is not sent to the model, so this is not a case of it being read as "no legs".

That day's log (codes and counts only, no conversation content) fits this:

- One call had 43 user transcripts and only 1 delegation, and never called the move tool.
- Another had 25 transcripts and 13 delegations, 11 of them moves. All 11 called the move tool in the first round, with no status check before: 8 finished, 2 failed, and 1 was beyond the cap and was held back by Nous.

So the request very probably got stuck because the voice model did not delegate it. This is an inference: the log does not say what the model said, and it was not reproduced with a real model.

## What changed

- **One more rule for the voice model** (`DUCK_MOVE_RULE_LIVE`): the body moves on tracks; when asked to move, delegate the first time, do not say there are no tracks, do not ask first whether to check, and do not hold back because of an earlier refusal. When it did not move, give the reason in the result, without adding advice to check the hardware or promising that it will recover.
- **One more rule for models that have tools** (`DUCK_MOVE_RULE`): call the move tool directly without checking the status first. It also explains that `walk` in the status means walking on two legs, so `unsupported` there does not mean it cannot move on its tracks.
- **The move tool's description carries the duck's current caps** from `hello.move_limits`, and follows when the duck sends `hello` again. Nothing is written when they are not declared or the link is down. Before, the caps were only known after going beyond them, so the model had no data when the user simply asked.
- **Waiting for a move to finish goes from 35 to 50 seconds**, and the tool's time limit from 45 to 59 seconds. The caps are going to be adjustable in the duck's settings page, and longer moves take longer.

**No safety condition changed.** The duck still decides whether it may move and Nous only sends the command; the presence check, the caps, the stop phrase and what counts as `confirmed` are as before.

There is no new flag: the move tool exists only with `NOUS_DUCK=on` in a call started at the duck terminal, and the rules go with the tool. For calls without the move tool, the text given to the model is byte-identical to main `9d7c09d` (compared by hash with a fixed tool list).

## Where the caps come from

Nous has no hard-coded copy. The check before sending, the numbers said when going beyond, and the numbers in the tool description all read the current `hello.move_limits`. After a settings change the duck has to send `hello` again for Nous to know. The protocol's format bounds are 2 metres each way and 360 degrees; within them the protocol does not need to change.

## Verification

`tests/duck-voice-move.test.ts`, **unit tests against a mock duck**: the voice model has the rule even when the duck is not connected or declares no caps, with the same text; without the move tool neither rule is present; after the caps change, both the description and the accepted range follow.

## On the real duck

After the merge, the development Nous was updated and restarted (main `5c9eef2`); the duck ran `duckd` `6c355d00`. On 2027-01-01 the user tried it by speaking next to the duck, with the real voice model and the real duck, in one call only:

| Time | Distance sent | Result | Tool time |
|---|---|---|---|
| 18:13:57 | 10 cm forward | `confirmed` | 2.6 s |
| 18:14:08 | 10 cm backward | `confirmed` | 2.6 s |

Both times the move tool was called in the first round of the delegation, with no status check before. The user confirmed that it moved the first time. The distance actually travelled was not measured.

## Not verified

- Only one call with two straight moves was tried, so this does not show that every request is delegated. Turning, asking about the caps, and what it says when it really cannot move have not been tried with the real voice.
- Moving after changing the caps in the settings page has not been tried.
- For a long distance at a very low speed, 50 seconds may still be too short; it then says it does not know whether the move finished, not that it finished or failed.
