<!-- bilingual: source=zh-TW -->

> [繁體中文](memories-resume-after-call-2026-12-20.md) | [English](memories-resume-after-call-2026-12-20.en.md)

# Resume memories after a call ends by goodbye, error or reconnect

Date: 2026-12-20, Asia/Taipei. George reported that the Raspberry Pi 4 kiosk (`?terminal=`) twice recently did not return to MEMO-1 memories mode (photo playback) after a voice conversation. This continues the [2026-11-07 partial fix](memories-idle-after-call-2026-11-07.en.md), which handled only idle and duration-limit endings.

## Root cause

Memories mode's `memoriesBusy()` (`src/main.ts`) stays `busy` while any one condition holds, and the idle countdown never starts. One condition, `shell.listening` (the input bar is open), cannot be cleared by anyone on the Pi: the kiosk has no keyboard.

The realtime `onClosed` in `src/main.ts` closed an empty input bar only when `code` was `idle` or `max_duration`. Every other ending dispatched `input.open` and showed the reason as an error. Endings without a `code` include:

- **The normal goodbye** (main cause): both the API key route in `src/realtime.ts` (after the farewell audio stops, or after 1.5 seconds) and the ChatGPT plan route in `src/live-voice.ts` (`end_conversation` and the local 「再見」 backup) ended with 「對話已結束。」 and no code.
- Connection lost (peer failed), start failure, a server `error` event, and an event-stream reconnect that brings a new `client_id`.
- Similar paths: voice-mode idle close (`src/voice.ts`), a refused start from a non-wake source, and a memory revocation without a rebuild.

Three secondary causes can keep memories stuck or make "busy" look legitimate:

- When a call ended, `stopRealtime` did not close the search results surface; memory and delegate cards opened by the call closed only when the core sent `memory_card open:false`.
- When the camera froze (USB unplugged or stuck), `src/sense/pipeline.ts` checked only `readyState` and `videoWidth`. Both stay normal, so `data-facing="yes"` could stay forever; exceptions from `detectForVideo` were not handled either.
- The realtime "connecting" state had no time limit: if the microphone or the SDP exchange hung, `realtimeStarting` stayed true forever. A failed photo-list fetch replaced a good list with an empty one; a hung fetch left `memoriesFetching` true forever.

## Probe results (fixture, not hardware)

The probe uses the real `reduceShell` and `stepMemories` with a fake clock for 10 minutes. All other busy conditions are false; only the input bar counts. No microphone, camera, model or photos are involved.

| Case | Before | After |
|---|---|---|
| Idle ending (`idle`) | Input closed, `showing` after 10 minutes | Same |
| Normal goodbye | Input open, still `busy` after 10 minutes | Input closed, `showing` after 10 minutes |
| Real error (no code), nobody touches the screen | Input open, `busy` forever | Input closes at 60 s, `showing` from 120 s |

In the fixed error case the safety net closes the input at 60 seconds. The close itself (`dispatch`) wakes memories, so playback starts after another `idle_s` (60 seconds here).

## What each fix does

