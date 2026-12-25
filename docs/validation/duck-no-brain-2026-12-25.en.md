# The duck's terminal page does not draw the brain (DUCK-13)

[中文](duck-no-brain-2026-12-25.md)

Date: 2026-12-25. No flag: it only depends on whether this page is the configured duck terminal (`NOUS_DUCK_TERMINAL`).

## Why

The Pi on the duck opens this page in headless Chromium to listen and play sound. No screen is attached. The brain was still being drawn all the time, and headless Chromium has no hardware GPU, so the CPU was drawing for nobody.

## What changed

- The duck's terminal page does not create the brain, hides the canvas, and never calls `requestAnimationFrame`.
- The same page also leaves out the clock corner, the home corner and memory photos, and turns off CSS animations, transitions and background blur. Without the home corner, this page also stops reading the home hub's state on a timer.
- Whether a page is the duck's terminal is only known once the core's settings arrive. So the Mac window, plain browsers and `rpi4` still start drawing at load. Other terminal pages start once the settings arrive, and do not draw while the settings cannot be read.
- The decision is in `src/brain-gate.ts`; `src/brain.ts` is unchanged.

## Does anything depend on the drawing loop?

From reading the code: only `brain.ts` in `src/` uses `requestAnimationFrame`, and nothing waits for a CSS animation to end. Call phases, speech level, emotion, countdowns and heartbeats use events or timers. The "measured frames per second" line in settings reads the brain's statistics, and shows "—" on the duck page.

## Checks

Browser check: the real built page, the real core and real WebRTC; **the upstream is fake, the microphone is Chromium's fake device, and the duck is MockDuck**. The same script also ran on the build from before the change (`--baseline`), with the same functional results.

| Item | Before | After |
|---|---|---|
| Duck page idle for 5 s: `requestAnimationFrame` / canvas drawing calls | 300 / 80,791 | 0 / 0 |
| Duck page in a call for 2 s | 120 / 32,489 | 0 / 0 |
| Main window, `rpi4` and another terminal, idle for 3 s | 180 calls | 180 calls |
| Connects after the wake word, microphone packets | about 50 per second | about 50 per second |
| Call phases reported | connecting, listening, hearing, thinking, speaking, listening | same |
| Speech level reports | 3 | 3 |
| Speech emotion | `happy` | `happy` |
| Saying goodbye (「再見」) | the page hangs up by itself | same |
| Nobody speaks after the wake word | ends after 10 s | ends after 10 s |
| Core restart | the page reconnects by itself and can be woken again | same |
| Terminal heartbeat | present | present |

It ran on macOS 27.3.1 with the headless Chromium of Playwright 1.63.0. The Pi uses its system Chromium with `--headless=new`; whether the two headless modes are the same was not confirmed, so the table above does not stand for the Pi.

Receive-only speech: `scripts/verify-duck-speak-only-browser.mjs` was run again on the build with this change and passed. Unit tests: `tests/brain-gate.test.ts`.

How to run (run `npx vite build` first; `PLAYWRIGHT_MODULE` may name a playwright install):

```bash
node scripts/verify-duck-no-brain-browser.mjs
```

## On the Pi 4 (after going live on 2026-12-25)

Measured for 5 minutes before and after (`terminal/measure.sh -i 5 -d 300`), idle, with no call; in between, the core was updated and `duck-terminal` was restarted:

| Item | Before | After |
|---|---|---|
| Chromium CPU, mean (100% = one core) | 70.1% (68.6–73.8) | 1.3% (0.6–2.1) |
| Whole machine CPU (400% = full) | 194% | 105% |
| SoC temperature | 68.6 °C | 63.2 °C (last minute) |

Of the roughly 89 points saved on the whole machine, about 69 come from Chromium; the rest is `duckd` and other programs happening to use less. The user then talked with the duck and reported that everything was normal; the items were not recorded one by one.

## Not verified

- How much power this saves: the Pi has no current meter.
- Before the change Chromium had been running for 2 hours, afterwards it had just been restarted; long-running behaviour was not measured again.
- `scripts/verify-duck-no-brain-browser.mjs` is run by hand and is not part of CI.
- A page that is already open does not switch to the new version by itself: after a core restart it only reconnects, and it must be reloaded to get the change.
