<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-default-on-2027-01-01.md) | [English](duck-memory-default-on-2027-01-01.en.md)

# DUCK-MEM-3 validation: the duck's memory rules are on by default, and it says so when it cannot remember

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-default-on` (based on main `9d7c09d`).

**Validation level: unit tests and local wiring tests (run on a Mac).** The wiring tests use the real `startNous` over HTTP, with outbound connections blocked by a fake `fetch`. No real voice model, microphone or speaker was involved, and nothing ran on the duck. That the model reads out the core's sentences as given is still an assumption.

## Why

On 2027-01-01 the user told the duck "please remember", and a new conversation did not remember it. The duck connects to a Nous started with `npm start`, which has no memory layer. The code that says so honestly ([DUCK-MEM-1](duck-memory-honest-2026-12-24.en.md)) already existed, but it only ran when `duck` was listed in `NOUS_MEMORY_ROUTES`. That was not set there, so it had no effect.

On the same day the user asked for memory to be on by default.

## What changed

| File | Change |
|---|---|
| `server/config.ts` | With `NOUS_DUCK=on`, the memory rules for the duck terminal are on by default; `duck` no longer has to be listed. The new flag `NOUS_DUCK_MEMORY=off` always turns them off; any other value is an error |
| `server/memory/duck-voice.ts` | `claimsMemory`: recognises more ways the duck's model may claim it remembered, such as 「記起來了」, 「我會記住」, 「幫你記下來」 and 「我記住囉」. Negations, conditions and questions do not count |
| `server/memory/live.ts` | Calls on the duck terminal use `claimsMemory`; the main window and other pages still use `MEMORY_CLAIM` |
| `server/nous.ts` | One more startup log line when the duck is on and there is no memory layer |
| `.env.example` | Describes `NOUS_DUCK_MEMORY` |

**This does not make the duck able to remember.** A Nous without a memory layer only says honestly that it did not remember; adding a memory layer to it is a later batch. This change also does not turn memory on for anyone or create any consent.

## Behaviour

| Situation | Result |
|---|---|
| `NOUS_DUCK` is off | Nothing changes |
| `NOUS_DUCK=on`, no memory layer (`npm start`) | "Remember…" is answered with 「沒有記住：這個 Nous 沒有記憶功能，記憶只在 Mac 的 Nous App 裡。」 (not remembered: this Nous has no memory; memory is only in the Nous App on the Mac); if the model claims it remembered, a correction is read out |
| `NOUS_DUCK=on`, with a memory layer (Nous.app) | Same as listing `duck` before: the duck uses its own current person and results are read out honestly. Memory is still not used while it is off or has no consent |
| `NOUS_DUCK_MEMORY=off` | Same as not listing `duck` before |
| Background tasks, API key, memory suggestions, work decisions | Defaults unchanged, still off |

## Tests

- `tests/duck-memory-honest.test.ts`: the default, the off flag, invalid values, and other routes staying as they were; phrases that claim to remember, and the negations, conditions and questions that must not count.
- `tests/duck-memory-wiring.test.ts`: with no memory layer and `NOUS_MEMORY_ROUTES` unset, the instructions for a call from the duck page carry the rule against claiming to remember, and those for other pages do not. Both the ChatGPT plan route and the API key route are covered.

Full-suite results are in the PR description.

## Known limits

- The correction is read out after the model has spoken, so the user may hear "I'll remember" first and the correction next.
- On the API key route without memory, the core does not hear the transcript. Only the rule given to the model applies, and no correction is read out.
- Claims are detected with fixed patterns. Phrases not covered are still missed, and quoting someone else (for example 「他說我會記住」, "he said I will remember") may be misjudged.

## Not done yet

1. After merging, update and restart the Nous the duck connects to; this needs the user's go-ahead at that moment.
2. Say "please remember…" next to the duck once and check that it answers that it did not remember.
3. Add a memory layer to the `npm start` Nous.
