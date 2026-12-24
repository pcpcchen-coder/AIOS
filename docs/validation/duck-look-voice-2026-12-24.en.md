<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-look-voice-2026-12-24.md) | [English](duck-look-voice-2026-12-24.en.md)

# DUCK-10 validation: turning the head by voice (look right, look up…), and what to say when it cannot turn

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-look-voice` (based on main `b11baae`). The design is ADR-0034 (batch 1) in Open_Duck_Mini.

## Why

The user reported that head turns often fail: sometimes the duck says it has no head, sometimes it says OK but does not turn. The user also decided that "look right" means **the duck's own right**.

## What was done

- **Direction parameters**: `app.duck.look` gained `direction` (left/right/up/down/center), `amount` (a_little/normal/max) and `degrees`. Nous converts them to absolute radians (`server/duck/look.ts`, new file). Right = negative `head_yaw`. The original radian parameters stay; give one kind or the other.
  - Sideways 15°/30°/45°, up and down 8°/15°/20°. These are suggested values, **not calibrated on hardware**, and the user has not decided yet; change `LOOK_AMOUNT_DEG` and `LOOK_PITCH_DEG`.
- **Plain directions now use `look`**: the old rule told the model to prefer named moves (such as `look_right`), but those duckd built-ins hold for only 2 seconds and then go back to center. Nodding, shaking, tilting and the user's own moves still use `gesture`.
- **When the head cannot move, the real reason is said** instead of "no such capability (hardware absent)":
  - Parked, or about to engage by itself: wait up to 3 seconds, then send anyway and let the duck answer with the reason.
  - "Head torque during conversation" is off: nothing is sent; the user is told to turn it on in the settings page.
  - Rest period, being put down, no torque yet: one sentence each. If the rejection lands just as the head is engaging, wait for the next state that shows the head can move, then send once more.
- **Not in position is not done**: a read-back that is not there yet is now `unconfirmed` (it was `confirmed`). When clamped, Nous says how many degrees it reached (`data.applied_deg`); when it barely moved, it says the head is already at its limit.
- **`ttl` follows the distance to turn**: it was a fixed 2 seconds, so a large turn stopped halfway.
- **Hold time**: `data.hold_s`. The duck's own value is used when reported; otherwise it is estimated from current duckd behavior and marked `hold_estimated`.
- **`mission_id` check**: `mission_status` and `cancel_mission` accept only ids the duck has reported; anything else is refused in Nous and not sent to the duck.

Without `NOUS_DUCK`, none of these tools and rules exist.

## Validation

- `tests/duck-look-voice.test.ts` (new) plus the existing duck tests, against a **mock duck**.
- The baseline of tools shown to the model (`model-tools.baseline.json`) was regenerated; the only difference is `app__duck__look`.

## Not validated

- **No real hardware, no real voice model**: whether the model picks the right parameters from the description has not been tried.
- The duck's reason strings are matched against the duckd code in Open_Duck_Mini v2. If they change there, this falls back to a generic "the head cannot move right now". Later this will read `ack.cause` from the protocol (Open_Duck_Mini #330).
- **The duck still pulls the head back about 3 seconds after it arrives, and may only turn 15°**: both need the new duckd (10-second hold, up to ±45° during conversation).
