import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexAuth } from "../server/codex-auth.ts";
import { CodexError, CodexResponses, type CodexTurn, type CodexTurnRequest } from "../server/codex-responses.ts";
import { loadConfig } from "../server/config.ts";
import { PhotoSave, type PhotoCopy, type SaveResult } from "../server/duck/photo-save.ts";
import { describePhoto } from "../server/duck/see/describe.ts";
import { DuckSee, SEE_TOOL } from "../server/duck/see/see.ts";
import { DUCK_SEE_TEXT as TEXT } from "../server/duck/see/text.ts";
import { rig, until, type Rig } from "./fixtures/duck-rig.ts";
import { codexTurn, scriptedFetch, writeCredentials } from "./fixtures/fake-chatgpt.ts";

// ADR-0004 §7：送給模型的照片在本機存一份。照片是合成位元組（fixture，不是影像），只寫進暫存資料夾。

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3_000, "PHOTO_CANARY_")]).toString("base64");
const PHOTO: PhotoCopy = { jpegB64: JPEG, takenAt: new Date(2026, 11, 28, 8, 15, 30, 42), mock: false };
const NAME = "2026-12-28_081530-042";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "nous-see-save-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const mode = (path: string) => statSync(path).mode & 0o777;

describe("存檔（暫存資料夾）", () => {
  it("位元組一模一樣，檔名是拍照時間；資料夾 0700、檔案 0600；log 只有結果", async () => {
    const dir = join(temp(), "private", "photos");
    const lines: string[] = [];
    expect(await new PhotoSave({ dir, onResult: (l) => lines.push(l) }).save(PHOTO)).toBe("saved");
    expect(readdirSync(dir)).toEqual([`${NAME}.jpg`]);
    expect(readFileSync(join(dir, `${NAME}.jpg`)).equals(Buffer.from(JPEG, "base64"))).toBe(true);
    expect([mode(dir), mode(join(dir, `${NAME}.jpg`))]).toEqual([0o700, 0o600]);
    expect(lines).toEqual(["saved"]);
  });

  it("同一毫秒再存一張不覆蓋；模擬的照片在檔名標示；舊檔案不會被刪", async () => {
    const dir = temp();
    writeFileSync(join(dir, "old.jpg"), "old");
    const save = new PhotoSave({ dir });
    await Promise.all([save.save(PHOTO), save.save(PHOTO)]);
    await save.save({ ...PHOTO, mock: true });
    expect(readdirSync(dir).sort()).toEqual([`${NAME}.jpg`, `${NAME}_2.jpg`, `${NAME}_mock.jpg`, "old.jpg"].sort());
  });

  it("資料夾本來別人看得到：收緊成 0700", async () => {
    const dir = temp();
    chmodSync(dir, 0o755);
    expect(await new PhotoSave({ dir }).save(PHOTO)).toBe("saved");
    expect(mode(dir)).toBe(0o700);
  });

  it("存不進去：failed，log 只有錯誤代碼，沒有路徑", async () => {
    const root = temp();
    writeFileSync(join(root, "photos"), "");
    const lines: string[] = [];
    expect(await new PhotoSave({ dir: join(root, "photos"), onResult: (l) => lines.push(l) }).save(PHOTO)).toBe("failed");
    expect(lines).toEqual(["failed EEXIST"]);
  });
});

describe("設定", () => {
  const at = (env: Record<string, string>) => loadConfig(env as NodeJS.ProcessEnv).duck.seeSaveDir;
  it("NOUS_DUCK_SEE_SAVE 預設關，只認得 on 與 off；資料夾可以改，要絕對路徑", () => {
    expect([at({}), at({ NOUS_DUCK_SEE_SAVE: "off" }), at({ NOUS_DUCK_SEE_SAVE_DIR: "/x" })]).toEqual([null, null, null]);
    expect(at({ NOUS_DUCK_SEE_SAVE: "on" })).toBe(join(homedir(), "NousDuckPrivate", "photos"));
    expect(at({ NOUS_DUCK_SEE_SAVE: "on", NOUS_DUCK_SEE_SAVE_DIR: "~/a b" })).toBe(join(homedir(), "a b"));
    expect(at({ NOUS_DUCK_SEE_SAVE: "on", NOUS_DUCK_SEE_SAVE_DIR: "/x/y" })).toBe("/x/y");
    expect(() => at({ NOUS_DUCK_SEE_SAVE: "on", NOUS_DUCK_SEE_SAVE_DIR: "photos" })).toThrow(/絕對路徑/);
    expect(() => at({ NOUS_DUCK_SEE_SAVE: "yes" })).toThrow(/NOUS_DUCK_SEE_SAVE/);
  });
});

