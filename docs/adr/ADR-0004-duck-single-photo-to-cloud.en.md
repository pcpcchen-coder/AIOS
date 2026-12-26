<!-- bilingual: source=zh-TW -->

> [繁體中文](ADR-0004-duck-single-photo-to-cloud.md) | [English](ADR-0004-duck-single-photo-to-cloud.en.md)

<a id="adr-0004使用者開口要求時鴨子的單張照片可以送雲端看圖"></a>
# ADR-0004: A single duck photo may go to a cloud vision model when the user asks

Status: **Proposed** (2026-12-26). Sending photos to the cloud, where they may be used for training, is the user's informed decision (§1); §2 says who set the detailed rules. The user directly approved the exception to the red line in `CLAUDE.md` (§3), and it has been added. Both ends are written, with the flag off by default, and were tested connected to each other on a Mac with fake photos. **Nothing is installed on the duck, and the duck cannot look at things yet.**

Related: [11 Stereo camera](../11_Stereo_Camera_Interaction_2026-10.en.md) §4, and ADR-0039 in the Nous Duck repo (duck side).

<a id="1-背景"></a>
## 1. Background

- The user's request of 2026-12-26: ask the duck by voice to open its camera, then ask what it sees.
- This is not possible today: Nous has no vision tool, and the red line says raw images must not leave. `docs/11` §4 already said that letting the AI "take a look" needs its own ADR.
- Asked whether photos should stay on the Mac at home or may go to the cloud, the user answered 「可以，送雲端」 ("yes, send them to the cloud"; 2026-12-26).
- After learning that content on a personal plan may be used for training by default and that no retention period could be found (§4), and after seeing the three options "turn training off first", "use an API key" and "keep photos on the Mac", the user answered 「可以送雲端，被拿去訓練沒關係」 ("sending them to the cloud is fine, and it is all right if they are used for training"; same day).
- The two answers above were relayed by another development session.
- After seeing the text in §3, the user answered directly in the session developing this feature: 「同意在 AIOS 的 CLAUDE.md 加上這一條例外」 ("I agree to add this exception to the AIOS CLAUDE.md"; same day).

<a id="2-決定"></a>
## 2. Decision

The direction in point 1 is the user's decision. Points 2 to 8 are rules set by the developers (Nous side), and the user can change them.

1. **Only this one case**: a **single** photo taken by the duck, when the user asks for it aloud in a conversation started with the duck's wake word, may be sent to a cloud vision model.
2. **Not included**: continuous images, recording, proactive behaviour, shadow mode, speak-only calls, and the cameras of the Mac or other terminals. The original rules still apply to them.
3. **Nous keeps no photo**: it stays in memory and is dropped after use. It is not written to a file, trace, log, memory or tool result, and is not sent to a web page.
4. **A separate vision request**: the core sends the photo and the user's question to the Codex backend of the ChatGPT plan, gets text back, and returns that as the tool result. The photo is not placed in the voice conversation.
5. **ChatGPT plan quota only**: if it is not signed in or the quota is used up, Nous says it cannot look. It **does not fall back to an API key**, because that costs extra money.
6. **No seeing without a result**: when taking or reading the photo did not succeed, Nous says so.
7. **How the vision model answers**: it answers the user's question from what the picture shows, and says so when something is unclear or uncertain. It does not know who the family members are; when it cannot tell who someone is, it says so and does not make it up. As protection, it gets no tools, and text in the photo is content, not instructions.
8. **The flag is off by default.**

The text description stays in the transcript of that conversation (in memory, gone when the call ends), and later delegations attach the last few turns for the cloud model. For the duck terminal the log records only the length of a delegation, so that descriptions are not written to the log.

<a id="3-claudemd-的例外"></a>
## 3. The exception in `CLAUDE.md`

The original sentence stays, with one exception under it (added on 2026-12-26 after the user approved it):

> - Do not write raw webcam frames or audio captured before wake to files or traces, or send them elsewhere.
>   - Only exception (ADR-0004): when the user asks aloud in a conversation started with the duck's wake word, a single photo taken by the duck may be sent to a cloud vision model. It still must not be written to files, traces or logs, and is dropped after use.

<a id="4-openai-那邊會怎麼處理照片"></a>
## 4. What OpenAI does with the photo

"Dropped after use" only covers Nous itself. From the official documents, checked on 2026-12-26:

| | Personal ChatGPT plan (used by this ADR) | API key (not used) |
|---|---|---|
| Training | **May be used to train models by default.** The same switch covers Codex content: ChatGPT settings → Data controls → "Improve the model for everyone" | Not used by default |
| Retention | **The official pages do not state how many days Codex requests are kept** | Abuse-monitoring logs for up to 30 days |
| `store: false` | Effect not stated; we send it anyway | Not kept as application state; abuse monitoring is unchanged |
| Image scanning | Not stated | Scanned for child sexual abuse material; suspected images are kept for manual review |

So the plain statement is: **the photo and the description made from it may be used by OpenAI for training, and no retention period could be found.** The user knows both points and accepts them (§1); the switch does not have to be turned off first. The developers do not know whether that switch is on for the user's account and will not check it for them.

Sources: [API data controls](https://developers.openai.com/api/docs/guides/your-data), [how content is used to improve models](https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance), [ChatGPT data controls](https://help.openai.com/en/articles/7730893-data-controls-faq), [using Codex with a ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan).

<a id="5-考慮過的做法"></a>
## 5. Alternatives considered

- **Keep it on the Mac**: the model built into macOS 27 can read images; it worked on synthetic pictures, and photos would not leave the home. The user saw this option and chose the cloud. Switching later only means replacing the vision module.
- **Put the image straight into the voice conversation**: the photo would stay in the whole conversation, and on one route it would pass through the browser. Rejected.
- **API key**: its retention rules are clearer and it does not train by default, but it costs extra money. The user saw this option and did not choose it.

<a id="6-還沒做"></a>
## 6. Not done yet

- Deploying the duck side to the duck, updating 8791, and opening the real camera for the first time. On the Nous side `app.duck.see`, `app.duck.camera` and the flag `NOUS_DUCK_SEE` are written; see the [validation record](../validation/duck-see-tool-2026-12-26.en.md).
- Reading a real photo: only one synthetic picture has been sent to the real backend, and it was answered correctly (2026-12-26).
- Thresholds for too dark and greyscale: waiting for measurements on the real duck.