1. **A goodbye is a normal ending** (`src/realtime.ts`, `src/live-voice.ts`, `src/call-end.ts`, `src/main.ts`). A page-only close code `goodbye` is added (type `CallCloseCode = PageEndReason | "goodbye"`), and both routes' goodbyes carry it. `inputAfterCall()` treats `idle`, `max_duration` and `goodbye` as normal endings: with no draft and no open surface it only dispatches `input.close`, and the reason stays as a subtitle. Real errors still open the input bar and show the reason. `goodbye` is not a cost-record reason the core knows, so it is not sent to `/api/realtime/end` (the core still records `ended`). Voice-mode idle close also carries `idle` and uses the same decision.
2. **Empty input-bar safety net** (`IdleInputGuard`, `IDLE_INPUT_CLOSE_MS = 60_000`). `syncMemories` checks it every second. It dispatches `input.close` only when the input bar is open, the draft is empty, no consent prompt is showing, no IME composition is in progress, no call or voice mode is active, and there has been no key, input, pointer, wheel or touch event for 60 seconds. Any interaction restarts the minute, and a draft always blocks it, so it cannot close an input the user is typing in. **It applies on every page, including the Mac main window**: memories on the Mac are blocked by the same condition; the condition is "no draft and nobody has interacted for a minute", so closing loses no user input and reopening takes one action; it never runs during a call, so typing during a call is unaffected. The once-per-second check is guaranteed only while memories mode is enabled (its one-second ticker is running).
3. **Close the call's own surfaces when it ends** (`callSurfaceToClose()`, `endCallSurfaces()`). Both `stopRealtime` (when a call was active or starting) and `onClosed` close memory and delegate cards opened by this call; the search results surface is closed only when the system ends the call (see review fix 3). Call cards register their request id when they open, and only registered ones are closed. Surfaces the user opened outside the call (memory management, settings, history) stay. Closing uses the existing `dismiss`, which only closes the view and never cancels tasks.
4. **A frozen camera degrades** (`src/sense/pipeline.ts`). Only events, flags and playback time are used; no new pixel reads. Track `ended` degrades at once and stays degraded until the camera is turned off and on; `mute` degrades and recovers after `unmute` once frames advance; `video.currentTime` not advancing for `FRAME_STALL_MS = 3000` degrades (the existing `STALE_MS = 1000` is still used only for the no-image check; 3 seconds avoids flapping while the Pi is busy); `DETECT_FAILURE_LIMIT = 5` consecutive detection throws degrade, and one success recovers. Degrading reuses the existing `setDegraded`, which sends `attention facing:false`, so `data-facing` clears. `tests/camera-privacy.test.ts` still passes.
5. **Connect timeout** (`ConnectWatch`, `REALTIME_CONNECT_TIMEOUT_MS = 30_000`). It starts when realtime starts and when each session begins (including the second one after a route fallback), and is cancelled when the call reaches any phase other than connecting. Time spent waiting for the microphone permission does not count (see review fix 5). On timeout `stopRealtime()` clears `realtimeStarting` and aborts the start, and the subtitle shows 「即時語音連線逾時，已停止連線；請稍後再試。」 ("Realtime voice timed out while connecting and was stopped; please try again later."; English translation added).
6. **A failed list fetch keeps the old list** (`refreshMemoriesItems()`, `MEMORIES_FETCH_TIMEOUT_MS = 20_000`). On failure or timeout the previous list is kept and the failure is flagged; a timeout aborts the request, so `memoriesFetching` always clears. A real empty list still replaces the old one.
7. **Hold diagnostic** (`shared/memories-hold.ts`, `server/memories-hold-log.ts`). `memoriesBusy()` now derives from `memoriesBusyFlags()`, which returns fixed names of the conditions that hold. When memories have been `busy`, or `waiting` with no photos, for `MEMORIES_HOLD_REPORT_MS = 5 minutes` in a row, the terminal page adds optional `memories_hold` and `memories_hold_s` fields to the existing heartbeat (`POST /api/terminal/heartbeat`). The core validates them against an allow-list; an invalid diagnostic is dropped and logged as one line without its content, and the heartbeat is still accepted (see review fix 6).

## Diagnostic log format

Names can only be: `task`, `realtime`, `realtime_starting`, `conversation`, `voice`, `reply_pending`, `processing`, `surface:<kind>`, `input`, `speech`, `alarm`, `facing`, `sensor:<state>`, `items:<number>`, `fetch_failed`. They never include text, titles, file names, URLs or image data.

```text
[memories] terminal=rpi4 held 300s by: input, items:12, sensor:ok
[memories] terminal=rpi4 held 320s by: input, items:12, sensor:ok, surface:memory
[memories] terminal=rpi4 hold cleared
```

Each terminal gets one line only when its set of names changes, one `hold cleared` line when the hold ends, and one `[memories] terminal=rpi4 invalid memories_hold ignored` line when the diagnostic is invalid (without the received content). The seconds are the continuous hold time at the moment the set changed. The Mac main window (App) has no such diagnostic: it sends no terminal heartbeat, and the existing IPC state report would need changes to the preload's field filter, which is not cheap, so it is skipped this time.

## Regression tests (fixture)

The new and extended tests fail on the code before the fix (confirmed by swapping the product files back to the pre-fix versions and rerunning: 9 cases in the new test file fail and 11 are pure tests of the new modules themselves; all 7 new cases in the other files fail):

