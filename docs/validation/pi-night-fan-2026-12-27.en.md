<!-- bilingual: source=zh-TW -->

> [繁體中文](pi-night-fan-2026-12-27.md) | [English](pi-night-fan-2026-12-27.en.md)

# FAN-1: Pi fan off at night with a thermal guard (2026-12-27)

Status: **only cloud fixtures and tests against a fake sysfs; never run on a real Raspberry Pi 4.** The tests here show that the program's decisions and the files it writes match the design. They do not show that the real fan stops or restarts, or that the Raspberry Pi OS kernel accepts these writes. The hardware steps are in section 6; the feature passes on real hardware only after George has run them at home.

## 1. George's request

- In night mode (George's night hours are 23:00–06:00, already configurable), also turn off the Raspberry Pi 4 fan.
- It must be a checkbox in the settings page.
- Hardware: **the official Raspberry Pi 4 Case Fan on GPIO14**. Switching the fan by temperature threshold is already done outside Nous by `dtoverlay=gpio-fan` (the kernel's gpio-fan driver with its thermal binding); **daytime behaviour must stay exactly as is**.

## 2. What was built

| Part | Files | Content |
| --- | --- | --- |
| Setting | `prototype/ambient-shell/shared/day-night.ts` | `DayNightPrefs.fan_off`, **default false**; `parseDayNightPatch` accepts only true/false; an old `day-night.json` without the key loads the default |
| Decision | `shared/day-night.ts` `fanWanted` | `off` only at night with `fan_off` on, otherwise `auto`. It uses the same `mode` as `screenWanted` (the page's `decideDayNight`: night hours, a dark camera reading, a manual switch). Like `screen_off`, it ignores `night_effects` |
| Page report | `src/screen-reporter.ts`, `src/main.ts`, `src/api.ts` | The Pi page sends `fan` together with the screen state; a change in the fan alone is also sent at once |
| Core | `server/terminal-display.ts`, `server/app.ts`, `server/nous.ts` | `GET /api/terminal/display` gains `fan` (valid for 30 s after the page's report, otherwise `auto`); the new `POST /api/terminal/fan` takes the real state and temperature reported by `aios-fan`, kept in memory only and no longer shown after 30 s without an update; `settings.day_night.fan` carries it to the settings page |
| Settings page | `src/views.ts`, `src/voice-volume.ts`, `src/messages.en.json` | A "Turn off the Pi fan at night" toggle below "Turn the Pi screen off after 5 idle minutes at night", with the Pi's report shown next to it as is; both languages are in the shared translation table |
| Pi service | `terminals/rpi4/bin/aios-fan`, `systemd/aios-fan.service`, `lib/common.sh` | Reads the core every 2 s, controls the fan and reports back; `ExecStopPost=aios-fan --restore` |
| Install | `terminals/rpi4/install.sh`, `uninstall.sh`, `bin/aios-doctor` | udev rule `/etc/udev/rules.d/90-aios-fan.rules`; enables and restarts the service; uninstall stops the service and removes the rule; diagnostics gain a "night fan off" line |

Nothing was added to the Mac menu bar: its "Day/night mode" section has only the manual switch today, with no night options such as `screen_off`, so under the existing split the option lives only in the settings page.

## 3. How the fan is controlled and why

`dtoverlay=gpio-fan` makes the gpio-fan driver register a thermal cooling device (`/sys/class/thermal/cooling_deviceN`, `type` `gpio-fan`, `max_state` 1) bound to an active trip point of the CPU thermal zone (a Pi 4 has only `thermal_zone0`), which the `step_wise` governor switches by temperature.

| Candidate | Verdict | Why |
| --- | --- | --- |
| Cooling device `cur_state`, with the zone on the `user_space` governor while `aios-fan` holds the fan (off at night, on during the thermal guard) | **Chosen** | Goes through the kernel's thermal interface and does not fight the driver for the GPIO; the `user_space` governor does not change cooling devices, so the written value stays. The critical trip point (overheat shutdown) is handled by the thermal core whatever the governor, so it still works. Restoring the original governor is the hand-back |
| Cooling device `cur_state`, governor kept on `step_wise` | **Fallback** (when the kernel has no `user_space`) | `step_wise` only writes the cooling device when its target changes (crossing the trip temperature), so rewriting 0 every 2 s holds the fan; at a crossing the fan runs for at most 2 s |
| Setting the thermal zone's `mode` to `disabled` | Rejected | Stops monitoring of the whole zone, including the critical trip point's overheat shutdown |
| The gpio-fan hwmon `pwm1_enable` / `pwm1` / `fan1_target` | Rejected | The thermal framework's `set_cur_state` ignores `pwm1_enable` and overwrites it whenever the governor's target changes; `pwm1_enable=0` also runs the fan at full speed |
| Setting GPIO14 directly with `pinctrl` | Rejected | Bypasses the driver, so the state the driver and the thermal framework believe in differs from reality, and a clean hand-back cannot be guaranteed |

**Marker before governor**: before taking the fan, `aios-fan` writes the original governor to the marker file `aios-fan-forced` in the runtime directory, and switches to `user_space` only after that write succeeds. If the marker cannot be written, it does not switch the governor or turn the fan off; it logs one line with the reason, reports `error`, and keeps running (`set -e` does not end it). So whenever it is interrupted (SIGKILL included), `--restore` knows what to put back.

**Read back after writing**: after writing `cur_state` it reads it again, and reports `forced_off` only if it reads 0 and `thermal` only if it reads `max_state`. Otherwise it hands back to the kernel and reports `error` (fan present but not controllable).

**Handing back to the kernel**: restore the governor kept in the marker (`step_wise` when none), then always write the fan on (`max_state`). It never computes "off" itself: writing a computed 0 can leave `step_wise` with a stale target, and on 6.6 kernels the fan can then stay off above the trip temperature. "On" is the safe direction, and `step_wise` then decides by temperature when to stop it; after a hand-back the fan may run longer than it would under the kernel alone, and how long depends on the kernel version (not verified on hardware).

**Left on `user_space` with no marker**: in the daytime (`auto`), if the zone is on `user_space` and there is no marker (for example an older `aios-fan` interrupted between its two writes), `aios-fan` switches it back to `step_wise`, writes the fan on and logs one line. It does so only when `available_policies` offers `step_wise` and the kernel config (`/boot/config-$(uname -r)`) does not make `user_space` the default governor.

**Side effects of `user_space`**: while the zone is on the `user_space` governor, the kernel sends a uevent to user space every time it evaluates the zone (udev keeps receiving events; this kit's udev rule only matches the `add` action, so it does not re-run). Passive trip points on the same zone (cooling devices that throttle through cpufreq) are not driven by the kernel either. According to the Raspberry Pi documentation, Pi 4 thermal throttling is done by the firmware, independently of the Linux thermal governor, so the practical effect should be small, but this has not been confirmed on hardware.

**Detection at install time**: find the cooling device whose `type` is `gpio-fan`, then the thermal zone whose `cdevN` link points at it. If none is found, `aios-fan` logs one line "No gpio-fan cooling device found", reports `unavailable` and writes nothing; `aios-doctor` shows a WARN.

**Permission**: the udev rule lets the `gpio` group write only two attributes: the gpio-fan cooling device's `cur_state` and the thermal zone's `policy`. No sudoers entry; the service is a user service and needs no root. If the user is not in the `gpio` group, the installer says so; if `cur_state` is not writable, `aios-fan` reports `error` (fan present but not controllable) and says to re-run `install.sh` or reboot.

## 4. Safety thresholds and rationale

| Name | Value | Why |
| --- | --- | --- |
| `FAN_GUARD_HIGH_C` / `FAN_GUARD_HIGH_MC` | 75 °C | Pi 4 firmware starts throttling at 80 °C (harder at 85 °C); 75 °C leaves a 5 °C margin so the fan runs before throttling. It also matches the temperature grades of `aios-doctor` (WARN from 70 °C, FAIL from 80 °C) |
| `FAN_GUARD_LOW_C` / `FAN_GUARD_LOW_MC` | 65 °C | 10 °C of hysteresis, so the fan does not switch every 2 s around 75 °C |

**How the thermal guard works**: at 75 °C `aios-fan` does not hand back to the kernel. It keeps the zone on `user_space` and holds `cur_state` at `max_state` (fan on) until the temperature is below 65 °C, then goes back to off at night or hands back in the daytime. The reason: the trip temperature of `dtoverlay=gpio-fan` is often 80 °C, so after a hand-back to `step_wise` the kernel would turn the fan off between 75 and 80 °C and the guard would not hold. Without `user_space`, it rewrites `max_state` every 2 s during the guard. If the service restarts while the temperature is already at 65 °C or more, that also counts as the guard (it never turns the fan off right at start-up).

Both values live in `shared/day-night.ts` (settings page note) and `terminals/rpi4/lib/common.sh` (`readonly`, not changeable through environment variables); `tests/day-night-mode.test.ts` checks that both agree.

Every failure hands back to the kernel:

| Case | Result |
| --- | --- |
| Day, or the option off | The fan is not touched (if `aios-fan` never held it, nothing is even written) |
| Core unreachable (tunnel down), page silent for 30 s | The core or `aios-fan` treats it as `auto` → hand-back |
| Temperature unreadable or not an integer | `auto` → hand-back |
| Service stopped | The `EXIT` trap hands back; `ExecStopPost=aios-fan --restore` also hands back (it runs after a crash or SIGKILL too) |
| Reboot | sysfs returns to the kernel defaults; the marker file is in the runtime directory and goes too |
| No gpio-fan | Nothing is written; `unavailable` is reported |
| gpio-fan present but `cur_state` not writable | Nothing is written; `error` is reported |
| Marker cannot be written | The governor is not switched and the fan is not turned off; `error` is reported and the service keeps running |
| `cur_state` reads back wrong after a write | Hand-back; `error` is reported |
| Daytime finds the zone on `user_space` with no marker | Back to `step_wise` and the fan written on (when `step_wise` is offered and `user_space` is not the kernel default) |

Known limitation: if the Pi's whole user space hangs (the service neither stops nor crashes), the `user_space` governor keeps the fan in the last written state (off at night), leaving only the critical trip point and firmware throttling as protection. That is the cost of using `user_space`; the 2-second thermal guard of `aios-fan` needs the script itself to be running.

## 5. Test results (cloud container, 2026-12-27)

| Test | Result |
| --- | --- |
| `bash terminals/rpi4/tests/dry-run.sh` (root) | PASS: 247 checks (149 before FAN-1; 98 new in FAN-1, including the 26 from the review fixes and shellcheck) |
| Same, as a regular user | PASS: 251 checks (4 more: a read-only `cur_state` reports `error`; skipped as root because root ignores file permissions) |
| `shellcheck -x` (the same files as CI, ShellCheck 0.12.0) | Clean |
| FAN-1 block of `tests/day-night-mode.test.ts` | 7 tests pass: default, validation and old-file load; the day/night decision (hours, dark camera, manual switch, `night_effects` off, option off); the page report; core relay and staleness; real-state staleness and notifications; matching thresholds |
| HTTP test in `tests/day-night-mode.test.ts` | Extended: `fan` in `GET /api/terminal/display`, 400 on bad input, `auto` when an old page sends no `fan`, `POST /api/terminal/fan` and `settings.day_night.fan` |
| `tests/voice-volume.test.ts` | 1 new test: the toggle sits below screen-off, sends `fan_off`, and shows the six state texts (`error` included) as reported |

The fake sysfs covers: daytime touches no file; night writes 0 to `cur_state`, switches to `user_space` and remembers the original governor; `--restore` restores the governor and always writes 1 (at 52 °C and at 45 °C alike); `--restore` touches nothing without a marker; an unreachable core hands back and writes 1; 76 °C writes 1, keeps `user_space` and the marker, and reports `thermal`; after a restart the fan stays on at 70 °C and goes off again at 60 °C; without `user_space` the guard rewrites to 1 a fan that `step_wise` turned off; a marker whose parent is a regular file exits 0, keeps the governor on `step_wise`, does not turn the fan off, logs one line and reports `error`; `user_space` with no marker goes back to `step_wise` with the fan written on in the daytime, and is left alone when `user_space` is the kernel default or `step_wise` is not offered; a write that does not take effect reports `error`, hands the governor back and removes the marker; an unreadable temperature never holds the fan off; without `user_space` it still writes 0 and leaves the governor alone; with no gpio-fan it logs one line, writes nothing and does not ask the core; an unknown option exits 2. The pure function `fan_decide` also checks the hysteresis: off at 74.999 °C, on at 75 °C, still on in the `thermal` state at 65 °C and 70 °C, off again at 64.999 °C; on a fresh start (no previous state) on at 70 °C and off at 64.999 °C.

A full loop also ran once in the container against a fake sysfs (not in CI, the version before the review fixes): off at 50 °C, on after changing to 77 °C, still on at 70 °C, off again at 60 °C, a `cur_state` set back to 1 was rewritten to 0 within 2 s, and after SIGTERM it exited 143 with the governor back on `step_wise` and the marker removed.

The same `npx vitest run` had 2 failures unrelated to this batch (the "log cannot be written" cases in `duck-autonomy.test.ts` and `duck-autonomy-act.test.ts`): they fail the same way on main before the change when run as root, because root ignores read-only permissions.

## 6. George's home test steps (not yet run)

First update the repo on the Pi and re-run `bash terminals/rpi4/install.sh`, then run `aios-doctor`; the "night fan off" line should be `PASS  night fan off: gpio-fan, aios-fan.service active` (or the Chinese PASS line). In another terminal, watch the log: `journalctl --user -u aios-fan.service -f`.

1. **Tick the option**: turn on "Turn off the Pi fan at night" in the settings page. In the daytime the line next to it should say "The system controls the fan by temperature (xx °C)", and the fan behaves as before.
2. **Fan off at night**: press "Switch to night" (manual switch) or wait for 23:00. Within 2 s the log shows `Fan: off for the night`, the line next to the option says "Fan off for the night (xx °C)", and the fan stops. Check: `cat /sys/class/thermal/cooling_device*/cur_state` (the gpio-fan one is 0) and `cat /sys/class/thermal/thermal_zone0/policy` (`user_space`, if the kernel offers it).
3. **Thermal guard**: still at night, warm the Pi, for example `sudo apt-get install -y stress-ng` then `stress-ng --cpu 4 --timeout 600`, while watching `vcgencmd measure_temp`. At 75 °C the log shows `Fan: thermal guard, held on until below 65 °C`, the line next to the option says "Thermal guard: the fan is running and turns off again below 65 °C (xx °C)", and the fan starts; `policy` is still `user_space` (if the kernel offers it) and the gpio-fan `cur_state` is 1. After stopping the stress test, the fan stops again once the temperature is below 65 °C.
4. **Stop the service**: while the fan is held off at night, run `systemctl --user stop aios-fan.service`. The log shows `Fan: handed back to the kernel's temperature control`, `policy` goes back to `step_wise`, and the fan starts; `step_wise` then decides by its trip temperature when it stops. Please note how long the fan ran before stopping (when the temperature is below the `temp` of the `dtoverlay`). Finally `systemctl --user start aios-fan.service` resumes it.

Please note: the Raspberry Pi OS version and `uname -r`, `cat /sys/class/thermal/thermal_zone0/available_policies` (whether `user_space` is there), and for each step the temperature and whether the fan really stopped or ran. Without `user_space`, step 2 uses the fallback, and the fan may run briefly when the temperature crosses the kernel's trip point before stopping again; that is expected.

## 7. Rollback

Turning "Turn off the Pi fan at night" off in the settings page restores the original behaviour (`aios-fan` hands back and no longer touches the fan). To remove it entirely: `systemctl --user disable --now aios-fan.service`, or run `uninstall.sh` (which removes the udev rule).

## 8. Review fixes (2026-12-27)

Fixes after the review of commit `86851d8`; each has a dry-run or vitest check that fails on `86851d8`.

| Problem | Fix | Check |
| --- | --- | --- |
| `user_space` was set before the marker was written: a marker failure (`set -e` ended the script) or a SIGKILL in between left `user_space` with nothing to restore it | The marker (with the original governor) is written before the governor changes; if it cannot be written, the fan is not turned off, `error` is reported, one line is logged and the service keeps running. In the daytime, `user_space` with no marker goes back to `step_wise` (when `step_wise` is offered and `user_space` is not the kernel default) | A marker whose parent is a regular file; the three cases of `user_space` with no marker |
| Handing back wrote a computed 0, which could leave `step_wise` with a stale target and the fan off above the trip | Every hand-back writes `max_state` and lets `step_wise` decide when to stop; `kernel_state` removed | `--restore` writes 1 at 45 °C too |
| The 75 °C guard actually handed back to `step_wise`, which turns the fan off when the trip is 80 °C | During the guard the zone stays on `user_space` with `cur_state` held at `max_state` until below 65 °C; without `user_space` it is rewritten every pass | `user_space` kept at 76 °C; 1 rewritten without `user_space` |
| `forced_off` was reported even when the write failed | Read back after writing; `forced_off`/`thermal` only when the value is right, otherwise hand back and report the new `error` state; the core's `POST /api/terminal/fan` accepts `error`; the settings page tells "no fan found" apart from "fan found but not controllable" in both languages | `error` reported when a write does not take effect; HTTP and settings-page tests |
| Hysteresis was lost on restart (straight to off between 65 and 75 °C) | No previous state with the temperature at 65 °C or more counts as `thermal` | `fan_decide` and a restart at 70 °C |

Documentation corrected to match: the Pi README, the prototype README, the status table and sections 3, 4, 5 and 6 here no longer say the guard runs the fan "as usual" or that the hand-back "writes back from the trip point", and they describe the side effects of `user_space`. Still not run on a real Pi.
