<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-mission-speech-2026-12-24.md) | [English](duck-mission-speech-2026-12-24.en.md)

# DUCK-9 validation: what Nous says when a voice-started duck mission arrives, fails or is stopped

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-mission-speech` (based on main `9f764e4`, i.e. after DUCK-8 was merged). Follows up the "known gap" of [DUCK-8](duck-voice-go-to-2026-12-21.en.md).

## The user's decisions (2026-12-23)

1. **When the call has already ended**: do not speak up on its own; record it in the mission log and say it only when asked.
2. **Rest hours (23:00–06:00)**: speak the same as in the daytime.
3. **When the user cancels a mission by saying "stop"**: say one line, for example "OK, I've stopped".

## What changed

- **Mission announcer** (`server/duck/mission-speech.ts`, new):
  - Takes the duck's `mission_done` / `mission_failed`, only for voice-started missions (`go_to` / `return_home`).
  - Builds one fixed sentence from the event (`DUCK_MISSION_SPEECH` in `server/duck/text.ts`, Chinese and English), with no model involved and no coordinates.
  - **A duck-terminal call is still open**: sends "(Duck mission) + the sentence" through the call's existing `inject("speakable", …)` and asks the voice model to pass it on.
  - **No duck-terminal call**: says nothing and opens no call (so the duck's microphone is not opened again); it only records it in the mission log. A call on the Mac main window does not receive it either.
  - **It ignores the time**: rest hours speak as usual.
  - **The user says "stop" to the duck** (`cancelled` + `cause: local_voice`): "OK, I've stopped."
  - **Nous's own `stop` / `cancel_mission`** (`cause: stop` / `cancel_mission`): the model already spoke from the tool result, so it does not say it again; the record is marked as told.
- **Fixed sentences**:

  | Case | Sentence |
  |---|---|
  | `go_to` arrived | I'm at <the place's name> now. (No name: I'm there now.) |
  | `return_home` done with `data.docked: true` | I'm back at my dock. |
  | `return_home` done without `docked: true` | I'm back, but I couldn't confirm I'm connected to the dock. |
  | `cancelled` + `local_voice` | OK, I've stopped. |
  | `voice_not_listening` | I couldn't hear the stop command, so I stopped and didn't finish this time. |
  | `mission_not_started`, `conversation_ended`, `announce_timeout`, `nav_start_failed` (the last two added 2026-12-24: the announcement did not finish so it did not set off; navigation failed to start) | I didn't set off this time. |
  | Other `cancelled` | The mission was cancelled, and I've stopped. |
  | `dock_failed` | I didn't manage to connect to the dock. |
  | `undock_failed` (added 2026-12-24, Open_Duck_Mini #324: driving off the dock hit its time limit, `data.detail: undock_timeout`) | I couldn't drive off the dock, so I'm staying put. |
  | `blocked` / `lost` / `timeout` | The way was blocked… / I'm not sure where I am… / It was taking too long… |
  | Other failures | I didn't make it to <name> this time, so I stopped. |

  None of them says "charging" or "in front of the dock" (checked by a test).
- **Mission log**: the latest 10 entries, in memory only (lost when Nous restarts), with codes and place IDs only. When `app.duck.mission_status` reads back successfully it adds `data.voice_missions` (`sentence`, `spoken`, `told`); once the model has read it, it counts as told. The description says entries with `told: false` must be told truthfully.
- **Tracking**: the duck adapter hands the `mission_id` from `go_to` / `return_home` to the announcer. If the tool result itself was a failure, later events are not spoken; an end event that arrives before the tool result is recorded but not spoken (the tool result's message asks the model to check). Each `mission_id` counts once.
- **Call directory** (`server/call-directory.ts`, new): registers calls that have a core control connection and can take a sentence; a call is removed automatically when it ends (`closed`).

## Parts not behind the flag (please note before merging)

- `LiveRouteOptions` and `ApiKeyRouteOptions` / `ConnectApiKeyOptions` gain an optional `calls`. `server/live-route.ts` and `server/apikey-call.ts` call `calls?.add(…)` when a call is created.
- `nous.ts` creates the directory and passes it in only when `NOUS_DUCK` is on (there is a duck-link hub); when it is off nothing is passed and both routes behave as before.
- Evidence: all existing tests still pass, and the model-tools and commands-page baselines were not regenerated.

## Limits

- **API key calls without a sideband** (memory off, or the sideband could not connect) cannot take a sentence, so they are not in the directory. A mission ending during such a call is only recorded and told when asked. The ChatGPT-plan (live) route always has a sideband, so it can take one.
- The live route uses `session.context.append` and the API key route uses "pass this on to the user in one sentence"; both ask the model to relay it, so **wording is not guaranteed verbatim**.
- The mission log is not saved to disk.

## Verification

| Item | Result |
|---|---|
| `npx tsc --noEmit -p .` | passed |
| `tests/duck-mission-speech.test.ts` (new, 13 tests) | passed |
| `TZ=UTC npx vitest run` (full suite) | 3941 passed, 4 skipped |
| `TZ=UTC node scripts/verify-aios.mjs` | PASS |

The new tests cover:
- which sentence goes into an open call;
- "OK, I've stopped" for local_voice;
- no repeat for Nous's own stop;
- the dock_failed wording;
- the various failure reasons;
- English;
- speaking at 02:30 Taiwan time;
- with no call, or only a main-window call, nothing is spoken, `mission_status` carries the record, and reading it counts as told;
- duplicate events and non-voice missions are ignored;
- early events are recorded but not spoken;
- removal from the directory.

**Verification level**: against a mock duck (`tests/fixtures/mock-duck.ts`, labelled mock) and fake calls (which only record `inject`). **No real hardware, no real voice model, and the page was not run in a browser.**