- `tests/memories-resume-after-call.test.ts` (32 cases after the review fixes): the input decision for goodbye and errors, the safety net, call surfaces, connect timeout, list fetch, the diagnostic allow-list and timing, the core log, and a real HTTP heartbeat through `startNous` (valid fields are logged; a name containing a Chinese title still gets 200, the diagnostic is dropped and only one line without content is logged).
- `tests/realtime-voice.test.ts`, `tests/live-voice.test.ts`: both routes' goodbyes carry `goodbye`, a real disconnect has no code, and `goodbye` is not sent to the core.
- `tests/sense-pipeline.test.ts`: frozen frames, no flapping on a short delay, track ended, mute/unmute, consecutive detection failures, and ignored events from an old track.

Changed existing assertions: the heartbeat wiring string in `tests/terminal-identity.test.ts` now includes the `memoriesHold.report(...)` argument; `tests/realtime-cost-guard.test.ts` only changes the type of its collecting arrays from `PageEndReason` to `CallCloseCode`, with no assertion changes.

Results (after the review fixes, rerun on 2026-12-20 in a Linux dev container): `npx tsc --noEmit` passes; `npx vitest run` 193 files, 3802 passed, 5 skipped (3807 in total). In the same environment 18b162f gives 3789 passed, 5 skipped (3794 in total); the "3788 passed, 6 skipped" this record first stated came from another environment with the same total. The skip count depends on the environment (some tests skip when a local tool or permission is missing). Before the fix (before 18b162f) it was 192 files, 3758 cases (the original record's number, not rerun this time); `npx vite build` passes; `node --check desktop/main.mjs` passes; `node scripts/verify-aios.mjs` PASS; `node scripts/check-pstack.mjs` passes; `git diff --check` prints nothing.

## George's Pi home test

None of these steps **has been run on a real Pi yet**; every result above is a fixture or an isolated mock. First update the core on the Mac and reload the Pi page, with memories mode on and photos in the folder.

1. **End a call by saying 「再見」**: start a realtime call, say 「再見」 and wait for Nous's farewell. Confirm the input bar does not open and the subtitle shows 「對話已結束。」. Walk away from the camera and wait the configured `idle_s` seconds; photos should start playing.
2. **Pull the USB camera mid-session**: within about 3 seconds the camera status should change to 「鏡頭訊號中斷（可能被拔除）」 ("Camera signal lost") or 「鏡頭畫面停住了」 ("Camera image has frozen"), and it should no longer count as facing the camera; after walking away memories count down as usual. After plugging it back in, turn the camera off and on in settings (a track that has ended does not restart by itself).
3. **Drop the network during connect**: after the wake word or starting voice, unplug the network before it connects. Within about 30 seconds the subtitle should show 「即時語音連線逾時，已停止連線；請稍後再試。」 and "connecting" should disappear; after restoring the network and waiting `idle_s` seconds, photos resume.
4. **Task result card**: on the Pi, delegate a task that produces a result; the result card opens when it finishes. Do not touch it. After about 5 minutes the card should close by itself (the task is not cancelled and can still be found in the result history); after another `idle_s` seconds photos start playing. Tapping or scrolling the card in the meantime restarts the 5 minutes.
5. **Read the core log line**: if memories still do not play for 5 minutes or more, find `[memories] terminal=rpi4 held …s by: …` in the Mac core log and report that line (names and numbers only). `input` means the input bar, `facing` means the camera still judges someone as facing, and `surface:<kind>` means a surface is open.

## Unverified items and limits

- Not verified on a real Pi or in a real voice call; the real-world timing of camera degradation, connect timeout and the safety net is not measured.
- After a camera track ends it does not restart by itself; turn the camera off and on in settings (existing design).
- Degrading does not send "person left": a camera fault must not be treated as someone leaving and end a call; while degraded, a new look-to-talk is not triggered.
- An error ending still opens the input bar and shows the reason; the safety net closes it after at most about 60 seconds, then playback waits another `idle_s`.
- Endings enforced by the core (for example the core's own duration limit) still have no code and are handled by the safety net.
- The Mac main window has no hold diagnostic log (see above).
- **A hidden Mac window may look like a frozen camera (unverified)**: after the Mac App's main window is hidden (`win.hide()`), Chromium may throttle timers or pause `<video>` decoding, so `video.currentTime` stops advancing; the frozen-frame check (`FRAME_STALL_MS`) may then report 「鏡頭畫面停住了」 ("Camera image has frozen") and degrade, and look-to-talk will not trigger while the window is hidden; it recovers once the window shows again and frames advance. The desktop app does not set `backgroundThrottling`. In the Mac home test, hide the main window for a minute, show it again, and check whether the camera status showed a degradation.

## Review fixes (2026-12-20)

The review of 18b162f found the following problems. Each is fixed with a minimal change and has a regression test that fails on 18b162f (confirmed by swapping the product files back to 18b162f and rerunning: every new test fails).

1. **Trackers were not reset after the camera recovered** (`src/sense/pipeline.ts`). Degrading sends `facing:false`, but the presence and attention trackers in `SenseProcessor` still remembered "facing"; if the person kept looking at the camera, `facing:true` was never sent again after recovery, so look-to-talk stayed broken until they looked away and back. Fix: rebuild the processor when entering degraded (keeping `facingYawRatio`). Test: degrade → recover while still facing, and `facing:true` is emitted again (`tests/sense-pipeline.test.ts`).
2. **A call card that arrived right after the call ended stayed open** (`src/main.ts`, `CallSurfaceGate` in `src/call-end.ts`). The call epoch is captured when the event arrives; after the card content resolves, the card does not open if the call has ended or the epoch changed. Every call end (`endCallSurfaces`, memory revocation) bumps the epoch. Test: a card that resolves after `onClosed` does not open.
3. **Hanging up yourself also closed the search results**. Added `CallStopBy` (`user`/`system`) and `stopClosesSearch()`. Explicit user stops (turning voice mode off by click or menu, `disableVoiceMode`, `closeConversation`, the palm gesture) go through `hangUpRealtime()`, which does not call `endSearchPanel`, so the results stay (the behaviour before 18b162f); call cards still close. `onClosed` (goodbye, idle, error), the person leaving (`onLeave`), the cost guard (background, lock, sleep), the connect timeout, no-voice and service mode still close the search results: nobody is reading them on the Pi then.
4. **The safety net hid a real error on the Mac**. `IdleInputGuard` now also looks at `errorShown` and `terminal`: on non-terminal pages (the Mac) the input is kept while an error message is visible, so the user still sees it on return; on terminal pages (`pageTerminal()`, the Pi kiosk) it still closes, and the error remains in the subtitle.
5. **The timeout message was wrong when the microphone prompt was slow**. `ConnectWatch.excluding()` pauses the countdown while waiting for the microphone (both routes, including the wake lease) and continues with the remaining time afterwards; if the call is stopped or a new round begins meanwhile, the old wait does not re-arm the timer, and a failure resumes the countdown as usual.
6. **An invalid diagnostic rejected the whole heartbeat** (`server/app.ts`, `server/memories-hold-log.ts`). The heartbeat now still returns 200 (the terminal stays online), an invalid `memories_hold` is dropped, and consecutive invalid ones log a single `invalid memories_hold ignored` line without content; an empty list of names counts as not held, so "by: (none)" is no longer logged.
7. **Docs**: the test numbers above are the actual rerun results, with a note that the skip count depends on the environment; the unverified hidden Mac window risk is added; the README and `terminals/rpi4` wording now matches the actual behaviour including result cards.
8. **Task result cards on the Pi close after 5 minutes** (George's decision on 2026-12-20; `src/result-dismiss.ts`). Before, a result card (`artifact`) or failure card (`error`) opened when a delegated task finished kept memories blocked (the diagnostic shows `surface:artifact`) until someone closed it. Now, only on terminal pages (`pageTerminal()`), result and failure cards with a `task_id` are dismissed `TERMINAL_RESULT_DISMISS_MS = 300_000` (5 minutes) after they open: this only closes the view, never cancels or deletes the task, and the result can still be opened from the result history. Interacting with the card (pointer, wheel, scroll, key, touch) restarts the timer. The Mac main window creates no timer. Confirmation cards (Action Gate), settings, memory, family, result history, search results, progress and notices are never auto-dismissed. Tests: dismissed at 5 minutes on a terminal page, not dismissed on non-terminal pages, interaction restarts the timer, the task is unchanged and can be reopened after dismissal, and confirmation and other cards are never dismissed.

The review fixes add 13 tests (12 in `tests/memories-resume-after-call.test.ts`, 1 in `tests/sense-pipeline.test.ts`) and adjust assertions and fixtures of existing tests in the same file (`endCallSurfaces(by)`, the timeout's `stopRealtime(undefined, "system")`, the new safety-net view fields, and an invalid diagnostic now returning 200).
