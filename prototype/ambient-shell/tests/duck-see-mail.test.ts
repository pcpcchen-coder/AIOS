import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexAuth } from "../server/codex-auth.ts";
import { CodexError, CodexResponses, type CodexTurn, type CodexTurnRequest } from "../server/codex-responses.ts";
import { loadConfig } from "../server/config.ts";
import { photoMailLogin } from "../server/duck/photo-mail-login.ts";
import { describePhoto } from "../server/duck/see/describe.ts";
import { PhotoMail, type PhotoCopy } from "../server/duck/see/photo-mail.ts";
import { DuckSee, SEE_TOOL } from "../server/duck/see/see.ts";
import { smtpSend, SMTP_HOST, SMTP_PORT, type SendResult } from "../server/duck/see/smtp.ts";
import { DUCK_SEE_TEXT as TEXT } from "../server/duck/see/text.ts";
import { rig, until, type Rig } from "./fixtures/duck-rig.ts";
import { codexTurn, scriptedFetch, writeCredentials } from "./fixtures/fake-chatgpt.ts";

// ADR-0004 §7：照片副本寄給自己。mock：本機的假寄信伺服器（沒有 TLS、不是 Gmail）、合成照片位元組、保留網域的假地址與假密碼。沒有真的寄信。

const ADDRESS = "someone@example.com";
const PASSWORD = "fixture-password";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3_000, "PHOTO_CANARY_")]).toString("base64");
const PHOTO: PhotoCopy = { jpegB64: JPEG, takenAt: new Date(2026, 11, 27, 21, 5, 9), mock: false };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

type Stage = "greeting" | "EHLO" | "AUTH" | "MAIL" | "RCPT" | "DATA" | "message";
/** 每一步的回覆；null 是直接斷線，"silent" 是不回。 */
type Script = Partial<Record<Stage, string | null | "silent">>;

