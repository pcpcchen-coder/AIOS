<!-- bilingual: source=zh-TW -->

> [繁體中文](duck-see-mail-2026-12-27.md) | [English](duck-see-mail-2026-12-27.en.md)

# Mailing the user a copy of each photo sent to the model

Date: 2026-12-27, Asia/Taipei. Branch: `claude/duck-see-mail` (based on main `7668c46`). Decision: [ADR-0004 §7](../adr/ADR-0004-duck-single-photo-to-cloud.en.md).

**No mail has really been sent yet.** The flag `NOUS_DUCK_SEE_MAIL` is off by default and also needs `NOUS_DUCK_SEE=on`.

## What was done

- **When**: the copy is sent at the moment the request with the photo really goes out to the model. Nothing is mailed when nothing went to the model (not signed in, not a photo, stopped first); a photo that was sent but not read successfully is still mailed.
- **What**: the time the picture was taken and the photo. Not the question, and not the model's answer. Simulated photos are marked "（模擬）" (simulated).
- **To whom**: only the address in the local settings; sender and recipient are the same. The model has no parameter that could change it.
- **No copy kept**: it uses the one in memory and writes no file. A copy that cannot be sent is gone; it is not sent again.
- **Answers are not held up**: mailing runs in the background. If the answer is ready and the mail has no result yet, it waits at most 1.5 seconds.

| Mail result | What the duck says |
|---|---|
| Accepted by Gmail | Nothing extra |
| Certainly not sent | Says plainly that it was not sent, with the reason when the password was refused or it is not set up |
| Dropped after the message was handed over, or no result when the answer is ready | Says it is not certain yet |

The log has one result line per photo (for example `鴨子：照片副本寄信 sent`), without the address, the password or any server text.

## Comparison of approaches

| | Gmail SMTP with an app password (used) | The macOS Mail app sends it | Gmail API or `gog` authorization |
|---|---|---|---|
| Anything to install | No | No | Not for the API; `gog` must be installed |
| What the user does | Create a password and put it in the keychain | Sign in to Mail and allow Nous to control it | Create a Google Cloud project, set up the consent screen, authorize |
| Where the credential lives | macOS keychain | Managed by Mail | The token has to be stored separately (`gog` uses the keychain) |
| Photo must be saved to a file first | No | **Yes**: attachments only take a file path | No |
| Knows whether it was sent | Knows whether Gmail accepted it | Only that it was handed to Mail | Yes |
| What the credential allows | **More than sending**: it works for the whole mailbox | Does not pass through Nous | Can be limited to sending |
| When it stops working | When the Google password is changed | When the account is signed out | Authorization expires after 7 days while the project is in "Testing"; also on a password change |

The Mail app needs the photo written to disk first, which breaks "write no file", so it is not used. The Gmail API has the smallest permission but the most setup steps, and needs authorizing again every 7 days in testing status. Google does not recommend app passwords in general; it was chosen here because it has the fewest steps and can be revoked on its own in the Google account at any time.

Sources: [app passwords](https://support.google.com/accounts/answer/185833), [OAuth token expiry](https://developers.google.com/identity/protocols/oauth2), [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [gog send command](https://github.com/steipete/gogcli/blob/main/docs/commands/gog-gmail-send.md).

## Setup the user does

1. The Google account needs 2-Step Verification; then create an app password at `https://myaccount.google.com/apppasswords`.
2. Run this line in a terminal on this Mac with your own address. It asks for the password; paste the one just created. Nothing is shown on screen.

   ```bash
   security add-generic-password -U -s nous-duck-photo-mail -a 'you@example.com' -w
   ```

3. In the Nous settings directory, put `duck/photo-mail.json` containing `{ "address": "you@example.com" }`, with the same address as in the previous step.
4. Set `NOUS_DUCK_SEE_MAIL=on` and restart Nous.

To stop: turn the flag off and restart, or revoke that password in the Google account.

## Good to know

- Photos stay in the mailbox until you delete them, and Google handles them too.
- Other programs running under the same Mac account can also read a password stored this way, using `security`.
- If Nous stops or restarts while a mail is being sent, that mail is lost and is not sent later.

## Verification

Level: **unit tests** against a local fake mail server, a fake vision backend and a mock duck, with synthetic photo bytes. Covered: the photo bytes arrive unchanged, the only recipient is the user, each failure and uncertain case, mail only when the model was sent the photo, failures not blocking the answer, the mail finishing after the call ends, and no files left behind.

Separately, this Mac connected to Gmail's mail server and exchanged greetings: the certificate was verified and the sign-in method the code uses is supported. It did not sign in and sent no mail.

## Not verified

- Never signed in to Gmail and never sent any mail (not even a synthetic picture); whether it lands in spam is not known.
- Never read a password from the keychain, and never tried whether Nous started as a background service can read it.
- Never heard in a call how a mail failure is spoken.
