<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-honest-2026-12-24.md) | [English](duck-memory-honest-2026-12-24.en.md)

# DUCK-MEM-1 validation: on the screenless duck terminal, memory outcomes are spoken truthfully

> **Update 2027-01-01**: with `NOUS_DUCK=on` the duck's memory rules are now on by default and `duck` no longer has to be listed; use `NOUS_DUCK_MEMORY=off` to turn them off. See [duck-memory-default-on-2027-01-01](duck-memory-default-on-2027-01-01.en.md). "Off by default" below describes the state at the time.

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-memory-honest` (based on main `f3f4566`). Flag: the new value `duck` in `NOUS_MEMORY_ROUTES` (together with `NOUS_DUCK=on`), **off by default**.

**Verification level: fixtures / unit tests (run on a Mac).** No real voice model, no real microphone or speaker, never run on the duck. "The model reads the core's sentences verbatim" is an assumption: the tests check what the core sends and when. The Mac gates of the memory layer itself (MEM-1–MEM-5b) have still not been run; this batch builds on it.

## Why

Open_Duck_Mini ADR-0011 §3.2 (decided by the user on 2026-11-26): when someone says "remember…" next to the duck, it says "remembered" only after the Nous core returns a saved receipt; if Nous is unreachable or the write fails it says so truthfully and never pretends to remember. The duck terminal is a screenless Chromium on the Pi, so the cards and notices that used to appear only on screen are seen by nobody.

The N line's 2026-12-24 survey (fixtures) found:

- A write failure after confirmation only posted the on-screen notice "Not saved; please check the screen." Nothing was spoken.
- A confirmation phrase said too early, after 15 seconds, or on an expired card produced only on-screen notices.
- When memory is off, the route has no consent, another call holds memory, or the route is not released, the call has no memory rules at all. If the model said "OK, I'll remember", nobody corrected it.
- A Nous without a memory layer (browser build, `npm start`) has no memory binding at all, so the same applies.

## What changed (none of it takes effect while the flag is off)

| File | Change |
|---|---|
| `server/config.ts` | `NOUS_MEMORY_ROUTES` also accepts `duck`; `memoryRoutes.duck` defaults to `false` |
| `server/memory/duck-voice.ts` (new) | Fixed sentences spoken on the duck (only the kind of reason; no memory content, count or person name); `DuckHonesty` (in a call without memory rules: on "remember…" says "Not remembered: 〈reason〉"; when the model claims it remembered, says a correction) |
| `server/memory/duck-no-memory.ts` (new) | `DuckNoMemoryPort` (used for duck-terminal calls on the ChatGPT plan route when there is no memory layer) |
| `server/memory/spoken.ts` (new) | `normalizeSpoken`, `confirmLine` and `VoiceAction` moved verbatim from `live.ts` (which re-exports them under the same names), so there is no `live.ts` ↔ `duck-voice.ts` import cycle |
| `server/memory/live.ts` | Binding option `screenless`. When on: write failures, unaccepted confirmation phrases, timeouts, expired cards, another open approval card and refusal reasons are all spoken. "Several match" and "what do you remember about me?" now point the user to the Mac (neither content nor count is read out) (changed later on 2026-12-24, see [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.en.md)). When the model claims it remembered, the core says "Not saved yet. To save it, wait until I finish asking, then say 'confirm remember'." In a call without memory rules, `DuckHonesty` takes over and the invisible screen card is dropped. If a sentence containing the confirmation phrase is spoken while a confirmation is pending, it becomes the new question (`rearm`: the phrase is accepted only after that sentence has been read and played, so the duck's own voice is not taken as a confirmation) |
| `server/memory/service.ts` | The `openLive` options type gains `screenless` |
| `server/realtime.ts` | `screenlessMemory`: with memory on, the memory rules no longer mention "there is also a confirmation card on screen"; with memory off, one extra rule says "never say you remembered; say truthfully that you cannot". On the API key route without memory there is no core sideband, so the core cannot hear transcripts and only this instruction applies (**no core correction**) |
| `server/nous.ts` | `duckScreenless(page)` is true only when the flag is on and the page is `NOUS_DUCK_TERMINAL`; only then are `screenless` and `screenlessMemory` passed, and `DuckNoMemoryPort` is used only when there is no memory layer |
| `server/messages.en.json` | English for the new sentences |

Not changed: `server/duck/`, `server/integrations/adapters/duck.ts`, the duck terminal page (`src/`), memory write rules, confirmation phrases, the 15-second window, refusal rules, person rules.

## Tests

`tests/duck-memory-honest.test.ts` (18 tests, fixtures):

| Case | Result |
|---|---|
| On the duck terminal, "remember 〈with a canary〉" → question → "confirm remember" → saved under the selected person → "Remembered."; a model claim before that is corrected (no mention of the screen); events sent to the page carry no content | pass |
| After saving: a new duck-terminal call (not bundled at connect; `recall_memory` finds it), Mac main-window typing and a Mac main-window call all retrieve it; after forgetting, none do | pass |
| Write failure after confirmation → says "Not saved: nothing was written to memory this time; please say it again in a moment."; no "remembered", no "screen" | pass |
| Memory never set up → says "Not remembered: Nous memory is not on yet…"; a model claim → correction; ordinary talk gets nothing inserted; the memory file is never opened | pass |
| Memory on but no consent for the route → reason spoken, the screen card dropped, saying the confirmation phrase saves nothing | pass |
| Another call holds memory (busy), API key route not released (route_off) → reason spoken | pass |
| Confirmation too early, after 15 seconds, a third-party statement, sensitive data → all spoken, no "screen" | pass |
| After re-saying a sentence that contains the phrase: the duck's own voice heard as "confirm remember" (before that sentence was read and played) → not accepted; said after it was read and played → accepted | pass |
| "What do you remember about me?" → neither content nor count is read out; points to the Mac (changed later on 2026-12-24, see [duck-memory-open-2026-12-24](duck-memory-open-2026-12-24.en.md)) | pass |
| No memory layer (`DuckNoMemoryPort`): connects normally without memory; "remember…" → reason (not repeated within 8 s); reading the core's sentence is not a claim; a claim → correction; nothing is sent after the call ends | pass |
| Flag off (binding without `screenless`): with memory off or no consent, nothing is spoken, as in MEM-2 | pass |
| Instructions: without `screenlessMemory` the text is unchanged; with it, the memory rules do not mention the screen and add "never say you remembered" | pass |
| Canary: `server/duck/`, the duck adapter and `shared/duck-*` never import the memory layer; the only free-text field in command messages is `mission_id` (adding any free-text field fails this test); after a whole duck-terminal memory conversation plus duck tool calls, the canary appears neither in what the mock duck received nor in the hub log | pass |

Only one existing test changed: in `tests/apikey-route.test.ts` the expected `memoryRoutes` gains `duck: false`.

Full suite (Mac, `TZ=UTC`): `npm run typecheck` passes; `npx vitest run` 200 files, 3958 tests passed, 5 skipped. Without `TZ`, the local Asia/Taipei time zone changes "today's date (…, UTC)" in the byte-for-byte baselines, so `realtime-tool-names`, `capability-catalog` and `commands-from-catalog` fail; those are unrelated to this batch and all pass with `TZ=UTC`.

## Known limits and what is not done

- **API key route with memory off**: there is no core sideband, so the core cannot hear transcripts; only the instruction rule applies, and whether the model follows it is unverified.
- **The duck terminal page still receives transcripts** (`transcript` in `LiveCoreEvent`), so memory content the model reads out passes through Chromium's memory on the Pi as text (never written to disk). The audio comes out of the duck's speaker by design. This is how the design already works, not something this batch introduced.
- **`mission_id` is the only free-text command field**, and the model can fill it (up to 64 characters) when it calls `app.duck.mission_status` / `cancel_mission`. In theory the model could put memory content there; blocking that needs format validation in the duck adapter (not in this batch; the B line has been told).
- Person rules (one current person for all of Nous; with nobody selected, saved as household), phrasings such as "remember this", and guest mode all wait for the user's decisions and will be done separately.
- Not run with the real Nous.app on a Mac, and not run on the duck.

## To make it actually work

1. The duck must connect to **Nous.app**: the memory layer exists only in the macOS App. The `npm start` development instance has no memory; with this batch it only says truthfully "this Nous has no memory".
2. In Nous.app's `.env`, add `NOUS_DUCK=on` and `NOUS_MEMORY_ROUTES=duck` yourself (add `api_key` too for API key voice).
3. Turn memory on in "Memory…" and allow that realtime voice route.
4. Measure on the real duck: far-field false-save and missed-save rates (Open_Duck_Mini ADR-0011 D10), and whether the time from the duck's speaker finishing the question to the user speaking is long enough (`CONFIRM_AFTER_MS`, 1.8 seconds).
