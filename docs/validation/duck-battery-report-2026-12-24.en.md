<!-- bilingual: translation-of=duck-battery-report-2026-12-24.md -->

> [繁體中文](duck-battery-report-2026-12-24.md) | [English](duck-battery-report-2026-12-24.en.md)

# Asking about the duck's battery: servo voltage, Pi power and charging

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-battery-report` (stacked on [the dock plug monitor](duck-dock-plug-2026-12-24.en.md)). The design is in ADR-0033 section 11 of the Nous Duck repo; this is its batch 4.

## What it does

A new read-only tool, `app.duck.battery`. When the user asks "how much battery does the duck have" or "is the duck charging", Nous reports three things in one sentence and adds other numbers only when asked for details. It only arranges data Nous already has: it sends no command to the duck and makes no extra hub request.

The sentence when all is well (synthetic values, translated): "servo battery 7.8 volts, normal; the Pi has not been undervolted since it started; the dock is supplying power, so it should be charging, about 13 watts at the plug."

| Item | What is reported | When it cannot be read |
|---|---|---|
| Servo battery | Volts; normal, low or too low; the warning and stop-moving thresholds; how long ago it was measured | Says it cannot be read. It is not measured while the head is relaxed; if it was already low, it says "it was low when last measured" |
| Pi power | Whether it is undervolted now and whether it has been since it started | **A voltage is never reported for the Pi**: a Pi 4 has undervoltage flags but no voltage reading. Once the Pi has its own battery, it says that battery is not measured |
| Charging | Charging, not charging, or unknown with the reason; plug watts; reading age | Says it is unknown and why |
| Other | Servo and CPU temperature, last charge, number of charges in the last 7 days | null or left out |

- **No percentages** (the user's decision on 2026-12-24: report the voltage value), and no guess about how long the battery will last.
- The duck's own judgement decides whether it is charging. When the duck cannot judge yet, the report says only that the plug is supplying power, not that the duck is charging. When the duck and the plug disagree, it says this is uncertain.
- When the duck is not connected, its voltage is not presented as current; the last value and its age are only attached as fields. The plug reading can still be reported.
- A reason Nous does not recognise is treated as unknown, and the original string is not passed to the model.

## Switches

There is no new flag: the tool appears when `NOUS_DUCK=on` and `NOUS_AIL_SERVICES` includes `duck`. The dock plug part also needs `NOUS_DUCK_DOCK_PLUG=on`; without it the report says Nous is not monitoring the dock plug.

Pi power and the charging judgement need new duck-side software (ADR-0033 batch 2, not finished). Until then the report says the duck does not report the Pi's power state; servo voltage still works, but without "normal" or "low".

## Tests

`tests/duck-battery-report.test.ts`: voltage levels, unreadable values, lost connection, expired readings, disagreement between the two sources, unrecognised reasons, no percentages, no Pi voltage and result size. The tool lists, the model tool baseline and the command table were updated too.

Verification level: **unit tests and a mock duck, with synthetic values only**. There was no real duck, no real plug and no real voice model, so whether the model follows the sentence, or adds a percentage of its own, is not known.
