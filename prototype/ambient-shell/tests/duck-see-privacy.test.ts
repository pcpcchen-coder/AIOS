import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexAuth } from "../server/codex-auth.ts";
import { CodexError, CodexResponses, type CodexTurn, type CodexTurnRequest } from "../server/codex-responses.ts";
import { DESCRIBE_TIMEOUT_MS, DESCRIPTION_MAX_CHARS, describePhoto, isPhoto, PHOTO_MAX_BYTES } from "../server/duck/see/describe.ts";
import { codexTurn, scriptedFetch, writeCredentials } from "./fixtures/fake-chatgpt.ts";

// ADR-0004：鴨子的單張照片在核心端的隱私邊界。照片是合成位元組（fixture，只有 JPEG 開頭，不是影像），連線是假的 chatgpt.com。
// 前端（src/）的禁令在 tests/camera-privacy.test.ts，不因這個例外放寬。

const jpeg = (size: number): string => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, "PHOTO_CANARY_")]).toString("base64");
const PHOTO = jpeg(3_000);
/** 照片本體的片段（base64 中段）：出現在任何輸出就是外洩。 */
const CANARY = PHOTO.slice(200, 260);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function backend(handler: () => Response) {
  const dir = mkdtempSync(join(tmpdir(), "nous-see-"));
  dirs.push(dir);
  writeCredentials(dir);
  const logs: string[] = [];
  const auth = new CodexAuth({ dir, onChange: () => {}, log: (line) => logs.push(line), fetch: scriptedFetch(() => new Response("{}", { status: 500 })).fetch });
  const { fetch, calls } = scriptedFetch(handler);
  return { dir, logs, calls, responses: new CodexResponses(auth, { model: "fixture-model", clientVersion: "0.1.0", turnTimeoutMs: 20_000, baseUrl: "https://chatgpt.fixture/backend-api/codex", fetch }) };
}

const turnOf = (text: string): CodexTurn => ({ text, calls: [], citations: [], model: "fixture-model", replay: [] });

describe("看圖請求（假的 chatgpt.com）", () => {
  it("照片放在 input_image，store:false、不帶工具，只用方案的端點；回傳只有文字", async () => {
    const t = backend(() => codexTurn({ text: "桌上有一個紅色的杯子。" }));
    const steps: string[] = [];
    const result = await describePhoto(t.responses, { jpegB64: PHOTO, question: "桌上有什麼？" }, undefined, (step) => steps.push(step));
    expect(steps).toEqual(["accepted", "first_text"]);
    expect(result).toEqual({ ok: true, text: "桌上有一個紅色的杯子。" });
    expect(t.calls.map((c) => c.url)).toEqual(["https://chatgpt.fixture/backend-api/codex/responses"]);
    const body = JSON.parse(t.calls[0]!.body);
    expect(body).toMatchObject({ store: false, tools: [], input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "使用者問：桌上有什麼？" }, { type: "input_image", image_url: `data:image/jpeg;base64,${PHOTO}` }] }] });
  });

  it("上游把請求內容回顯在錯誤裡時，回傳值、console 與登入模組的 log 都沒有照片，設定目錄沒有多出檔案", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    for (const [status, error] of [[400, "bad_request"], [429, "usage_limit"], [403, "forbidden"], [500, "upstream"]] as const) {
      const t = backend(() => new Response(JSON.stringify({ error: { message: `bad image ${PHOTO}` } }), { status }));
      const before = readdirSync(t.dir).sort();
      const result = await describePhoto(t.responses, { jpegB64: PHOTO, question: "？" });
      expect(result).toEqual({ ok: false, error });
      expect(JSON.stringify([result, t.logs, spies.map((s) => s.mock.calls)])).not.toContain(CANARY);
      expect(readdirSync(t.dir).sort()).toEqual(before);
    }
  });
});

