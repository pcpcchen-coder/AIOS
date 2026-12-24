<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-errands-2026-12-24.md) | [English](duck-errands-2026-12-24.en.md)

# The duck's wake-up plans: the Nous side

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-errands`. The design is ADR-0035 in the Nous Duck repo (Open_Duck_Mini); the protocol is the wake-up errand section of `nous_duck/protocol/README.en.md`.

**Verification level: unit and integration tests only, against a duck labelled mock, a fake Mac notification and a fake call.** It has not been connected to the real duckd (the duck side has not wired up these commands yet), and there was no hardware, no real voice model and no real macOS notification.

## What it does

Plans are stored on the duck, which watches the clock and decides for itself whether it can go. Nous can only read them, create one for the user, cancel one, turn off the main switch, and report that the Mac accepted a notification. **There is no tool that tells the duck to set off, and none that turns the main switch on.**

| Tool | What it does | Where |
|---|---|---|
| `app.duck.errands` | Read the plans and the main switch | Every page |
| `app.duck.errand_prepare` | Work out the time and give a draft; sends no command | Duck terminal |
| `app.duck.errand_create` | Store the draft on the duck after the user says yes | Duck terminal |
| `app.duck.errand_cancel` | Cancel one plan | Every page |
| `app.duck.errand_unattended_off` | Turn off the switch for setting off with nobody present | Every page |

- **Read it out first**: `errand_create` is sent only after the duck terminal's page has reported "speaking" and then "listening" again. A draft lasts 2 minutes and is void once a new call starts, another draft is made, or it has been used. The core only knows that something was said. **It cannot hear what was read out, or whether the user really said yes**; that depends on the model following the instructions.
- **Read back from the list after creating**: it is `confirmed` only when the list shows the same place and time. Sending it again after no reply uses the same `request_id`, so it does not become two plans; trying again after a clear refusal uses a new one, because otherwise the duck would only repeat the earlier refusal.
- **Cancelling**: it is called cancelled only when the duck reports `cancelled`. When the duck is already on its way the result is `unconfirmed`, and Nous may only say "I told it to stop". When the ending event arrives later, the model is asked to say the real result only if the call on the duck terminal is still open.
- **When the duck cannot read its file**, Nous does not say "there are no plans" or "I told it to stop". When the duck cannot write its file, the wording depends on the command: creating did not set anything; cancelling is not done properly yet; the main switch is off now but that was not saved.
- **A state it does not know** is said to be unknown, never done. The content of the duck's replies is checked against the protocol separately; if it does not match, the result counts as unknown.

## Mac notifications

Only the macOS app can show them. The terminal version (such as the 8791 instance the duck uses now) cannot; it logs one line at start and never tells the duck that the Mac accepted anything.

- Shown for: a new plan from the settings page, a cancellation, an ending (with the reason), the main switch being turned on, the duck turning the main switch off by itself, the duck still not connected 15 minutes after a plan's time, and more than 2 minutes without a connection while under way.
- `errand_notice` is sent to the duck only after macOS accepted the notification for a new plan. **Accepted does not mean it appeared or that anyone saw it.** If it was not accepted, it is tried again every 30 seconds. No news within 5 seconds counts as not accepted, so in rare cases one may appear twice.
- Changes made while disconnected are caught up from the full list on reconnecting. Old plans that had already ended when this is first turned on are not reported.
- A notification contains the name the user gave the place, and it is visible on the Mac's screen.
- The record is `duck/errands.json` in the local settings folder (mode 0600): plan ID, place ID, time and state. It holds no place names and no people's names.

## Switch

`NOUS_DUCK_ERRANDS=on`, off by default. It also needs `NOUS_DUCK=on`, and the tools need `NOUS_AIL=on` with `duck` in `NOUS_AIL_SERVICES`. While it is off, Nous's `hello` has no `errands` (so the duck sends no events), no commands are sent, there are no tools and no file is written. To turn it off, remove the line and restart.

The protocol file `shared/duck-link.v0.schema.json` and its examples are synced to Open_Duck_Mini #395 (`0693d0ba`) and apply whether or not the switch is on. This also brings in the optional field `state.privacy_mode`, which Nous does not use yet.

## Tests

`tests/duck-errands.test.ts`, `tests/duck-core.test.ts` (core wiring) and `tests/duck-link-schema.test.ts` (protocol examples).

## Not done yet

- Also saying it aloud during the day outside a call (ADR-0035 §9). For now there are only notifications, plus one sentence after a stop while the call is still open.
- Who to wake: matching a place ID to a person, saying the name, and finding people from memory.
- "Go and wake them now", and speaking during the wake-up itself (not in the protocol yet).

## Not verified

- Whether macOS still reports a notification as accepted in Focus mode, with notifications turned off, or with the screen locked.
- Whether the voice model really reads the plan out and waits for a yes before the second step.
- Whether the speaking state reported by the page is accurate enough in a real call. If it is not, setting a plan is blocked; nothing is set by mistake.
- The 4 seconds of waiting for the duck, the 15 minutes and the 2 minutes are all provisional.
