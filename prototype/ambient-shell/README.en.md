<!-- bilingual: source=zh-TW -->

> [繁體中文](README.md) | [English](README.en.md)

<a id="nous-原型漂浮電子腦--chatgpt-對話--按需任務"></a>
# Nous prototype: floating electronic brain × ChatGPT conversation × on-demand tasks

> Voice conversation presented through an electronic brain. Sign in to your ChatGPT account, then start capture. Interrupt or continue by typing. For longer work, AI can reuse the prototype's background-task flow.
> This prototype does not establish PR-01 or G0 acceptance in 07. See [current implementation status](../../docs/Current_Implementation_Status.en.md) for capabilities, evidence levels, and pending gates, and [2026-10-24 feature assessment](../../docs/13_Feature_Expansion_Assessment_2026-10-24.en.md) for priorities and Quest expansion.

The current runtime is TypeScript, Vite, Node HTTP/SSE, and an Electron macOS wrapper. Tauri, Python kernel, Quest clients, and cross-device synchronization in formal specifications remain planned. OpenClaw informs parts of the realtime voice protocol; this repo does not integrate an OpenClaw agent.

![Idle: electronic brain only](./docs/screenshots/01-ambient.jpg)

| After delegation (foreground) | Asking for progress | Completed artifact |
|---|---|---|
| ![](./docs/screenshots/02-working.jpg) | ![](./docs/screenshots/03-progress.jpg) | ![](./docs/screenshots/04-artifact.jpg) |

These are mock-mode screenshots of the earlier task flow. See the new [ChatGPT conversation design](../../docs/development/chatgpt-conversation-design.en.md).

New UI and test scope are in the [conversation validation record](../../docs/validation/chatgpt-conversation-2026-10-20.en.md). Accounts, models, and audio in those screenshots are fixtures.

<a id="啟動"></a>
## Start

Requires Node.js 22.12+. First-time installation, Windows commands, and troubleshooting are in **[INSTALL.md](INSTALL.en.md)**.

```bash
cd prototype/ambient-shell
npm ci
npm start                 # 建置前端並啟動本機核心
```

Open <http://localhost:8787>. The server binds only `127.0.0.1`.

Development can use two terminals: `npm run dev:server` (core, 8787) and `npm run dev:web` (Vite, 5173, forwarding `/api` to core). Vite dev/preview and core send the same security headers (`server/page-headers.ts`; dev additionally permits Vite-injected inline CSS). `connect-src 'self'` blocks MediaPipe's built-in usage reports to `odml.pa.googleapis.com` every 60 seconds. Upstream provides no disable option ([google-ai-edge/mediapipe#6291](https://github.com/google-ai-edge/mediapipe/issues/6291)).

Click the brain or “Start voice conversation,” sign in as prompted, then activate voice again and consent to cloud speech recognition. Login never opens the microphone automatically. ChatGPT accounts need authorization through the existing Sign in with ChatGPT preview flow. Real-account login and inference were not verified in this batch, and availability for every plan is not guaranteed. Never put ChatGPT passwords or credentials in `.env`.

<a id="怎麼用"></a>
## Usage

| Action | Response |
|---|---|
| Click the brain or “Start voice conversation” | Sign in if needed, then explicitly start capture. Brain reflects listening, waiting, and playback |
| Press Space or type directly, then Enter | Continue the same conversation. Text replies work without a microphone. Ordinary questions do not become separate tasks |
| Speak over playback or press Esc during speech | Stop current generation and playback, return to listening, and preserve correct turn ordering for the next question |
| Click “End conversation,” say/type “收起,” or press Esc when not speaking | Stop foreground capture/reply, dismiss the view, and end voice. Existing background tasks continue. “結束對話” is not a local command and goes to AI; see the command table |
| “進度如何” or “做到哪了” | Show all task progress: state, `completed steps / total steps · percentage`, per-step state/duration, and streamed character counts |
| “看結果” or “剛才那份” | Show the latest completed artifact |
| “搜尋成果 香菜”, “找之前關於晚餐的成果”, “search past results for dinner”, the progress view's “Search all results” button, or the macOS menu bar item “Results history…” | Open **results history** (HIST-1): search past tasks and results, filter by status, engine, and date, view details, redo, or delete (deletion asks for native confirmation; stop a running task first). You can also open `http://localhost:8787/history` yourself in a browser |
| “停止任務” | Stop directly if exactly one task runs. If several run, list them for selection |
| Microphone button (Chrome / Edge) | Press and speak. First explain that the browser sends audio to cloud recognition; enable only after consent |
| Say/type “開啟語音模式” or click the waveform input button | **Voice conversation mode**, similar to ChatGPT voice: speak directly with AI and hear replies sentence by sentence while generated. **Interrupt while it speaks** and it stops to listen. AI delegates longer work, such as reports/research, to background tasks with normal progress. Commands such as “進度如何,” “停止任務,” and “收起” remain local, except spoken realtime commands go to AI as described below. End with “關閉語音模式,” the top-right indicator, or inactivity (default 1 minute 30 seconds, configurable) |

Only short phrases matching fixed vocabulary are local controls (`src/intent.ts`). “幫我寫一份專案進度報告” is therefore sent to AI rather than mistaken for progress. Brain conversation uses browser STT, streamed ChatGPT text, and browser TTS. Latency and voice depend jointly on recognition service, model, and computer speech.

The latest reply remains readable until dismissal or opening settings/progress/another view. History exists only in current page memory and clears on engine/account changes, logout, or reload.

<a id="語音閒置秒數"></a>
### Voice idle times

| Setting | Default | Range | Timer pauses while |
| --- | --- | --- | --- |
| Voice-mode inactivity before automatic closure | 1 minute 30 seconds | 30–600 seconds, step 10 | Waiting for or reading AI replies |
| Realtime-voice inactivity before automatic end | 2 minutes | 30–600 seconds, step 10 | Replying, researching, running tools, or waiting for confirmation; realtime voice is usage billed. Only a transcribed sentence, typing, or tool results restart it; speech-start events do not ([cost guard](../../docs/validation/realtime-cost-guard-2026-11-06.en.md)) |
| Maximum length of each realtime voice call | 20 minutes | 300–3600 seconds, step 60 (menu 10/20/30/60 minutes, no unlimited) | Never pauses: counted from connection, with a warning 1 minute before; both the page and the local core (limit + 30 s) end the call |

Browser settings use −/+. macOS App uses menu “Camera and voice settings”; the in-window settings page retains accounts/login only. Changes apply immediately: active voice restarts its timer at the change, inactive voice uses the value next start. Save only changed fields in `~/.config/nous/voice.json` through `POST /api/settings/voice`. Like `camera.json`, invalid fields are individually ignored and logged; unreadable files use defaults. Ranges, choices, and labels live only in `shared/voice-prefs.ts`. Core derives menu choices in `GET /api/settings` `seconds`; this historical field now includes factor/camera-toggle rows, distinguished by `kind` (`seconds` / `factor` / `bool`).

<a id="語音與打字指令表"></a>
### Night mode and the Pi terminal

The settings page section "Voice volume on this device" holds the day/night mode settings (night hours, using the camera brightness, manual switching, also dimming the screen at night…). They are saved in the core's `~/.config/nous/day-night.json` and shared by the Mac and the Pi. With a Pi terminal there are two more Pi-only options; both need a service from the Pi package to act:

| Option | Default | Pi package service | Notes |
| --- | --- | --- | --- |
| Turn the Pi screen off after 5 idle minutes at night | On | `aios-display` | [Night screen off](../../terminals/rpi4/README.en.md#night-screen-off) |
| Turn off the Pi fan at night | Off | `aios-fan` | Turns the official Pi 4 case fan off at night; at 75 °C `aios-fan` runs the fan until it is below 65 °C; in the daytime, or when the core cannot be read, the system controls the fan by temperature again. The state and temperature the Pi reports are shown next to the option. [Pi fan off at night](../../terminals/rpi4/README.en.md#night-fan-off), [validation](../../docs/validation/pi-night-fan-2026-12-27.en.md) (**not verified on a real Pi**) |

### Voice and typed command table

After core starts, open `http://localhost:8787/help/commands` for a version annotated with current settings. macOS App has menu “Voice command table” or ⌘/. The following is generated from `shared/voice-commands.ts` (`npm run docs:commands`). `tests/voice-commands.test.ts` runs each phrase against real matching rules. `tests/commands-doc.test.ts` fails if the original block and code differ.

<!-- voice-commands:begin（由 shared/voice-commands.ts 產生：npm run docs:commands；請勿手改） -->

The original table is generated and every phrase is checked against actual local matching rules (`tests/voice-commands.test.ts`). This English counterpart translates explanations while preserving recognized Chinese input phrases. Typed means the input field, including during realtime voice. Microphone means press once and say one phrase in Chrome/Edge. Voice mode means browser voice conversation. Realtime spoken means speech within realtime voice. macOS App has no browser speech recognition, only typing and realtime voice.

<a id="鏡頭"></a>
#### Camera

Polite words such as 請 or 幫我…吧 are allowed. Negations and questions, such as “不要打開鏡頭” and “鏡頭怎麼關,” are not commands.

| Say | Action | Typed | Microphone | Voice mode | Realtime spoken | Conditions and notes |
|---|---|---|---|---|---|---|
| 「收起鏡頭畫面」「關閉鏡頭畫面」「鏡頭畫面收起來」 | Hide preview only. Camera continues without saving | ✓ | ✓ | ✓ | ✓ | |
| 「顯示鏡頭畫面」「看一下鏡頭畫面」 | Show small camera preview in this page only, without storage/egress | ✓ | ✓ | ✓ | ✓ | Camera running |
| 「關閉看著說話」「看著說話關掉」 | Disable look-to-talk and save | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on |
| 「打開看著說話」「開啟看著說話」 | Enable look-to-talk and save | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on |
| 「關閉打招呼」「打招呼關掉」 | Disable look-to-talk's initial greeting and save | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on |
| 「打開打招呼」「打招呼打開」 | Enable look-to-talk's initial greeting and save | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on |
| 「關閉手掌停止」「停用停止手勢」 | Disable palm-stop playback and save | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on. Spoken while a realtime confirmation card is open also rejects that card; see ambiguities |
| 「打開手掌停止」「啟用停止手勢」 | Enable palm-stop playback and save | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on. Spoken while a realtime confirmation card is open also rejects it |
| 「關掉鏡頭」「鏡頭關起來」「請幫我關掉鏡頭吧」 | Disable camera and save, including across restart | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on |
| 「打開鏡頭」「開啟鏡頭」 | Enable camera and save. Check bottom-right state dot | ✓ | ✓ | ✓ | ✓ | Requires .env NOUS_CAMERA=on |

<a id="對話與畫面"></a>
#### Conversation and display

Only phrases of at most 14 characters without delegation verbs qualify.

| Say | Action | Typed | Microphone | Voice mode | Realtime spoken | Conditions and notes |
|---|---|---|---|---|---|---|
| 「開啟語音模式」「語音對話」「打開語音模式」 | Start voice, realtime with OPENAI_API_KEY, otherwise browser voice | ✓ | ✓ | ✓ | — | Typing during realtime changes nothing. Saying during browser voice switches to realtime when available |
| 「關閉語音模式」「結束語音對話」「語音模式關掉」 | End browser or realtime voice, retaining tasks | ✓ | ✓ | ✓ | — | Type this in realtime; spoken goes to AI |
| 「收起」「回桌布」「關閉畫面」 | Dismiss the view. Typed, microphone, or spoken in voice mode: also ends voice mode or realtime voice. Spoken in realtime voice: only dismisses the view; the call continues. Background tasks keep running | ✓ | ✓ | ✓ | ✓ | Realtime spoken: only when the whole utterance is this phrase (Simplified transcripts count too). Nous handles it locally and the AI does not answer that turn (earlier requests are still answered); longer sentences containing these words, the same words picked up by the microphone while the AI is speaking or has just finished (echo), and phrases said while a confirmation card is open (except 收起) still go to the AI. Spoken in realtime voice it only dismisses the view; the call continues (same as Esc) |
| 「先這樣」 | Dismiss view and end voice, retaining background tasks | ✓ | ✓ | ✓ | — | Spoken in realtime voice it goes to the AI (unclear in a conversation) |
| 「設定」「鏡頭設定」「切換引擎」「打開鏡頭設定」 | Open settings. Browser shows AI engine, voice times, camera. App shows accounts/login and captions direct camera settings to “Camera and voice settings” and engine switching to “AI engine” | ✓ | ✓ | ✓ | — | |
| 「改用 Claude」「換成 Claude」 | Use Claude for delegated work | ✓ | ✓ | ✓ | — | Requires ANTHROPIC_API_KEY |
| 「改用 ChatGPT」「用 GPT」 | Use ChatGPT for delegated work | ✓ | ✓ | ✓ | — | Requires ChatGPT login |
| 「改用模擬模式」 | Use mock engine with fake data, no real AI, for development | ✓ | ✓ | ✓ | — | |

<a id="任務"></a>
#### Tasks

| Say | Action | Typed | Microphone | Voice mode | Realtime spoken | Conditions and notes |
|---|---|---|---|---|---|---|
| 「進度如何」「做到哪了」「show progress」 | Show progress; voice mode also reads real state. Realtime typed input also gets an AI status lookup/reply | ✓ | ✓ | ✓ | ✓ | Realtime spoken: only when the whole utterance is this phrase (Simplified transcripts count too). Nous handles it locally and the AI does not answer that turn (earlier requests are still answered); longer sentences containing these words, the same words picked up by the microphone while the AI is speaking or has just finished (echo), and phrases said while a confirmation card is open (except 收起) still go to the AI |
| 「好了沒」 | Show progress; voice mode also reads real state. Realtime typed input also gets an AI status lookup/reply | ✓ | ✓ | ✓ | — | Spoken in realtime voice it goes to the AI (in a conversation it may ask about something else) |
| 「看結果」「給我看成果」「show results」 | Show latest completed artifact or explain none exists | ✓ | ✓ | ✓ | ✓ | Realtime spoken: only when the whole utterance is this phrase (Simplified transcripts count too). Nous handles it locally and the AI does not answer that turn (earlier requests are still answered); longer sentences containing these words, the same words picked up by the microphone while the AI is speaking or has just finished (echo), and phrases said while a confirmation card is open (except 收起) still go to the AI |
| 「剛才那份」 | Show latest completed artifact or explain none exists | ✓ | ✓ | ✓ | — | Spoken in realtime voice it goes to the AI (in a conversation it may refer to something else) |
| 「搜尋成果 香菜」「找之前關於晚餐的成果」「成果紀錄」「search past results for dinner」 | Open results history: search past tasks and results (titles, steps, result content), filter by status, engine, and date, view details, redo, or delete (deletion asks for confirmation first) | ✓ | ✓ | ✓ | ✓ | Start or end with phrases such as 搜尋成果, 找之前…的成果, or 成果紀錄. If the query reads like a new assignment (然後寫…, 幫我整理…), it is delegated instead; 結果 without 做過 (such as 之前的比賽結果) does not count. Saying only 成果 or 看結果 still opens the latest result. In English, say “my” or “past” results (“search past results for …”, “results history”). In the macOS App, also open it from the menu bar item “Results history…”. Spoken in realtime voice: handled locally (Simplified transcripts count too) only when the whole utterance is at most 24 characters (60 in English) and the query at most 16 characters (40 in English); the AI does not answer that turn |
| 「停止任務」「不要做了」「取消」 | Stop the sole running task, otherwise show progress for selection or explain no tasks | ✓ | ✓ | ✓ | — | Spoken realtime does not stop tasks; AI lacks a task-stop tool |

<a id="外部動作確認"></a>
#### External-action confirmation

Confirmation cards appear for sending/publishing through external services or devices whose controller policy requires confirmation. Local fixed phrases decide, never AI paraphrases. No response for 60 seconds or dismissal executes nothing. Smart-home cards await per-device voice policy in H2; current device actions execute directly.

| Say | Action | Typed | Microphone | Voice mode | Realtime spoken | Conditions and notes |
|---|---|---|---|---|---|---|
| 「確認執行」「確定寄出」「確認發布」 | Approve this external/device action | ✓ | — | — | ✓ | Only while a realtime confirmation card is open. 確認/確定 must precede an action: 執行、寄出、送出、寄送、發送、發布、刪除、付款、購買、下單、建立、新增、修改、更新. 好、可以、確認 alone do not count |
| 「算了」「不要執行」「不同意」 | Reject this action | ✓ | — | — | ✓ | Only with an open realtime card. Any 取消、不要、別、算了、停止、不用、不行、不同意、拒絕 means rejection, preferring no action over a mistaken action |
| 「取消」 | Reject this action | — | — | — | ✓ | Only with an open realtime card. Typed 取消 is first interpreted as task stop; see ambiguities |

<a id="插話"></a>
#### Interruption

| Say | Action | Typed | Microphone | Voice mode | Realtime spoken | Conditions and notes |
|---|---|---|---|---|---|---|
| 「停」「停停」「停一下」「暫停」「先停」「等等」「等一下」「等一等」「stop」「wait」 | Stop Nous playback and listen, without cancelling tasks | — | — | ✓ | — | During browser-voice playback. Prefixes also count, including 停止任務 and 等等我. Other utterances of at least two characters unlike Nous's own speech also interrupt. Then process normally. In realtime, speaking triggers OpenAI interruption |

<a id="容易誤會"></a>
#### Common ambiguities

Tests confirm every phrase's matching result.

| Phrase | Actual behavior |
|---|---|
| 「結束對話」 | Not a local command. Typed, microphone, or browser voice sends it to AI. Realtime AI may end, without guarantee. To end reliably, click top-right voice indicator, the “End conversation” button, or type 關閉語音模式 (spoken also works in browser voice) |
| 「開始語音對話」 | Button/menu label, not a spoken/typed command; goes to AI. Say 開啟語音模式, click the button, or press ⌥⌘V in App |
| 「再見」 | Not recognized locally. Only realtime AI may decide to end; otherwise sent as conversation |
| 「停」 | Interrupts browser playback, then still goes to AI as speech; does not stop tasks. Use 停止任務 |
| 「stop」 | Interrupts browser playback, then acts as task stop if any task runs |
| 「取消」 | Typed/microphone/browser voice means task stop. Only spoken with a realtime card means rejection alone. Typed input first stops tasks, replacing the card with progress/notice, which also rejects it; running tasks may stop too |
| 「關閉手掌停止」「停用停止手勢」「打開手掌停止」「啟用停止手勢」 | Spoken with a realtime card changes settings and rejects the card because it includes 停止. Typing does not, as camera rules run first and skip approval parsing |
| 「關掉鏡頭」 | Spoken realtime camera commands execute locally and still reach AI, which may respond separately |
| 「收起」 | Typed (or microphone, or spoken in voice mode): dismisses and also ends voice mode or realtime voice. Spoken in realtime voice: only dismisses the view; the call continues. Tasks never stop (only stop-task does that) |
| 「進度如何」「設定」「看結果」「搜尋成果 香菜」「改用 Claude」「停止任務」 | Typed with a realtime card replaces it with progress/settings/artifact/results history/notice, rejecting the external action even without an approval/cancel phrase. Approve with 確認執行 instead |
| 「停止任務」「好了沒」「先這樣」「我想知道報告的進度如何」 | Spoken in realtime voice, these are not handled locally and go to the AI: asked about progress, the AI checks the real state; the AI has no tool to stop tasks or dismiss views. Locally, Nous only accepts utterances that are entirely a view command (進度如何, 看結果, 搜尋成果 …, 收起); longer sentences containing these words and unclear short phrases still go to the AI. To stop a task, type 停止任務 or press stop in the progress view. Esc only interrupts speech or dismisses a view; it never stops tasks. With a confirmation card open, phrases containing 停止 reject it |
| 「进度如何」「看结果」 | A view command spoken in realtime voice (Simplified transcripts count too) is opened locally by Nous; only that turn's AI answer is silenced, and earlier requests (delegations, lookups) are still answered when they return. The API-key route cancels that turn's response; the ChatGPT-plan route has no cancel, so playback is muted until that turn's reply has played (at most 8 seconds) and resumes at once when you speak again, type, a system notice arrives, an earlier delegation finishes, or a memory confirmation or confirmation card appears. The AI may still check progress in the background without speaking it; if the transcript arrives after the AI started answering, the first words may already have been played. Typing 进度如何 does not open progress (typed input is not converted from Simplified) and goes to the AI |
| 「收起」「進度如何」 | With a realtime confirmation card open: saying 進度如何, 看結果 or 搜尋成果 … is not handled locally (showing another view would reject the card) and goes to the AI as before; saying 收起 closes the card like Esc, which rejects it, and the external action is not run. To approve, say 確認執行 or another approval phrase |
| 「確認執行停止播放」 | Includes 停止 and therefore rejects the card. Say only 確認執行 to approve, without appending the action |
| 「好」 | Neither approval nor cancellation. Nothing is sent. Card waits for 確認執行 or 取消, then cancels at 60 seconds |
| 「冷氣調 26 度」 | Goes to AI. AIFA first reads controller-remembered settings, then sends 26 degrees. Missing fields use disclosed defaults: auto mode, 26 degrees, auto fan/swing. No physical readback, so only “sent, please confirm,” never “done.” Setting temperature while off does not imply power-on; say 開冷氣. IR air conditioners expose remote buttons only. Color temperature 2500–9000 K applies only to lamps |
| 「客廳的燈全部關掉」 | One device at a time. Room/all requests make AI ask which device rather than control the whole room |
| 「交通狀況如何」 | A phrase ≤14 characters containing 進度、狀態、狀況、好了沒、做到哪 and no delegation verbs such as write/organize/plan means progress. This traffic-status example opens progress instead of AI. Use a complete question or realtime voice |
| 「比賽結果」 | Similarly, short phrases containing 結果、成果、給我看、拿出來 mean artifacts. This match-result example opens the latest artifact instead of AI |

<a id="可以問-ai即時語音由模型判斷不保證"></a>
#### Ask AI (realtime, model decides, no guarantee)

These are not fixed phrases. AI decides whether to use tools from meaning.

| Ask | Possible AI action | Conditions |
|---|---|---|
| 「再見」「結束對話」「先這樣」「不用了」 | Say goodbye and end realtime when AI infers ending, not guaranteed. On ChatGPT-plan route, exact 再見、掰掰、拜拜、結束對話 also cause a fallback end after goodbye playback | Requires realtime |
| 「你講話大聲一點」「小聲一點」「音量調到 60」「晚上的音量調到 30」 | Changes how loud Nous speaks on this device (steps of 20, minimum 10, maximum 100), immediately; each device remembers its own. There is a day and a night volume: night hours (default 22:00–07:00) or a dark room seen by the camera use the night volume; without saying day or night, the one in use now changes. The maximum is the system volume, never louder; cues and the system volume are unchanged. Naming an appliance (「電視大聲一點」, "TV louder") controls that appliance instead | Requires realtime |
| 「切到夜間模式」「現在是白天」「今晚維持日間」「恢復自動」 | Switches between day and night mode on every Nous screen in the home at once (night: night volume, dimmed screen, silent processing ping, memories paused). A manual switch returns to automatic at the next boundary of the night hours; saying "tonight" (「今晚」) keeps it until tonight's night hours end; "back to automatic" (「恢復自動」) immediately returns to deciding by the hours and the camera | Requires realtime |
| 「任務做好了沒」「報告寫到哪了」 | Query actual task state and answer aloud | Requires realtime |
| 「新竹今天會下雨嗎」 | Search online and answer with caption sources | Requires realtime and web search; ChatGPT plan uses Codex quota, API-key route requires OPENAI_API_KEY |
| 「幫我找黃金獵犬的照片」「貓咪的圖片」 | Finds real photos on Wikimedia Commons and lays out up to 6 numbered tiles (each with its author); the AI says how many it found and asks which one to enlarge. The AI cannot see the images and only states title and author | Requires realtime (the photo source needs no key) |
| 「第二個」「看第一則」「第三張」 | When a search has two or more results the screen numbers them; after you pick one, the screen shows its key points, the AI reads them in order, and the point being read lights up; for a photo grid it enlarges the one you pick and shows title, author and licence. The panel closes after the configured seconds once speech ends | Requires realtime (search results need web search, photos do not) |
| 「幫我寫一份下週出差規劃」 | Delegate longer work as background tasks with progress below the brain | Requires realtime |
| 「客廳現在幾度」 | Query Wuling Home sensors/device state | Requires realtime and controller SMARTHOME_URL, SMARTHOME_TOKEN |
| 「客廳主燈關掉」「書桌燈調到 60%」「色溫調到 3000K」「冷氣調 26 度」「電視大聲一點」 | Control one device and report controller readback: success only if confirmed; sent/unconfirmed requires checking. AIFA power/temperature/mode/fan and IR one-key commands have no readback, only “sent, please confirm.” Powering off AIFA also cancels controller timers; Nous explains without knowing whether timers existed. One device at a time | Requires realtime and Wuling controller SMARTHOME_URL, SMARTHOME_TOKEN |

<a id="定時器與鬧鐘即時語音由模型判斷不保證"></a>
#### Timers and alarms (realtime, model decides, no guarantee)

Timers and alarms are saved and scheduled by the Nous core and survive a restart. While the Mac sleeps the core stops; after waking it still rings anything up to 30 minutes late and says how late, and only logs older ones as missed. With several timers or alarms and none named, the AI asks which one. This section is generated from the capability catalog (one row per tool).

| Service | Ask | Possible AI action | Conditions |
|---|---|---|---|
| Timer | 「計時 10 分鐘」「泡麵 3 分鐘」「5 分鐘後叫我」 | Starts a countdown timer; it can have a name, and several can run at once. When it ends it rings on the device where it was set (on every screen if that device is offline), and a countdown shows in the bottom-right corner while timers exist. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Timer | 「泡麵還剩多久」「有哪些定時器」 | Says how much time each timer has left. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Timer | 「暫停泡麵」 | Pauses a timer. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Timer | 「泡麵繼續計時」「繼續」 | Resumes a paused timer. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Timer | 「再加 5 分鐘」 | Adds time to a timer. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Timer | 「取消雞蛋的定時器」「定時器全部取消」 | Cancels one timer or all of them. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Timer | 「定時器響了，關掉」 | Stops a ringing timer. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Alarm | 「明天早上 7 點叫我」「每個工作天 6:30 叫我」「週一三五晚上 9 點提醒我倒垃圾」 | Sets a one-off or repeating alarm (daily, weekdays, weekends, or chosen days), optionally named; it uses this Mac's time zone and rings at local time across daylight-saving changes. It rings on the device where it was set, and an alarm within the hour shows a countdown in the bottom-right corner. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Alarm | 「有哪些鬧鐘」 | Lists alarms, when each rings next, and any snoozed alarms (alarms can also be managed in settings). | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Alarm | 「關掉明天的鬧鐘」「把 7 點的鬧鐘打開」 | Turns an alarm on or off (without deleting it). | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Alarm | 「刪掉 6:30 的鬧鐘」 | Deletes one alarm or all of them. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Alarm | 「貪睡」「再睡一下」 | Snoozes a ringing alarm so it rings again in a few minutes. | Requires realtime and Alarms and timers turned on in settings (on by default) |
| Alarm | 「我起來了」「不用再叫我了」 | Stops a ringing alarm, and can cancel snoozed ones too. | Requires realtime and Alarms and timers turned on in settings (on by default) |

<a id="app-整合即時語音由模型判斷不保證"></a>
#### App integrations (realtime, model decides, no guarantee)

This section is generated from the capability catalog (server/integrations/catalog.ts, one row per tool); the AI decides from what you mean whether to use a tool. The page marks which tools cannot be used right now, based on the settings when it was opened.

| Service | Ask | Possible AI action | Conditions |
|---|---|---|---|
| Duck | 「鴨子現在怎麼樣？」「鴨子有連線嗎？」 | Checks the duck's status and which capabilities it can use right now. | Requires realtime; the duck must be powered on and connected to Nous. |
| Duck | 「鴨子還有多少電？」「鴨子有在充電嗎？」 | Reads the duck's battery voltage, power state and whether it is charging. | Requires realtime; the duck must be powered on and connected to Nous. |
| Duck | 「鴨子停」「鴨子不要動」 | Stops the duck right away. | Requires realtime; the duck must be powered on and connected to Nous. |
| Duck | 「鴨子看左邊」「向右看」「往右看一點」「鴨子抬頭」「看前面」 | Turns the duck's head toward a direction (left and right are the duck's own). | Requires realtime; the duck must be powered on and connected to Nous. |
| Duck | 「鴨子點點頭」「鴨子搖頭」 | Makes the duck nod, shake its head or play another pre-recorded gesture. | Requires realtime; the duck must be powered on and connected to Nous. |
| Duck | 「鴨子笑一個」「鴨子做個好奇的表情」 | Changes the expression on the duck's eyes. | Requires realtime; the eye displays must be installed. |
| Duck | 「鴨子看著我」「鴨子不要一直看我」 | Makes the duck's head follow a face or a voice, or stops following. | Requires realtime; needs a camera (faces) or a microphone array (voices). |
| Duck | 「鴨子現在音量多少」 | Reads the duck's settings (e.g. what the speaker volume is now). | Requires realtime; the duck must be powered on and connected to Nous. |
| Duck | 「鴨子小聲一點」「鴨子不要轉頭」 | Changes the duck's settings by voice (e.g. quieter, stop turning your head). | Requires realtime; the duck must be powered on and connected to Nous. |
| Nearby smart speakers (voice relay) | 「叫音箱下一首」「叫音箱把音量調到 30」 | Speaks a reviewed command to a nearby smart speaker with synthesized speech (next song, pause, volume, lights on or off); the result is at most "sent, unconfirmed". | Requires realtime and NOUS_VCR=fake (mock, no real sound) or mac (spoken by the Mac's say), and at least one enabled speaker target |
| Google Calendar | 「我今天有什麼行程」「明天下午有空嗎」「這週有哪些行程」 | Reads your own Google Calendar: today, tomorrow, this week, or a given day. | Requires realtime and a Google account in NOUS_GOG_ACCOUNT (or NOUS_MAIL_SELF), with gog authorized for Calendar |
| Google Calendar | 「明天下午三點記一個看牙醫」「把下週三晚上七點的聚餐記到行事曆」 | Adds an event to your own Google Calendar without inviting anyone. | Requires realtime and a Google account in NOUS_GOG_ACCOUNT (or NOUS_MAIL_SELF), with gog authorized for Calendar |
| Weather | 「今天天氣怎麼樣」「今天會下雨嗎」 | Tells today's weather: condition, low and high temperature, and when rain is most likely (Open-Meteo). | Requires realtime and a place in the menu bar's Proactive notices (chosen, or inferred from the system time zone) |
| Living-room TV | 「電視開著嗎」「電視現在在看什麼」 | Checks whether the living-room LG TV is on, which app or input it shows, and its volume and mute. | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「開電視」「把電視關掉」 | Turns the living-room LG TV on or off (Wake-on-LAN from standby, which can take more than ten seconds). | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「電視大聲一點」「電視音量調到 20」 | Changes the living-room TV volume: set a level, or step it up or down. | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「電視靜音」「電視取消靜音」 | Mutes or unmutes the living-room TV. | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「電視切到 HDMI 2」 | Switches the TV input (such as HDMI 1); turns the TV on first if needed. | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「電視開 Netflix」「在電視上打開 YouTube」 | Opens an app on the TV (such as YouTube or Netflix); turns the TV on first if needed. | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「在電視上用 YouTube 播周杰倫的晴天」 | Plays a video in the TV's YouTube app from a link or from what you ask for; turns the TV on first if needed. | Requires realtime and NOUS_LGTV_HOST, paired with npm run tv:pair; searching by name also needs NOUS_YOUTUBE_API_KEY (a link does not) |
| Living-room TV | 「選第一個帳號」 | When the TV's YouTube is stuck on the "Who's watching?" screen, picks an account and replays the last video. | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Living-room TV | 「電視暫停」「電視繼續播放」 | TV playback control: play, pause, stop, rewind, fast forward (the TV does not report playback state). | Requires realtime and NOUS_LGTV_HOST (the TV's LAN IP), paired once on the Mac with npm run tv:pair |
| Gmail (to yourself) | 「把剛才的重點寄到我的信箱」「email 給我今天要買的東西」 | Sends an email to your own Gmail; the recipient is always you and cannot be anyone else. | Requires realtime and NOUS_MAIL_SELF (your own Gmail), with gog signed in |

<a id="不用說話"></a>
#### Without speaking

| Operation | Effect |
|---|---|
| While a timer or alarm rings | Press “Stop”, Esc or Space, raise an open palm (needs the camera and palm stop), or type or say during a call a whole sentence such as 「停」「好了」「知道了」「關掉」「我起來了」 (stop, OK, got it, turn it off, I'm up) to stop ringing on every screen. Alarms also have a “Snooze” button; typing or saying 「貪睡」「再睡一下」 (snooze, a bit more sleep) during a call rings again in 9 minutes. The wake word is paused while it rings so the ringtone cannot trigger it, so without a call you cannot stop it by voice. After 5 minutes with nobody stopping it, it stops by itself and this is logged |
| Esc | During realtime playback, interrupt (ChatGPT plan can only mute this reply, not cancel generation). With a realtime view open, hide view only. During browser voice playback, interrupt. Otherwise dismiss and end voice |
| Click top-right voice indicator | End browser/realtime voice |
| Raise open palm | Stop Nous playback without task cancellation, requiring camera and palm stop |
| Face display | Start look-to-talk after dwell, requiring camera, realtime, and prior realtime consent in this window. Without prior consent, first click Start voice conversation and agree. Default 1.5 seconds, adjustable in App menu or browser settings |
| After look-to-talk starts | With greet-first on, wait 0.6 seconds after connection. If user has not spoken/typed, say a short opening, such as 我在、你好 or time-based 早安. macOS recognized family may hear 嗨，George or George，我在 with naming enabled, thresholds uncalibrated. At most once; button/command/typed startup does not greet |
| After conversation ends | Look-to-talk pause before automatic restart, default 10 seconds, adjustable in App menu/browser settings |
| Voice mode without speech | Automatically close, excluding AI wait/playback; default 1 minute 30 seconds, adjustable |
| Realtime without speech | Automatically end to avoid ongoing billing/quota, excluding reply/research/confirmation wait; default 2 minutes, adjustable |
| Each realtime voice call reaches its limit | Counted from connection: a caption and cue one minute before the limit, then the call ends (talking does not extend it; both the page and the local core end it); default 20 minutes, adjustable |
| ⌥⌘N (App) | Show/hide window |
| ⌥⌘V (App) | Start/end voice conversation |
| ⌘/ (App) | Open voice-command table |

<!-- voice-commands:end -->

<a id="腦區如何連動"></a>
## How brain regions respond

The brain contains six functional regions. Brightness, names, and pulses reflect application events or topic classification, with sources labeled.

| Region | Content and events |
| --- | --- |
| Language | Reading, writing, translation, and actual speech playback. |
| Mathematics | Calculation, logic, data analysis, and programming topics/task steps. |
| Art | Design, stories, aesthetics, and creative topics/task steps. |
| Auditory | Actual browser capture and explicitly labeled audio-related topics. |
| Visual | Image, photo, and observation topic classification. Note added 2026-11-10 (the original text said "currently no camera or image-analysis flow"): the camera sensing pipeline exists (`src/sense/`: presence, facing, gestures, family recognition; `src/sense/light-worker.ts` only computes mean brightness), but camera events do not light the visual region and there is no flow that lets the AI analyze image content; the visual region is still lit only by topic classification and task-step `domain`. |
| Planning | Task planning and decomposition/scheduling topics/task steps. |

Task planners label each step `domain`; Claude, ChatGPT, and mock executors pass it into task events. Old data without domain labels still loads. Conversation topics derive from the current valid input turn. Old replies cannot relight regions after interruption, failure, completion, or dismissal. Background tasks still contribute actual execution activity.

Starting voice mode does not mean capture started. Auditory device activity waits for browser audio-start events and clears on end, denial, or closure. Playback likewise waits for actual start.

Regions illustrate functional classification, not internal model neural activity or human-brain measurement. Mock tasks identify simulated sources. Original three-region screenshots remain in `docs/screenshots/07-region-language.jpg` through `09-region-art.jpg`. New validation records establish six-region results.

<a id="進度怎麼算不灌水"></a>
## Progress calculation without inflation

- Claude first **plans steps**. Until planning completes, show “Planning: step count not determined,” without a percentage.
- Then `percentage = round(completed steps / total steps × 100)`. Claude total is one planning step + n planned steps + one synthesis step. Calculation lives in `shared/progress.ts`, cases in `tests/progress.test.ts`.
- “N characters generated” counts actual streamed characters. Duration is actual clock difference.
- Brain pulses occur only on real events: delegation, step start/completion, stream output, success, or failure. No event means no pulse.

<a id="ai-引擎可切換"></a>
## Switchable AI engines

Say/type “設定” for engine settings, or “改用 ChatGPT,” “改用 Claude,” or “改用模擬模式” directly. Choices persist and affect new tasks only, without changing running tasks.

![AI engine settings](./docs/screenshots/06-settings.jpg)

| Engine | Enable | Behavior |
|---|---|---|
| Claude | Set `ANTHROPIC_API_KEY` in `.env` | Usage billed. Plan → stream steps → synthesize |
| ChatGPT | Press **Continue with ChatGPT** in settings; App account page opens through “AI engine → Login / account settings…”; sign in and consent in browser | Intended to use ChatGPT-plan quota, but actual text-engine authorization/inference is unverified. Based on [Sign in with ChatGPT](https://developers.openai.com/siwc) open-source/local-app flow, invoking `POST /v1/responses` with `store:false`, `stream:true`. Engine line below input says “Using ChatGPT plan · Manage usage” |
| Mock | Explicitly select in settings for development | Timed fixed steps or simulated conversation, **no model calls**, visibly labeled mock throughout. Unauthenticated ChatGPT conversation asks for login |

Claude and ChatGPT background tasks share prompts in `server/prompts.ts`. They search online when supported. If rejected, retry without tools and identify an “unverified” capability gap. Neither provides arbitrary local-file or email tools yet. Realtime MCP and home tools are a separate execution path.

**ChatGPT login details**, implemented from official documents: Dynamically register initially with `client_id=dynamic_agent_client`, then reuse the issued `client_id`. Each computer has one `ext_agent_host_id` (`urn:uuid:…`). Use PKCE + state + nonce with callback `http://127.0.0.1:1455/auth/callback`. Validate ID-token signature via JWKS, issuer, audience, nonce, and `chatgpt.tokens.use.direct` before inference. Access tokens expire after one hour and refresh near expiry. Logout revokes refresh tokens. Credentials are `~/.config/nous/chatgpt-credentials.json` (0600), outside repo and browser storage. Usage-limit and expired-login errors show Manage usage / Open settings.

Models are not hardcoded. Use `NOUS_MODEL` when set, otherwise query Models API on the first task for the latest `NOUS_MODEL_FAMILY`, default `opus`. Server-side refusal fallback defaults on with beta `server-side-fallback-2026-07-01`. Set `NOUS_FALLBACKS=off` if unsupported.

<a id="即時語音模式兩條路徑chatgpt-方案或-openai-api-key"></a>
### Realtime voice: ChatGPT plan or OpenAI API key

With an available route, Start voice conversation uses direct speech-to-speech, like ChatGPT voice. Switch in browser **Settings → Realtime voice** or App menu **Realtime voice → Route**, without `.env` changes or restart. Changes affect the next call only; active calls retain their route.

| Route | Enable | Billing, always displayed |
|---|---|---|
| **ChatGPT plan (Codex login)** | Settings → Realtime voice → “Sign in with ChatGPT plan (Codex),” then browser login | `ChatGPT plan (Codex quota) · gpt-live-1-codex`: voice, delegation inference, and web search use plan Codex quota, no API key |
| **OpenAI API key** | Set `OPENAI_API_KEY` in `.env` | `OpenAI API key billing · gpt-realtime`, usage billed, existing behavior |

Preferences are **Auto** (default: prefer ChatGPT plan, fall back to key), **ChatGPT plan** (never use API-key billing), and **API key**. Auto fallback occurs **only at start**, first saying/displaying “Using OpenAI API key for this conversation (usage billed): <reason>.” Never switch midcall. If neither is available, explain actual reasons, such as not signed into ChatGPT-plan route and no OPENAI_API_KEY. Settings, realtime bar, menu, and engine line show active route and billing. `NOUS_REALTIME_ROUTE` (`auto` / `live` / `api_key`) only supplies the default.

**ChatGPT-plan route (gpt-live-1-codex)** follows OpenClaw's approach, with core signing into Codex directly, without requiring Codex CLI:

- Login: Nous-owned PKCE using public Codex client `app_EMoamEEZ73f0CkXaXp7hrann`, callback `http://127.0.0.1:1455/auth/callback`. If occupied, for example by OpenClaw/Codex login, try 1457; if both occupied, device-code login at `auth.openai.com/codex/device`. Save `~/.config/nous/codex-credentials.json` (0600), separate from `chatgpt-credentials.json`. **Nous never reads, updates, or writes Codex CLI's `~/.codex`**, so it does not log out CLI or OpenClaw. Refresh near expiry only, one refresh at a time. Reject login without a ChatGPT account ID.
- Connection: Core posts `chatgpt.com/backend-api/codex/realtime/calls` with JSON SDP, instructions, voice, and `delegation:{type:"client"}`, omitting model by default, then opens sideband `wss://api.openai.com/v1/live/{callId}`. Tokens remain in core, absent from browser, SSE, HTTP responses, and logs. CSP remains `connect-src 'self'`.
- Tools: `gpt-live-1-codex` lacks function tools and delegates work. Core uses the same Codex login for Codex Responses with **the same tool list and rules** as API-key voice. Each tool goes through **the same page executor** `src/realtime-tools.ts`. Delegation, progress, artifacts, captions, confirmation cards, brain pulses, and spoken completion notices therefore share code. Web queries use Codex hosted `web_search` and quota. Background tasks retain the selected engine.
- Honesty: Listening requires microphone tracks, connected peer, and `session.started`. Responding follows remote volume. Home results follow controller readback. Side-effect tools such as home/delegation with no timely receipt say “result unknown, please confirm,” not failure. Only buttons or user “確認執行／取消” control cards; Codex cannot approve for the user. Sideband loss, expired login, or timeout ends with reasons, without route switching.
- Missing features: Remote MCP (use API-key route) and generation cancellation (Esc mutes the current reply only). One ChatGPT-plan realtime call per core. Reloading/closing its owner page ends it immediately, and a new call can start after reload.
- Voices: `arbor、breeze、cove` (default), `ember、juniper、maple、sol、spruce、vale`, selectable in browser settings/App menu. `NOUS_LIVE_VOICE` sets default. `NOUS_LIVE_MODEL` defaults for display to `gpt-live-1-codex` and is sent only if explicitly set. `NOUS_LIVE_AGENT_MODEL` selects delegation's Codex model; absent, query Codex model list.
- Palm stop (ID-02 F7): by default this route only mutes the current reply and delegation results are still spoken. `NOUS_PALM_QUIET_DELEGATION=on` sends delegation results of the stopped turn back as commentary (not spoken); ending a delegation that way is unverified upstream, so do not turn it on before the Mac check. While connecting and before the greeting, both routes use the local microphone level to tell whether the user has already spoken (`NOUS_EARLY_SPEECH_RMS`, 0.005–0.3, uncalibrated). See [ID-02 Mac findings fixes](../../docs/validation/family-id-02-mac-2026-10-31.en.md#fixes-for-the-mac-findings).
- This uses undocumented OpenAI interfaces, referencing OpenClaw. Automated tests use fake endpoints, sideband, and pages. A separate 2026-10-23 home Mac test has `nous.log` evidence of real Codex login, call creation, sideband, and voice delegation. Temperature lookup after model-list-version correction has only George's verbal success report. Other end-to-end and billing evidence remain incomplete, so the whole route cannot be marked accepted. See [realtime validation §4](../../docs/validation/live-voice-2026-10-23.en.md#4-真實結果george-家中測試).

**OpenAI API-key route (gpt-realtime)** retains earlier behavior, default `gpt-realtime`, adjustable by `NOUS_REALTIME_MODEL` and `NOUS_REALTIME_VOICE`:

- Browser streams microphone to OpenAI through WebRTC. `semantic_vad` detects utterance completion. User speech interrupts current playback.
- SDP exchange goes through core `POST /api/realtime/call`. Core exchanges the key for a 120-second client secret and forwards SDP. API keys never reach browsers. CSP remains `connect-src 'self'`.
- Tools: `web_search` for current weather/news/prices through core `POST /api/realtime/web-search`, using the same key and Responses API `web_search`, default model `gpt-5.5`, Taiwan location, adjustable `NOUS_SEARCH_*`, caption sources; `delegate_task` for longer work **executed by the selected engine**, such as ChatGPT plan, without delegating ordinary queries; `get_tasks` for real progress; `end_conversation` after farewell. Completed-task “system notifications” ask for a one-sentence announcement, queued one response at a time.
- Remote MCP: Set JSON array `NOUS_REALTIME_MCP`; servers attach to the Realtime session and OpenAI invokes them. `require_approval` defaults `always`. Approval-required actions such as sending/publishing show amber cards with service, tool, and arguments, asking the model for a one-sentence explanation. Execute only after **“確認執行”**. “取消,” 60-second timeout, or dismissal executes nothing. Local fixed rules in `shared/approval.ts` decide, not model paraphrases. 好 alone never approves; cancellation words always cancel. No click required.
- Background tasks and text chat also use search when supported: ChatGPT Responses `web_search`; Claude `NOUS_CLAUDE_WEB_SEARCH`, default `web_search_20250305`. Rejection retries without tools and records an unverified gap. Disable with `NOUS_TASK_WEB_SEARCH=off`.
- Typed input joins the same realtime conversation. Esc with a view open closes the view only. Inactivity, default 2 minutes and configurable above, automatically ends billing.
- Distinguish logins: AI-engine **Sign in with ChatGPT** (`chatgpt-credentials.json`) handles tasks and text. Its tokens still cannot support realtime, with observed inference `server_error`. Plan-quota realtime requires separate **Codex login** (`codex-credentials.json`).

**Taiwan Traditional transcripts (2026-10-31, HIST-1 F1, ID-02 F3/F11)**: upstream speech recognition (`gpt-4o-mini-transcribe` on the API-key route, the upstream recognizer on the ChatGPT-plan route) and Chrome's Web Speech often return Chinese in Simplified characters. In the Chinese UI there are two layers: (1) the API-key route's `audio.input.transcription` also carries the `prompt` 「以下是台灣繁體中文（正體字）的對話。」 ("The following is a conversation in Taiwan Traditional Chinese"), asking recognition for Taiwan Traditional; if the upstream rejects that field with a 400, the core resends once without the prompt and the call starts as usual. On noise the upstream may echo this prompt back as a transcript; the page and the core both drop such transcripts. The ChatGPT-plan route has no known recognition setting (v3 WebRTC sends no `session.update`), so it relies on the second layer only. (2) Every place a transcript enters converts it to Taiwan character forms with OpenCC s2tw ([opencc-js](https://github.com/nk2028/opencc-js) 1.4.2, MIT AND Apache-2.0; its licence files are installed with `node_modules/opencc-js`, and the repo has no separate third-party licence list): the page's data channel and Web Speech results (subtitles, local commands, confirmation-card matching, echo comparison), the core sideband (memory parsing and confirmation, MEM-4b heard utterances and task titles, the recent transcript sent to Codex, `user_final`), and the model-generated delegation title on the API-key route. The Simplified-to-Traditional folding table of the HIST-1 F1 local view commands (`foldVoice` in `src/voice-command.ts`) is kept as the fallback while the converter has not loaded; the echo comparison accumulates the assistant's partial pieces into one text before converting. Model transcripts are converted too (display and comparison only; the voice-layer instructions still ask for Traditional answers). Rules: a sentence written only in Traditional that contains a Traditional-only character is not changed at all; a sentence with Simplified characters is converted, and in some cases characters shared by both scripts (such as 周, 面, 里) may change too (for example 「周末」 becomes 「週末」 when nothing else in the sentence says it is Traditional); in a Traditional sentence with a few Simplified characters only those characters change; English and numbers stay as they are. s2twp is not used because it rewrites vocabulary (「软件」 to 「軟體」, 「打开」 to 「開啟」), which would change what you said; the Ministry of Education forms OpenCC picks, 「臺／唸」, are kept as the everyday Taiwan 「台／念」, 「了解」 is not changed to 「瞭解」, 「发布」 becomes 「發布」 (the form the confirmation cards accept), and a shared character in 「姓X」, 「叫X」 or 「X先生／小姐／太太」 (surname or name patterns) is kept. The English UI and typed text are never converted; the language is fixed when a call or a capture starts. The page's dictionary (about 1 MB, about 450 KB gzip) is a separate chunk loaded dynamically only in the Chinese UI and built while idle once loaded; starting realtime voice or push-to-talk waits for it up to 1 second, and until it has loaded, text is shown as received. `vite build` prints a "Some chunks are larger than 500 kB" warning for this chunk; it is expected, and the global limit was not raised so that warnings about other chunks stay visible. Web Speech partial results and the pieces of one utterance are accumulated and converted as one text; partial transcripts on the ChatGPT-plan route are still converted piece by piece (they are only used to detect that you started speaking and are not shown). Rules and tests: `shared/zh-tw.ts`, `tests/zh-tw-transcripts.test.ts`; Mac re-test steps: [HIST-1 Mac record](../../docs/validation/history-hist1-mac-2026-10-31.en.md) and [ID-02 Mac record](../../docs/validation/family-id-02-mac-2026-10-31.en.md).

<a id="雙目鏡頭docs11"></a>
### Stereo camera (docs/11)

Set `NOUS_CAMERA=on` in `.env` and run `npm run vision:setup` once to copy MediaPipe wasm into `public/vision/` and download Pose/gesture models, about 30 MB. Subsequent `npm start` opens the camera automatically:

| Use | Detection | Action |
| --- | --- | --- |
| Presence and distance | Triangulate left/right nose and shoulders, median depth; 0.5 seconds continuous presence, absence only after 60 seconds | Scale content, captions, top thumbnails by × D ÷ 2.0 m, clamped 0.75–1.5. Idle brain instead enlarges nearby, below. Absence dismisses, ends realtime, and rejects pending external actions |
| Facing display | Nose offset relative to ear midpoint, head direction rather than eye gaze, 0.3-second hysteresis | Slight brain glow; present plus 1.5 seconds since facing start, configurable, starts realtime look-to-talk after prior consent |
| Stop gesture | Open palm with wrist above shoulder for 0.3 seconds, at least 2 seconds between triggers | Stop playback only, no task cancellation or submitted command; switchable off |
| Arm pointing | 3D shoulder-wrist line intersects display plane, left/center/right, stable 0.45 seconds | Highlight selectable items in the zone and tell model which item. Selection only, no expansion/execution |

- Bottom-right dot shows actual camera state: green running, amber starting/degraded, red error, hidden when off.
- **Nearby idle-brain enlargement** (George 2026-10-23): 1× beyond 2.5 m, configured maximum within 0.6 m, default 2×, linear between. With 2× maximum: about 1.26× at 2 m, 1.5× at 1.55 m, 1.68× at 1.2 m. Brain, halo, orbits, region labels, and tight elliptical hit target scale together. Ease to target with about 0.2-second time constant at 30 fps and 0.55 seconds to 95%; reduced-motion jumps directly. Only measured-distance events and settings drive it. Brain shape, or progress ring when present, stays within the window, with only faint outer orbits allowed outside. If original center at 47% height cannot fit, smoothly center the brain, allowing full window height with lower edge behind start-voice button/captions while retaining button clicks (George 2026-10-25). Retreat reverses the same path. Landscape maximum is roughly 2.56×, previously 2.14×; with a progress ring still roughly 1.57× without movement. A full 3× never fits landscape because brain height exceeds the window. See [small decisions validation](../../docs/validation/small-decisions-2026-10-25.en.md).
- Top thumbnails, panels, and captions retain reading scale: 0.75× at 1.5 m, 1× at 2 m, 1.5× at 3 m, enlarging farther away. Ordinary task/voice updates retain latest scale/zoom. Null distance, camera-off/error/degradation, or detected absence resets both to 1×. Absence retains the 60-second rule.
- See [proximity-zoom validation](../../docs/validation/brain-proximity-zoom-2026-10-23.en.md), superseding idle-graphic portions of [10-22 distance validation](../../docs/validation/brain-distance-2026-10-22.en.md), for tests, simulated-distance screenshots, and hardware scope.
- **Camera preview**: Say “顯示鏡頭畫面,” click the dot, or choose Show camera preview in browser settings/App camera-and-voice menu. Two small images appear above the dot: “Live image (left eye)” and “Left/right difference,” absolute left-minus-right, showing double edges nearby and dark distant backgrounds, not depth. No mirroring. Say “收起鏡頭畫面,” click dot again, or × to hide, without stopping the camera. Off/error/absence hides automatically; degradation shows image interrupted. Pipeline draws directly to this page's canvas without readback, files, or egress. AI does not analyze these previews.
- **Camera and gesture settings**: Browser “設定” or “鏡頭設定” opens the camera/gesture section. App uses menu “Camera and voice settings.” Toggles are checked items, disabled with reasons when camera capability is off:

  | Setting | Default | Range | Voice |
  | --- | --- | --- | --- |
  | Camera | On | On/off | 「鏡頭關掉」「打開鏡頭」 |
  | Look-to-talk | `NOUS_LOOK_TO_TALK`, default on | On/off | 「關閉看著說話」「打開看著說話」 |
  | Facing seconds before conversation | 1.5 seconds | 0.5–5, step 0.1 | — |
  | Pause after conversation | 10 seconds | 3–60, step 1 | — |
  | Greet first during look-to-talk | On | On/off | 「關閉打招呼」「打開打招呼」 |
  | Address recognized family members in greetings | On | On/off, macOS App only | — |
  | Palm stops speech | On | On/off | 「關閉手掌停止」「打開手掌停止」 |
  | Nearby brain enlargement | 2× | 1–3, step 0.1; 1× disables enlargement | — |

  “Greet first during look-to-talk” (George 2026-10-23): After actual session connection, API-key `session.created` or ChatGPT-plan microphone+peer+`session.started`, wait another 0.6 seconds (`GREETING_SETTLE_MS`, an unmeasured estimate), then request verbatim “我在,” or “George，我在” for recognized App family members (ID-02 below). Speech during this buffer cancels: API-key `input_audio_buffer.speech_started`, plan-route user transcript including partials. Typing/dismissal also cancels. At most once per call. Live→API-key fallback greets after billing notice and once only. Button, voice-command, typing, and consent-started calls never greet. Read settings at send time, so enabling during connection can allow greeting. ChatGPT-plan core composes and sends with opening marker （開場） and instructions to read only the quoted sentence. Pages submit only interaction IDs; page text never becomes content. Typed text during connecting is queued on both routes and merged after connection. Live→API-key transfers the queue; failure/dismissal does not send. Look-to-talk detects head-facing only; models cannot see images. Instructions forbid claiming sight, describing appearance/environment, or guessing names. Models may rewrite, so actual Mac listening is required. See [look-to-talk greeting validation](../../docs/validation/look-to-talk-greet-2026-10-23.en.md) and [ID-02 validation](../../docs/validation/family-id-02-2026-10-25.en.md).

  App menu toggles are checked items. Two times and enlargement use preset choices, with factors 1, 1.5, 2, 2.5, 3 and an extra “current” item if needed. Facing seconds include the 0.3-second confirmation. Checks occur roughly every 0.2 seconds, potentially adding 0.2. Save only changed fields in `~/.config/nous/camera.json`, synchronize all views, and persist voice camera-off commands. Once saved, reconnect/reload/restart stays off until camera-on. On write/core-connection failure, turn off only this window and explain settings were not saved; reload/restart uses last saved preferences. Ignore/log invalid fields individually; an existing unreadable file keeps camera off. Voice controls require whole short phrases, not negation, questions, or statements. “打開鏡頭設定” opens settings, account-only in App with camera settings in menu. Failed camera startup does not retry automatically; explicit on triggers retry.
- Images remain in this computer's page; only the four event types above leave sensing. CSP remains `connect-src 'self'`, with models/wasm from core. Camera policy permits use only for `NOUS_CAMERA=on`.
- Stereo parameters currently derive from vendor specifications: focal length about 1005 px, baseline 52 mm. **No ChArUco calibration or hardware validation yet.** `NOUS_CAMERA_LEFT_FIRST` chooses eye ordering. Adjust accuracy/thresholds after docs/11 §7 measurement.

<a id="家人辨識docs14-id-01id-02只在-macos-app"></a>
### Family recognition (docs/14 ID-01 / ID-02, macOS App only)

App menu “Camera and voice settings → Family recognition…” opens the Family recognition screen with `visibility_reason=user_request`: family list with name, enrollment date, minor status; add up to five people; delete; trial recognition. Outside this screen, recognition operates only during look-to-talk (ID-02), with no persistent background recognition.

**Named look-to-talk greeting (ID-02)**: With look-to-talk, greet-first, and named-family-greeting all enabled, facing at 0.6–1.5 m during countdown starts concurrent sampling at ≤4 Hz, at most one worker inference, until greeting decision. Facing wait never increases. Slow models start on schedule with “I'm here.” At voice readiness +0.6 seconds, core checks same person, one face, still near/facing, ≥3 evidence frames no older than 1 second, person not deleted, and settings enabled. It chooses a named sentence such as “George, I'm here,” “Hi, George,” or local-time “Good morning, George,” otherwise unnamed “I'm here,” “Hello,” or time greetings. Choose randomly, avoiding the last template, without free model generation. Speaking, typing, or dismissal first cancels. Turning away, leaving, person replacement, multiple faces, camera-off, or errors never retain names; late recognition never adds a second name. Core alone composes names. API-key sentences pass briefly through the page to voice provider; ChatGPT-plan pages send interaction IDs only. Decisions accept only core-issued look-to-talk IDs within 20 seconds of real voice connection, at most three per minute. **First naming requires the notice**: Family recognition explains names reach cloud voice providers (ChatGPT plan or OpenAI API key). Enrollment consent or “I understand” enables naming; beforehand only “I'm here.” Recent transcripts delegated to Codex omit the opening greeting only. Other conversational names can still enter transcripts, delegation, or task titles. Logs contain reasons/numbers only. **Thresholds are uncalibrated**, at George's decision to enable naming first. Wrong/missing names are possible. Identity only addresses people, authorizing nothing. **Actual Mac sentences have not yet been heard.** See [ID-02 validation](../../docs/validation/family-id-02-2026-10-25.en.md).

```bash
npm run face:setup -- --product   # YuNet 2023mar、SFace 與 onnxruntime wasm（約 53 MB）；核對 SHA-256 後裝到 face-runtime/（不進 git），
                                  # macOS 另外複製到 ~/Library/Application Support/Nous/face-runtime/（App 從那裡讀）
npm run speaker:setup             # 家人聲音登記：CAM++ zh_en advanced 與 onnxruntime wasm（約 41 MB）；核對 SHA-256 後裝到 speaker-runtime/（不進 git），
                                  # macOS 另外複製到 ~/Library/Application Support/Nous/speaker-runtime/
```

- **Voice enrollment (SP-01)**: “Record voice” in the member list, or choose “Voice only” or “Both” when adding a member. Each segment starts with a chime; read 5 wake words (Hey Nous / Hello Nous) then 3 short sentences. Too quiet or too short asks again, up to 3 tries per segment. Inference runs in `src/speaker/worker.ts`; microphone samples go from the AudioWorklet straight to the worker. Only encrypted 192-d voice features are stored, never recordings. With wake listening on, the microphone is leased from it and returned afterwards. **This item is enrollment only.** Consistency and duplicate thresholds are uncalibrated. Note added 2026-11-10 (the original text said calls do not yet recognise or name anyone by voice): voice recognition is in SP-02a (at wake) and SP-02b (during calls, off by default) below, with thresholds equally uncalibrated. See [SP-00 / SP-01 validation](../../docs/validation/sp-00-2026-11-01.en.md).
- **Voice recognition at wake (SP-02a)**: with wake listening on, the wake-word span and what is said before the connection are turned into voice features locally (only features go to the core, nothing to the cloud) and judged together with the face at the greeting decision: a name only when face and voice agree, none when the voice points at someone else or does not support the face. “Test voice” in the Family recognition screen reads one wake word and one sentence and shows who each was recognised as. No naming by voice alone before calibration; “Name by voice alone (test)” in the menu bar's “Wake word” section is off by default, and when on, a wake names people by voice even when the face is not recognised (thresholds uncalibrated; the wrong person may be named). See [SP-02a validation](../../docs/validation/sp-02a-2026-11-01.en.md).
- **Speaker recognition during calls (SP-02b)**: a checkbox in the menu bar's “Wake word” section, off by default. When on, each 6 s window of a call is compared locally (windows where Nous speaks are discarded) and only features go to the core: with no person selected and a recognised family voice, Nous asks once “Use X's preferences this time?” and selects only on “yes”; a voice that sounds like another member is only logged, without interruption. Needs family memory turned on and the person linked to family recognition. Note added 2026-11-10: since 2026-11-02 the question is 「我要用 X 的記憶，好嗎？」 ("I'll use X's memory, okay?") and the person is selected unless the user says no (`server/memory/live.ts`; see [memory default-person validation](../../docs/validation/memory-voice-default-2026-11-02.en.md); the Mac trial has not run). See [SP-02b validation](../../docs/validation/sp-02b-2026-11-01.en.md).
- **Voice calibration (SP-03a)**: “Voice calibration” in the Family recognition screen. Record your own voice (10 wake words plus 10 sentences) and let the Mac's built-in speech voices speak stranger wake words and sentences through the speakers; the core stores only scores and proposes thresholds. “Apply proposed thresholds” needs a native confirm; after that, another round of stranger voices (50 per segment kind) must all go unrecognised before that segment kind allows naming by voice alone. “Clear calibration data” returns to the starting values. Not yet calibrated on the Mac. See [SP-03a validation](../../docs/validation/sp-03a-2026-11-01.en.md).
- **Data**: Save encrypted features/names, never photos. Electron safeStorage wraps data keys and AES-256-GCM encrypts gallery. Rotate keys on every enrollment/deletion. Native confirmation precedes both. Deleted entries cannot be recovered from new data, but preexisting Time Machine/APFS snapshots may retain old encrypted files because the application key does not rotate. UI and confirmation dialogs explain this.
- **Boundaries**: Names, IDs, and features travel only through Electron IPC to core, not local HTTP. `GET /api/settings` `identity` contains availability/count only. Module worker `src/sense/identity-worker.ts` is the sole production pixel reader; pixels remain inside. Models/wasm stay outside `dist`, hash-verified and served by core at `/face-runtime/`. JS responses have `connect-src 'self'` CSP. Note added 2026-11-10: each of the first and third sentences above has since gained one exception. (1) There are now two pixel-reading files: `src/sense/light-worker.ts` (VOL-2) also reads pixels, only shrinking the frame to 64×36 to compute mean brightness and returning a single number; `tests/camera-privacy.test.ts` allows exactly these two files. (2) A Pi terminal page (RPI-ID) sends `ambient_status` / `ambient_probe` / `greeting` / `voice_probe` / `call_voice` over local HTTP `POST /api/terminal/identity` (`TERMINAL_IDENTITY_OPS` in `shared/terminal.ts`, `server/terminal-routes.ts`); enrollment, deletion, and management remain IPC-only on the Mac.
- **Enrollment**: Name 1–16 characters, rejecting newlines, controls, angle/curly/square brackets, backticks, double quotes, backslashes → person's presence/consent, plus parental confirmation for minors → seven quality samples automatically following front, slight-left, slight-right, up, down prompts. Multiple faces or >0.5-second interruption restarts the batch → core checks consistency/duplicates without overwriting (“looks already enrolled as X”) → native confirmation before writing.
- **Trial recognition**: Show recognized X / unknown / multiple faces / insufficient quality, labeled uncalibrated. Recognized, unknown, and ambiguous all require ≥3 consistent frames over 0.5 seconds. Until then show recognizing; single frames cannot probe enrollment. Thresholds are uncalibrated starting values, not OpenCV's 0.363 example.
- **Sessions**: Only main-window pages within 10 seconds of menu click can open. Dismissal, 10-minute idle, 15-minute duration, reload/navigation, or core restart ends them. First screen open loads family data; startup does not touch Keychain. Unavailable keys, possibly denied access, allow retry. Only corruption offers clear-all.
- **Development**: Vite `npm run dev:web` proxies `/api` and `/face-runtime/` to core 8787, but browsers cannot open recognition. Use macOS App.
- **Browser unavailable**: No equivalent safeStorage encryption. Full settings truthfully state family recognition unavailable in browser.
- **Hardware**: George verbally reported Mac ID-01 enrollment, recognition, and palm stop working. See [ID-01 validation](../../docs/validation/family-id-01-2026-10-25.en.md). ID-02 awaits Mac (note added 2026-11-10: a [Mac ID-02 record](../../docs/validation/family-id-02-mac-2026-10-31.en.md) exists from 2026-10-31, partially complete and not released, with fixes awaiting re-verification). Data/design rules are in [ADR-0001](../../docs/adr/ADR-0001-local-family-recognition.en.md).

<a id="人臉-spikedocs14-id-00開發工具"></a>
### Face spike (docs/14 ID-00, developer tool)

`spike/face/` independently measures browser feasibility and duration for YuNet, MediaPipe Face Detector, and SFace. It **is not** family recognition: no integration with main UI/sensing, enrollment, feature storage, or greeting changes. Main `npm run build` excludes it. ID-01 moved YuNet/SFace preprocessing/postprocessing into `src/sense/face/`; the spike imports production helpers, never vice versa.

```bash
npm run face:setup   # 下載並核對 5 個模型（約 40 MB）與 wasm 到 spike/face/public/（不進 git）
npm run face:spike   # http://127.0.0.1:5180，只在本機
npm run face:bench -- --output <repo 外的資料夾>   # headless 量測（需另裝 Playwright，見驗證紀錄 §9）
```

Select static images or local camera, first acquiring default-camera permission then switching to a name containing CCB. Images remain in page memory without files/network under `connect-src 'self'`. Stopping camera clears frames/reference features. Cosine is a sanity check, not accuracy. See [ADR-0001 draft](../../docs/adr/ADR-0001-local-family-recognition.en.md), [ID-00 measurements and Mac steps](../../docs/validation/family-id-00-spike-2026-10-24.en.md).

<a id="武陵居家電查詢與控制docs12-h0h1h1b"></a>
### Wuling Home queries and control (docs/12 H0, H1, H1b)

Set `.env` `SMARTHOME_URL` and `SMARTHOME_TOKEN` to add two realtime tools. `home_status` answers room temperature, study CO₂, or lamp online state. `home_control` handles lamp off, desk lamp 60%, color temperature 3000K, AC 26 degrees, or louder TV.

- Core HomeBridge (`server/home-bridge.ts`) calls controller with token: queries `GET /api/v1/home` and `GET /api/v1/integrations/aifa` (AIFA AC exists only in this list); controls `POST /api/v1/devices/{id}/commands`; AIFA `…/integrations/aifa/devices/{hub}/children/{child}/power`, `/status`, `/climate`; IR `POST /api/v1/devices/{id}/infrared-commands`. Browser gets results through `POST /api/home/status`, `/api/home/control`, `/api/home/confirm`. Tokens never reach browser or OpenAI session settings. OpenAI sees results only.
- Deterministic name resolution: household → exact device name/alias → room → room + device name → name substring. Multiple candidates return `ambiguous` for clarification, without choosing. Phrases like living-room temperature split into room and metric. Switch to controller resolution when `GET /resolve` arrives in H2.
- Readings follow controller. Missing is `null`, spoken/captioned no reading, never zero. Snapshot/stale values include timestamps, calculated against controller `server_time`.
- **One device per control**. Room/all asks which device; group commands belong to H3. Supported: power, brightness, lamp color temperature 2500–9000 K, color, volume, mute, play/pause/stop, curtains.
- **AIFA AC (H1b)**: Power, temperature 17–30 degrees, modes auto/cooling/dry (no heat/fan-only), fan, swing. Before setting temperature, read controller-remembered settings. Missing fields use disclosed defaults: auto mode regardless of season, 26 degrees, auto fan/swing. Temperature while off does not imply power-on. Controller power-off also cancels that AC's timers. Nous says “If this AC has timers, the controller cancels them when powering off; set them again if needed.” AIOS cannot read timers and never claims a timer definitely existed. “Turn AC on at 26” splits power and climate commands. Refresh AIFA lists older than 24 hours once.
- **IR devices (H1b)**: TV/fans accept one remote key per action: power, volume, channel, mute, fan speed, oscillation, or named key. Resolve from controller-synchronized key names. Missing keys report available choices. Power/mute are toggles, so say pressed power/mute, never assert on/off/muted. Missing synchronization directs users to controller IR Sync; Nous never syncs itself. IR AC also supports keys only. Non-AIFA AC such as Tuya/Home Assistant and wireless buttons lack voice control.
- **No AC/IR readback**: Results are never confirmed. Captions say “⏳ … sent, please confirm,” and Nous asks the user to inspect. Controller-reported settings are remembered commands, not actual AC state. Each utterance has a 60-second budget.
- **Results follow readback**: Only `confirmed` means done. `unconfirmed`, such as eWeLink sockets or readback timeout, says sent/unconfirmed and asks for a check. Two unanswered controller attempts mean “uncertain whether executed.” Failures use controller reasons. Every command has `Idempotency-Key`, retried once with the same key on timeout to avoid duplicate execution. Stale device state triggers one refresh before sending; if still unusable, say not sent. At most six control commands per minute.
- Captions show one-line anchors, such as “Living room meter: 26.5 °C (14:29),” “✓ Main lamp off: confirmed,” or “⏳ Socket on: sent/unconfirmed.” Large numbers/icons in docs/12 §3 are not implemented.
- All devices execute directly by George's decision. Devices requiring confirmation will share spoken 確認執行 cards after controller per-device voice settings in H2. H1 triggers these only in tests.

Verified: Fake-controller tests and real SmartHomeAI code with example configuration. Example devices lack real addresses, reaching only stale/not-integrated/unsupported/failed paths. H1b uses fixture lists/keys written into controller, without AIFA/Tuya authentication, reaching only failed/not-sent/cooldown retry. See [H0](../../docs/validation/smarthome-h0-2026-10-21.en.md), [H1](../../docs/validation/smarthome-h1-2026-10-22.en.md), and [H1b](../../docs/validation/smarthome-h1b-2026-10-22.en.md) validation. George verbally reported switching home lights through realtime. AC/IR home tests remain undone.

Tasks/artifacts persist in gitignored `data/` and can be recalled after restart. Unfinished restart tasks fail as interrupted. Retry creates a linked new task, replans, and reruns completely, without step resumption. Ordinary chat remains page memory, without knowledge-base or cross-device memory.

Results history (HIST-1) searches the ordinary tasks and results in the same `data/`. Each query is matched in core memory (Traditional/Simplified folding, Chinese two-character fragments, English words); no search index is built or written, and query text is not logged. Deleting removes both the task and its result, rewrites both JSON files, and notifies every view with a `task.deleted` event. Protected (encrypted) results and memory in tasks are not implemented yet (MEM-4a, MEM-4c); see the [HIST-1 validation record](../../docs/validation/history-hist1-2026-10-30.en.md).

Note added 2026-11-10: the last sentence of the previous paragraph is outdated. MEM-4a and MEM-4c are merged: the macOS App stores tasks and results encrypted in `data/sealed/` (`server/sealed-vault.ts`; old plaintext is migrated once by `server/task-migration.ts`), and in-App results search uses a RAM-only inverted index (`server/protected-index.ts`); the browser build still stores plaintext JSON. Memory in background tasks additionally requires `task` in `NOUS_MEMORY_ROUTES` and is off by default. These have Linux cloud tests only and the Mac gates have not run; see [MEM-4a](../../docs/validation/memory-mem4a-2026-10-30.en.md) and [MEM-4c](../../docs/validation/memory-mem4c-2026-10-30.en.md). The earlier statement "without knowledge-base or cross-device memory" still holds; family memory (`server/memory/`) is off by default; the memory core and management are macOS App only; a Pi terminal page can only do `status` / `suspend` / `select` / `card_view` / `card_answer` over `POST /api/terminal/memory` (`shared/terminal.ts`, `server/app.ts`).

<a id="與產品紅線的對照"></a>
## Product red-line comparison

| CLAUDE.md red line | Prototype |
|---|---|
| No launcher, sidebar, Dashboard, or default chat homepage | Idle brain only, input on demand, Esc dismisses |
| Verifiable `visibility_reason` for Surfaces | `src/presentation-policy.ts` checks before render. `request_id` must be actual current user input |
| Hide closes views; Stop task cancels | Reducer `dismiss` never emits cancellation. Only task stop does, tested |
| External side effects need Action Gate/current confirmation | Incomplete. MCP has per-action cards; H1 defaults allow; device policy awaits H2, not a completed gate |
| Label mocks | Mock mode labeled throughout; artifacts explicitly incomplete |
| Report actual failures/timeouts | SDK errors become readable 401/429/connection/timeout/refusal reasons. `05-error.jpg` shows an actual API 401 |
| Animation only from real events | Pulses/progress rings derive from task events. No percentage for unknown step count |
| Generated UI has no shell/files/network | Artifact Markdown sanitized with DOMPurify, images/iframes/forms disabled; CSP `default-src 'self'` |
| Raw webcam images never enter files/traces/egress | Preview draws directly from sensing into page canvas only on request. Frontend uses no pixel-readback/conversion/recording APIs, statically checked by `tests/camera-privacy.test.ts` |

APIs additionally accept local Host and same-origin Origin only, requiring JSON writes to prevent cross-site delegation and DNS rebinding.

<a id="結構"></a>
## Structure

```
prototype/ambient-shell/
├── index.html / history.html   # 主頁面與成果紀錄獨立網頁（/history，HIST-1）
├── src/                    # 前端（Vite + TypeScript，無框架）
│   ├── brain.ts            # 電子腦：粒子／神經連線的狀態、腦區活化與光脈衝，算出每格的 BrainFrame；上限 30 FPS（平衡 20、省電 12），支援減少動態
│   ├── brain-frame.ts      # 每一格的繪製輸入（brain.ts 算好，兩種繪製方式共用）
│   ├── brain-canvas.ts     # Canvas 2D 繪製（預設）與區名
│   ├── brain-webgl.ts      # WebGL 繪製（設定「使用 GPU 繪製」，失敗時改回 Canvas）
│   ├── region-activity.ts  # 腦區活動來源（任務步驟、主題分類、麥克風收音、語音播放）
│   ├── performance.ts      # 這台裝置的畫面效能（完整／平衡／省電）
│   ├── shell-state.ts      # Shell 狀態 reducer（ambient / working / presenting / confirming / recoverable_error + 聆聽疊層；釘住設定畫面）
│   ├── presentation-policy.ts
│   ├── intent.ts           # 確定性指令判斷
│   ├── voice-command.ts    # 即時語音中由本機處理的指令（進度、看結果、搜尋成果、收起）
│   ├── desktop-command.ts  # macOS App 選單列指令對到頁面動作
│   ├── views.ts            # 進度、成果、失敗、設定畫面
│   ├── api.ts / i18n.ts / format.ts / icons.ts   # 核心 API 用戶端、介面語言、格式與圖示
│   ├── realtime.ts         # 即時語音 API key 路徑的頁面模組（RealtimeVoice）
│   ├── live-voice.ts       # 即時語音 ChatGPT 方案路徑的頁面模組（LiveVoice）
│   ├── realtime-tools.ts   # 兩條路徑共用的工具執行器與確認卡佇列
│   ├── realtime-session.ts # 頁面的接縫（RealtimeSession、openRealtime）
│   ├── call-guard.ts / call-lifecycle.ts   # 即時語音費用防護（閒置、時限、頁面隱藏與鎖定）
│   ├── call-end.ts         # 通話結束後的收尾：空白輸入列、通話開的畫面、連線逾時（回憶模式能恢復）
│   ├── result-dismiss.ts   # Pi（終端機頁面）的任務成果卡、失敗卡 5 分鐘沒人操作就收起（只關畫面，任務照常）
│   ├── early-speech.ts     # 連線中與問候前，本機判斷使用者是否已經開口
│   ├── approval.ts         # 確認語句（規則在 shared/approval.ts）
│   ├── voice.ts            # 按下說話與連續語音對話模式（Web Speech API + speechSynthesis，需同意）
│   ├── voice-volume.ts     # 對話音量的頁面狀態（VOL-1、VOL-2 日間／夜間）
│   ├── light-meter.ts      # 每 30 秒取一格交給亮度 worker（VOL-2）
│   ├── audio-devices.ts    # 聲音輸入／輸出裝置選擇
│   ├── conversation.ts     # 語音與文字共用的回合、歷史、取消及可見性
│   ├── speech-text.ts      # 語音模式要念的短句（由任務狀態計算）
│   ├── echo.ts             # 插話／回音判斷、逐句切分
│   ├── zh-tw.ts            # 語音逐字稿轉台灣繁體（OpenCC，另外載入）
│   ├── audio/              # 常駐喚醒聆聽（NOUS_WAKE，預設關閉）：AudioFrontEnd（front-end.ts）、擷取 worklet 與 worker、
│   │                       # 2 秒環形緩衝（ring.ts）、sherpa-onnx KWS wasm 偵測器（detector.ts）、自我觸發防護、提示音、喚醒通話無人聲結束
│   ├── speaker/            # 家人聲音（SP-01～SP-03a）：錄音器、fbank、音量式 VAD、講者 worker（唯一算聲音特徵）、喚醒時認聲音
│   ├── family-view.ts      # 「家人辨識」畫面（ID-01；只經 IPC 與核心往來）
│   ├── family-enroll.ts    # 登記取樣規則（純邏輯）
│   ├── face-calibration.ts / face-calibration-view.ts   # 「校正人臉辨識」的量測、建議與畫面
│   ├── identity-bridge.ts  # 家人辨識與記憶的傳輸選擇（Mac 主視窗走 IPC，Pi 終端機走 HTTP）
│   ├── memory-view.ts      # 「記憶」畫面（MEM-1：首次設定、澄清、選人物、記憶管理）
│   ├── protected-tasks.ts  # 加密保存任務的讀回（MEM-4a，可信主視窗經 IPC）
│   ├── history-view.ts / history-page.ts   # 成果紀錄（HIST-1）：App 內畫面與獨立網頁
│   ├── alarm-ring.ts / alarm-sound.ts      # 定時器與鬧鐘的響鈴畫面、倒數與本機合成鈴聲（ALARM-1～3）
│   ├── memories.ts         # 回憶模式的畫面（MEMO-1：閒置時輪播照片與影片；不是家庭記憶）
│   ├── clock-corner.ts / clock-feed.ts / weather-icons.ts   # 右上角時鐘與天氣（CLK-1）
│   ├── home-corner.ts / home-feed.ts / home-icons.ts        # 左上角家中狀態（HOME-1）
│   ├── processing-cue.ts / processing-sound.ts              # 背景處理中的提示與聲納提示音
│   ├── settings-entry.ts   # Pi 終端頁面右下角的設定按鈕（SET-1）
│   ├── terminal-camera.ts / terminal-heartbeat.ts / screen-reporter.ts   # 終端機（Pi）頁面：鏡頭、心跳、螢幕開關回報
│   ├── sense/              # 雙目鏡頭感知（docs/11）：pipeline.ts、processor.ts、trackers.ts、geometry.ts、controller.ts
│   ├── sense/identity-*.ts # 家人辨識的 module worker（identity-worker.ts，可讀像素）、取樣器、看著說話時的同步辨識（identity-ambient）與訊息格式
│   ├── sense/light-worker.ts # 環境亮度 worker（VOL-2；另一個可讀像素的檔案，只回傳一個平均亮度數字）
│   ├── look-timeline.ts    # 看著說話問候的時序（只有毫秒，印到 DevTools console）
│   ├── sense/face/         # YuNet／SFace 前後處理與畫格品質（純函式）
│   └── main.ts
├── server/                 # 本機核心（Node http + SSE）
│   ├── nous.ts             # 啟動本機核心（終端機版 index.ts 與 macOS App 共用的組合根）
│   ├── app.ts / http-guard.ts / page-headers.ts / config.ts / index.ts   # HTTP 路由與 SSE、Host／Origin 檢查、頁面標頭、設定
│   ├── http-error.ts       # 帶 HTTP 狀態碼的錯誤（app.ts 與 routes/ 共用）
│   ├── routes/settings.ts  # POST /api/settings/* 的寫入路由表（12 條；app.ts 的 handleApi 查表，/api/settings/alarms 留在 app.ts）
│   ├── runner.ts           # 任務排程、取消、重試、步驟回報
│   ├── providers.ts        # 可切換的 AI 引擎（Claude／ChatGPT／模擬）
│   ├── prompts.ts          # 兩個引擎共用的提示詞與計畫格式
│   ├── chat.ts             # 語音對話：系統提示、交辦標記解析
│   ├── claude-executor.ts  # Claude 規劃與串流執行
│   ├── chatgpt-auth.ts     # Sign in with ChatGPT（OAuth、ID token 驗證、refresh、登出）
│   ├── chatgpt-executor.ts # ChatGPT 方案用量：/v1/responses 串流
│   ├── mock-executor.ts
│   ├── realtime.ts         # 即時語音 API key 路徑（RealtimeBridge）＋兩條路徑共用的工具表與規則
│   ├── realtime-routes.ts  # 選路徑（planStart）、工作階段與擁有者；re-export 契約與 ApiKeyRoute
│   ├── realtime-contracts.ts # 即時語音契約：RealtimeRoute、RouteCall、SessionContext、RouteStartError、ToolHost、工具時限（只 import shared/）
│   ├── apikey-route.ts     # ApiKeyRoute：API key 路徑的薄轉接層（對稱 live-route.ts）
│   ├── apikey-call.ts      # API key 即時語音的記憶與核心旁路（MEM-3）
│   ├── live-route.ts       # 即時語音 ChatGPT 方案路徑：Codex 通話建立＋sideband
│   ├── sideband.ts         # 即時語音控制連線（WebSocket）共用工具
│   ├── live-tool-caller.ts # 把交辦變成同一組工具呼叫（Codex Responses）
│   ├── codex-auth.ts       # 即時語音用的 Codex 登入（不碰 ~/.codex）
│   ├── codex-responses.ts  # Codex Responses 用戶端（交辦推論、hosted web_search）
│   ├── web-search.ts       # 即時語音的上網查詢（Responses API web_search）
│   ├── voice-cost-log.ts   # F6 費用紀錄（voice-cost.jsonl）
│   ├── home-bridge.ts      # 武陵居中控（docs/12 H0、H1、H1b）對外的匯出入口：只重新匯出 server/home/，import 路徑不變
│   ├── home/               # 武陵居中控查詢與控制：types.ts（型別、錯誤類別、逾時）、parse.ts（中控 JSON）、readings.ts（讀值整理）、commands.ts（指令解析、名稱比對、控制計畫）、
│   │                       # aifa.ts（AIFA 冷氣）、infrared.ts（紅外線按鍵）、bridge.ts（HomeBridge：送指令與確認卡）
│   ├── home-overview.ts    # 左上角家中狀態的唯讀內容（HOME-1；快取 30 秒）
│   ├── integrations/       # App Integration Layer（AIL-1，docs/18；NOUS_AIL 預設關閉）：Registry、Dispatcher、政策、Schema、按需狀態
│   │   ├── adapters/       # mock、home（AIL-2 Facade）、gmail-gog、google-calendar、weather、lg-tv、spotify-soloist（只有健康檢查）、
│   │   │                   # voice-relay，以及內建的 timer、alarm（不需要 NOUS_AIL）
│   │   ├── gog/            # gog 命令列的共用執行方式
│   │   └── voice-relay/    # Voice Command Relay（docs/19；NOUS_VCR 預設 off）：命令目錄、解析、政策、輸出與 HTTP 路由
│   ├── lgtv/               # 客廳 LG 電視（LGTV-1、LGTV-2）：SSAP 用戶端、Wake-on-LAN、App 與輸入對照、配對金鑰、YouTube 目標
│   ├── memory/             # 家庭記憶（docs/16 MEM-0～MEM-5b；核心與管理只在 macOS App，Pi 終端機頁面只有 POST /api/terminal/memory 的五個操作）：service.ts（規則入口）、store.ts（加密快照）、
│   │                       # parse.ts、retrieve.ts、live.ts（ChatGPT 方案即時語音）、suggest.ts、boundary.ts
│   ├── sealed-vault.ts     # 任務與成果的加密保存（MEM-4a；只有 macOS App，瀏覽器版照舊明文）
│   ├── task-ipc.ts / task-migration.ts   # 加密任務的 IPC 處理；舊明文一次搬遷
│   ├── protected-index.ts  # 受保護成果的 RAM 倒排索引（MEM-4c，不寫檔）
│   ├── history.ts / search-terms.ts      # 成果紀錄搜尋（HIST-1）與比對 token
│   ├── alarms.ts           # 定時器與鬧鐘的保存與排程（alarms.json）
│   ├── proactive.ts / proactive-calendar.ts / weather.ts   # 主動提醒（PRO-1 天氣、PRO-2 行程）
│   ├── memories.ts / memories-meta.ts / memories-google.ts  # 回憶模式（MEMO-1 本機資料夾與中繼資料、MEMO-2 Google 相簿 Picker）
│   ├── terminal-routes.ts / terminal-presence.ts / terminal-display.ts   # 終端機（Pi）：認人、心跳、螢幕狀態
│   ├── memories-hold-log.ts   # 終端機心跳帶來的回憶卡住診斷（只記固定名稱，原因改變時一行）
│   ├── prefs-file.ts       # 設定檔共用：逐鍵驗證、讀不懂時 fail closed、原子寫入
│   ├── prefs-store.ts      # 設定 store 共用基底：建立 PrefsFile、保存值疊預設值、寫檔後通知（11 個 store 繼承）
│   ├── fs-atomic.ts        # 共用的「先寫暫存檔再 rename」（writeAtomic）；簡單的設定檔與紀錄檔用，不 fsync
│   ├── realtime-settings.ts # 路徑偏好與聲音（realtime.json）
│   ├── camera-settings.ts  # 鏡頭使用者設定（camera.json）
│   ├── voice-settings.ts   # 語音閒置秒數（voice.json）
│   ├── audio-settings.ts / wake-settings.ts / clock-settings.ts   # 聲音裝置（audio.json）、喚醒偏好（wake.json）、時鐘與天氣顯示（clock.json）
│   ├── home-corner-settings.ts / day-night-settings.ts / face-tuning-settings.ts   # 家中狀態顯示（home-corner.json）、日夜間模式（day-night.json）、人臉校正（face-tuning.json）
│   ├── identity-service.ts # 家人辨識核心：管理 session、登記、刪除、比對與證據、看著說話的問候決策與組句（Mac 經 IPC；Pi 終端機經 terminal-routes.ts）
│   ├── identity-store.ts   # 家人資料加密保存（safeStorage 包裝的金鑰＋AES-256-GCM、原子替換）
│   ├── greeting-picker.ts  # 看著說話的開場句挑選
│   ├── face-runtime.ts / speaker-runtime.ts / wake-runtime.ts   # 模型與 wasm 的雜湊核對與 /face-runtime/、/speaker-runtime/、/wake-runtime/
│   ├── commands-page.ts    # 唯讀指令表頁 GET /help/commands（無 script、嚴格 CSP）
│   ├── localization.ts / local-date.ts   # 核心訊息語言、本機時區的今天日期
│   └── store.ts            # JSON 持久化
├── desktop/                # macOS App（Electron）：main.mjs、preload.cjs、settings-menu.mjs，以及 identity／memory／tasks 的 IPC 過濾
├── scripts/                # 安裝與工具腳本（face／speaker／wake／vision setup、tv-pair、指令表產生）
├── spike/face/             # ID-00 人臉 spike（開發工具，不接進產品；見 docs/adr/ADR-0001）
├── spike/wake/             # WK-00 喚醒詞 spike 與方向性診斷頁（direction/；開發工具，不接進產品）
├── face-runtime/           # 家人辨識的模型與 wasm（npm run face:setup -- --product；不進 git、不進 dist）
├── speaker-runtime/        # 家人聲音登記的講者模型與 wasm（npm run speaker:setup；不進 git、不進 dist）
├── wake-runtime/           # 喚醒引擎 KWS wasm 與模型（npm run wake:setup -- --product；不進 git、不進 dist）
├── shared/                 # 前後端共用型別與進度計算；prefs.ts、voice-prefs.ts（設定規格）、
│                           # menu-prefs.ts（選單列鏡頭開關、秒數與倍率；原名 seconds-menu.ts）、voice-commands.ts（指令表唯一來源）、
│                           # memory.ts（家庭記憶）、memories.ts（回憶模式）、memories-hold.ts（回憶卡住診斷的允許清單）、integrations.ts、alarm.ts、wake.ts、day-night.ts 等；
│                           # realtime-route.ts 的 HOST_TOOL_NAMES 是即時語音頁面工具名單的唯一來源，home.ts 的 HOME_ARG_MAX 是家電參數長度上限
└── tests/                  # vitest
```

<a id="測試"></a>
## Tests

```bash
npm test          # vitest：以目前執行結果為準
npm run typecheck
```

From repo root, `node scripts/verify-aios.mjs` additionally verifies isolated mock-task and direct-chat HTTP journeys. Mock tests do not establish real accounts or audio hardware.

Coverage includes progress calculation, intent, Shell transitions (hide without cancel, background completion without foreground theft), presentation, task success/failure/cancel/queue/retry, interrupted restart marking, HTTP guards/SSE, Claude request shapes with fake fetch rather than real capabilities, camera/voice timing, brain enlargement validation/persistence, menu camera/time/factor derivation, App account-only settings with fake DOM, proximity drawing with fake Canvas, command phrases against actual matchers and generated README consistency, idle changes with fake timers, camera start/stop with fake camera/models, ID-01 evidence/name/encryption/session/enrollment/deletion/matching/IPC/privacy and YuNet-640 preprocessing versus OpenCV, plus ID-02 decisions, route text, cancellation, and fallback. Synthetic features, fake samplers, and substitutes establish neither hardware, recognition accuracy, nor actual model speech.

<a id="已知限制"></a>
## Known limitations

- Real Continue with ChatGPT text login/inference remain unverified, separate from Codex realtime login. Claude/OpenAI have real 401 failure evidence, without complete success acceptance. Earlier OAuth tests used local ID tokens and fake endpoints; Cloudflare also blocked authorization pages.
- ChatGPT preview authorization and Codex realtime depend on accounts, plans, and upstream interfaces. Use actual login results and official usage pages. Complete billing comparison evidence is absent.
- Browser voice uses Web Speech API cloud recognition and speechSynthesis, without local wake words. STT → AI → TTS has higher latency than ChatGPT speech-to-speech.
- Interruption compares heard text with current playback: mostly matching characters means echo; new words or stop/wait interrupt. Speaker homophones may falsely trigger, with headphones most reliable. Long matching sentences within 2.5 seconds after playback are ignored. Automated voice tests use fake speech APIs and speaker echo, without physical mic/speaker validation.
- docs/11 camera presence, facing, stop, and pointing lack hardware validation and stereo calibration, and do not track eyes. No knowledge layer. Note added 2026-11-10 (the original text said "No memory/knowledge layer"): family memory MEM-0–MEM-5b is merged (`server/memory/`), off by default and enabled only after first-time consent; none of the Mac gates has run; the memory core and management are macOS App only; a Pi terminal page can only do `status` / `suspend` / `select` / `card_view` / `card_answer` over `POST /api/terminal/memory` (`shared/terminal.ts`, `server/app.ts`); the plain browser build has no memory.
- Camera/settings tests use fakes, checking no duplicate start/stop and no lingering models/frames when disabled during loading/playback. Chromium with real MediaPipe and synthetic stereo imagery checked two previews and eye differences (`docs/validation/camera-preview-2026-10-21.md`), **not actual AR0144**. Cost of three extra scaled draws per frame remains unmeasured.
- `NOUS_CAMERA` permits camera at page-policy level and requires core restart to change. UI/menu toggles work only when permitted. Installation fields, including device name, eye order, display width, and camera offset, are `.env` only.
- Always-on wake listening for "Hello Nous" (`NOUS_WAKE=on`, off by default): install the engine with `npm run wake:setup -- --product` first, then turn on "Always-on wake listening" in the menu bar; see [INSTALL](INSTALL.en.md). Detection is local only and audio stays in memory for about 2 seconds; a realtime call opens only after a wake. As of 2026-10-31 it has been verified only on George's voice (7/10 live on the command line, 4/4 in the App, "Hello" alone does not trigger); other family members and the 8-hour TV false-wake test are not done yet, see [WK-00 Mac trial](../../docs/validation/wk-00-mac-2026-10-31.en.md). Wake detection pauses while realtime voice, push-to-talk or voice mode is in use. With the flag off, page headers, `/api/settings`, and the menu are byte-identical to before.
- Disabling palm stop ignores gestures but still runs the gesture model each frame, saving no CPU.
- App and browser open simultaneously both attempt camera capture.
- ChatGPT-plan realtime gpt-live-1-codex has partial real login/call logs and verbal post-fix temperature success, without full end-to-end/billing acceptance. Undocumented endpoints/alpha headers can break on upstream changes. Startup reports error or disclosed API-key fallback by route rules. No MCP; Esc mutes without cancellation. Delegation may wait up to 187 seconds, calculated in validation.
- Agent tools: realtime web_search; remote MCP only on API-key route; task/text search when engines support it, otherwise explicit no-tool fallback. Local-file reading/writing and complete external Action Gate are absent. MCP approval-required actions use cards and fixed spoken phrases per action.
- Home control is one device, without room commands. Only AIFA AC; IR one key at a time. Neither has readback, only sent/please-confirm. Non-AIFA AC/wireless buttons unsupported. Home tools exist only in realtime, not browser recognition/text chat.
- Single user, single display, plaintext local JSON. Note added 2026-11-10: this holds only for the terminal / browser build. The macOS App stores tasks and results encrypted (MEM-4a, `server/sealed-vault.ts`), and family recognition and family memory are encrypted files too; the settings files (`<configDir>/*.json`) remain plaintext. A Raspberry Pi terminal page (`?terminal=`) can also connect to the same core; see [current state](../../docs/Current_Implementation_Status.en.md).

<a id="與正式規格的關係"></a>
## Relationship to formal specifications

Created in a separate folder at the user's request, this prototype borrows Shell states, `visibility_reason`, and task-state concepts from 06/07, but **does not** follow 07 §2's monorepo or provide versioned JSON Schema under `packages/shared/schemas`; types are `proto-0.1`. Before a formal batch, check [current implementation](../../docs/Current_Implementation_Status.en.md), map existing modules to 08 PR-00 and later gates, then choose migration scope. Preserve implemented tasks, voice, sensing, and settings rather than rebuilding from early directory designs. The prototype alone does not complete PR-01 or PR-02 acceptance.
