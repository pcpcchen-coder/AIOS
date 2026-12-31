<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-show-tool-2026-12-30.md) | [English](duck-show-tool-2026-12-30.en.md)

# Asking the duck to project a picture on the floor

Date: 2026-12-30, Asia/Taipei. Branch: `claude/duck-show` (based on main `9d7c09d`). The protocol follows the "project a picture on the floor" section of Open_Duck_Mini `ee17f3b0`; the schema and examples are copied unchanged and `protocol_version` stays `0.1`.

**No projector has been connected yet, and the duck side is not wired into `duckd` yet.** This is Nous-side code prepared in advance and off by default; the user decides on merging and turning it on.

## What was done

With the flag `NOUS_DUCK_SHOW` on (default `off`, only `on` and `off` are accepted; also needs `NOUS_DUCK=on` and `duck` in the integration layer) there are two more tools, offered only in conversations started at the duck terminal. The effect of both is `reversible_write`:

| Tool | Parameters |
|---|---|
| `app.duck.show` | `kind` (`card` for a large-text card, `test` for a test picture), `title`, `lines` (one line per newline), `icon` |
| `app.duck.show_off` | None |

- **No images in this first version.** The protocol has `image`, but the tool does not offer it. Photos taken by the duck cannot go this way either.
- **Not in the list of things the duck may do by itself.** It projects only when the user asks.
- **Whether it can project, the text limits and the usable icons all come from the duck.** Commands are sent only when `hello.projector` is present on this connection. The limits and icons are appended to the tool description and checked once more before sending. The description is fixed when a conversation starts, so if settings change during it, the duck's `ack` decides.
- **Text length** is counted in Unicode code points and runs the samples shared by both ends. When text is too long or has characters that cannot be drawn, the model is asked to rewrite it; nothing is cut or removed automatically.
- `app.duck.status` gains `projector` (`null` when the duck does not report it), with `request_id`, which shows whether the picture showing now is the one just sent.

## Results

`show`:

| Case | Result |
|---|---|
| `show_result` with `ok: true` | `confirmed`: only "I sent the picture to the projector" |
| `show_result` with `ok: false` | `failed`, with the reason |
| Accepted, but no result arrived (long warm-up, link dropped, aborted) | `unconfirmed` |

`show_off`:

| Case | Result |
|---|---|
| `ack` with `applied.on: false`, `state.projector.on` becoming `false`, or a `show_ended` | `confirmed` |
| Accepted, but it was not reported off in time | `unconfirmed` |

The same for both:

| Case | Result |
|---|---|
| The duck refuses, does not report that it can project, or the content is not right (the last two are not sent) | `refused` |
| Sent, but no `ack` | `unknown` |
| Not connected, nothing sent | `failed` |

- **`confirmed` does not mean that light reached the floor.** Nobody knows that, so it must not be said.
- **Power did not switch off** (`power_off_failed`): `show_off` is still `confirmed`, because the picture really is off, but the sentence is always "the picture is off, but the projector's power did not switch off", and `data` carries `power_off_failed`.
- **Low battery voltage** (`low_battery`): when the duck refuses, or stops before showing, the sentence is always "the duck's battery voltage is low, so it cannot project right now", without saying when it will recover. While projecting, the duck switches it off by itself and Nous does not bring it up; when the user asks, `projector` in `app.duck.status` carries `reason: low_battery`. The protocol text comes from pcpcchen-coder/Open_Duck_Mini#573.
- **Waiting**: up to 6.5 seconds for the `ack` (longer than the command's 5-second lifetime); then 5 seconds more than the `expect_s` given by the duck, up to 53 seconds. These are design values and have not been measured.
  - Why 53 seconds: the duck's default `expect_s` will be 50 (pcpcchen-coder/Open_Duck_Mini#580, not merged when this was written on 2026-12-31; it is 40 today), plus 3 seconds of margin. With the 6.5 seconds for the `ack` that makes 59.5 seconds, within this tool's 60-second limit.
  - Still not covered: when the projector was just switched off and is turned on again at once, `expect_s` can reach 58. If the result comes after 53 seconds, the tool first returns `unconfirmed` and says it may still be warming up.
- **A simulated projector**: the result and the audit entry are marked "（模擬）" (simulated), even when the rest of the duck is real.

## Privacy

The title and body do not go into logs, audit entries, error messages or tool results; the log records only the kind. The `detail` of the duck's `ack` is not passed on either. Tests use a marker string to check that it appears in none of these places.

The model writes the card from the conversation, so the conversation itself is handled by the existing rules, which are unchanged here. Anyone nearby can see what is projected on the floor.

## Verification

Level: **unit tests** against a mock duck and a fake link, with synthetic card text. Every result above, every refusal reason, replacing a picture, turning it off during warm-up, power not switching off, the simulated marking and the flag being off are covered.

## Not verified

- Never run against the real `duckd`; there is no real projector.
- Never tried by voice: whether the model picks the right tool, speaks up first and reports honestly.
- What a voice conversation feels like during a wait of up to 53 seconds has not been tried.

## Before turning it on

1. The duck side is wired into `duckd`, and both ends have been tested together with a simulated screen.
2. The projector is connected, and projecting is turned on in the duck's settings page.
3. After the user agrees, update Nous, set `NOUS_DUCK_SHOW=on` and restart.
