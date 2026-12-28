<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-move-reasons-2026-12-28.md) | [English](duck-move-reasons-2026-12-28.en.md)

# Saying the real reason when the duck cannot move

Date: 2026-12-28, Asia/Taipei. Branch: `claude/duck-move-reasons`. This changes [DUCK-11, short moves by voice](duck-voice-move-2026-12-24.en.md).

## Why

On 2026-12-28 the user reported that, when asked to move, the duck often said it could not move, and also said there was a 20 cm cap. Nous's log held only the results, not the reasons. After comparing it with the duck's own records:

- Of 13 moves, 6 finished, 5 were refused by the duck and 2 were blocked by Nous itself.
- Of the 5 refused by the duck, 1 was `not_started` and 4 were `hardware_fault` / `tilt_unknown` (no reading from the heading sensor). Nous had no sentence for `tilt_unknown` and could only say that the duck reported a hardware fault.
- The 2 blocked by Nous were most likely backward moves of more than 20 cm. This is an inference: the log at the time did not record the requested value.
- Whatever the reason for a refusal, the data returned to the model included the caps, which may have led the model to give the cap as the reason for not moving.

## What changed

- **The log records the reason**: `duck_reason` and `cause` when the duck refuses; a code, the direction, the requested value and the cap when Nous blocks the move itself. Only codes and numbers; the duck's `detail` text is not logged, except for the three heading sensor codes below. Tool arguments in the wrong format are blocked earlier and do not produce this line.
- **Caps are attached only when exceeded**: when the duck answers `out_of_range`, or when Nous blocks the move itself. Forward and backward moves carry the centimetres for both directions; turns carry only degrees. All numbers are the duck's declared `hello.move_limits`.
- **Caps are stated per direction**: forward and backward are said separately. The rule given to the model now also says to mention a cap only when the message says it was exceeded.
- **Five sentences added**: `tilt_unknown`, `tilt`, `estop`, `expired` and `cancelled`. Stopping part way because of `tilt` or `tilt_unknown` also has its own sentence.
- **`not_started` tells heading sensor problems apart**: the duck puts the exact code in `detail`; `imu_unavailable`, `imu_bias_not_ready` and `imu_calibration_invalid` each have a sentence, and anything else keeps the previous wording.
- **The data returned to the model always carries `cause`**, including for causes without their own sentence.

Not changed: the duck still decides whether it can move, the values of the caps, when a command is sent, and what counts as `confirmed`.

## Verification

`tests/duck-voice-move.test.ts`, against a **mock duck**.

## Not verified

- **No real duck and no real voice model**: whether the model follows the new sentences has not been tried.
- This only changes wording and logging. The missing heading sensor readings have to be handled on the duck.
