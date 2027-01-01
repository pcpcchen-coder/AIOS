<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-move-2026-12-24.md) | [English](duck-voice-move-2026-12-24.en.md)

# DUCK-11 validation: short moves by voice (go forward 10 cm, turn right 90 degrees) and "a bit more to the right"

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-voice-move` (stacked on `claude/duck-look-voice` `fff79af`). The design is ADR-0034 (the Nous side of batches 4 and 5) in Open_Duck_Mini.

## What was done

- **Protocol**: `shared/duck-link.v0.schema.json` and the examples are copied as they are from Open_Duck_Mini v2 `0ff49076` (with `move`, `look.relative` and `ack.cause`, and also ADR-0033's `dock_power`; Nous has no code that sends `dock_power` yet).
  - In this version of the schema the `description` of `hello.move_limits` and `hello.look_relative` is still the text from before Open_Duck_Mini #337, which says `move` is sent only to a duck that lists `move_limits`. The code follows the new rule in #337; the validation rules are the same in both.
- **New tool `app.duck.move`** (`server/duck/move.ts`, new file): forward or back (centimetres), or turn in place to the left or right (degrees). Left and right are the duck's own.
  - **Offered only in conversations started at the duck terminal**. The real presence check runs on the duck, which answers `not_present` when nobody is there.
  - **The caps are the duck's own `hello.move_limits`**: beyond them the move is refused and the cap is said, never shrunk.
  - **The duck's settings page has a switch, `features.voice_move`** (the user decided on 2026-12-24 that it is on by default; when this was written the duck software still defaulted to off, to be changed separately). When it is off, the duck lists no caps but still lists `look_relative` (which means this version knows `move`), so Nous sends the command and lets the duck answer; that is how it can say "not turned on yet, turn it on in the settings page". To an older duck that lists neither, nothing is sent and Nous says it is not supported yet.
  - **No announcement, it moves directly** (the user's decision of 2026-12-24).
  - With no number said: 10 cm forward or back, 45 degrees for a turn, and 15 degrees for "a bit more to the right" (agreed by the user on 2026-12-24). Not calibrated on hardware.
- **Only finished is `confirmed`**: it looks only at the `walk_done` with the same `request_id` (`kind: move`, `result: done`).
  - It carries the amount the duck reports; when that is more than 20 % off the request (and more than 2 cm or 5 degrees), the message asks to say the real amount.
  - Stopped or failed is `failed`, with one sentence per reason. No report is `unconfirmed`; a link lost during the move is `unknown`.
- **Waiting times**: 7 seconds for the ack, longer than the command's validity (5 seconds), so the duck never starts after Nous has said the outcome is unknown; at most 50 seconds for it to finish (a turn takes the duck at most about 32 seconds; raised from 35 seconds on 2027-01-01, see [this record](duck-move-first-time-2027-01-01.en.md)).
- **Refused before starting**: Nous says the real reason from the duck's `ack.cause` (switch off, cannot hear the stop phrase, voltage too low, tracks did not start, and so on), never "no such capability".
- **During a mission**: when the duck answers `busy_mission`, Nous says "I'm on my way, shall I stop first?" (the user's decision of 2026-12-24).
- **"A bit more to the right"**: `look` gains `more`. To a duck that lists `look_relative` it sends a relative offset; for an older duck it converts to an absolute angle from the angle read now, and sends nothing when that cannot be read.

Without `NOUS_DUCK`, none of these tools and rules exist.

## Validation

- `tests/duck-voice-move.test.ts` (new) plus the existing duck tests, against a **mock duck**.
- The baseline of tools the model sees (`model-tools.baseline.json`) was regenerated; the only difference is `app__duck__look`. `app__duck__move` is for the duck terminal only and is not in that baseline.

## Not validated

- **Never run against the real duckd**: the duck side is Open_Duck_Mini #334 (not merged when this was written). The reason codes were checked against its code; the two ends have not run together.
- **No real hardware, no real voice model**: whether the model tells "look right" (head) from "turn right" (body) has not been tried.
- Distance is track odometry, which does not see slipping or skipped teeth; `confirmed` means "the duck says it finished", not a measured distance.
- The duck does not look ahead while moving and will run into things in front of it; it relies on short distances, slow speed, someone being next to it, and the stop phrase.
