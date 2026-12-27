import type { Duplex } from "node:stream";
import { connect } from "node:tls";

// ADR-0004 §7：把一封已經組好的信交給 Gmail 的寄信伺服器（TLS，連線時驗證憑證）。只會寄給自己：寄件人與收件人是同一個地址。
// - 沒有檔案、沒有 log；失敗只回種類，不帶伺服器的文字（可能含地址）。
// - 信的內容送完之前出錯是 failed（沒有寄出）；送完之後沒收到回覆是 unknown（可能已經寄出），呼叫端不能自動重寄。

export const SMTP_HOST = "smtp.gmail.com";
export const SMTP_PORT = 465;

export type SendError = "not_configured" | "auth" | "network" | "timeout" | "rejected" | "failed";
export type SendResult = { status: "sent" } | { status: "failed"; error: SendError } | { status: "unknown" };

export interface SmtpLogin {
  address: string;
  password: string;
}

/** 測試用 connect 換成假的伺服器。 */
export type SmtpConnect = () => Duplex;
const gmail: SmtpConnect = () => connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST });

export async function smtpSend(login: SmtpLogin, message: string, options: { timeoutMs: number; connect?: SmtpConnect }): Promise<SendResult> {
  const socket = (options.connect ?? gmail)();
  let timedOut = false;
  /** 信的結尾已經交出去：從這裡開始，沒有回覆就是不知道。 */
  let handedOver = false;
  const timer = setTimeout(() => {
    timedOut = true;
    socket.destroy();
  }, options.timeoutMs);
  const replies = readReplies(socket);
  const step = async (line: string | null, expected: number, refused: SendError = "rejected"): Promise<void> => {
    if (line !== null) socket.write(`${line}\r\n`);
    const code = await replies.next();
    if (code === null) throw new Stop(timedOut ? "timeout" : "network", false);
    if (code !== expected) throw new Stop(refused, true);
  };
  try {
    await step(null, 220);
    // 不報這台 Mac 的名稱。
    await step("EHLO [127.0.0.1]", 250);
    await step(`AUTH PLAIN ${Buffer.from(`\0${login.address}\0${login.password}`, "utf8").toString("base64")}`, 235, "auth");
    await step(`MAIL FROM:<${login.address}>`, 250);
    await step(`RCPT TO:<${login.address}>`, 250);
    await step("DATA", 354);
    handedOver = true;
    await step(`${message.replace(/^\./gm, "..")}\r\n.`, 250);
    socket.write("QUIT\r\n");
    return { status: "sent" };
  } catch (error) {
    if (!(error instanceof Stop)) return handedOver ? { status: "unknown" } : { status: "failed", error: "failed" };
    return handedOver && !error.answered ? { status: "unknown" } : { status: "failed", error: error.kind };
  } finally {
    clearTimeout(timer);
    socket.end();
    // 對方不關連線時也不留著。
    setTimeout(() => socket.destroy(), 1_000).unref();
  }
}

class Stop extends Error {
  constructor(readonly kind: SendError, /** 伺服器有明確回覆。 */ readonly answered: boolean) {
    super(kind);
  }
}

/** 逐則讀伺服器回覆的代碼（多行回覆算一則）；連線結束回 null。 */
function readReplies(socket: Duplex): { next(): Promise<number | null> } {
  const ready: number[] = [];
  let buffer = "";
  let ended = false;
  let waiting: ((code: number | null) => void) | null = null;
  const settle = () => {
    if (!waiting || (!ready.length && !ended)) return;
    const resolve = waiting;
    waiting = null;
    resolve(ready.shift() ?? null);
  };
  const end = () => {
    ended = true;
    settle();
  };
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("latin1");
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const last = /^(\d{3})(?: |\r?$)/.exec(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (last) ready.push(Number(last[1]));
    }
    // 正常的回覆很短；一直不換行就不等了。
    if (buffer.length > 8_192) socket.destroy();
    settle();
  });
  socket.on("error", end);
  socket.on("end", end);
  socket.on("close", end);
  return { next: () => new Promise((resolve) => ((waiting = resolve), settle())) };
}