describe("describePhoto 的邊界", () => {
  it("不是 JPEG、太大或不是 base64 的內容不送出", async () => {
    const turn = vi.fn(async () => turnOf("x"));
    for (const jpegB64 of ["", "not base64!", Buffer.from("plain text here").toString("base64"), jpeg(PHOTO_MAX_BYTES + 1), jpeg(PHOTO_MAX_BYTES * 2)]) {
      expect(await describePhoto({ turn }, { jpegB64, question: "" })).toEqual({ ok: false, error: "bad_photo" });
    }
    expect(turn).not.toHaveBeenCalled();
    expect(isPhoto(jpeg(PHOTO_MAX_BYTES))).toBe(true);
  });

  it("沒有文字是失敗，不編內容；太長會截短；一般錯誤只回種類", async () => {
    const photo = { jpegB64: PHOTO, question: "" };
    expect(await describePhoto({ turn: async () => turnOf("  ") }, photo)).toEqual({ ok: false, error: "empty" });
    const long = await describePhoto({ turn: async () => turnOf("字".repeat(900)) }, photo);
    expect(long.ok && [...long.text].length).toBe(DESCRIPTION_MAX_CHARS);
    expect(await describePhoto({ turn: async () => { throw new Error(PHOTO); } }, photo)).toEqual({ ok: false, error: "failed" });
    expect(await describePhoto({ turn: async () => { throw new CodexError({ kind: "auth", reason: "not_logged_in" }, PHOTO); } }, photo)).toEqual({ ok: false, error: "auth" });
  });

  it("看圖用了 12 秒仍算成功（2026-12-26 實拍時 10 秒太短）", async () => {
    vi.useFakeTimers();
    const slow = { turn: (r: CodexTurnRequest) => new Promise<CodexTurn>((resolve, reject) => {
      r.signal!.addEventListener("abort", () => reject(new CodexError({ kind: "aborted" }, "")));
      setTimeout(() => resolve(turnOf("一張桌子。")), 12_000);
    }) };
    const seen = describePhoto(slow, { jpegB64: PHOTO, question: "" });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await seen).toEqual({ ok: true, text: "一張桌子。" });
  });

  it("超過時限回 timeout；通話先結束回 aborted", async () => {
    vi.useFakeTimers();
    const hang = { turn: (r: CodexTurnRequest) => new Promise<CodexTurn>((_, reject) => r.signal!.addEventListener("abort", () => reject(new CodexError({ kind: "aborted" }, "")))) };
    const slow = describePhoto(hang, { jpegB64: PHOTO, question: "" });
    await vi.advanceTimersByTimeAsync(DESCRIBE_TIMEOUT_MS);
    expect(await slow).toEqual({ ok: false, error: "timeout" });
    const call = new AbortController();
    const ended = describePhoto(hang, { jpegB64: PHOTO, question: "" }, call.signal);
    call.abort();
    expect(await ended).toEqual({ ok: false, error: "aborted" });
  });
});

describe("靜態邊界", () => {
  const root = join(import.meta.dirname, "..", "server");
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  const sources = files(root).map((f) => ({ name: relative(root, f), text: readFileSync(f, "utf8") }));
  const using = (pattern: RegExp) => sources.filter((s) => pattern.test(s.text)).map((s) => s.name).sort();

  it("核心只有連線層與看東西的三個檔案（含寄給自己的副本）碰得到照片欄位", () => {
    expect(using(/jpeg_?b64/i)).toEqual(["codex-responses.ts", join("duck", "see", "describe.ts"), join("duck", "see", "photo-mail.ts"), join("duck", "see", "see.ts")]);
    expect(using(/input_image/)).toEqual(["codex-responses.ts"]);
  });

  it("看圖模組不碰檔案、log 或 API key，主動行為與影子模式不引用它", () => {
    const see = sources.filter((s) => s.name.startsWith(join("duck", "see")));
    expect(see.length).toBeGreaterThan(0);
    for (const s of see) expect(s.text, s.name).not.toMatch(/node:fs|console\.|\blog\??\.?\(|openaiApiKey|api\.openai\.com/);
    for (const s of sources.filter((x) => x.name.startsWith(join("duck", "autonomy")) || x.name.endsWith("speak-only.ts"))) expect(s.text, s.name).not.toMatch(/duck\/see|\/see\//);
  });
});
