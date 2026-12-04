<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-voice-settings-2026-12-04.md) | [English](duck-voice-settings-2026-12-04.en.md)

<a id="duck-6-驗證用說的改鴨子的設定與叫表情"></a>
# DUCK-6 validation: changing the duck's settings and asking for expressions by voice

Date: 2026-12-04, Asia/Taipei. Branch: `claude/duck-voice-settings` (based on main `6c80f60`). Follows [DUCK-5](duck-move-text-2026-11-29.en.md).

<a id="為什麼"></a>
## Why

On 2026-12-04 the user asked for settings such as 「小聲一點」 ("a bit quieter") to map to "turn the speaker volume down", and for "voice phrases" next to each item on the duck's settings page, so that settings can later be changed by talking to the duck, e.g. 「眼睛給我愛心」 ("give me heart eyes"). The duck side is done (Nous Duck repo PR #134, ADR-0021): the settings page stores the phrases, the direction rules run on the duck, and duck-link gains `hello.voice_settings`, `hello.voice_expressions`, `settings_get`, `settings_change` and the refusal reason `not_allowed` (`protocol_version` is still `"0.1"`). This is the Nous / AIOS half, built the same way as DUCK-4's named moves.

<a id="做了什麼"></a>
## What was done

- **Protocol copy**: `shared/duck-link.v0.schema.json` is synced with the Nous Duck original; `shared/duck-link.ts` gains `settings_get`, `settings_change`, `not_allowed`, `VoiceSetting` and `VoiceExpression`.
- **Two new tools** (enabled in stage one; tool count 6 → 8):
  - `app.duck.settings_get` (`read`): reads the current value and whether it is in effect, returning only the value, `effective`, `effect`, `apply` and the allowed directions.
  - `app.duck.settings_change` (`reversible_write`): `key`, `direction` (down / up / off / on), optional `value`. "Reversible" means a person can change it back on the settings page.
- **Tool descriptions generated from the duck**:
  - `settings_change`: each item lists the key, the label, the range and step for numbers (or "on/off"), and the allowed directions with their phrases. Directions that are not allowed are not listed.
  - `express`: lists the expression phrases (e.g. love 「愛心」: 「眼睛給我愛心」「愛心眼」) and says to use `duration_s` 5.
  - After the duck re-sends `hello` the next turn uses the new list; when the list is empty the original static description is used.
  - Labels and phrases are typed by the user on the settings page, which is open on the LAN: they share the named moves' character rule, a non-conforming entry (or a malformed key, unit or direction) is skipped as a whole and only the count is logged, and in the description they are wrapped in 「」 and marked as user data.
- **Read-back** (Nous Duck ADR-0021 §5):

| Situation | ToolResult |
|---|---|
| ack `rejected` | `refused`, with `duck_reason` and the duck's `detail`: `not_allowed` (voice may only change this item in one direction; use the settings page), `privacy` (privacy only tightens), `out_of_range` (never clamped; `detail` has the current value and the range), `unknown_name`, `unsupported` |
| ack `accepted`, then after `check_after_s` (default 2 s, at most 5 s) `settings_get` reads `value === to` and `effective` | `confirmed` |
| the value matches but `effective` is false | `unconfirmed`, with `effect`; `restart_needed` says a restart is needed, `service_down` says the service is not running |
| the value read back differs | `unconfirmed` |
| the `settings_get` after the ack gets no reply or the link drops | `unconfirmed` (the ack already said it was written; only whether it took effect is unknown) |
| `settings_change` itself gets no ack, times out or the link drops | `unknown`; it must not be presumed unchanged |

- **Voice model rules**: `DUCK_RULE` adds that changing settings or asking for expressions by voice must also call a tool, never be answered with "I can't"; only confirmed counts as changed; refusals are explained by their reason; for out-of-range, say the current value and range and ask whether to use the limit; do not guess the current value. The ChatGPT-plan voice model's instructions add that these must be delegated too, and must not be reported as changed by the model itself.
- **English**: the new fixed sentences and the `not_allowed` refusal text have English, also added to `server/messages.en.json` (this also adds the 5 gesture sentences DUCK-5 changed but missed there, and removes 2 no longer used). A new test checks every sentence.
- **Model tool baselines**: `tests/fixtures/model-tools.baseline.json`, `commands-page.baseline.json` and the README command table were regenerated; the only difference is the added `app__duck__settings_get` and `app__duck__settings_change`.
- **Flag**: all behind `NOUS_DUCK` (when off there is no duck Adapter).

<a id="測試"></a>
## Tests

| Level | What | Result |
|---|---|---|
| Integration (TypeScript mock duck, following duckd's `settings_change` / `settings_get`) | one step, a target value, turning a switch off → confirmed; needs restart → unconfirmed (restart_needed); service not running → unconfirmed (service_down); no reply to the read-back → unconfirmed; no ack for `settings_change` → unknown; `not_allowed` / `privacy` / `out_of_range` / `unknown_name` → refused with reason and detail, value unchanged, no read-back; malformed input is not sent | Pass |
| Integration (mock duck) | the description lists items, ranges, steps, directions and phrases (zh and en) and leaves out disallowed directions; express lists expression phrases; a re-sent hello replaces it and an empty list leaves nothing behind; the shared character-rule samples (16 rejects) and malformed entries are skipped as a whole, logging only the count | Pass |
| Integration (mock duck) | 「眼睛給我愛心」 uses the existing express, confirmed only when the expression reads back; settings_get returns only the needed fields | Pass |
| Unit | DUCK_RULE and the ChatGPT-plan voice instructions; every duck fixed sentence is in `messages.en.json` | Pass |
| Full suite | `TZ=UTC node scripts/verify-aios.mjs` | Pass (191 test files, 3681 passed, 5 skipped) |

<a id="沒有驗證的"></a>
## Not verified

- **No real hardware and no real speech recognition**: whether the model picks the right tool, key and direction when it hears 「小聲一點」 needs the user present to try.
- The mock duck follows the Nous Duck repo's duckd and ADR-0021; every refusal path of the real duckd is covered by Nous Duck's unit tests, but the two have not been run together.
- Whether 「眼睛給我愛心」 really shows depends on the duck's eye displays on the real hardware.
- A character rule cannot stop meaning; the residual risks are the same as in [DUCK-5](duck-move-text-2026-11-29.en.md#這一層擋不住的殘餘風險), and phrases can also hijack normal commands (e.g. someone sets 「關燈」 "lights off" as the phrase of a setting).
