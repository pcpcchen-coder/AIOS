# One sentence on the duck without listening (DUCK-12, trial)

[繁體中文](duck-speak-only-2026-12-25.md)

Date: 2026-12-25. Flag: `NOUS_DUCK_SPEAK_ONLY=trial` (default `off`, also needs `NOUS_DUCK=on`). Basis: Open_Duck_Mini ADR-0036 §3.4, option A.

## What it does

- The core asks the duck terminal's page to open a connection that only receives audio, say one sentence, and hang up. The page opens no microphone and adds no audio track.
- The core checks the offer first: exactly one audio section, an explicit `a=recvonly`, and no announced audio source. Anything else is refused and never sent upstream.
- This path carries no memory, tools or greeting, and never falls back to API key billing. Delegations from the model are ignored. The sentence is not logged.
- Connecting does not open the speaker. At that point the core can ask the duck for permission (`grant`); without it the core hangs up and nothing is played. It waits at most 5 seconds, and an answer that comes later is ignored.
- Once the page has heard sound followed by 1 second of silence, it stops playback, closes the connection and reports. Errors are not read aloud with the browser's voice.
- When a normal call starts, this path gives way at once, including a rebuild after memory is withdrawn and a change of route. It does not start during a call, while one is connecting, or after one has been requested but is not connected yet. The one kind it cannot see is an old-style API key call without a session ID.
- If the sound is muted part-way (for example by a ringing alarm) or the volume is 0, the result is `unknown` (`muted`), never a finished sentence. The page cannot see the system volume or the speaker itself.
- The number of uses is limited, with provisional values: at least 10 seconds between connections, 12 per hour and 40 per day. Only real connections to upstream count, and a restart of the core resets the count.
- There are three results: `done` (the page played sound and it ended), `unknown` (something went wrong after the sentence was sent, so it may have been heard) and `not_spoken` (the sentence was certainly never sent). `not_spoken` does not mean there was no sound: whether the model may start talking by itself has not been checked with a real call.

Only the trial uses it so far. It says the fixed sentence 「起床了」 ("time to get up"), with no person's name. Saying a name on a wake-up trip is not built yet and waits for the duck-link protocol.

## Verification

| Level | What | Result |
|---|---|---|
| Unit tests | `tests/duck-speak-only.test.ts`: offer check, page, core, fake upstream, usage limits, the gap before a call connects, and all three routes are 404 when the flag is off | Passed |
| Headless browser | `scripts/verify-duck-speak-only-browser.mjs`: the real built page, the real core and real WebRTC; upstream is another page on the same machine | Passed |

Numbers from the browser check: 0 microphone requests through `getUserMedia`, 0 `addTrack` calls, 0 outbound audio packets, and 0 received on the model side. As a control, the same page then opens a normal call, and the same counters see the microphone and outbound packets. When the sound is muted part-way, the result is `unknown`.

How to run it (run `npx vite build` first; `PLAYWRIGHT_MODULE` can point to a playwright install):

```bash
node scripts/verify-duck-speak-only-browser.mjs
```

## Not known yet

- **Whether upstream accepts a receive-only connection**: no real call has been made. If it does not, the fallback is to send silence made by the program, which opens no microphone either.
- Whether the model says exactly the sentence, and how long connecting takes: neither has been measured.
- Chromium keeps the sound card for about 5 more seconds after playback stops (from reading the Chromium source). The page reporting that it stopped does not mean the duck's local sound can play right away.
- Nothing has run on the Pi, and the capture device has not been checked with `fuser`.

## How to run the trial

It uses the user's ChatGPT plan and a real voice model, so it is done only with the user present and agreeing to that one call. The core must be started with the flag above, the duck's page must be connected, and realtime voice must have been agreed to there before.

```bash
curl -s -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8791/api/duck/speak/trial
```

Meanwhile, check on the Pi whether Chromium has opened a capture device under `/dev/snd/`, then compare with a normal call.
