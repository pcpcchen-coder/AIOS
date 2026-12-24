<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-look-voice-2026-12-24.md) | [English](duck-look-voice-2026-12-24.en.md)

# DUCK-10 validation: turning the head by voice (look right, look up…), and what to say when it cannot turn

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-look-voice` (based on main `b11baae`). The design is ADR-0034 (batch 1) in Open_Duck_Mini.

## Why

The user reported that head turns often fail: sometimes the duck says it has no head, sometimes it says OK but does not turn. The user also decided that "look right" means **the duck's own right**.

## What was done

- **Direction parameters**: `app.duck.look` gained `direction` (left/right/up/down/center), `amount` (a_little/normal/max) and `degrees`. Nous converts them to absolute radians (`server/duck/look.ts`, new file). Right = negative `head_yaw`. The original radian parameters stay; give one kind or the other.
  - Sideways 15°/30°/45°, up and down 8°/15°/20°. The sideways set is the user's decision of 2026-12-24; the up and down set is a suggestion (the upper limit is set by the user on the duck settings page; it was +30° on the real duck on 2026-12-24). Neither is **calibrated on hardware**. To change them, edit `LOOK_AMOUNT_DEG` and `LOOK_PITCH_DEG`.
  - **"Look up" goes up from where the head is now** (fixed 2026-12-24): during a conversation the duck's head is already raised (set to +20° on the real duck), so the fixed +15° sent before would lower it by about 5°. It is now a relative move; on the real duck it is expected to rise only about 10° more during a conversation (limit +30°), and Nous says that is as far as it goes; when it is already at the top, Nous says so. Tested only with the mock duck.
  - **"Look ahead" no longer lowers a raised head** (fixed 2026-12-24): it used to send 0° pitch as well, which would lower the +20° conversation pose. It now returns only the sideways turn and the tilt to the front, and raises the head to level only when it is lowered. Tested only with the mock duck.
- **Plain directions now use `look`**: the old rule told the model to prefer named moves (such as `look_right`), but those duckd built-ins hold for only 2 seconds and then go back to center. Nodding, shaking, tilting and the user's own moves still use `gesture`.
- **When the head cannot move, the real reason is said** instead of "no such capability (hardware absent)":
  - The command is always sent and the duck answers whether it can move. The duck's state arrives only once a second, so refusing from the last state easily misjudges the start of a conversation.
  - Rest period, being put down, no torque yet, "head torque during conversation" off: one sentence each.
  - With no torque yet, wait up to 3 seconds; once the next state shows the head can move, send once more.
- **Not in position is not done**: a read-back that is not there yet is now `unconfirmed` (it was `confirmed`). When clamped, Nous says how many degrees it reached (`data.applied_deg`); when the head was already there as the command was sent (judged from the first state the duck sends after receiving the command, not the last one at hand, which can be up to 1 second old), it says the head is already at its limit.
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