async function mockSmtp(script: Script = {}) {
  const lines: string[] = [];
  const mails: string[] = [];
  const normal: Record<Stage, string> = { greeting: "220 mock", EHLO: "250-mock\r\n250-SIZE 35882577\r\n250 AUTH PLAIN", AUTH: "235 ok", MAIL: "250 ok", RCPT: "250 ok", DATA: "354 go", message: "250 queued" };
  const server: Server = createServer((socket: Socket) => {
    let buffer = "";
    let inData = false;
    const reply = (stage: Stage) => {
      const r = stage in script ? script[stage] : normal[stage];
      if (r === "silent") return;
      if (r === null) socket.destroy();
      else socket.write(`${r}\r\n`);
    };
    socket.on("error", () => {});
    socket.on("data", (d) => {
      buffer += d.toString("utf8");
      for (;;) {
        const end = buffer.indexOf(inData ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          mails.push(part);
          reply("message");
        } else {
          lines.push(part);
          if (part === "QUIT") return socket.end();
          if (part === "DATA") inData = true;
          reply(part.split(" ")[0] as Stage);
        }
      }
    });
    reply("greeting");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  return { lines, mails, connect: () => connect(port, "127.0.0.1") };
}

const login = { address: ADDRESS, password: PASSWORD };
const plain = (b64: string) => Buffer.from(b64.replace(/\s/g, ""), "base64");

describe("寄信（假的寄信伺服器）", () => {
  it("寄給自己一個人：時間加照片，照片位元組一模一樣；沒有問題與描述", async () => {
    const smtp = await mockSmtp();
    const results: string[] = [];
    const mail = new PhotoMail({ login: async () => login, connect: smtp.connect, onResult: (r) => results.push(r) });
    expect(await mail.send(PHOTO)).toEqual({ status: "sent" });
    expect(results).toEqual(["sent"]);
    expect(smtp.lines.filter((l) => /^(MAIL|RCPT)/.test(l))).toEqual([`MAIL FROM:<${ADDRESS}>`, `RCPT TO:<${ADDRESS}>`]);
    expect(plain(smtp.lines.find((l) => l.startsWith("AUTH"))!.slice("AUTH PLAIN ".length)).toString()).toBe(`\0${ADDRESS}\0${PASSWORD}`);
    const message = smtp.mails[0]!;
    expect(message.split("\r\n").every((l) => l.length <= 200)).toBe(true);
    const subject = /^Subject: =\?UTF-8\?B\?(.+)\?=$/m.exec(message)![1]!;
    expect(plain(subject).toString()).toBe("鴨子拍的照片 2026-12-27 21:05:09");
    const parts = message.split(/\r\n--nous-[\w-]+(?:--)?/).slice(1).map((p) => p.split("\r\n\r\n"));
    expect(plain(parts[0]![1]!).toString()).toBe("鴨子在 2026-12-27 21:05:09 拍的照片，這張有送給 AI 模型看。");
    expect(parts[1]![0]).toContain("Content-Type: image/jpeg");
    expect(plain(parts[1]![1]!).equals(Buffer.from(JPEG, "base64"))).toBe(true);
    expect(message).not.toContain(PASSWORD);
  });

  it("模擬的照片在主旨與內文標示", async () => {
    const smtp = await mockSmtp();
    await new PhotoMail({ login: async () => login, connect: smtp.connect }).send({ ...PHOTO, mock: true });
    expect(plain(/^Subject: =\?UTF-8\?B\?(.+)\?=$/m.exec(smtp.mails[0]!)![1]!).toString()).toMatch(/^（模擬）/);
  });

  it.each([
    ["密碼不對", { AUTH: "535 bad" }, { status: "failed", error: "auth" }],
    ["不收這封", { message: "552 too big" }, { status: "failed", error: "rejected" }],
    ["不收件", { RCPT: "550 no" }, { status: "failed", error: "rejected" }],
    ["還沒送信就斷線", { MAIL: null }, { status: "failed", error: "network" }],
    ["還沒送信就沒有回應", { EHLO: "silent" }, { status: "failed", error: "timeout" }],
    ["信送完才斷線：可能已經寄出", { message: null }, { status: "unknown" }],
    ["信送完沒有回應：可能已經寄出", { message: "silent" }, { status: "unknown" }],
  ] satisfies [string, Script, SendResult][])("%s", async (_, script, expected) => {
    const smtp = await mockSmtp(script);
    expect(await smtpSend(login, "Subject: x\r\n\r\nhi", { timeoutMs: 300, connect: smtp.connect })).toEqual(expected);
  });

  it("行首的點照規定加倍；沒有設定好就不連線；連不上是 network", async () => {
    const smtp = await mockSmtp();
    await smtpSend(login, "Subject: x\r\n\r\n.\r\n.a", { timeoutMs: 500, connect: smtp.connect });
    expect(smtp.mails).toEqual(["Subject: x\r\n\r\n..\r\n..a"]);
    const never = vi.fn();
    expect(await new PhotoMail({ login: async () => null, connect: never }).send(PHOTO)).toEqual({ status: "failed", error: "not_configured" });
    expect(await new PhotoMail({ login: async () => { throw new Error(PASSWORD); }, connect: never }).send(PHOTO)).toEqual({ status: "failed", error: "failed" });
    expect(never).not.toHaveBeenCalled();
    expect(await smtpSend(login, "x", { timeoutMs: 500, connect: () => connect(1, "127.0.0.1") })).toEqual({ status: "failed", error: "network" });
  });

  it("真的寄信只連 Gmail 的加密連接埠", () => expect([SMTP_HOST, SMTP_PORT]).toEqual(["smtp.gmail.com", 465]));
});

describe("本機設定", () => {
  it("地址來自設定目錄、密碼來自鑰匙圈（去掉空格）；缺一個就是沒設定好", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nous-photo-mail-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const read = vi.fn(async (): Promise<string | null> => "abcd efgh ijkl mnop\n");
    expect(await photoMailLogin(dir, read)).toBeNull();
    mkdirSync(join(dir, "duck"));
    const put = (text: string) => writeFileSync(join(dir, "duck", "photo-mail.json"), text);
    for (const bad of ["{", "null", "{}", '{"address":"x"}', '{"address":"a@example.com>\\r\\nRCPT TO:<b@example.com"}']) {
      put(bad);
      expect(await photoMailLogin(dir, read), bad).toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
    put(JSON.stringify({ address: ADDRESS }));
    expect(await photoMailLogin(dir, read)).toEqual({ address: ADDRESS, password: "abcdefghijklmnop" });
    expect(await photoMailLogin(dir, async () => null)).toBeNull();
  });

  it("NOUS_DUCK_SEE_MAIL 預設關，只認得 on 與 off", () => {
    const at = (v?: string) => loadConfig({ ...(v === undefined ? {} : { NOUS_DUCK_SEE_MAIL: v }) } as NodeJS.ProcessEnv).duck.seeMail;
    expect([at(), at("off"), at("on")]).toEqual([false, false, true]);
    expect(() => at("yes")).toThrow(/NOUS_DUCK_SEE_MAIL/);
  });
});

describe("送了模型才寄（假的 chatgpt.com）", () => {
  function backend(handler: () => Response, signedIn = true) {
    const dir = mkdtempSync(join(tmpdir(), "nous-see-mail-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    if (signedIn) writeCredentials(dir);
    const auth = new CodexAuth({ dir, onChange: () => {}, log: () => {}, fetch: scriptedFetch(() => new Response("{}", { status: 500 })).fetch });
    const { fetch, calls } = scriptedFetch(handler);
    return { dir, calls, responses: new CodexResponses(auth, { model: "fixture-model", clientVersion: "0.1.0", turnTimeoutMs: 20_000, baseUrl: "https://chatgpt.fixture/backend-api/codex", fetch }) };
  }

  it.each([["看成", () => codexTurn({ text: "一個杯子。" }), true], ["上游說額度用完", () => new Response("{}", { status: 429 }), true], ["上游出錯", () => new Response("{}", { status: 500 }), true]] as const)("%s：照片送出去了，通知一次", async (_, handler, sent) => {
    const t = backend(handler);
    const onSend = vi.fn();
    await describePhoto(t.responses, { jpegB64: JPEG, question: "" }, undefined, undefined, onSend);
    expect(t.calls).toHaveLength(1);
    expect(onSend).toHaveBeenCalledTimes(sent ? 1 : 0);
  });

  it("沒有登入、不是照片或已經中止：沒送模型就不通知", async () => {
    const onSend = vi.fn();
    const out = backend(() => codexTurn({ text: "x" }), false);
    await describePhoto(out.responses, { jpegB64: JPEG, question: "" }, undefined, undefined, onSend);
    const t = backend(() => codexTurn({ text: "x" }));
    await describePhoto(t.responses, { jpegB64: "AAAA", question: "" }, undefined, undefined, onSend);
    await describePhoto(t.responses, { jpegB64: JPEG, question: "" }, AbortSignal.abort(), undefined, onSend);
    expect(out.calls).toEqual([]);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("寄信不在設定目錄留下任何檔案", async () => {
    const smtp = await mockSmtp({ message: "552 no" });
    const t = backend(() => codexTurn({ text: "x" }));
    const before = readdirSync(t.dir).sort();
    const mail = new PhotoMail({ login: async () => login, connect: smtp.connect });
    let done: Promise<SendResult> | undefined;
    await describePhoto(t.responses, { jpegB64: JPEG, question: "" }, undefined, undefined, () => (done = mail.send(PHOTO)));
    expect(await done).toEqual({ status: "failed", error: "rejected" });
    expect(readdirSync(t.dir).sort()).toEqual(before);
  });
});

describe("app.duck.see 的結果", () => {
  const answer: CodexTurn = { text: "桌上有一個杯子。", calls: [], citations: [], model: "fixture", replay: [] };
  let r: Rig;
  async function see(send: (photo: PhotoCopy) => Promise<SendResult>, turn = async (q: CodexTurnRequest) => (q.onSend?.(), answer), signal = new AbortController().signal) {
    r = await rig({ duck: { photo: () => ({ ok: true, jpeg_b64: JPEG, width: 640, height: 360, age_s: 2, luma: 120, chroma: 20 }) } });
    cleanups.push(() => r.close());
    const tool = new DuckSee({ link: r.hub, responses: { turn }, mail: { send }, timing: { ackMs: 200, photoMs: 300, mailGraceMs: 50 } });
    return (await tool.execute(SEE_TOOL.see, { question: "桌上有什麼？" }, { signal }))!;
  }

  it("寄的是交給模型的那一張，時間是拍的時間；寄成功不多說", async () => {
    const send = vi.fn(async (_: PhotoCopy): Promise<SendResult> => ({ status: "sent" }));
    const before = Date.now();
    expect(await see(send)).toEqual({ status: "confirmed", message: `${TEXT.saw}桌上有一個杯子。` });
    expect(send).toHaveBeenCalledTimes(1);
    const { jpegB64, takenAt, mock } = send.mock.calls[0]![0];
    expect([jpegB64, mock]).toEqual([JPEG, false]);
    expect(takenAt.getTime() - before).toBeGreaterThanOrEqual(-2_001);
    expect(takenAt.getTime()).toBeLessThanOrEqual(Date.now() - 1_999);
  });

  it.each([
    [{ status: "failed", error: "network" }, TEXT.copyFailed], [{ status: "failed", error: "auth" }, TEXT.copyAuth],
    [{ status: "failed", error: "not_configured" }, TEXT.copyNotSetUp], [{ status: "unknown" }, TEXT.copyUnknown],
  ] satisfies [SendResult, string][])("寄信 %j：問答照常，照實說", async (result, note) => {
    expect(await see(async () => result)).toEqual({ status: "confirmed", message: `${TEXT.saw}桌上有一個杯子。${note}` });
  });

  it("信還沒寄完：不等它，說還不確定", async () => {
    expect((await see(() => new Promise(() => {}))).message).toContain(TEXT.copyUnknown);
  });

  it("送了模型但沒看成：照樣寄，兩件事都說；沒送模型就不寄也不提", async () => {
    const send = vi.fn(async (): Promise<SendResult> => ({ status: "failed", error: "network" }));
    expect(await see(send, async (q) => { q.onSend?.(); throw new CodexError({ kind: "timeout" }, ""); })).toMatchObject({ status: "failed", message: `${TEXT.describeTimeout}${TEXT.copyFailed}` });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await see(send, async () => { throw new CodexError({ kind: "auth", reason: "not_logged_in" }, ""); })).toMatchObject({ status: "failed", message: TEXT.describeAuth });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("送出後通話就結束：信照樣寄完", async () => {
    const call = new AbortController();
    let finished = false;
    await see(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      finished = true;
      return { status: "sent" };
    }, async (q) => { q.onSend?.(); call.abort(); throw new CodexError({ kind: "aborted" }, ""); }, call.signal);
    await until(() => finished);
  });
});
