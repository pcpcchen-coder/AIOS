<!-- bilingual: translation-of=duck-autonomy-shadow-2026-12-24.md -->

> [繁體中文](duck-autonomy-shadow-2026-12-24.md) | [English](duck-autonomy-shadow-2026-12-24.en.md)

# The duck deciding for itself what to do: shadow mode

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-autonomy-shadow` (based on main `7d22119`). The design is ADR-0036 in the Nous Duck repo; this is the shadow mode from its phase 0.

## Why

The user's direction on 2026-12-24: the duck should decide for itself when to look, speak and move. Before letting it act, watch for a few days what it would want to do, and measure how often and how much it uses.

The model runs on the **ChatGPT plan** (the user's decision on 2026-12-24), using the same Codex sign-in as the duck's voice delegation, so no key is needed. The trade-off is that it **shares one allowance** with voice conversations.

## What it does

- Flag `NOUS_DUCK_AUTONOMY` (default `off`, also needs `NOUS_DUCK=on`). Only `off` and `shadow` are recognised; any other value stops Nous from starting and says why.
- When on, the rules gate and the model decision run as normal, but the duck **does not move, does not speak and is sent no command**. Only a local record is kept. The link object the service receives has only the reading parts: no function that sends commands, and no tool executor.
- If the ChatGPT plan is not signed in, only the rules run and no model is called; the record says `no_model`.
- The model is the same as for voice delegation (`NOUS_LIVE_AGENT_MODEL`, or the first in the account's list when unset).

**Triggers**: the duck's battery warning level getting worse (once per drop), charging starting or stopping, a mission finishing or failing, and a check every hour. The hourly check exists only to collect data in shadow mode, and the code ties it to shadow mode.

**Rules gate**. If any rule fails, the model is not called:

| Rule | Value |
|---|---|
| The duck is connected and its state is fresh | within 3 seconds |
| Awake hours | 06:00–23:00 (the Mac's time zone) |
| No call in progress, and the previous round has finished | |
| Rounds per hour from events | 4 (the hourly check is counted separately and does not use up this limit) |
| Rounds per day, events and checks together | 34; restarting Nous does not reset it |
| The first window of the plan allowance (usually 5 hours) reaches 50%, the second (usually a week) reaches 80%, or a reply says the allowance is used up | pause 3 hours, then try once more |
| Cooldown for the same kind of event | 10 minutes |

The gate does not look at `privacy_mode`: on 2026-12-24 the user decided there will be no guest mode.

The hourly limits for events and for the timed check are separate (agreed by the integration session on 2026-12-24): at most 4 event rounds an hour plus 1 timed check, with at most 34 rounds a day in total.

The path for really acting differs from shadow mode in one way: it has no timed check. That path is used by a separate service, off by default; see [really acting](duck-autonomy-act-2026-12-24.en.md).

**What the model can choose** is a fixed list: do nothing; look left, right, up or front; four expressions; four gestures; three sentence codes (battery low, mission done, mission failed). Gestures and expressions are only those in both this list and the list the duck reports. There is no moving, going somewhere or returning home. A reply outside the list is recorded as `invalid`.

## Fields sent to OpenAI

Each round sends one request to `https://chatgpt.com/backend-api/codex/responses` (asking not to store it, `store: false`). The only content about the duck is:

| Field | Content |
|---|---|
| `trigger` | the kind of trigger |
| `local_time` | hour and minute, no date |
| `mode` | the duck's mode (fixed list; anything unrecognised is sent as `other`) |
| `head.yaw_deg`, `head.pitch_deg` | head angles |
| `battery.alert_level`, `voltage_v`, `reading_age_s`, `charging` | warning level, voltage, age of the reading, whether it is charging |
| `mission` | the kind of mission (fixed list), no destination |
| `said_today` | how many times it has wanted to speak today |
| `sayable` | codes of the sentences that have a basis right now |

There is also a fixed English instruction, the list of allowed actions, the model name and the connection's fixed parameters. The request headers carry the sign-in credential and account ID, as voice delegation does. **Not sent**: names of people, places, coordinates, mission IDs, gestures the user named, memories, conversations, images, sound or error text. Tests check the whole request field by field.

