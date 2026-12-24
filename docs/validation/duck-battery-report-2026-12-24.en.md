<!-- bilingual: translation-of=duck-battery-report-2026-12-24.md -->

> [繁體中文](duck-battery-report-2026-12-24.md) | [English](duck-battery-report-2026-12-24.en.md)

# Asking about the duck's battery: servo voltage, Pi power and charging

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-battery-report` (stacked on [the dock plug monitor](duck-dock-plug-2026-12-24.en.md)). The design is in ADR-0033 section 11 of the Nous Duck repo; this is its batch 4.

## What it does

A new read-only tool, `app.duck.battery`. When the user asks "how much battery does the duck have" or "is the duck charging", Nous reports three things in one sentence and adds other numbers only when asked for details. It only arranges data Nous already has: it sends no command to the duck and makes no extra hub request.

The sentence when all is well (synthetic values, translated): "servo battery 7.8 volts, normal; the Pi has not been undervolted since it started; the dock is supplying power, so it should be charging, about 13 watts at the plug."

| Item | What is reported | When it cannot be read |
|---|---|---|
| Servo battery | Volts; normal, low or too low; the warning and stop-moving thresholds; how long ago it was measured | Says it cannot be read. It is not measured while the head is relaxed; if it was already low, it says "it was low when last measured". If it was measured more than 30 seconds ago (or the duck does not say when), the report gives only the value and how long ago, without "normal" or "low" |
| Pi power | Whether it is undervolted now and whether it has been since it started | **A voltage is never reported for the Pi**: a Pi 4 has undervoltage flags but no voltage reading. Once the Pi has its own battery, it says that battery is not measured. If the flags have not been updated for more than 30 seconds, it describes only the situation at that time, not "now" |
| Charging | Charging, not charging, or unknown with the reason; plug watts; reading age | Says it is unknown and why |
| Other | Servo and CPU temperature, last charge, number of charges in the last 7 days | null or left out |

- **No percentages** (the user's decision on 2026-12-24: report the voltage value), and no guess about how long the battery will last.
- The duck's own judgement decides whether it is charging. When the duck does not know or is not connected, the report states only the plug's fact, that the plug is supplying power or that the dock is not supplying power now. It does not say that the duck is, or is not, charging. When the duck and the plug disagree, it says this is uncertain.
- The report says "the dock is supplying power" only when the plug reading shows it. When the duck says it is charging but Nous has no usable plug reading, the report says the duck judges that it is charging, and that Nous has no dock plug reading right now and cannot check.
- When the duck is not connected, its voltage is not presented as current; the last value and its age are only attached as fields (the age includes how old the reading already was; if that is unknown, no number is given). The plug reading can still be reported.
- "Not connected", "connected but the state is not updating" and "connected but no state reported yet" are told apart.
- When the charging log file cannot be read, the report says so instead of saying there were 0 charges.
- The 30-second limit is provisional and has not been checked on hardware.
- A reason Nous does not recognise is treated as unknown, and the original string is not passed to the model.

## Switches

There is no new flag: the tool appears when `NOUS_DUCK=on` and `NOUS_AIL_SERVICES` includes `duck`. The dock plug part also needs `NOUS_DUCK_DOCK_PLUG=on`; without it the report says Nous is not monitoring the dock plug.

Pi power and the charging judgement need new duck-side software (ADR-0033 batch 2, a pull request in another repo, not deployed). Until then the report says the duck does not report the Pi's power state. The older software also does not say when the voltage was measured, so the report gives only the last value and says the duck does not say how long ago.

## Tests

`tests/duck-battery-report.test.ts`: voltage levels, unreadable values, lost connection, a state that stopped updating, voltage that is too old or has no age, expired readings, no plug reading, disagreement between the two sources, unrecognised reasons, no percentages, no Pi voltage and result size. The tool lists, the model tool baseline and the command table were updated too.

Full suite (2026-12-24, macOS on this machine, `TZ=UTC npx vitest run --maxWorkers=4`): 207 files, 4116 passed, 5 skipped, 0 failed; `npm run typecheck` passes.

Verification level: **unit tests and a mock duck, with synthetic values only**. There was no real duck, no real plug and no real voice model, so whether the model follows the sentence, or adds a percentage of its own, is not known.
