<!-- bilingual: translation-of=duck-autonomy-shadow2-2026-12-28.md -->

> [繁體中文](duck-autonomy-shadow2-2026-12-28.md) | [English](duck-autonomy-shadow2-2026-12-28.en.md)

# New shadow mode: giving the duck reasons to act

Date: 2026-12-28, Asia/Taipei. Branch: `claude/duck-autonomy-shadow2` (based on main `7668c46`). Follows [the current shadow mode](duck-autonomy-shadow-2026-12-24.en.md); the design is ADR-0036 in the Nous Duck repo.

## Why

The current version ran for three days and chose "do nothing" in all 61 rounds. The inference from reading the code (not verified) is that the model sees too little, and its instructions tell it not to act without a clear reason. On 2026-12-28 the user decided to run the current version for three more days and build the new one at the same time.

## Differences from the current version

The flag is `NOUS_DUCK_AUTONOMY=shadow2`. Only one version runs at a time, and `shadow` behaves as before.

| | `shadow` | `shadow2` |
|---|---|---|
| Acting | Records only: no movement, no speech, no commands | Same |
| Actions to choose from | A fixed list with no locomotion | Same |
| Instructions | Do nothing without a clear reason | Calm most of the time, with a small movement now and then |
| Reasons | The duck's status | Up to six more, each sent only if listed |
| Rounds per day | 34 | No limit |
| Record file | `duck/autonomy.jsonl` | `duck/autonomy-shadow2.jsonl` (also 0600, 30 days, the same fields) |

Really acting (`NOUS_DUCK_AUTONOMY_ACT`) is unchanged; it does not start while either shadow mode is on.

## The six items that can be sent

`NOUS_DUCK_AUTONOMY_SEND` lists the items to send, separated by commas. **None is sent by default**; for an item that is not listed, not even its name is in the request. An unrecognised name stops Nous from starting and says why.

| Item | Content | Source |
|---|---|---|
| `talk_ended` | Trigger: one round 30 seconds after a conversation with the duck ends; cancelled if another starts within the 30 seconds | Calls on the duck's terminal |
| `long_quiet` | Trigger: nobody has talked with it for 3 hours in a row during awake hours | Same |
| `since_talk` | Time since the last conversation: `just_now` (within 5 minutes), `within_hour`, `hours` (within 4 hours), `long` | Same |
| `talks_today` | How many conversations today: `none`, `few` (1–3), `many` (4 or more) | Same |
| `last_action` | What it last wanted to do and roughly how long ago | Shadow mode's own record |
| `actions_today` | How many times it wanted to act today | Same |

- No images, recordings, conversation content, memories, names or exact times. The fields that were already sent are unchanged; see [the current version's list](duck-autonomy-shadow-2026-12-24.en.md).
- The first four let the cloud model tell roughly when someone at home talks with the duck. With the two triggers on, the local record file also gains the times conversations ended; it stays on this computer.
- A call where nobody spoke after the wake word is not a conversation. If sound such as a television makes the model reply, it still counts.
- Conversations are kept in memory only. After Nous restarts, what is not known is sent as `null`, not as 0. So on the day of a restart, `talks_today` is `null` until there have been 4 conversations.
- Shadow mode does not really act, so `last_action` is what it wanted to do, not what it did.
- **Not built because there is no data source yet**: sound direction, and whether a face is seen. The duck has to report them first. When they are added, they must not be described as someone being there: fixed sound sources such as a television, and faces on a screen, would count too.

## Limits

| Limit | Set by |
|---|---|
| Nothing unprompted from 23:00 to 06:00, at most 6 unprompted sayings a day, stop at 80% of the long quota window | The user |
| Stop at 50% of the short quota window, retry after 3 hours, at most 4 event rounds an hour, a 10-minute cooldown for the same kind of event | Us, unchanged |
| Wait 30 seconds after a conversation ends, at least 3 hours between `long_quiet` rounds | Us, new |

The end of a conversation has no 10-minute cooldown; only the 4 rounds an hour apply. None of our own limits is based on measurement, and the user must see them before anything really acts.

## Estimated usage

The current version averages 383 input and 22 output tokens a round, about 8 thousand a day over the three days. With all six items on, the length of the instructions and fields suggests about 600 tokens a round:

- About 17 thousand tokens at about 28 rounds a day. This assumes 5 conversations and 3 `long_quiet` rounds a day, which **has not been measured**.
- At most 85 rounds (17 hourly checks and 68 events), about 52 thousand tokens.

## How to turn it on

```dotenv
NOUS_DUCK=on
NOUS_DUCK_AUTONOMY=shadow2
NOUS_DUCK_AUTONOMY_SEND=talk_ended,long_quiet,since_talk,talks_today,last_action,actions_today
```

List only the items the user has agreed to on the third line. Restart Nous afterwards. The same script gives the statistics, pointed at the new record file:

```bash
npx tsx scripts/duck-autonomy-stats.ts ~/.config/nous/duck/autonomy-shadow2.jsonl
```

## Verified

Unit tests with a fake model, a fake clock, a fake link and synthetic call events:

- With each of the six items on alone, the other five do not appear in the request; with none on, the fields match the old version.
- The number of commands sent is 0; the options contain no locomotion.
- Trigger timing, cancelling and restarting the clock; `null` after a restart; no timers left after stopping.
- The old version's instructions, fields, triggers and 34-round limit are unchanged.

## Not verified

- **Nothing has been sent to a real model**, so what the new instructions make it choose and the real token count are unknown.
- It has not been connected to the real duck, and the "conversation ended" detection has not been tried with a real call.
- Every time and count is provisional.
