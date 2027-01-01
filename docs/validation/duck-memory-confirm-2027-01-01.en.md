<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-memory-confirm-2027-01-01.md) | [English](duck-memory-confirm-2027-01-01.en.md)

# DUCK-MEM-7 validation: saying "確認記住" (confirm remember) next to the duck must save

Date: 2027-01-01, Asia/Taipei. Branch: `claude/duck-memory-voice-confirm`.

**Validation level: unit tests (run on a Mac with synthetic transcripts).** No real voice model, no microphone, never connected to the real duck.

## What happened

In the user's own test, saying "remember …" and then "confirm remember" saved nothing, and the duck stayed silent.

- The question only counted as asked when one transcript was almost identical to the sentence the core sent. When the model read it in two parts or in other words, it never counted.
- That transcript also stayed in the echo list, so the user's "confirm remember" was taken for the duck's own voice, which by rule is ignored silently.

The record from the duck only shows that it spoke in two parts, not whether it read the sentence in parts or reworded it. Tests reproduce both.

## What changed

Only calls on the duck, which has no screen. The Mac has a confirmation card to click, so its rules are unchanged.

- **When the question counts as asked**: parts are joined before comparing; when reworded, the confirmation phrase must be spoken. The model saying only "confirm remember", or claiming it has already remembered, does not count.
- **The duck's own voice must not save**: the phrase only counts when speech starts after the last part was read and played. If the duck says the phrase again, or keeps talking right away, the wait restarts. A phrase the model says after the user has started speaking is always treated as an echo.
- **No more silence**: a confirmation that is not accepted always gets a spoken reason. The user is asked to repeat at most 2 times per card; after that the card is dropped and the duck asks them to start again, in a sentence without the phrase, so it cannot trigger itself. It also says so when nothing is waiting for confirmation, except within 15 seconds of speaking a result, which would sound as if nothing was saved.
- **Reason codes**: every branch that does not accept logs one line, "語音確認未採用（code）", without any content.

| Code | Meaning |
|---|---|
| `question_unread` / `too_early` | the question has not been read / has not finished playing |
| `echo` | cannot tell the user from the duck's own voice |
| `other_phrase` | a different confirmation phrase |
| `timeout` | more than 15 seconds after the question |
| `no_question` / `already_answered` | nothing is waiting / just handled |
| `write_off` / `blocked_…` / `no_memory` | switched off / blocked by privacy or settings / this call cannot use memory |
| `no_card`, `person_changed`, `card_expired`, `store_unavailable`, `blocked`, `not_voice_card` | why the card is no longer valid in the core |

## Results

`tests/duck-memory-confirm.test.ts` (12 tests) all pass:

| Case | Result |
|---|---|
| Read word for word, in two parts, split inside the phrase, the phrase as its own part, only the second half, in other words | each saves 1 item and says "已記住。" |
| The phrase is heard while the duck is still speaking; the model says only the phrase; the model claims it has remembered; the model says the phrase after the user started speaking | not saved, reason spoken |
| Repeated misses, timeout, invalid card, nothing waiting, memory not usable in this call | not saved, reason spoken, code logged without content |

The existing memory tests were not changed and all pass.

## Known limits

- Reading only the second half ("please say confirm remember") also saves. In that case the duck has not read the content back; what is stored is the sentence the user said.
- The end of playback is usually an estimate (1.8 seconds after the transcript). If playback takes longer, the duck's voice may still be taken for the user. This limit existed before.

## Not yet verified

Saying "remember …" and "confirm remember" next to the duck with a real voice model.
