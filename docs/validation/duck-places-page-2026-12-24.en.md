<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-places-page-2026-12-24.md) | [English](duck-places-page-2026-12-24.en.md)

# Validation: the place names page (/duck-places)

Date: 2026-12-24, Asia/Taipei. Branch: `claude/duck-places-page`, stacked on `claude/duck-place-names`.

## Why

The user asked where to set the names for places. Until now the only way was to edit `<configDir>/duck-places.json` by hand.

## What was done

- **The page `/duck-places`**: exists only when `NOUS_DUCK` is on; when it is off, the page and the API both return 404.
  - It lists the places in the settings file and the places the duck reports that have no names yet. Each can have 1–8 names; the first is the one the duck says before it sets off.
  - A place ID can be added by hand. When the duck's list is not available it is marked "not checked against the duck's map yet"; when the list is available and the place is not on the map, the page says the duck cannot go there.
  - Duck not connected, place list not turned on at the duck, software that cannot report yet, an unreadable map, still reading or no answer, a failed read, and an answer that cannot be understood each have their own sentence; none is presented as "there are no places". The page says the map has no places only when the duck really returns an empty list, and a made-up test map is marked as one.
  - It waits up to 6 seconds for the duck (the command expires after 5): the first time after a map change the duck has to finish reading the map.
- **Saving**: the same rules as loading. If anything is invalid, nothing is saved and every reason is listed; when one name is set for two or more places, the page says which places. No characters are removed or changed.
  - If the file was changed elsewhere while the page was open, or can no longer be understood, it is not overwritten.
  - The file has mode 0600 and takes effect the next time someone talks to the duck, without restarting Nous.
- **How to open it**: at startup Nous writes the full address to `<configDir>/duck-places-page.url` (0600), for example `open "$(cat ~/.config/nous/duck-places-page.url)"`.

## Privacy and protection

- **Why there is a key**: the core listens only on 127.0.0.1, but the duck connects to the same port through a reverse SSH tunnel, so programs on the Pi also look local. Each start creates a random key that exists only in the file above; reading and saving names both need it, and a wrong key gets 403. The page itself contains no names.
- The key does not stop programs running as the same user on this Mac; they can already read the settings file.
- The key is after the `#` in the address, so it is not sent in the request URL; the log records only where the file is, not the key. Browser history may keep the address, which stops working once Nous restarts.
- Names are written only to `duck-places.json`; they do not go into logs or error messages and are not sent to the duck. The `app.duck.go_to` description already carried the names to the cloud voice model; the page says so, and also says that when family memory is on, the memories used (including what people are called) go to the same model.
- The refusal is identical whether the key is missing or wrong and whether or not the settings file exists, so it does not reveal whether the file is there.

## Validation

| Item | Result |
| --- | --- |
| `tests/duck-places-page.test.ts`: rules, saving, not overwriting, permissions, the duck's different answers, the key (including identical refusals), the flag, Host and Origin, write failure, no names or key in logs | Passed |
| `TZ=UTC node scripts/verify-aios.mjs` | PASS (3986 passed, 4 skipped) |
| Hands-on in a browser: an isolated Nous (temporary settings folder) with a mock duck; duplicate name blocked, saved after fixing, wrong key, duck disconnected, English version | Passed (2026-12-24, once, by hand) |

## Not validated

- **Not yet tried together with the real duckd's place list**: Open_Duck_Mini #342 and #343 make duckd report place IDs, turned on at the duck with `--nav-places`. Each answer is mapped from the code in those two PRs and tested only with the mock duck and fake answers. If the duck is not updated or the option is off, only the places in the settings file are shown, and others need their ID typed in.
- Not connected to the real duck, and not checked with a real voice model that edited names are understood.
- All names in the tests are made up.
