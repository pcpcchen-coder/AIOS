<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-moves-2026-11-29.md) | [English](duck-moves-2026-11-29.en.md)

<a id="duck-4-驗證在對話中叫鴨子做動作具名動作"></a>
# DUCK-4 validation: asking the duck to move during a conversation (named moves)

Date: 2026-11-29, Asia/Taipei. Branch: `claude/duck-moves` (based on main `c15c0e8`). Follows [DUCK-3](duck-speech-level-2026-11-29.en.md).

<a id="為什麼"></a>
## Why

The user wants to say "duck, look up", "duck, look left", "duck, nod" during a conversation and have the duck move, and wants the mapping between phrases and moves to be configurable on the duck's settings page. On the real hardware the same day (user present, one call, three sentences):

- "Look up": delegated to the text model, which called `app__duck__look`; the duck accepted it, but the readback did not get closer to the target (`unconfirmed`) and the head did not tilt up (a duck-side problem, handled separately).
- "Look left", "nod": **the voice model did not delegate**. On the ChatGPT-plan route the voice model's instructions list "always delegate when something needs doing", and that list has no body movements; the instructions never mention the duck at all.
- After the first tool call Nous stopped responding; the cause was not found.

The mapping table lives on the duck (the Nous Duck repo proposal `nous_adapter/docs/voice-move-mapping-proposal.md`, agreed by the user on 2026-11-29); the duck-link protocol gains an optional `hello.moves` (Nous Duck repo PR #89; `protocol_version` is not bumped and stays `"0.1"`).

<a id="做了什麼"></a>
## What was done

- **Protocol copy**: `shared/duck-link.v0.schema.json` is synced with the Nous Duck repo's original (it gains `hello.moves`: `name`, `label`, `phrases`, with no angles or timing).
- **Tool descriptions follow the duck**: the integration layer's Adapter contract gains an optional `describeTool(toolId, locale)`; `IntegrationRegistry.functionSpecs` uses its description when present. The duck's `app.duck.gesture` description carries the named moves the duck reports (names and what the user may say, at most 32 entries), so the model does not need to query `status` first. After the duck re-sends `hello` (the mapping changed), the next description given to the model changes with it.
- **Named-move TTL**: when the `gesture` name is a named move, `ttl_ms` is 15 s (a named move may include a hold); move-library names keep 3 s.
- **Duck rule**: when there are `app__duck__` tools,
  - `realtimeToolRules` gains `DUCK_RULE`: the duck is your body; if the phrase matches a named move use `app__duck__gesture`, otherwise `app__duck__look`; speak truthfully by status. (Both the API-key route's voice model and the ChatGPT-plan route's text model get this text.)
  - The ChatGPT-plan voice model's instructions gain one sentence: every request for the duck to move must be delegated.
- **Log**: when the duck Adapter sends a command it logs one line `鴨子：送出 <action> <params>` ("duck: sent …"; the params are only angles, durations or names, never the conversation; `presence` is not logged).
- **Diagnostics**: when a ChatGPT-plan call ends it logs one line of counts: the number of upstream events and how long ago the last one was, the number of user and assistant transcripts, and the number of delegations. Numbers only, no content. The next time "stopped responding" is reproduced, this tells apart "upstream sent no more user transcripts (the audio did not arrive)", "transcripts but no delegation", and "no upstream events at all".
- **Flag**: all behind `NOUS_DUCK` (when off there is no duck Adapter, and the tool tables and instructions are unchanged; the snapshot tests confirm that without the duck the instructions did not change by a single byte).

<a id="測試"></a>
## Tests

| Level | What | Result |
|---|---|---|
| Integration (TypeScript mock duck) | `hello.moves` → the gesture description carries names and phrases (zh and en); without moves the original description is used; other tool descriptions are unchanged; after a re-sent hello the description follows; at most 32 entries | Pass |
| Integration (mock duck) | named-move TTL 15 s, move library 3 s; the log only records names and angles; a name not on the list is refused and not sent | Pass |
| Unit | `DUCK_RULE` and the voice model's delegation sentence are added only when there are duck tools | Pass |
| Unit (fixture sideband) | the end-of-call counts are numbers only, with no transcript content | Pass |
| Full suite | `TZ=UTC node scripts/verify-aios.mjs` | Pass (190 test files, 3612 passed, 5 skipped) |

<a id="沒有驗證的"></a>
## Not verified

- **No real hardware**: whether the voice model now delegates, and whether the text model picks named moves, needs the user present to try again.
- The duck side (duckd) does not have `hello.moves` yet and cannot execute named moves yet (Nous Duck A line); the settings page has no mapping table yet (E line). Only the TypeScript mock duck exists so far.
- "Stopped responding after the first tool call" only gained diagnostics; the cause was not found, and it is unknown whether it is an existing AIOS problem or related to the duck.
