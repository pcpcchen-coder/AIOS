<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-speech-level-2026-11-29.md) | [English](duck-speech-level-2026-11-29.en.md)

<a id="duck-3-驗證nous-說話的音量送到鴨子speech_level"></a>
# DUCK-3 validation: sending how loud Nous is speaking to the duck (speech_level)

Date: 2026-11-29, Asia/Taipei. Branch: `claude/duck-speech-level` (based on main `607db1d`). Follows [DUCK-2](duck-voice-terminal-2026-11-26.en.md).

The user agreed on 2026-11-29: the duck should be able to "nod along with the loudness while speaking". The duck side (duckd) already nods using `speech_level` (0–1) in duck-link `presence`, and the core's `PresenceDriver` already turns `{ kind: "speech_level", rms }` into `speech_level`; the only missing piece was "the reply loudness measured by the page reaching the core".

<a id="做了什麼"></a>
## What was done

- **Page** (only the duck terminal's page, `settings.duck.terminal`): in `trackedPlayRemote`, the existing `browserWatchLevel` measures the RMS of the **remote stream** (Nous's reply). Both realtime voice routes go through this function, and it only receives the remote stream; it **does not touch the microphone**. `DuckSpeechLevel` (`src/duck-speech-level.ts`) checks every 100 ms, only while the call phase is `speaking`, and sends only when the value differs from the last one sent by ≥ 0.01.
- **Transport**: reuses DUCK-2's `POST /api/realtime/phase`; while `speaking` it may also carry `rms` (0–1). A report with `rms` only updates the loudness and does not re-send the phase. Validation and permissions are reused: session ticket, call owner, forwarded only for the duck terminal's page. `rms` that is not a number in 0–1, or not during `speaking` → 400.
- **Core**: `createPresenceBridge` gains `{ kind: "level" }`, accepts it only for an active session, and turns it into `{ kind: "speech_level", rms }` for the `PresenceDriver`. The driver uses it only while `speaking`, clamps `rms / 0.2` to 0–1 in steps of 0.05, and sends only on a change of ≥ 0.1; the send interval goes from 200 ms to 100 ms (only for the duck driver in `server/nous.ts`).
- **Flag**: with `NOUS_DUCK` off there is no `/api/realtime/phase`, settings have no `duck`, and the page neither measures nor sends; behaviour is unchanged.

<a id="隱私"></a>
## Privacy

- Only one number is sent: how loud Nous's own reply is. What is measured is the model's remote reply stream, not the microphone.
- Nothing is stored, logged, or put into traces.
- The duck uses it only to decide how far to nod.

<a id="測試"></a>
## Tests

| Level | What | Result |
|---|---|---|
| Unit | `DuckSpeechLevel`: sends only while `speaking`, interval, change threshold, re-sends for a new turn, nothing after `stop`, ignores non-numbers, clamps to 0–1 | Pass |
| Unit (fake clock) | bridge + driver: sessions not yet started or already ended are ignored; not adopted unless `speaking`; `0.1`, `0.2` → `0.5`, `1` | Pass |
| HTTP (fake voice route) | `rms` only while `speaking`, only 0–1, only from the owner, forwarded only for the duck terminal; `rms` does not re-send the phase | Pass |
| End to end (local, uncommitted script) | The core's HTTP + the real `DuckLinkHub` / `PresenceDriver` / bridge (wired as in `server/nous.ts`), against the duckd **mock body** from the Nous Duck repo (`python -m duckd --body mock --engage`). Simulates one duck-terminal call and sends 8 `rms` values while `speaking` | `presence` received by duckd: `speaking` with `speech_level` 0.1, 0.4, 0.75, 1, 0.25, 0.6, 0.9, 0.15; `speech_level_seen` went from 0 to 8; the settings page's "read but not active now" list lost the "no speaking loudness received yet" entry |
| Full suite | `TZ=UTC node scripts/verify-aios.mjs` | Pass (189 test files, 3603 passed, 5 skipped) |

<a id="沒有驗證的"></a>
## Not verified

- **The page side has not been run in a browser** (only type checking, build and unit tests); the actual value range of `browserWatchLevel` on the remote stream has not been measured. The full-scale value 0.2 is not calibrated.
- No real hardware: how the duck's head nods along with the loudness, and whether it conflicts with "turning toward the speaker" (a duck-side matter), needs the user present to try.
- The load of up to about 10 small POSTs per second over the SSH tunnel has not been measured.
