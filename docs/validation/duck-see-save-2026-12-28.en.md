<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-see-save-2026-12-28.md) | [English](duck-see-save-2026-12-28.en.md)

# Keeping a copy on the Mac of each photo sent to the model

Date: 2026-12-28, Asia/Taipei. Branch: `claude/duck-see-save` (based on main `7668c46`). The decision is in [ADR-0004 §7](../adr/ADR-0004-duck-single-photo-to-cloud.en.md).

**No real photo has been saved yet.** The flag `NOUS_DUCK_SEE_SAVE` is off by default and also needs `NOUS_DUCK_SEE=on`.

<a id="做了什麼"></a>
## What was done

- **When it saves**: at the moment the request with the photo is really sent to the model. If nothing is sent (not signed in, not a photo, stopped first), nothing is saved; if it was sent but not read, it is still saved.
- **What it saves**: only the photo, with the same bytes that go to the model. No question and no answer from the model.
- **File name**: the local time the picture was taken, for example `2026-12-28_081530-042.jpg` (the last three digits are milliseconds). Simulated photos get `_mock`. Existing files are never overwritten.
- **Where**: `~/NousDuckPrivate/photos/` by default, created if missing. Folder 0700, files 0600; if the chosen folder was visible to others, it is tightened to 0700.
- **It does not hold up the answer**: saving happens in the background. If the answer is ready and saving is not, it waits at most 1.5 seconds.

| Result | What the duck says |
|---|---|
| Saved | Nothing extra |
| Not saved | Says plainly that it was not saved on the Mac; no retry |
| No result yet when the answer is ready | Says it is not certain |

The log has one line per photo with only the result (for example `鴨子：照片存檔 saved` or `failed ENOSPC`), without path, file name or content.

<a id="使用者要知道的"></a>
## What the user should know

- **Nothing is deleted automatically; delete photos yourself.** Each is under 64 KiB.
- Do not move the folder to a place iCloud syncs (such as Desktop or Documents) or into any repo. The program does not check this.
- Mac backups (such as Time Machine) may include this folder.
- 0700 and 0600 keep out other Mac accounts; programs running under the same account can still read the photos.

<a id="怎麼打開"></a>
## Turning it on

Each step needs the user's consent at the time:

1. Agree to changing the exception in `CLAUDE.md` (text in ADR-0004 §7).
2. After merging, update 8791, set `NOUS_DUCK_SEE_SAVE=on` and restart. To use another folder, also set `NOUS_DUCK_SEE_SAVE_DIR`.
3. Take one picture and check that it appears in the folder.

To turn it off, remove the flag and restart. Photos already saved are not affected.

<a id="測試"></a>
## Tests

In `prototype/ambient-shell`, run `TZ=UTC npx vitest run tests/duck-see-save.test.ts`. The photos are synthetic bytes written only to temporary folders, the connection is a fake chatgpt.com and the duck is a mock.

- Bytes, file name and permissions; two photos in the same millisecond do not overwrite each other; existing files are not deleted; when saving fails the log has only the error code.
- It saves only when the photo is really sent to the model, and only once; not when signed out, not a photo, or stopped first.
- Not saved, not finished yet, sent but not read, and the call ending right after sending.
- Static check: the photo field appears only in the connection layer, the two files for looking at things, and the one file that saves.

<a id="沒有驗證"></a>
## Not verified

- A real photo, or the 8791 background service writing to the default folder.
- What happens when the disk is really full (the program deletes the half-written file; there is no test for it).
- Whether the voice model says "not saved" clearly in a call.
