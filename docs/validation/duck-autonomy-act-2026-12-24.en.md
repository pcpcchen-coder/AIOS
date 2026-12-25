<!-- bilingual: translation-of=duck-autonomy-act-2026-12-24.md -->

> [繁體中文](duck-autonomy-act-2026-12-24.md) | [English](duck-autonomy-act-2026-12-24.en.md)

# The duck turning its head, changing expression and gesturing by itself (really acting)

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-autonomy-act` (based on main `e25c0ec`). The design is ADR-0036 §3 in the Nous Duck repo; this is the part of phase 1 that neither moves around nor makes a sound.

**This is code prepared in advance, off by default.** [Shadow mode](duck-autonomy-shadow-2026-12-24.en.md) has to run for 3 days first, and the triggers, counts and cooldown may change based on that record. Merging it and turning it on are both the user's decision.

## What it does

- The flag is `NOUS_DUCK_AUTONOMY_ACT` (default `off`, also needs `NOUS_DUCK=on`). Only `on` and `off` are recognised; any other value stops Nous from starting and says why. It and shadow mode are two services with two flags; **when both are on, only shadow mode runs**, and the log says why.
- Actions go through the integration layer's existing tools, so it also needs `NOUS_AIL=on` and `duck` in `NOUS_AIL_SERVICES`. Without them it does not start, and the log says why.
- This table is all it can do, fixed in the code:

| Option | Tool | Arguments |
|---|---|---|
| Head left, right, up, front | `app.duck.look` | `direction` is `left`, `right`, `up` or `center`, normal amount |
| Four expressions | `app.duck.express` | `expression`, back to normal after 5 seconds |
| Nod, shake, tilt, look around | `app.duck.gesture` | `name` |

- **It does not move around, go anywhere or speak.** The model's options do not include these, and such a reply counts as invalid. Speaking waits until the "short call without a microphone" has been tested.
- Expressions and gestures are limited to what is both on this list and reported by the duck.

## When it acts

The triggers are those of shadow mode without the hourly check: the battery alert getting worse, charging starting or stopping, a mission done or failed. If nothing happens, it does nothing.

The rules gate is the same code with the same values (awake hours 06:00–23:00, at most 4 rounds an hour, at most 34 a day, a 10-minute cooldown, a 3-hour pause once the 5-hour window of the plan allowance reaches 50% or the weekly one reaches 80%). Really acting adds:

- "In a call" looks at calls on **every page**, including the Mac's; shadow mode looks only at the duck terminal.
- After the model has decided and before sending, it **checks again**: if a call started, the duck disconnected, its state went stale or rest hours began in those seconds, nothing is sent.
- Nothing is sent when, just before sending, the duck is on a mission, walking, paused, fallen, emergency-stopped or booting. The same goes when the duck reports its conversation state as wake, listening, thinking, speaking or working.
- Only duck state received since the current connection counts.

Safety decisions stay on the duck. If the duck refuses, the refusal is recorded and this service does not retry; `app.duck.look` waits briefly and sends once more when the head is just about to engage, as it does for a spoken request.

The fields sent to OpenAI are those of shadow mode, with two differences: the fixed instructions do not mention speaking, and `sayable` is always empty with `said_today` always 0. It shares the same plan allowance with voice.

## How results count

It follows the meaning of `ToolResult` and adds no interpretation:

| Status | Meaning |
|---|---|
| `confirmed` | Read back and confirmed. Only this counts as done |
| `unconfirmed` | Sent, but no confirmation arrived |
| `unknown` | Timed out or disconnected; it cannot be assumed not to have run |
| `refused`, `failed` | Refused by the duck or a rule, or interrupted partway |

## Record file

`<config dir>/duck/autonomy-act.jsonl`, mode 0600, kept 30 days, separate from shadow mode. The fields are those of shadow mode plus three:

- `skipped`: why something it wanted to do was stopped before sending
- `result`: a status from the table above; `null` when nothing was sent
- `result_reason`: the kind of reason, such as `timeout` or `unavailable`

The tool's message and data are not kept, and there are no people, places, conversations or free text from the model. If the file cannot be written, the service stops.

The daily statistics (run in `prototype/ambient-shell`) currently count only what it wanted to do, not `result` or `skipped`:

```bash
npx tsx scripts/duck-autonomy-stats.ts ~/.config/nous/duck/autonomy-act.jsonl
```

## How to turn it on

After shadow mode has run and its record has been reviewed, change Nous's `.env` to the following and restart Nous. Remove `NOUS_DUCK_AUTONOMY=shadow`, and keep any other services already in `NOUS_AIL_SERVICES`:

```dotenv
NOUS_DUCK=on
NOUS_AIL=on
NOUS_AIL_SERVICES=duck
NOUS_DUCK_AUTONOMY_ACT=on
```

To turn it off, remove the last line and restart.

## Verification

| Item | Level |
|---|---|
| The tool and arguments for each option, nothing sent for off-list, speaking or moving replies, no timed check, the check before sending, results and reasons recorded as they are, no messages or data in the record, stopping when the record cannot be written | unit tests (fake clock, fake model, fake tools) |
| Look, express and gesture each send one command and read back `confirmed`; no completion report is `unconfirmed`; no reply is `unknown`; a refusal is `refused` and is not resent | the real dispatcher, tools and link against the mock duck; the model is fake |
| The flag is off by default, unknown values are errors, both flags on, integration layer off | starting the whole core |

## Not verified

- **It has never been connected to a real duck, and no real model has been called.**
- At present the duck's head may engage by itself only in conversations started locally with the wake word. While the head is parked, self-initiated looks and gestures may all be refused (`refused`); that is recorded as it is and never reported as done. Keeping the head up in ordinary times is a separate matter on the duck's side.
- It does not turn the head back. After looking left it stays left until the next action, or until the duck's own behaviour takes over.
- A call that starts after an action was sent does not cancel that action; the duck decides the order in those seconds.
- Every trigger is about the duck itself; there is no "saw a person" or "heard a sound" yet.
- The triggers, counts, cooldown and seconds are provisional until there is shadow-mode data.
