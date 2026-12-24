<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-go-to-2026-12-21.md) | [English](duck-voice-go-to-2026-12-21.en.md)

# DUCK-8 validation: sending the duck somewhere at home by voice (attended version, Nous side)

Date: 2026-12-21, Asia/Taipei. Branch: `claude/duck-voice-go-to` (based on main `9c854c5`). The duck-side design is ADR-0032 in the Nous Duck repo (pcpcchen-coder/Open_Duck_Mini); the protocol change is PR #317 there and the Nous-side reference implementation is PR #319.

## Why

Next to the duck, the user says the duck's wake word and tells it "go to the living room" or "go home". The duck runs its presence and route checks locally; once it accepts, Nous first speaks one announcement ("I'm going to the living room"), and the duck sets off about 3 seconds after that. The user can say "stop" at any time. This is the Nous / AIOS half.

## What was done

- **Tools only for the duck terminal** (a general mechanism): `ToolDefinition.pages` limits a tool to calls started from certain pages. When it is set:
  - the tool list leaves it out (`IntegrationRegistry.functionSpecs(route, locale, page)`); both voice paths bind the page that started the call into the instructions and the tool list with `withPage`;
  - the Dispatcher blocks it again at execution time with `refused` / `page_not_supported` (a new reason code), and the command never reaches the duck;
  - a call whose page is unknown never matches.
- **Four duck tools only for the duck terminal** (`NOUS_DUCK_TERMINAL`, default `duck`): `app.duck.go_to`, `app.duck.return_home`, `app.duck.mission_status`, `app.duck.cancel_mission`. The Mac main window and other terminals neither see nor can call them. `places` and `where` stay closed: this duckd version answers `unsupported` (planned).
- **What `confirmed` means** (ADR-0032 option b): for `go_to` / `return_home`, `confirmed` = the duck accepted and is waiting for Nous to speak the announcement; it has **not set off yet**. It needs a read-back of `announcing` or a later phase of the same mission; `starting` alone is `unconfirmed`. It does not wait for `departing`: the voice model speaks the announcement only after it gets the tool result, and the duck sets off only after the announcement, so waiting for `departing` would deadlock.
- **The ack comes late**: duckd answers only after its route check (`tapgo check`), usually 1–3 s and at most about 20 s. These two commands wait 22 s for the ack (other commands still 1.5 s), and the tool time limit is now 30 s. The descriptions say not to speak while waiting. The command's `ttl_ms` (5 s) is checked by duckd when it receives the command, before handling it (duckd `core.py`), so a long check never turns it into `expired`.
- **Already set off or already ended at read-back** (for example a slow read-back): still `confirmed`, but the message is a truthful one (already on its way / already ended, check the result first) instead of the "waiting for you to announce" sentence.
- **The duck answers whether it can set off** (fixed 2026-12-24): before, Nous required the `walk` capability before sending, but the legless body always reports `walk` as `unsupported`, so with the real duck `go_to` and `return_home` were stopped inside Nous and never sent. Now they are sent without checking the capability list and Nous says the reason the duck gives; `navigation_off` becomes "going places by voice is not turned on".
- **Place names live only on this Mac**: `<NOUS_CONFIG_DIR>/duck-places.json` (`{"places":[{"id":"living_room","names":["客廳","大客廳"]}]}`), never in a repo and never sent to the duck.
  - IDs follow the duck-link name rule; 1–8 names each, using the same character rule as named moves; at most 32 places; an invalid entry is skipped whole and the log records only the count.
  - A name set for two or more places is used for none of them (full-width or half-width, letter case and spaces do not make a difference), and the description tells the model to ask; the log records only the count (added 2026-12-24).
  - When places are set up, `go_to` accepts only IDs in the list and sends nothing for others; with nothing set up the duck decides, as before (added 2026-12-24).
  - The `go_to` description lists "ID 「names」", quoted with 「」 and marked as user data; without the file, the description tells the model to say so and not guess an ID.
  - The name to say back (the first name) goes in `data.place_name`; `message` stays a fixed sentence without user content, as usual.
  - Edits to the file are picked up without restarting Nous (by mtime and size).
