<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-power-notify-2027-01-02.md) | [English](duck-power-notify-2027-01-02.en.md)

# Mac notifications when the duck's battery is too low

Date: 2027-01-02, Asia/Taipei. Branch: `claude/duck-power-notify` (based on main `ff7ffca`); the voltage at rest is on `claude/duck-rest-voltage` (based on main `79439a2`).

Flag `NOUS_DUCK_POWER_NOTIFY` (default `off`, accepts only `on` and `off`; also needs `NOUS_DUCK=on`). **A test notification does appear on the Mac. A real low voltage has not happened yet, and no shutdown event from the real duck has been received.**

## Before this change

The duck already sent a `battery_low` event, but Nous told nobody when it arrived. A disconnection was only logged as "stale" or "closed", so the duck shutting itself down looked the same as a lost connection.

## When it notifies

| Situation | Based on | Notification (translated) |
|---|---|---|
| Low voltage and not charging | `state.battery.alert_level` is `warn` or `critical` and `charging` is `false`, for 10 seconds | The servo battery is low (7.0 V) and not charging. |
| Low voltage, charging unknown | As above, but `charging` is `null`, for 90 seconds | The servo battery is low (7.0 V); it is not known whether it is charging. |
| The duck is about to shut itself down | `data.action` of the `battery_low` event is `power_off`; notifies on arrival | The battery is too low (servo battery 6.5 V). The duck is about to shut itself down. |

- **The first two use the state, not the event.** The event is sent once, only when things get worse, and is not resent after a disconnection. It is also not sent when the voltage drops first and charging stops later. Reading the state covers these cases.
- **The voltage is shown only when there is one.** In order: the present reading, a reading at rest no older than 10 minutes, then a reading from an event no older than 6 minutes; otherwise no number is shown. It is the servo battery's voltage, not the charge of the whole duck.
- **One notification per low-voltage episode.** It can notify again after 10 minutes of normal voltage or of charging, followed by another drop. A shutdown is still notified even if low voltage already was.
- **If macOS returns an error, it retries every 30 seconds.**
- Notifications only: it does not speak and sends the duck no command, day or night. For a simulated duck the title says "Duck (simulated)".
- All the seconds and minutes are provisional.

## The voltage at rest

While its head is relaxed the duck measures about once every 3 minutes and reports the value in `state.battery.rest_voltage_v` and `rest_reading_age_s`, always both or neither. It is not the present voltage, so it is kept apart from `voltage_v`.

When asked about the battery (`app.duck.battery`):

| Reading | Wording (translated) |
|---|---|
| At rest, within 10 minutes | the servo battery read 7.0 volts at rest about 2 minutes ago, low |
| At rest, older than 10 minutes | the servo battery cannot be read right now (the last reading taken at rest is too old) |
| Neither field (older duck) | As before: it is not measured while the head is relaxed |

The age includes the time since Nous received it. `volts` stays `null` and the value at rest is in `rest_volts`; words such as "low" follow the duck's own judgement. This part does not depend on the flag.

The schema and examples are copied unchanged from Open_Duck_Mini `7f6c13cb`; `protocol_version` is still `0.1`. The same schema also brings in the definitions of `state.move` and the projector, which had not been copied before; Nous does not use them yet.

## Telling a shutdown from a lost connection

| Before the disconnection | Recorded as | Wording when asked about battery or status |
|---|---|---|
| `power_off` was received and its time limit has not passed | `low_battery_power_off` | The duck said it would shut down because its battery was too low, and then disconnected |
| Anything else | `unknown` | The duck disconnected for an unknown reason |

The time limit is the number of seconds in the event plus 6 minutes, because the duck waits up to 5 more minutes during a conversation. If it is still connected after that, the shutdown did not happen, and a later disconnection counts as unknown. The record is cleared when the duck reconnects.

**This is inferred from the order of events; it does not confirm that the duck has shut down.** Dropping off Wi-Fi within the time limit is also recorded as a shutdown. Losing the connection does not itself cause a notification.

The results of `app.duck.battery` and `app.duck.status` gain `data.disconnect` only when the flag is on and the duck is disconnected.

## How it notifies

`npm start` uses `osascript`, which is part of macOS, so nothing is installed; the macOS app uses its existing notifications. The title and body are passed as arguments and are never inserted into the script. macOS may ask for permission to show notifications, which the user has to grant.

`osascript` returning no error does not mean the user saw the notification. It may stay hidden when notifications are not allowed, in a Focus mode, or while the screen is locked, and Nous cannot tell.

## What it cannot do

- There is no notification while the duck and Nous are disconnected, while the Mac is asleep, or while Nous is not running. The duck's automatic shutdown must not depend on this notification.
- The record is kept in memory only. If the voltage is still low when Nous restarts, it notifies again, and it does not remember why the duck last disconnected.
- Notifications for wake-up plans still do not appear under `npm start`. They contain the name of a place, and other programs on the same computer can see the arguments of `osascript` while it runs, so they were kept separate and not connected here.

## Depends on the duck side

`action` and `action_in_s` follow Open_Duck_Mini [PR #594](https://github.com/pcpcchen-coder/Open_Duck_Mini/pull/594), and the voltage at rest follows [PR #595](https://github.com/pcpcchen-coder/Open_Duck_Mini/pull/595); both are merged. Until the software on the duck is updated, its level does not change while resting, and it sends neither the voltage at rest nor the shutdown event.

## Verification

Level: **unit tests**, with a fake connection, a mock duck, synthetic voltages and a fake notification. Every situation above, the flag being off, retries, reconnection and the simulated label are tested. Separately, on 2027-01-02 at 12:34 the same code sent one test notification and the user saw it; it was run from a terminal, not by Nous in the background. Not verified: a notification sent by Nous in the background, and the events and voltage at rest sent by the real duck.