## Effect on the voice allowance

[OpenAI's page](https://learn.chatgpt.com/docs/pricing) (checked 2026-12-24) says voice and other tasks share the plan's allowance. Plus has a 5-hour window whose estimated message count depends on the model, with 5–45 for the lowest one, and weekly limits may also apply; Pro currently has no 5-hour window. These are OpenAI's estimates, not fixed counts, and neither the user's plan nor the model actually used was checked.

| Interval of the check | Within 5 hours | Per day |
|---|---|---|
| 15 minutes | 20 rounds | 68 rounds |
| 30 minutes | 10 rounds | 34 rounds |
| **60 minutes (current setting)** | **5 rounds** | **17 rounds** |

The table counts only the timed check; events come on top, with at most 34 rounds a day in total. Each round is very short, so it should use less than a typical message, but this **has not been measured**. In the worst case on Plus, a check every 15 minutes could take a large part of the 5-hour window, so the interval is 60 minutes, plus the pause when the allowance reaches its limit (50% for the 5-hour window, 80% for the weekly one). The weekly limit was also 50% at first: when shadow mode was really turned on on 2026-12-25 that window was already at 64%, so every round until the reset would have been followed by a 3-hour pause, and the user changed it to 80%. That percentage includes voice and other work and can only be read during a call, which is why it tries again after 3 hours.

## Record file

`<config directory>/duck/autonomy.jsonl`, mode 0600, kept for 30 days, one entry per line:

```json
{"at":"2026-12-25T02:15:00.000Z","trigger":"tick","gate":"pass","would_block":[],"decision":"none","tool":null,"choice":null,"model":"<slug>","input_chars":1500,"output_chars":17,"input_tokens":400,"output_tokens":60,"quota_primary_pct":3,"quota_secondary_pct":1,"ms":2500,"error":null}
```

The numbers above illustrate the format; they are not measurements. When the same trigger is blocked repeatedly for the same reason, the first entry is written as usual and the rest are merged into one line with `repeats`. `at` is only for statistics. The file holds no people, places, conversations, free text from the model, tokens or original error messages; face data the duck may send in future will not go in this file either. If the file cannot be written, the service stops instead of calling the model without a record.

To see daily statistics (run it in `prototype/ambient-shell`; change the path if the config directory is not the default `~/.config/nous`):

```bash
npx tsx scripts/duck-autonomy-stats.ts ~/.config/nous/duck/autonomy.jsonl
```

## Turning it on

Add this to Nous's `.env` and restart Nous:

```dotenv
NOUS_DUCK=on
NOUS_DUCK_AUTONOMY=shadow
```

- Sign in to the ChatGPT plan in Nous first (if voice conversations with the duck work, it is already signed in).
- To turn it off, remove the `NOUS_DUCK_AUTONOMY` line and restart.

## Verification

| Item | Level |
|---|---|
| Every gate reason, the difference between the shadow and real paths, the request allowlist, reply checks, errors kept as kinds only, the record file, daily statistics | unit tests (fake clock, fake model) |
| Zero commands sent after running every trigger | unit tests (fake link) |
| Flag off: not started, no file. Flag on: events from the mock duck leave records, and the number of commands it receives does not grow | the whole core started against the mock duck |

## Not verified

- It was turned on in the user's Nous on 2026-12-25, connected to the real duck. **So far there is only 1 round with a real model reply**: a timed check that decided to do nothing, in 2.0 seconds, with 383 input and 18 output tokens. Token counts and both allowance percentages (33 and 64) could be read. What the model chooses over time and how much allowance a round uses are still unknown.
- How long the two allowance windows are was not confirmed from the reply; "5 hours and a week" is inferred from the official client's source code and documentation.
- "In a call" looks at duck-terminal calls registered with the core; a call that is not registered there is not counted.
- If an event happens during a call or while the previous round is still running, only a blocked entry is recorded; the round is not made up later.
- The counts, cooldown and seconds are provisional, with no measurements behind them.