- **Rejection reasons**: duck-link `ack.reason` gains 10 values (`not_present`, `voice_not_listening`, `no_path`, `forbidden`, `too_far_distance`, `too_far_uncertain`, `dock_not_installed`, `no_dock`, `already_there`, `cancelled`), each with a fixed Chinese and English sentence, also added to `server/messages.en.json`. `shared/duck-link.v0.schema.json` and `tests/fixtures/duck-link/*.jsonl` are synced from the source.
- **Dock**: while docking is not switched on (`dock_installed` off on the settings page) the duck rejects `return_home` outright (`dock_not_installed`, the user's decision on 2026-12-21); Nous says "The dock isn't set up yet, so I can't go back and charge by myself" and never says it is charging. A failed docking is `mission_failed` with `dock_failed`: say truthfully "I didn't manage to connect to the dock", not that it reached the spot in front of the dock.
- **Command table for people**: these four tools are not listed for now (catalog `hidden`), because only the duck terminal can use them; the model-tool and command-page baselines are unchanged.
- **Flag**: the duck tools are all behind `NOUS_DUCK` (no duck adapter when it is off). **But the `pages` mechanism changes shared paths** (`realtime.ts`, `apikey-call.ts`, `live-tool-caller.ts`, and the registry and dispatcher signatures), which are not behind the flag; tools without `pages` behave as before: the existing byte-for-byte tests of the tool JSON and instructions the model sees (the gate in `tests/capability-catalog.test.ts`, the snapshots in `tests/realtime-tool-names.test.ts`, `tests/skills.test.ts`) still pass, and the baselines were not regenerated.
- **Read-back of `preparing`** (navigation heartbeat: `tapgo run` started, not moving yet): `departed: false`, and the message is "the announcement is over, about to set off".

## Tests

| Item | Result |
|---|---|
| `tests/duck-voice-go-to.test.ts` (new): tool list by page, `withPage`, Dispatcher blocks non-duck-terminal calls, a changed terminal ID follows through, confirmed only from `announcing`, no `announcing` gives unconfirmed, place-file validation and hot reload, description with names marked as user data, `data.place_name` | 10 passed |
| `tests/integration-duck.test.ts`: go_to reads back `announcing` / `departing`, the message when it has already set off, a late ack, the wording and `duck_reason` of the 10 new reasons | Passed |
| Full suite (`TZ=UTC npx vitest run`) | 3928 passed, 4 skipped |

Verification level: unit and integration tests against a TypeScript fake duck marked mock. **Not run against the real duck, no real voice model, and the page has not been run in a browser**.

## Known gap

- **Arrival, failure and cancellation are not announced on their own**; they are answered only when the user asks (`mission_status`). The core's `duckLink.onEvent` handles only `wake_word` today; there is no path that turns a mission event into a sentence. The duck's own local failure expression and sound stay on.

## Suggested "event → conversation" design (later batch, needs the user's decisions)

1. When the core receives `mission_done` / `mission_failed` / `cancelled` (only for missions started by voice), it builds one fixed sentence (for example "I'm in the living room" or "I couldn't get there and stopped on the way"), without the model and without coordinates.
2. If that duck-terminal call is still open, the voice model relays it through the existing "system notice" message; if the call has ended, either (a) only record it in the mission log and say it when asked, or (b) open a short call on the duck terminal to say it.
3. For the user to decide:
   - whether to speak up after the call has ended (b opens the duck's microphone again; the privacy cost of a false wake must be written down);
   - whether to speak during the rest hours (23–06);
   - whether to announce cancellation (the user saying "stop" themselves), or only arrival and failure.

## Related

- Follows [DUCK-7](duck-speech-emotion-2026-12-04.en.md).
- Nous Duck repo: ADR-0032, PR #317 (protocol), PR #319 (reference implementation).
