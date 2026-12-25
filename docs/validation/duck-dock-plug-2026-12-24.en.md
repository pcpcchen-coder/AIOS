<!-- bilingual: translation-of=duck-dock-plug-2026-12-24.md -->

> [繁體中文](duck-dock-plug-2026-12-24.md) | [English](duck-dock-plug-2026-12-24.en.md)

# Knowing whether the duck is charging from the dock's smart plug

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-dock-plug-classify` (based on main `cab8efa`). The design and rules are in ADR-0033 of the Nous Duck repo; this is its batch 3 (the Nous side).

## Why

The user asked on 2026-12-24: the dock's power adapter is plugged into a smart plug, so use the plug's power draw to know whether the duck is connected to its charger. The duck has no hardware that measures charging current, so the plug's power is the only signal available today.

## What it does

- Flag `NOUS_DUCK_DOCK_PLUG` (off by default, and it also needs `NOUS_DUCK=on`). When off, no monitor is created, the plug is not touched, no file is written, and everything else behaves as before.
- When on, the core reads that plug's state from the home hub every 10 seconds and sorts it into five states: `drawing` (supplying power), `idle` (not supplying power), `plug_off` (the plug is off), `foreign_load` (too much power to be the duck) and `unknown`. The result goes to the duck as the duck-link command `dock_power`; it is not sent unless the duck's `hello` declares `dock_power: true`.
- **Read-only**: the only hub calls are `GET /api/v1/devices/{id}` and `POST /api/v1/devices/{id}/refresh` (ask the hub to read the plug again now). There is no code that switches the plug or changes its settings or schedules. Tests pin these two endpoints; if the device ID contains a slash or is made only of dots (which would change the URL path), no request is sent.
- When the duck docks it opens a confirmation window. During the window Nous asks the hub to read again every 15 seconds (at most 4 times over the LAN, 8 over the cloud) until the duck reports a result, asks to retry, or the window ends. If the duck resends the notice for the same attempt, the window is not reopened; no window opens while setup is incomplete.
- When readings stop for longer than they stay valid, the state from before the gap is not kept. Nous counts matching readings again from the new ones, and the state is "unknown" until there are enough.
- An unreadable plug, an expired reading or an unreachable hub always means "unknown", never "charging" and never "not charging". Safety decisions (low voltage, overheating, lost link) are made on the duck and do not use this signal.
- The charging log is `duck/charging.jsonl` in the local configuration directory (mode 0600, kept for 365 days): one line per charge with start and end times, watts, end reason, reading source and the duck's servo-side voltage. A repeated "charging started" from the duck does not add another charge, and neither does an old reading from before the duck left the dock. A new charge is only appended to the end of the file. If the old log cannot be read it is not overwritten, and lines that cannot be parsed stay in the file as they are; neither case is reported as "no records". If something else with a large draw is plugged in, the end reason is `foreign_load`.
- The device ID is read only from the local configuration file. It is not written to the log or the repo.

## Setup to do yourself

The user does these steps; do not paste the token into a conversation.

1. **Hub token**: if Nous can already answer questions about the home's sensors, `SMARTHOME_URL` and `SMARTHOME_TOKEN` are set, so skip this step. Otherwise follow the notes in `.env.example`.
2. **Find the plug's device ID**: open the hub's web page in a browser, open the Network tab of the developer tools, then open that plug's power chart. The request URL looks like this; the part between `devices/` and `/readings` is the device ID:

```text
/devices/<DEVICE_ID>/readings?metric=...
```

3. **Write the configuration file**: in the Nous configuration directory (`~/.config/nous` by default; the startup log prints it on the line 「憑證與設定目錄」, "credentials and configuration directory"), create `duck/dock-plug.json`:

```json
{ "device_id": "<DEVICE_ID>" }
```

4. **Turn on the flag**: add two lines to the Nous `.env` (the first may already be there):

```dotenv
NOUS_DUCK=on
NOUS_DUCK_DOCK_PLUG=on
```

5. **Restart Nous** and look at the log (its messages are in Chinese):
   - 「充電座插座：開始監看（只讀，不開關插座）」 (monitoring started, read-only): setup is complete.
   - 「還沒設定好（缺 …）」 (not set up yet, missing …): add what it names. Until then the duck receives "unknown".
   - 「沒有啟動，…」 (not started): the configuration file is wrong; the reason follows.
   - 「鴨子沒有收下 dock_power（…）」 (the duck did not accept dock_power): the duck refused it; the reason follows.
   - 「讀不到，…」 (cannot be read, …): the reason and what to check follow, for example the hub cannot be reached, the token is not accepted (401), the plug is not found (404) or the reading is too old. It is written only after two polls in a row agree, and at most once an hour for the same reason; when reading works again after such a line, 「又讀得到了」 (readable again) is written.
   - 「讀不到，讀值太舊」 (reading too old): shorten the hub's background update interval for this plug. Over the LAN, Nous only uses readings from the last 90 seconds.
   - If the duck's software does not support this yet, nothing is sent and no error appears; Nous still keeps its local charging log.

To turn it off, remove the `NOUS_DUCK_DOCK_PLUG` line or set it to `off`, then restart Nous.

## Adjustable numbers (all provisional, not measured)

Everything in `duck/dock-plug.json` except `device_id` is optional. An unreasonable value stops the whole feature from starting; it is never silently replaced.

| Field | Default | Meaning |
|---|---|---|
| `drawing_min_w` | 2.0 | At or above this many watts counts as supplying power |
| `idle_max_w` | 1.0 | Below this many watts counts as not supplying power |
| `foreign_load_w` | 20 | Above this many watts it does not look like the duck's charger |
| `consecutive` | 2 | How many matching readings in a row are needed to change state |
| `between_hold_s` | 60 | For watts in between, how many seconds the previous state may be kept |
| `valid_s` | LAN 90, cloud 360 | How long a reading stays valid |
| `confirm_window_s` | LAN 60, cloud 120 | Confirmation window in seconds when the duck does not give one |
| `window_max_refresh` | LAN 4, cloud 8 | How many times per window the hub may be asked to read again |
| `cloud_charging_refresh_s` | 35 | How often to read again over the cloud while charging |
| `suspend_s` | 1800 | How long to stop asking after the cloud refuses or repeated reads fail |
| `max_refresh_per_day` | 1000 | How many times a day the hub may be asked to read again |

From looking at the chart, the user saw about 13 W while charging, 0 W otherwise, and about one point every 30 seconds. These are rough values, not measurements. Power drops as the duck gets close to full, and **how far it drops has not been measured**; below `idle_max_w` it will be treated as not charging.

## Tests

| What is tested | File |
|---|---|
| Classification rules, reading age, consecutive readings | `tests/duck-dock-plug.test.ts` |
| Polling, re-reads in the confirmation window, backing off, daily limit, only two endpoints | `tests/duck-dock-plug-monitor.test.ts` |
| Charging log | `tests/duck-charging-log.test.ts` |
| Configuration file | `tests/duck-dock-plug-config.test.ts` |
| When the plug cannot be read, the log gives the reason without repeating itself, and without the device ID, token, address or any text from the hub | `tests/duck-dock-plug-trouble.test.ts` |
| Wiring into Nous: zero plug requests with the flag off, the duck receives readings with it on, nothing sent to an older duck, `unknown` when setup is missing, no reads after stopping, no device ID or token in the log | `tests/duck-dock-plug-service.test.ts` |

Full suite (2026-12-24, macOS on this machine, `TZ=UTC npx vitest run --maxWorkers=4`): 206 files, 4098 passed, 5 skipped, 0 failed; `npm run typecheck` passes. Three runs the same day with the default parallelism each had 1 to 4 timeouts in memory, task or voice tests (no failed assertions and no duck tests); the version without this change (`df64c7a`) also had 3 such timeouts on the same machine.

Verification level: **unit tests plus a fake hub and a fake duck on this machine (both mocks)**. Not done:

- Never connected to the real hub or plug, and never turned on in the Nous that is in use.
- **The response to `POST …/refresh` has not been checked against a running hub.** The hub's code returns the same device object as `GET`, but that is an assumption. The program does not depend on it: a response without the reading time, age, power or switch state is not used, and one `GET` is sent instead.
- Never run against the real duckd; the duck-side code that receives `dock_power` (ADR-0033 batch 2) is in a pull request in another repo and has not been deployed.
- The steps for finding the device ID come from reading the hub's web code; nobody has walked through them on screen.
- Nobody has put the duck on the dock and measured the power.

## Update, 2026-12-25

- The user turned monitoring on in the Nous that is in use and asked the duck by voice; the duck said it was charging (on the real robot, reported verbally by the user). The reaction after leaving the dock and the charging log have not been verified.
- Turning it on got stuck in turn on a wrong hub address, a device ID that was not the hub's own, and a hub that read this plug only once an hour. The log gave no reason at the time, which is why the 「讀不到，…」 lines above were added. That part has unit tests only (fake hub) and has not run in the Nous that is in use.

## Not done yet

- A full answer to "how much battery does the duck have", with servo voltage, Pi power and charging state (ADR-0033 batch 4, a separate PR).
- Measurements with the user present: power when docking, when leaving and when nearly full, and how long the reading takes to change after docking. The numbers above will be adjusted afterwards.
