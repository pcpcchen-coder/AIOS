<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-wake-silence-2026-12-04.md) | [English](duck-wake-silence-2026-12-04.en.md)

# How long the duck waits for you to speak after waking: 10 s by default, adjustable on the duck settings page (10–60 s)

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

- Calls started by the duck's wake use their own duration, **10 s by default** (`DEFAULT_DUCK_WAKE_SILENCE_S` in `shared/duck-terminal.ts`). The Mac path's options (3–20 s) and its 5 s default are unchanged.
- **Configurable, as whole seconds from 10 to 60** (the user on 2026-12-04: 「讓我可以調整 10-60 秒」, "let me adjust it from 10 to 60 s"). The first available source wins:
  1. **The duck settings page**: the optional duck-link `hello` field `wake_silence_s` (the duck side is implemented in the Nous Duck repo).
  2. The environment variable `NOUS_DUCK_WAKE_SILENCE_S` (an invalid value fails at startup, like `NOUS_DUCK_TERMINAL`).
  3. The 10 s default.
  An invalid value from the duck (for example 5, 61, a fraction or a string) is not used; one log line is written and source 2 or 3 is used instead.
- **A changed value applies from the next call**: when the duck re-sends `hello`, the core recomputes the duration; if it changed, it logs one line ("喚醒後等使用者開口 N 秒（鴨子設定頁）", "waiting N s for the user to speak after waking (duck settings page)") and pushes `settings.updated` to the duck terminal page. The page reads `settings.duck.wake_silence_s` at the start of every wake call, not only once on load, so it does not need a reload.
- When the page's value is missing or invalid it uses 10 s (`duckWakeSilenceMs`), never 5 s.
- The countdown rules are unchanged: it starts when the call reaches listening, pauses while Nous thinks or speaks, and stops for good once the user speaks (hearing) or types.
- All of it is behind `NOUS_DUCK` (off by default); with the flag off there is no `settings.duck`.

## The cost of going past 20 s

The Mac's cap is 20 s so that after a false wake the microphone is not streamed out for long (17 §5.7). Raising the duck path to 60 s is the user's own decision. The cost: after a false wake (for example triggered by the TV) with nobody speaking, the call can take up to 60 s to end by itself, and for that whole time the duck's microphone audio keeps going to the realtime voice service and keeps being billed. Between 10 and 20 s the risk is the same as before.

## How the duck settings page can tell whether Nous uses the value

There is currently **no suitable place** for Nous to tell the duck "I am using this value": Nous's `hello` is sent once at the start of the connection, before the duck's `hello` arrives, and duck-link has no reply to `hello`. No protocol field was added for this. What the duck settings page can honestly say today is "Nous will use this value from the next wake call (needs a Nous version that includes this change)". On the Mac the log line above confirms it. Showing real confirmation on the settings page would need a separate protocol design (for example Nous re-sending `hello` with the value it adopted) and belongs to a later batch.

## Not done, follow-ups

- **No countdown while the duck is still lifting its head**: duckd knows locally that it is rising (`rising` in `duckd-ctl status`), but duck-link `state` does not carry it. The duck side needs an optional `state` field (for example `rising: true`); the core would pass it to the page, which would pause the countdown while rising.

## Tests

6 new tests in `tests/duck-terminal.test.ts` (28 passing in all); the fake duck (`tests/fixtures/mock-duck.ts`) can carry `wake_silence_s` and re-send `hello`:

| What | Result |
|---|---|
| Parsing `NOUS_DUCK_WAKE_SILENCE_S` | Unset or blank gives 10; 10, 11, 30, 45, 60 are accepted; 0, 3, 5, 9, 61, -5, 10.5, ten and the like fail at startup |
| The page's countdown in ms | Uses the core's value (15, 60); missing, 5, 9, 61, 12.5 or a string gives 10 s (not 5 s) |
| Source priority | The duck's 30 beats the environment's 15; missing, 5, 61, 20.5 or a string falls back to the environment |
| Replaying that call with a fake clock | With the 10 s default, the call is still open 5.4 s after listening and stops counting once the user speaks; with real silence it ends once, at 10 s |
| Core wiring (`startNous`, fake duck) | With `NOUS_DUCK_WAKE_SILENCE_S=15`, the duck terminal page's `settings.duck` is `{ terminal: true, wake_silence_s: 15 }`; the default is 10 |
| The duck settings page's value (`startNous`, fake duck) | Duck `hello` with 30, environment 15: the page gets 30; the duck re-sends 45: the page immediately gets `settings.updated` with 45; re-sending 5: not used, one log line, back to 15; then an invalid 99 (still 15) pushes nothing |

Verification level: unit tests and fixtures (fake duck, fetch as the page). **The page has not run in a browser; no real hardware, no real speech.** **The duck side (`hello.wake_silence_s`) is not implemented yet**; this was tested against the fake duck using the interface the integration line set. Confirming it on the real duck needs: the duck side implemented and deployed; a restart of the dev server (the page is built at startup); a reload of the duck terminal page on the Pi. Then change the seconds on the settings page, wake the duck, and speak after it finishes lifting its head.
