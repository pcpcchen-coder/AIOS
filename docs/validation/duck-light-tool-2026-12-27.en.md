<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-light-tool-2026-12-27.md) | [English](duck-light-tool-2026-12-27.en.md)

# Switching the lamp on the duck's body

Date: 2026-12-27, Asia/Taipei. Branch: `claude/duck-light` (based on main `d74352c`). The protocol follows the "duck lamp" section of Open_Duck_Mini `c059c39d`; the schema and examples are copied unchanged and `protocol_version` stays `0.1`.

**The lamp is not fitted to the duck yet.** This code is prepared in advance and off by default; the user decides on merging and turning it on.

## What was done

With the flag `NOUS_DUCK_LIGHT` on (default `off`, only `on` and `off` are accepted; also needs `NOUS_DUCK=on` and `duck` in the integration layer) there is one more tool, `app.duck.light`. Its only parameter is `on` and its effect is `reversible_write`. Conversations on any page can use it. On and off only, no brightness; Nous adds no limit on time of day, duration or number of uses.

**Whether there is a lamp comes only from the duck**: a command is sent only when `hello.light` is present on this connection. The tool description ends with a sentence saying whether there is a lamp now and whether it is on or off (or, when the duck is not connected, that this is not known), and `app.duck.status` gains `light` (`null` when there is no lamp). On or off comes from `state.light`; values from before a disconnect are not reused.

| Case | Result | What to say |
|---|---|---|
| `ack.applied.on` equals the request | `confirmed` | I switched my lamp on (not that it is lit; the duck cannot see it) |
| Accepted without `applied.on` | `unconfirmed` | Not confirmed |
| The duck reports no lamp (nothing sent), `light_disabled`, `light_closed`, `light_open_failed` | `refused` | Say plainly that there is no lamp, it is not enabled, or it cannot be used |
| `light_write_failed`, `light_readback_mismatch`, any other `hardware_fault`, or accepted with the opposite readback | `failed` | Not certain whether the lamp is on or off |
| No `ack`, or the link dropped after sending | `unknown` | Outcome unknown |

- **A simulated lamp**: when `hello.light.status` is `mock` or `state.light.mock` is true, the result carries `data.mock` and starts with "（模擬）" (simulated), even when the rest of the duck is real. The integration layer's audit entry gains `mock` (present only for simulated results, for other tools too), and the log line says "（模擬）".
- **Just "turn on the light"**: the rule asks the model to ask once which lamp is meant when both the duck's lamp and home device tools exist; with only one of them there is no need to ask.

## The duck switching it by itself

With the same flag on, and when the duck reports a lamp, the autonomy options gain `light:on` and `light:off`. They are left out when the duck says the lamp cannot be used right now (`unsupported`).

- **Shadow mode** only records that it wanted to switch the lamp; no command is sent.
- **Really acting** (`NOUS_DUCK_AUTONOMY_ACT=on`) goes through the same tool. The lamp does not use the head, so it is allowed during a mission; it is not done during a conversation. The record file gains `result_mock`.
- No other rule changed: waking hours, counts and cooldowns are shared by the whole autonomy feature and were not added for the lamp.
- **The only extra data sent to OpenAI is `light.on` and `light.mock`**, plus one fixed sentence of instructions; the reason text reported by the duck is not sent. With the flag off or no lamp, what is sent is the same as before.

## Verification

Level: **unit tests** against a mock duck, a fake link and a fake model. Every result in the table, the simulated marking, the flag being off, the description following the state, and shadow mode sending nothing are covered.

## Not verified

- Never run against the real `duckd`; there is no real lamp.
- Never tried by voice: whether the model picks the right lamp and reports honestly.
- `confirmed` only means that the GPIO output is high or low. A loose wire, a broken module or missing power still gives `confirmed`.

## Before turning it on

1. The lamp is fitted and measured, and the duck side is started with `--light gpio`.
2. After the user agrees, update Nous, set `NOUS_DUCK_LIGHT=on` and restart.
