<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-see-tool-2026-12-26.md) | [English](duck-see-tool-2026-12-26.en.md)

<a id="請鴨子看東西收照片與語音工具"></a>
# Asking the duck to look: receiving photos and the voice tools

Date: 2026-12-26, Asia/Taipei. Branch: `claude/duck-see-tool` (stacked on the [vision module](duck-see-2026-12-26.en.md)). Rules: [ADR-0004](../adr/ADR-0004-duck-single-photo-to-cloud.en.md).

<a id="做了什麼"></a>
## What was done

With the flag `NOUS_DUCK_SEE` on (default off; only `on` and `off` are accepted), conversations on the duck terminal get two more tools:

| The user says | Tool | Sent to the duck | When it counts as success |
|---|---|---|---|
| "What do you see?", "What is that on the left?" | `app.duck.see` | `photo`, a new picture every time | A photo arrived and the vision model returned text |
| "Open the camera" | `app.duck.camera` `open` | `open` | The duck reports the camera open and the cyan ring lit |
| "Close the camera" | `app.duck.camera` `close` | `close` | `unconfirmed` at most: the duck does not report when it is closed |

- The protocol is a verbatim copy of the schema at Open_Duck_Mini `264ca90d`. The same file also brings in the proposed format for "Nous says the name when waking someone", which Nous does not use yet.
- **Photos have their own path**: the hub hands a `photo` message only to the party that sent that `request_id`. It does not enter the observation record or reach event listeners. Unmatched, repeated and late ones are dropped and only counted.
- **Results**: `ok: true` is `confirmed`; `timeout`, `too_large` and `internal` are `failed`; other and unknown reasons are `refused`.
- No photo **within 15 seconds of the `ack`** is `unknown`, and a `close` is sent. The whole tool takes at most 45 seconds (it was 35; the time limit for reading the picture went from 10 to 20 seconds, see below).
- With `mock: true` the result begins by saying it is simulated.
- The duck decides whether the conversation was started with the wake word (it answers `not_present`); Nous only restricts the tools to calls started on the duck terminal. Calls made by proactive behaviour carry no terminal, so they cannot use these tools.
- If the duck's `hello` has no `photo: true`, no command is sent and the tool says plainly that the feature is not turned on.
- **Pictures turned on and off on the duck's settings page (added 2026-12-28)**: after the duck re-sends `hello`, the next call follows the new value without reconnecting or restarting; the tool list does not change. If it is turned off mid-picture, both `cancelled` and `privacy` give the reason and say that no picture arrived. If a command goes out just before the new `hello` and is rejected (`unsupported`, `cause: photo_off`), the tool says it is off on the settings page. Unit tests (mock duck); not yet connected to the new duckd or tried on the real duck.

<a id="驗證"></a>
## Verification

Verification level: **unit tests**, against a mock duck and a fake vision model. The photo is synthetic bytes (a JPEG header only, not an image).

- When a photo arrives, it appears in none of the tool result, log, audit record, duck events, state or hub snapshot.
- Every `reason`, rejection `cause`, missing `ack`, missing photo, dropped link, conversation ending first and vision failure has its own status and wording, and none of them describes a picture.
- For a malformed `photo` message (too long, not base64, data in the wrong field), errors and logs contain only the field and the rule, and the link stays up.
- With the flag off the two tools do not exist, and the tool list and rules given to the model are unchanged.

<a id="之後做的驗證2026-12-26"></a>
## Later checks (2026-12-26)

- **Connected to the real duckd and camera service**: the real processes of both ends ran against each other on a Mac and 52 checks passed; the camera picture, the body, the cyan ring and the vision backend were all mock. See the [Nous Duck record](https://github.com/pcpcchen-coder/Open_Duck_Mini/blob/v2/nous_duck/docs/validation/photo-e2e-mac-2026-12-26.md) (Traditional Chinese).
- **First synthetic picture sent to the real backend** (with the user's consent at the time): a computer-drawn 640×360 picture with a red circle on the left, a green triangle in the middle, a blue square on the right and the text "DUCK 42" below. `gpt-6.1-terra` got the shapes, colours, positions and text right. It took 6.0 seconds in total, 1.3 of them fetching the model list. This was done once, without the duck, the tool or voice.

- **First real pictures** (the user present, asked by voice): all three photos arrived. The first was read successfully, with 9.4 seconds for the whole tool; the next two failed because reading took more than 10 seconds (10.8 and 11.9 seconds). The limit for reading was therefore raised to 20 seconds. No real picture has been taken since then, and why these were slower than the synthetic picture is not known.

- **No answer from an old description when a look fails**: on a failure the tool says the picture was not read, and the rules forbid using an earlier description, but the model used to write the final words and it can see the recent conversation. Whether this happened in the two real timeouts was not confirmed. On the ChatGPT plan route the program now decides: if this look is not `confirmed`, only the tool's fixed sentence is handed over, not the model's words (unit tests).

- **Timing**: with `NOUS_DUCK_SEE=on`, conversations on the duck terminal log one line per time point (`鴨子：計時 HH:MM:SS.mmm <step>`): the page listening, thinking or speaking, a delegation starting and ending, the photo arriving, the cloud starting to respond, the first text, and read or not read. "From question to answer" is `phase thinking` to the next `phase speaking`. No question, description, transcript, photo or session ID is logged. Unit tests; not yet used in a real conversation.

<a id="沒有驗證"></a>
## Not verified

- **The voice model's own memory.** After the fixed sentence is handed over, the voice model could still bring up a picture it described earlier; only rules cover this, not the program. The API key route also has rules only.
- **Real pictures with the longer limit.** Only three were taken, before the change (see above).
- Not tried by voice: whether the model picks the right tool and reports honestly.
- How long a photo of about 59 KB takes on the home network.
- **Too dark and greyscale**: `luma` and `chroma` are not used yet; that waits for measurements on the real duck. In an earlier trial with synthetic pictures the Mac's built-in model did not say that a very dark picture was too dark; the cloud model has not been tried.

<a id="啟用前"></a>
## Before enabling

The user has approved the exception to the red line in `CLAUDE.md`, and this batch adds it (ADR-0004 §3). Still needed:

1. The duck side is deployed to the duck and turned on.
2. 8791 is updated and `NOUS_DUCK_SEE` is turned on.

Each step needs the user's consent at the time.
