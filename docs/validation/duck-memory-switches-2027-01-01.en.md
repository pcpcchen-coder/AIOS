<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-switches-2027-01-01.md) | [English](duck-memory-switches-2027-01-01.en.md)

# DUCK-MEM-4 validation: memory switches on the duck's settings page

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-switches` (stacked on [DUCK-MEM-3](duck-memory-default-on-2027-01-01.en.md)).

**Validation level: unit tests and local wiring tests (run on a Mac).** The wiring tests use the real `startNous`, duck-link hub and `MemoryService`; the duck is `MockDuck` (a fixture) and the secret box is fake. No real voice model was involved, and this has never been connected to the real duck.

## Why

On 2027-01-01 the user asked for the memory settings to be on the duck's settings page, on by default. The duck side (Open_Duck_Mini) sends two switches in the optional `hello.memory`. This batch makes Nous follow them and report the result for the settings page to show.

## Behaviour

| Switch | When off |
|---|---|
| Use memory next to the duck (`use`) | Stops at once; a call carrying memory is revoked and rebuilt. "Remember…" is answered with 「沒有記住：鴨子的設定頁把記憶關掉了…」 (not remembered: memory is switched off on the duck's settings page). Existing memories are not deleted; switching it on again counts from the next wake |
| Remember by voice (`write`) | Nothing can be added or corrected, and the reason is read out; asking and "forget…" still work |

- Both switches only cover calls on the duck. Typing and calls on the Mac are not affected.
- If the duck does not send the field (an older version), both count as on and Nous's own `hello` carries no `memory`.
- After a disconnect the last received values stay in force. After Nous restarts and before the duck connects, both count as on.
- If a switch is turned off after the question was read out, saying 「確認記住」 ("confirm remember") saves nothing and the reason is read out.

Nous reports the values it applies and a `status` in its own `hello.memory`, and re-sends it when either changes:

| `status` | Meaning |
|---|---|
| `ready` | Usable (household memory has consent for at least one voice route) |
| `no_layer` | This Nous has no memory layer (`npm start`) |
| `route_off` | `NOUS_DUCK_MEMORY=off` |
| `not_setup` / `disabled` | Memory is not set up / its main switch is off |
| `no_account` / `no_consent` | The voice service has no account / no consent yet |
| `route_disabled` / `unavailable` | Memory on the voice routes was disabled for this run / the memory file or key cannot be opened |

If the duck sends the field and memory was on last time, Nous opens the memory file as soon as the duck connects, so that the status is right. If memory was never on, the key is not touched.

**This does not add a memory layer to the `npm start` Nous.** That one reports `no_layer`, and the duck still cannot remember.

## Tests

- `tests/duck-memory-people.test.ts`: switching each one during a call and after a question; the reasons read out; the correction when the model claims it remembered; `duckStatus`.
- `tests/duck-memory-hello.test.ts`: what `startNous` reports from `not_setup` and `no_consent` to `ready`; the status after a restart; `no_layer` and `route_off`; an older duck.

Full-suite results are in the PR description.

## Not done yet

1. Add a memory layer to the `npm start` Nous.
2. Update and restart the Nous the duck connects to, and update the duck; both need the user's go-ahead at that moment.
3. Flip the switches next to the real duck and check what the settings page shows and what the duck says.
4. `shared/duck-link.v0.schema.json` only gained the `memory` part; other newer fields on the duck side (such as the projector) are not synced yet.