describe("送了模型才存（假的 chatgpt.com）", () => {
  function backend(handler: () => Response, signedIn = true) {
    const dir = temp();
    if (signedIn) writeCredentials(dir);
    const auth = new CodexAuth({ dir, onChange: () => {}, log: () => {}, fetch: scriptedFetch(() => new Response("{}", { status: 500 })).fetch });
    const { fetch, calls } = scriptedFetch(handler);
    return { calls, responses: new CodexResponses(auth, { model: "fixture-model", clientVersion: "0.1.0", turnTimeoutMs: 20_000, baseUrl: "https://chatgpt.fixture/backend-api/codex", fetch }) };
  }

  it.each([["看成", () => codexTurn({ text: "一個杯子。" })], ["上游說額度用完", () => new Response("{}", { status: 429 })], ["上游出錯", () => new Response("{}", { status: 500 })]] as const)("%s：照片送出去了，通知一次", async (_, handler) => {
    const t = backend(handler);
    const onSend = vi.fn();
    await describePhoto(t.responses, { jpegB64: JPEG, question: "" }, undefined, undefined, onSend);
    expect(t.calls).toHaveLength(1);
    expect(onSend).toHaveBeenCalledTimes(1);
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
});

describe("app.duck.see 的結果", () => {
  const answer: CodexTurn = { text: "桌上有一個杯子。", calls: [], citations: [], model: "fixture", replay: [] };
  async function see(copy: Pick<PhotoSave, "save">, turn = async (q: CodexTurnRequest) => (q.onSend?.(), answer), signal = new AbortController().signal) {
    const r: Rig = await rig({ duck: { photo: () => ({ ok: true, jpeg_b64: JPEG, width: 640, height: 360, age_s: 2, luma: 120, chroma: 20 }) } });
    cleanups.push(() => r.close());
    const tool = new DuckSee({ link: r.hub, responses: { turn }, copy, timing: { ackMs: 200, photoMs: 300, saveGraceMs: 50 } });
    return (await tool.execute(SEE_TOOL.see, { question: "桌上有什麼？" }, { signal }))!;
  }

  it("存的是交給模型的那一張，時間是拍的時間；存好了不多說，結果裡沒有路徑", async () => {
    const dir = temp();
    const real = new PhotoSave({ dir });
    const save = vi.fn((p: PhotoCopy) => real.save(p));
    const before = Date.now();
    expect(await see({ save })).toEqual({ status: "confirmed", message: `${TEXT.saw}桌上有一個杯子。` });
    expect(save).toHaveBeenCalledTimes(1);
    const { jpegB64, takenAt, mock } = save.mock.calls[0]![0];
    expect([jpegB64, mock]).toEqual([JPEG, false]);
    expect(takenAt.getTime() - before).toBeGreaterThanOrEqual(-2_001);
    expect(takenAt.getTime()).toBeLessThanOrEqual(Date.now() - 1_999);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("沒存成：問答照常，照實說，不重試；還沒存完：不等它，說還不確定", async () => {
    const save = vi.fn(async (): Promise<SaveResult> => "failed");
    expect(await see({ save })).toEqual({ status: "confirmed", message: `${TEXT.saw}桌上有一個杯子。${TEXT.saveFailed}` });
    expect(save).toHaveBeenCalledTimes(1);
    expect((await see({ save: () => new Promise(() => {}) })).message).toContain(TEXT.saveUnknown);
  });

  it("送了模型但沒看成：照樣存，兩件事都說；沒送模型就不存也不提", async () => {
    const save = vi.fn(async (): Promise<SaveResult> => "failed");
    expect(await see({ save }, async (q) => { q.onSend?.(); throw new CodexError({ kind: "timeout" }, ""); })).toMatchObject({ status: "failed", message: `${TEXT.describeTimeout}${TEXT.saveFailed}` });
    expect(save).toHaveBeenCalledTimes(1);
    expect(await see({ save }, async () => { throw new CodexError({ kind: "auth", reason: "not_logged_in" }, ""); })).toMatchObject({ status: "failed", message: TEXT.describeAuth });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("送出後通話就結束：照樣存完", async () => {
    const call = new AbortController();
    let finished = false;
    await see({ save: async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      finished = true;
      return "saved";
    } }, async (q) => { q.onSend?.(); call.abort(); throw new CodexError({ kind: "aborted" }, ""); }, call.signal);
    await until(() => finished);
  });
});
