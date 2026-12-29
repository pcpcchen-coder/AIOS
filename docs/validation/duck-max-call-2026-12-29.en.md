<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-max-call-2026-12-29.md) | [English](duck-max-call-2026-12-29.en.md)

# The duck settings page can set how long one conversation may last (10–60 minutes)

Date: 2026-12-29, Asia/Taipei. Branch: `claude/duck-max-call` (based on main `9d7c09d`).

## Why

On 2026-12-29 the user asked to adjust the limit on a continuous conversation from the duck's settings page, between 10 and 60 minutes. Until now there was only `realtime_max_call_s` in `voice.json` (shared by all pages), which the duck's settings page cannot change.

## What it does

- duck-link `hello` gets a new optional field, `max_call_s`: whole seconds, 600–3600, a multiple of 60, allowed from both ends. `protocol_version` is unchanged and there is no flag.
- **The duck sends** the value the user set. Nous applies it only to calls on the duck terminal; other pages follow `voice.json`.
- **It applies from the next call.** The limit is read once when each call is created, and both the core's timer and the page's `CallGuard` use that value. Lowering it, raising it or no longer reporting it during a call does not change that call. If the value differs when the call ends, the core pushes the settings again so the page has the new value for the next call.
- **Nous sends** the value the next call will use (read-back), and re-sends its own `hello` when that value changes.
- **When the duck sends nothing**, behaviour is as before: `voice.json` applies, including "a change during a call takes effect at once". The read-back is then the `voice.json` value; when that is below 600 seconds it is outside the protocol range and is left out.
- **An invalid value** is not adopted and not clamped. The schema rejects the whole `hello`, the previous value stays, and one line is logged with the field path and the rule, without the value. If the first `hello` after connecting is invalid, the connection is closed, as with any other field. The core has a second check with the same rule, which logs only the number.

## Disconnects and restarts

- If duck-link drops during a call, Nous remembers the last value the duck reported and does not fall back to `voice.json`.
- **It is kept in memory only, not written to a file.** After Nous restarts there is no call in progress, and the duck reports the value again in `hello` when it reconnects; before it connects it cannot send a wake either.

## The hard-coded 30 minutes

`LIVE_TIMEOUTS_MS.session` in `server/live-route.ts` was 30 minutes (taken from OpenClaw), so a limit above 30 minutes would hit it first. It is now **61 minutes**: 60 minutes, the core's 30-second grace and 30 seconds of margin. The upstream `expires_at` still wins when it is earlier.

- **Effect on other pages**: every page on the ChatGPT plan route uses this value. With a per-call limit of 30 minutes or less (the default is 20) nothing changes; a page set above 30 minutes used to be cut at about 30 minutes and now follows its setting. The API key route does not use this value.
- One new log line records the time limit given upstream, as a number only: `上游時限 expires_in_s=…`, or `none` when it is not given.

## Not known yet

**A full 60 minutes is not guaranteed.** The upstream service may end a call earlier; only a real call longer than 30 minutes will tell.

## Verification

`tests/duck-max-call.test.ts` and `tests/live-route.test.ts`: the value rules, the core timer on both voice routes, changes during a call, effect on the duck terminal only, read-back, invalid values, disconnects, and the upstream time limit in the log.

Verification level: unit tests and fixtures (mock duck, fake voice routes, fake clock). **No real duck, no real voice call, and the page was not run in a browser.**

The original protocol files live in the Nous Duck repo, where the PR is not merged yet. The schema and examples here follow the agreed interface and are **not yet aligned to be identical**; they need syncing after that merge.
