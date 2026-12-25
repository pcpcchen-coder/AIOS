import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classify, DOCK_PLUG_DEFAULTS, INITIAL_CLASSIFIER, parsePlugDevice, type PlugInput } from "../server/duck/dock-plug.ts";
import type { HubResult } from "../server/duck/dock-plug-monitor.ts";
import { startDockPlug } from "../server/duck/dock-plug-service.ts";
import { TROUBLE_REPEAT_MS, troubleLog, troubleOf } from "../server/duck/dock-plug-trouble.ts";
import { fakePlugDevice, type FakePlugOptions } from "./fixtures/dock-plug-hub.ts";

// 插座讀不到時 log 要寫原因。驗證層級：單元測試，假中控（合成 fixture）；沒有連過真的中控或插座。

const validS = DOCK_PLUG_DEFAULTS.validS;
const of = (input: PlugInput, http: number | null = null) => troubleOf(classify(INITIAL_CLASSIFIER, input, 0).report, http, validS);
const reading = (o: FakePlugOptions) => of({ kind: "reading", reading: parsePlugDevice(fakePlugDevice(o))! });

describe("troubleOf", () => {
  it("每種原因說得出要檢查哪裡", () => {
    expect(of({ kind: "unreachable" })!.text).toContain("SMARTHOME_URL");
    expect(of({ kind: "hub_error" }, 401)!.text).toContain("SMARTHOME_TOKEN");
    expect(of({ kind: "hub_error" }, 403)!.text).toContain("403");
    expect(of({ kind: "hub_error" }, 404)!.text).toContain("device_id");
    expect(of({ kind: "hub_error" }, 500)!.text).toContain("HTTP 500");
    expect(of({ kind: "hub_error" })!.text).toContain("看不懂");
    expect(reading({ available: false })!.text).toContain("離線");
    expect(reading({ watts: null })!.text).toContain("功率");
    expect(reading({ ageS: null })!.text).toContain("還沒有");
  });

  it("讀值太舊：寫幾秒前與上限，上限依路徑", () => {
    expect(reading({ ageS: 424.9 })!.text).toContain("425 秒前，只採用 90 秒內");
    expect(reading({ ageS: 400, source: "tuya-cloud" })!.text).toContain("只採用 360 秒內");
    expect(reading({ ageS: 400, source: "something-else" })!.text).toContain("只採用 90 秒內");
  });

  it("讀得到、還在等第二筆、瓦數在中間、插座關著、還沒設定：都不算問題", () => {
    expect(reading({ watts: 13 })).toBeNull();
    expect(reading({ watts: 1.5 })).toBeNull();
    expect(reading({ plugOn: false })).toBeNull();
    expect(reading({ watts: 100 })).toBeNull();
    expect(of({ kind: "not_configured" })).toBeNull();
  });
});

describe("troubleLog", () => {
  const setup = () => {
    let at = 0;
    const lines: string[] = [];
    const see = troubleLog((l) => lines.push(l), () => at);
    const A = { key: "a", text: "甲" };
    const B = { key: "b", text: "乙" };
    return { lines, see, A, B, wait: (ms: number) => (at += ms) };
  };

  it("單次失敗不記；連續兩次才記一行，之後不重複；恢復補一行", () => {
    const { lines, see, A } = setup();
    for (const t of [A, null, A]) see(t);
    expect(lines).toEqual([]);
    for (let i = 0; i < 20; i++) see(A);
    expect(lines).toEqual(["充電座插座：讀不到，甲"]);
    see(null);
    see(null);
    expect(lines).toEqual(["充電座插座：讀不到，甲", "充電座插座：又讀得到了"]);
  });

  it("換了原因就記新的（照著改設定時看得到下一個問題）", () => {
    const { lines, see, A, B } = setup();
    for (const t of [A, A, B, B]) see(t);
    expect(lines).toEqual(["充電座插座：讀不到，甲", "充電座插座：讀不到，乙"]);
  });

  it("反覆過期又恢復：同一個原因一小時最多一組", () => {
    const { lines, see, A, wait } = setup();
    for (let i = 0; i < 5; i++) {
      for (const t of [A, A, null]) see(t);
      wait(5 * 60_000);
    }
    expect(lines).toHaveLength(2);
    wait(TROUBLE_REPEAT_MS);
    for (const t of [A, A, null]) see(t);
    expect(lines).toHaveLength(4);
  });
});

describe("接進監看", () => {
  let dir: string | null = null;
  afterEach(() => {
    vi.useRealTimers();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("404 → 讀值太舊 → 讀得到，各記一行；不含設備 ID、權杖、網址或中控回的文字", async () => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), "nous-plug-trouble-"));
    mkdirSync(join(dir, "duck"));
    writeFileSync(join(dir, "duck", "dock-plug.json"), JSON.stringify({ device_id: "synthetic-plug-7f3a91c2" }));
    let next: () => HubResult = () => ({ kind: "http", status: 404, body: { detail: "hub-secret-text" } });
    const logs: string[] = [];
    const service = startDockPlug({
      configDir: dir,
      link: { snapshot: () => ({ connected: false }) as never, sendCommand: async () => ({ kind: "not_sent" }) as never, onEvent: () => () => {}, onLink: () => () => {} },
      hub: { url: "http://hub.invalid:9", token: "test-token" },
      client: { getDevice: async () => next(), refresh: async () => next() },
      log: (l) => logs.push(l),
    })!;
    await vi.advanceTimersByTimeAsync(35_000);
    next = () => ({ kind: "ok", body: fakePlugDevice({ ageS: 424.9 }) });
    await vi.advanceTimersByTimeAsync(35_000);
    next = () => ({ kind: "ok", body: fakePlugDevice({ ageS: 3, observedAt: Date.now() / 1000 }) });
    await vi.advanceTimersByTimeAsync(35_000);
    service.stop();
    const plug = logs.filter((l) => l.startsWith("充電座插座：") && !l.includes("開始監看"));
    expect(plug).toHaveLength(3);
    expect(plug[0]).toContain("HTTP 404");
    expect(plug[1]).toContain("425 秒前");
    expect(plug[2]).toContain("又讀得到了");
    expect(logs.join("\n")).not.toMatch(/synthetic-plug|test-token|hub\.invalid|hub-secret-text/);
  });
});
