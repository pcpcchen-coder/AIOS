import { randomUUID } from "node:crypto";
import { smtpSend, type SendError, type SendResult, type SmtpConnect, type SmtpLogin } from "./smtp.ts";

// ADR-0004 §7：交給看圖模型的每一張照片，寄一份到使用者自己的信箱（NOUS_DUCK_SEE_MAIL=on 才有）。
// - 只用記憶體裡那一份：不寫檔，寄不出去也不留著重寄。這個檔案沒有 log；onResult 只交出結果種類。
// - 收件人只來自本機設定，模型碰不到。信裡只有拍照時間與照片，沒有問題也沒有描述。

export const PHOTO_MAIL_TIMEOUT_MS = 30_000;

export interface PhotoCopy {
  jpegB64: string;
  takenAt: Date;
  mock: boolean;
}

export interface PhotoMailOptions {
  /** 每次寄信時才讀地址與密碼；沒設定好回 null。 */
  login: () => Promise<SmtpLogin | null>;
  connect?: SmtpConnect;
  timeoutMs?: number;
  onResult?: (result: "sent" | "unknown" | `failed:${SendError}`) => void;
}

export class PhotoMail {
  constructor(private readonly options: PhotoMailOptions) {}

  /** 不會丟例外。 */
  async send(photo: PhotoCopy): Promise<SendResult> {
    const result = await this.attempt(photo).catch((): SendResult => ({ status: "failed", error: "failed" }));
    this.options.onResult?.(result.status === "failed" ? `failed:${result.error}` : result.status);
    return result;
  }

  private async attempt(photo: PhotoCopy): Promise<SendResult> {
    const login = await this.options.login();
    if (!login) return { status: "failed", error: "not_configured" };
    return smtpSend(login, photoMessage(login.address, photo), { timeoutMs: this.options.timeoutMs ?? PHOTO_MAIL_TIMEOUT_MS, ...(this.options.connect ? { connect: this.options.connect } : {}) });
  }
}

export function photoMessage(address: string, photo: PhotoCopy): string {
  const boundary = `nous-${randomUUID()}`;
  const time = localTime(photo.takenAt);
  const mock = photo.mock ? "（模擬）" : "";
  const text = `${mock}鴨子在 ${time} 拍的照片，這張有送給 AI 模型看。`;
  return [
    `From: ${address}`,
    `To: ${address}`,
    `Subject: =?UTF-8?B?${b64(`${mock}鴨子拍的照片 ${time}`)}?=`,
    `Date: ${photo.takenAt.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@nous.invalid>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(b64(text)),
    `--${boundary}`,
    "Content-Type: image/jpeg",
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="duck-${time.replace(/[- :]/g, "")}.jpg"`,
    "",
    wrap(photo.jpegB64),
    `--${boundary}--`,
  ].join("\r\n");
}

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const wrap = (base64: string): string => base64.replace(/.{76}(?=.)/g, "$&\r\n");

/** 這台 Mac 的本機時間 YYYY-MM-DD HH:MM:SS。 */
function localTime(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}
