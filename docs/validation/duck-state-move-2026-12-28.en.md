<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-state-move-2026-12-28.md) | [English](duck-state-move-2026-12-28.en.md)

# Saying whether the duck can move right now when asked about its status

Date: 2026-12-28, Asia/Taipei. Branch: `claude/duck-state-move`, stacked on [saying the real reason when the duck cannot move](duck-move-reasons-2026-12-28.en.md).

## What was done

- **Protocol**: `shared/duck-link.v0.schema.json` and the examples are copied unchanged from `f2279e2a` of Open_Duck_Mini PR 559, which was not merged yet when this was written. It adds the optional `state.move` (`ready`, `reason`) without a version bump.
- **`app.duck.status` now has `data.move`**: the duck says whether it can move on its tracks right now; when it cannot, the reason and a sentence in Chinese and English are included. Each of the 16 reasons listed in the protocol has its own sentence; an unknown one is said as "it cannot move for the moment", without guessing.
- **No `data.move` means unknown**: it is left out when an older duck does not send it or when the state is too old, so it is never presented as being unable to move.
- **It does not hold back commands**: when the user asks for a move it is still sent, and the duck's answer decides. The state can be about 1 second old, and the head may still be taking over at the start of a conversation.
- It is not used to add a reason after a refusal: the duck's answer already carries a code that is as exact or more exact.

## Verification

`tests/duck-state-move.test.ts` (new) and `tests/duck-link-schema.test.ts`, against a **mock duck** and synthetic examples. The baseline of tools shown to the model was regenerated; the only difference is the description of `app__duck__status`.

## Not verified

- **Not connected to the real duckd, no real duck and no real voice model.** The duck does not yet run a version that sends this field.
