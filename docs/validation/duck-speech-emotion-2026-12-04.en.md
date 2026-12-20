<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-speech-emotion-2026-12-04.md) | [English](duck-speech-emotion-2026-12-04.en.md)

# DUCK-7 validation: while the duck speaks, its eyes follow the emotion of the sentence

Date: 2026-12-04, Asia/Taipei. Branch: `claude/duck-speech-emotion` (based on main `284d0ff`). Follows [DUCK-6](duck-voice-settings-2026-12-04.en.md).

## Why

The user, 2026-12-04: 「鴨子講話的時候，會對應眼睛的圖案變化，做好！」 ("When the duck talks, its eye pictures should change to match. Get it done!") The duck side is Nous Duck repo PR #145 (ADR-0023): duck-link gains `hello.speech_emotions` and `until: "speech_end"` on `express` (`protocol_version` stays `"0.1"`); duckd shows that expression while Nous is speaking and returns to the conversation-state expression when speech ends. This is the Nous/AIOS half: **deciding what emotion each sentence carries and when to send it**.

## How it works

- **The duck terminal page decides** (`src/duck-speech-emotion.ts`): it takes the fragments of Nous's reply transcript (`onAssistantPartial` / `onAssistantTranscript`, shared by both realtime voice routes), splits sentences, and classifies each sentence with keyword rules (`shared/duck-speech-emotion.ts`). If no emotion is found nothing is sent (the duck stays on its "speaking" expression).
- **Timing**: the start of playback (call phase enters `speaking`; on the OpenAI route this is `output_audio_buffer.started`) is second 0. Sentence k is sent at "the sum of the estimated durations of the sentences before it" (0.2 s early), and `duration_s` is the time until this sentence is estimated to end (at least 1.2 s). Speaking rate is an **uncalibrated estimate**: 4.5 Chinese characters per second, 2.7 English words per second, 0.25 s per punctuation mark. When the transcript arrives late, sentences already spoken are skipped and the sentence being spoken is sent at once with its remaining time. Leaving `speaking` cancels anything not yet sent.
- **Only the emotion name and seconds are sent, never text**: `POST /api/realtime/phase` with `phase: "speaking"`, `emotion`, `duration_s` (0–30 s, only the 11 speech emotions, never together with `rms`). Only reports from the duck terminal page for the active call are forwarded.
- **Core** (`sendDuckSpeechEmotion`): sends `express {expression, until: "speech_end", duration_s}` only when the duck's hello declares `speech_emotions` including that expression; older ducks (which reject `until`) get nothing. The result follows ToolResult: `confirmed` only when the expression reads back. A failure is logged in one line and not retried (the next sentence sends again).
- Everything sits behind `NOUS_DUCK` (off by default): with the flag off there is no duck terminal page and no such route. **The tools and descriptions the model sees are unchanged** (`app.duck.express` is still for the user's explicit 「眼睛給我愛心」 "give me heart eyes").

## Why not let the model call the expression itself

After a realtime voice model calls a tool it waits for the result before speaking: every emotional reply would add a round trip (slower), the model does not always call it, one reply could carry only one expression, and it costs tokens. The transcript is a real event and the classification runs locally on the page with no added latency. The downside: keywords miss and misjudge some sentences, and timing is estimated.

## Tests

Validation level: unit tests (fake clock) and integration tests against the TypeScript mock duck. **No browser, no real voice model, no physical duck.**

| Test | What it covers |
|---|---|
| `tests/duck-speech-emotion.test.ts` (new, 32 tests) | Keywords (Chinese, English, 「不開心」 "not happy" is not happy, English must match whole words, no emotion word gives null); sentence splitting (3.5 is not split); duration estimate; tracker: transcript early (first sentence sent at speech start, third sent 0.2 s early), late (spoken sentences skipped, current one sent with remaining time), cumulative fragments, short sentences held at least 1.2 s, interruption cancels; core sends `until` only to a duck that declared it; presence bridge forwards only the duck terminal's active call |
| `tests/duck-terminal.test.ts` (1 more) | `emotion` on `/api/realtime/phase`: only while `speaking`, only speech emotions, `duration_s` 0–30, never with `rms`, owner only, forwarded only for the duck terminal |
| `tests/duck-link-schema.test.ts` | Schema and examples copied from the Nous Duck repo (examples updated to the full current set) |

Results: `npm run typecheck` passes; `npx vitest run` 3737 passed, 4 skipped, 10 failed; the 10 failures are all "what the model sees is byte-for-byte identical" baselines that fail because this Mac's time zone is Asia/Taipei (the baselines are UTC); rerunning those 4 files with `TZ=UTC` passes all 122 tests, unrelated to this change.

## How to verify on hardware (to do)

1. Merge Nous Duck PR #145 and deploy duckd; check that the duck's hello carries `speech_emotions`.
2. Merge this PR, update Nous (`NOUS_DUCK=on`), reload the Chromium terminal on the Pi.
3. After "Hey 鴨子", ask things that make Nous apologise, share good news, or be surprised; watch when the eyes change and whether they return to "listening" afterwards.
4. Note misjudged sentences and clearly mistimed changes, then tune the word list and `DUCK_EMOTION_CJK_PER_S`.

## Follow-up fix (2026-12-04, after merge): a reply cancelled before it is heard keeps no sentences

Reading the code after the merge showed that the tracker only cleared a reply's sentences on "leaving `speaking`". Both realtime voice routes can end a reply after transcript fragments have arrived but before any audio played:

- OpenAI route: after `response.created` (thinking), `response.output_audio_transcript.delta` events start arriving; before `output_audio_buffer.started` the reply can be cancelled by barge-in (`speech_started` → hearing), the palm stop, or a local command (→ listening); in a local-command turn even `transcript.done` is not passed on.
- Gemini route: while a local command mutes the reply, the audio never gets loud enough to count as "speaking" and the phase goes back to listening, but assistant fragments are still passed to `onAssistantPartial`.

Those sentences stayed until the next reply started speaking and were scheduled with it: the eyes first showed the previous reply's emotion and every later timing was shifted. Fix: returning to `listening` / `hearing` / `off` / `connecting` before speaking also ends the reply; only `thinking` keeps them (the transcript often arrives while the phase is still thinking, before speech starts). Tests: 2 more in `tests/duck-speech-emotion.test.ts` (after a cancellation the next reply sends only its own emotion, from second 0; a transcript that arrives during thinking is kept until speech starts). The new test fails on the code before the fix.

Remaining gap: on the Gemini route, fragments that arrive during the local-command mute (after the phase is already listening) are cleared only when the user next starts speaking (hearing); if the next turn is typed (listening → thinking) they are still kept.

## Not done

- The word list lives in code; the user cannot edit it.
- The speaking rate has not been calibrated against real audio.
- No separate switch (only `NOUS_DUCK` turns it off as a whole).
