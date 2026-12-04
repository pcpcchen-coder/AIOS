<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-wake-silence-2026-12-04.md) | [English](duck-wake-silence-2026-12-04.en.md)

# How long the duck waits for you to speak after waking: 10 s by default, configurable

Date: 2026-12-04, Asia/Taipei. Branch: `claude/duck-wake-silence` (based on main `e04707d`). Follows [DUCK-2, the duck as a voice terminal](duck-voice-terminal-2026-11-26.en.md).

## Why

The user reported on 2026-12-04 at 22:18: after waking the duck, it lifted its head and said 「我在」 ("I'm here"), then went silent and could not hold a conversation.

What the records show (all read-only):

- The call's cost record says `end_reason: "no_voice"`; it ended 5.48 s after connecting. Two other 7 s `no_voice` calls happened the same evening.
- The duck's interaction state: wake → thinking → listening (+2.5 s) → idle (5.4 s after listening).
- The core log for the call: 54 upstream events, 1 assistant transcript (the 「我在」), 0 user transcripts, 0 delegations.
- The cause is in the page: calls started by the duck's wake use `DuckWakeWatch` with a hard-coded `DEFAULT_WAKE_SILENCE_S` (5 s) and read no setting. The Mac path reads `settings.wake.wake_silence_s`, but the dev server does not turn on `NOUS_WAKE`, so that setting does not reach the duck's page either.
- The same day the duck learned to rise from its rest pose to its conversation pose when woken (Nous Duck repo PR #148), which takes about 4 s. People wait for the duck to finish lifting its head before speaking, so 5 s easily runs out. This part is an inference.

**Not established**: whether the user spoke within those 5 s cannot be told from the records (no user transcript; the upstream "speech started" event is not counted). If the user did speak and upstream did not detect it (for example servo noise while the head rises, or the microphone), that is a separate problem this change does not fix.

## What changed

- Calls started by the duck's wake use their own duration, **10 s by default** (`DEFAULT_DUCK_WAKE_SILENCE_S` in `shared/duck-terminal.ts`). The Mac's 5 s is unchanged.
- **Configurable**: the environment variable `NOUS_DUCK_WAKE_SILENCE_S`, one of 3, 5, 8, 10, 15 or 20 (the same options as the Mac menu, with the same reason for the 20 s cap: after a false wake the microphone is not streamed out for long). An invalid value fails at startup, like `NOUS_DUCK_TERMINAL`.
- The core puts the value in the duck terminal page's `settings.duck.wake_silence_s`, and the page counts down from it; when it is missing or invalid the page uses 10 s (`duckWakeSilenceMs`), never 5 s.
- The countdown rules are unchanged: it starts when the call reaches listening, pauses while Nous thinks or speaks, and stops for good once the user speaks (hearing) or types.
- All of it is behind `NOUS_DUCK` (off by default); with the flag off there is no `settings.duck`.

## Not done, follow-ups

1. **Adjusting it on the duck's settings page**: needs an optional duck-link `hello` field (for example `wake_silence_s`) carried from the duck's settings page (Nous Duck ADR-0019); the core would prefer it over the environment variable. That changes the protocol and the duck side, so it is not in this change.
2. **No countdown while the duck is still lifting its head**: duckd knows locally that it is rising (`rising` in `duckd-ctl status`), but duck-link `state` does not carry it. The duck side needs an optional `state` field (for example `rising: true`); the core would pass it to the page, which would pause the countdown while rising.

## Tests

4 new tests in `tests/duck-terminal.test.ts` (26 passing in all):

| What | Result |
|---|---|
| Parsing `NOUS_DUCK_WAKE_SILENCE_S` | Unset or blank gives 10; 3, 5, 8, 10, 15, 20 are accepted; 0, 4, 30, -5, 10.5, ten and the like fail at startup |
| The page's countdown in ms | Uses the core's value; missing, not an option, or the wrong type gives 10 s (not 5 s) |
| Replaying that call with a fake clock | With the 10 s default, the call is still open 5.4 s after listening and stops counting once the user speaks; with real silence it ends once, at 10 s |
| Core wiring (`startNous`, fake duck) | With `NOUS_DUCK_WAKE_SILENCE_S=15`, the duck terminal page's `settings.duck` is `{ terminal: true, wake_silence_s: 15 }`; the default is 10 |

Verification level: unit tests and fixtures (fake duck, fetch as the page). **The page has not run in a browser; no real hardware, no real speech.** Confirming it on the real duck needs a restart of the dev server (the page is built at startup) and a reload of the duck terminal page on the Pi, then waking the duck and speaking after it finishes lifting its head.
