// DN-2（George 2026-11-08）：日夜間模式移到核心共用、手動切換（設定頁、選單列、語音 set_day_night）與夜間輕聲語氣。
// 時間一律用假時鐘（本機時區的固定時刻）；鏡頭亮度用假讀值。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DayNightSettingsStore } from "../server/day-night-settings.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { buildLiveInstructions, buildRealtimeInstructions, buildRealtimeTools, DAY_NIGHT_RULE, NIGHT_TONE_RULE, realtimeToolRules } from "../server/realtime.ts";
import { liveCallerTools } from "../server/live-tool-caller.ts";
import { HOST_TIMEOUT_MS } from "../server/realtime-routes.ts";
import {
  activeOverride, DayNightPatchError, dayNightToolOutput, decideDayNight, DEFAULT_DAY_NIGHT_PREFS, nextScheduledChange, overrideUntil,
  parseDayNightPatch, parseDayNightToolArgs, type DayNightSettingsView,
} from "../shared/day-night.ts";
import { DAY_NIGHT_TEXT, dayNightMenu, settingsMenu } from "../desktop/settings-menu.mjs";
import { translate } from "../shared/i18n.mjs";
import type { SettingsView } from "../shared/types.ts";
import { dayNightReasonText, VOICE_VOLUME_TEXT } from "../src/voice-volume.ts";

/** 本機時區 2026-11-08 的某個時刻。 */
const at = (h: number, m = 0, day = 8) => new Date(2026, 10, day, h, m).getTime();
const prefs = DEFAULT_DAY_NIGHT_PREFS;

describe("scheduled changes and override end times (local time, fake clock)", () => {
  it("next change: 15:30 → 22:00, 23:10 → 07:00 next day; no night hours → null", () => {
    expect(nextScheduledChange(at(15, 30), prefs)).toBe(at(22));
    expect(nextScheduledChange(at(23, 10), prefs)).toBe(at(7, 0, 9));
    expect(nextScheduledChange(at(3), prefs)).toBe(at(7));
    expect(nextScheduledChange(at(12), { night_start_h: 5, night_end_h: 5 })).toBeNull();
  });

  it("scope now lasts to the next boundary; tonight lasts to the end of tonight's night hours", () => {
    expect(overrideUntil(at(8), "now", prefs)).toBe(at(22));
    expect(overrideUntil(at(21), "tonight", prefs)).toBe(at(7, 0, 9));
    expect(overrideUntil(at(23), "tonight", prefs)).toBe(at(7, 0, 9));
    expect(overrideUntil(at(23), "now", prefs)).toBe(at(7, 0, 9));
    expect(overrideUntil(at(12), "now", { night_start_h: 0, night_end_h: 0 })).toBe(at(12) + 12 * 3_600_000);
    expect(overrideUntil(at(12), "tonight", { night_start_h: 0, night_end_h: 0 })).toBe(at(12) + 24 * 3_600_000);
  });

  it("a manual override wins over hours and camera until it expires, then the automatic decision returns", () => {
    const override = { mode: "day" as const, until: at(7, 0, 9) };
    expect(decideDayNight(23, "dark", prefs, override, at(23))).toEqual({ mode: "day", reason: "manual", camera: true });
    expect(decideDayNight(7, null, prefs, override, at(7, 0, 9))).toEqual({ mode: "day", reason: "day", camera: false });
    expect(decideDayNight(15, "bright", prefs, { mode: "night", until: at(22) }, at(15))).toMatchObject({ mode: "night", reason: "manual" });
    expect(activeOverride(override, at(6, 59, 9))).toBe(override);
    expect(activeOverride(override, at(7, 0, 9))).toBeNull();
  });
});

describe("patch validation", () => {
  it("accepts prefs and overrides; rejects unknown keys, bad values, scope without a mode and empty patches", () => {
    expect(parseDayNightPatch({ override: "night" })).toEqual({ override: "night" });
    expect(parseDayNightPatch({ override: "day", scope: "tonight", night_effects: false })).toEqual({ override: "day", scope: "tonight", night_effects: false });
    expect(parseDayNightPatch({ night_start_h: 21, use_camera: false })).toEqual({ night_start_h: 21, use_camera: false });
    for (const bad of [{ override: "dusk" }, { scope: "tonight" }, { override: "auto", scope: "now" }, { night_end_h: 24 }, { use_camera: "on" }, { mode: "night" }, {}, [], null]) {
      expect(() => parseDayNightPatch(bad), JSON.stringify(bad)).toThrow(DayNightPatchError);
    }
  });
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nous-day-night-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("day-night.json (core store)", () => {
  it("defaults, saves overrides with an end time and scope, expires them, and survives a restart", () => {
    let now = at(21);
    let changes = 0;
    const store = new DayNightSettingsStore({ dir: root, onChange: () => changes++, now: () => now });
    expect(store.view()).toEqual({ prefs, override: null, saved: false, core_mode: "day", write_path: "/api/settings/day-night" });
    const view = store.update({ override: "day", scope: "tonight" });
    expect(changes).toBe(1);
    expect(view.override).toEqual({ mode: "day", until: at(7, 0, 9), scope: "tonight" });
    expect(view.saved).toBe(true);
    now = at(23);
    expect(store.coreMode()).toBe("day");
    const reopened = new DayNightSettingsStore({ dir: root, onChange: () => {}, now: () => now });
    expect(reopened.override()).toEqual({ mode: "day", until: at(7, 0, 9), scope: "tonight" });
    now = at(7, 0, 9);
    expect(store.override()).toBeNull();
    expect(store.coreMode()).toBe("day");
    now = at(23, 0, 9);
    expect(store.coreMode()).toBe("night");
    store.update({ override: "day" });
    expect(store.coreMode()).toBe("day");
    store.update({ override: "auto" });
    expect(store.override()).toBeNull();
    expect(JSON.parse(readFileSync(join(root, "day-night.json"), "utf8")).prefs.override).toBeNull();
  });

  it("changed prefs are shared; a bad saved key is ignored and the rest kept", () => {
    const store = new DayNightSettingsStore({ dir: root, onChange: () => {}, now: () => at(12) });
    store.update({ night_start_h: 21, night_effects: false });
    expect(store.prefs()).toEqual({ ...prefs, night_start_h: 21, night_effects: false });
    writeFileSync(join(root, "day-night.json"), JSON.stringify({ schema_version: 1, prefs: { night_start_h: 99, night_end_h: 6, override: { mode: "dusk", until: 1 } } }));
    const logs: string[] = [];
    const reopened = new DayNightSettingsStore({ dir: root, onChange: () => {}, log: (l) => logs.push(l), now: () => at(12) });
    expect(reopened.prefs()).toEqual({ ...prefs, night_end_h: 6 });
    expect(reopened.override()).toBeNull();
    expect(logs.join("")).toContain("被忽略");
  });
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

describe("HTTP (startNous, mock provider)", () => {
  let core: NousHandle | null = null;
  afterEach(async () => {
    await core?.close();
    core = null;
  });

  it("settings.day_night is shared by every page; POST switches it; bad bodies are 400", async () => {
    const dist = join(root, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>Nous</title>");
    const config = join(root, "config");
    mkdirSync(config, { recursive: true });
    core = await startNous({
      envFile: null,
      dataDir: join(root, "data"),
      distDir: dist,
      fallbackPort: true,
      overrides: { NOUS_CONFIG_DIR: config, NOUS_PROVIDER: "mock", PORT: String(await freePort()), ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" },
      log: () => {},
    });
    const url = core.url;
    const settings = async (terminal?: string) => (await (await fetch(`${url}/api/settings`, { headers: terminal ? { "x-nous-terminal": terminal } : {} })).json()) as SettingsView;
    expect((await settings()).day_night).toMatchObject({ prefs, override: null, saved: false, write_path: "/api/settings/day-night" });
    const post = (body: unknown) => fetch(`${url}/api/settings/day-night`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const saved = (await (await post({ override: "night" })).json()) as SettingsView;
    expect(saved.day_night).toMatchObject({ override: { mode: "night", scope: "now" }, saved: true, core_mode: "night" });
    expect((await settings("pi")).day_night).toMatchObject({ override: { mode: "night" }, core_mode: "night" });
    expect((await post({ override: "dusk" })).status).toBe(400);
    expect((await post({ scope: "tonight" })).status).toBe(400);
    expect(((await (await post({ override: "auto" })).json()) as SettingsView).day_night?.override).toBeNull();
    // DN-3：頁面回報螢幕狀態，Pi 的 aios-display 讀；不合法 400，沒回報時是 on。
    expect(await (await fetch(`${url}/api/terminal/display?terminal=rpi4`)).json()).toEqual({ screen: "on", fresh: false, window: null, fan: "auto" });
    const report = (body: unknown) => fetch(`${url}/api/terminal/display`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await report({ terminal: "rpi4", screen: "off" })).status).toBe(200);
    expect(await (await fetch(`${url}/api/terminal/display?terminal=rpi4`)).json()).toEqual({ screen: "off", fresh: true, window: null, fan: "auto" });
    expect((await report({ terminal: "rpi4", screen: "dim" })).status).toBe(400);
    expect((await report({ terminal: "RPI 4", screen: "off" })).status).toBe(400);
    expect((await fetch(`${url}/api/terminal/display`)).status).toBe(400);
    expect(((await (await post({ screen_off: false })).json()) as SettingsView).day_night?.prefs.screen_off).toBe(false);
    // WIN-1：Pi 設定的「離開全螢幕」；aios-display 從同一個 GET 拿到請求。
    const win = (body: unknown) => fetch(`${url}/api/terminal/window`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await win({ terminal: "rpi4", mode: "window" })).status).toBe(200);
    expect(await (await fetch(`${url}/api/terminal/display?terminal=rpi4`)).json()).toMatchObject({ window: "window" });
    expect((await win({ terminal: "rpi4", mode: "maximized" })).status).toBe(400);
    expect((await win({ terminal: "RPI 4", mode: "kiosk" })).status).toBe(400);
    // FAN-1：頁面同一次回報帶 fan；aios-fan 從同一個 GET 拿到；不合法 400；舊頁面沒有 fan 時是 auto。
    expect((await report({ terminal: "rpi4", screen: "on", fan: "off" })).status).toBe(200);
    expect(await (await fetch(`${url}/api/terminal/display?terminal=rpi4`)).json()).toMatchObject({ screen: "on", fresh: true, fan: "off" });
    expect((await report({ terminal: "rpi4", screen: "on", fan: "spin" })).status).toBe(400);
    expect((await report({ terminal: "rpi4", screen: "on" })).status).toBe(200);
    expect(await (await fetch(`${url}/api/terminal/display?terminal=rpi4`)).json()).toMatchObject({ fan: "auto" });
    // FAN-1：設定可存；aios-fan 回報實際狀態後 settings.day_night.fan 照實帶出；不合法 400。
    expect(((await (await post({ fan_off: true })).json()) as SettingsView).day_night?.prefs.fan_off).toBe(true);
    expect((await post({ fan_off: "yes" })).status).toBe(400);
    expect((await settings()).day_night?.fan).toBeNull();
    const fanReport = (body: unknown) => fetch(`${url}/api/terminal/fan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await fanReport({ terminal: "rpi4", state: "forced_off", temp_c: 52.3 })).status).toBe(200);
    expect((await settings()).day_night?.fan).toEqual({ terminal: "rpi4", state: "forced_off", temp_c: 52.3 });
    expect((await fanReport({ terminal: "rpi4", state: "unavailable", temp_c: null })).status).toBe(200);
    expect((await settings("pi")).day_night?.fan).toEqual({ terminal: "rpi4", state: "unavailable", temp_c: null });
    // 審查修正：aios-fan 的 error（有風扇但控制不了）也收。
    expect((await fanReport({ terminal: "rpi4", state: "error", temp_c: 52 })).status).toBe(200);
    expect((await settings()).day_night?.fan).toEqual({ terminal: "rpi4", state: "error", temp_c: 52 });
    expect((await fanReport({ terminal: "rpi4", state: "off", temp_c: 50 })).status).toBe(400);
    expect((await fanReport({ terminal: "rpi4", state: "auto", temp_c: 900 })).status).toBe(400);
    expect((await fanReport({ terminal: "rpi4", state: "auto", temp_c: "50" })).status).toBe(400);
    expect((await fanReport({ terminal: "RPI 4", state: "auto", temp_c: 50 })).status).toBe(400);
  });
});

describe("voice tool set_day_night", () => {
  it("is offered on both paths with a timeout and a speaking rule", () => {
    const caps = { webSearch: false, mcp: [] };
    expect(buildRealtimeTools(caps).map((t) => t.name)).toContain("set_day_night");
    expect(liveCallerTools(caps).map((t) => ("name" in t ? t.name : t.type))).toContain("set_day_night");
    expect(HOST_TIMEOUT_MS.set_day_night).toBe(10_000);
    expect(realtimeToolRules(caps)).toContain(DAY_NIGHT_RULE);
  });

  it("parses arguments", () => {
    expect(parseDayNightToolArgs({ mode: "night" })).toEqual({ mode: "night" });
    expect(parseDayNightToolArgs({ mode: "day", scope: "tonight" })).toEqual({ mode: "day", scope: "tonight" });
    expect(parseDayNightToolArgs({ mode: "auto", scope: "tonight" })).toEqual({ mode: "auto" });
    expect(parseDayNightToolArgs({ mode: "dusk" })).toBeNull();
  });

  it("the output says the mode and until when manual, or that automatic is back", () => {
    const until = at(7, 0, 9);
    expect(dayNightToolOutput({ mode: "day", reason: "manual", camera: false }, { mode: "day", until })).toEqual({
      ok: true, status: "confirmed", mode: "day", reason: "manual", until: "07:00", note: "手動切換，07:00 之後自動回到依時段判斷。",
    });
    expect(dayNightToolOutput({ mode: "night", reason: "hours", camera: false }, null)).toMatchObject({ ok: true, mode: "night", reason: "hours", note: "已恢復自動：依夜間時段與鏡頭亮度判斷。" });
  });

  it("the shared executor calls onDayNight and reports real failures", async () => {
    const { executeRealtimeTool } = await import("../src/realtime-tools.ts");
    const requests: unknown[] = [];
    const activity: string[] = [];
    const delivered: Record<string, unknown>[] = [];
    const callbacks = {
      onDayNight: async (request: unknown) => (requests.push(request), { ok: true, status: "confirmed", mode: "night", reason: "manual", until: "22:00" }),
      onToolActivity: (text: string) => activity.push(text),
    };
    const ctx = { callbacks, approvals: {}, generation: 1, stale: () => false, end: () => {}, deliver: (o: Record<string, unknown>) => delivered.push(o) };
    await executeRealtimeTool("set_day_night", JSON.stringify({ mode: "night" }), ctx as never);
    expect(requests).toEqual([{ mode: "night" }]);
    expect(delivered[0]).toMatchObject({ ok: true, mode: "night" });
    expect(activity).toEqual(["日夜間模式：夜間（手動）"]);
    await executeRealtimeTool("set_day_night", JSON.stringify({ mode: "dusk" }), ctx as never);
    expect(delivered[1]).toEqual({ ok: false, error: "mode 只能是 day、night 或 auto" });
    await executeRealtimeTool("set_day_night", JSON.stringify({ mode: "day" }), { ...ctx, callbacks: { onToolActivity: () => {} } } as never);
    expect(delivered[2]).toEqual({ ok: false, error: "這個畫面不能切換日夜間模式" });
  });
});

describe("night tone", () => {
  it("only when the core says night; both paths; otherwise the instructions are unchanged", () => {
    const now = new Date(at(23));
    const base = buildRealtimeInstructions([], now, { webSearch: false, mcp: [] });
    const night = buildRealtimeInstructions([], now, { webSearch: false, mcp: [], night: true });
    expect(base).not.toContain(NIGHT_TONE_RULE);
    expect(night).toContain(NIGHT_TONE_RULE);
    expect(night.replace(`${NIGHT_TONE_RULE}\n`, "")).toBe(base);
    expect(buildLiveInstructions([], now, { mcp: [] })).not.toContain(NIGHT_TONE_RULE);
    expect(buildLiveInstructions([], now, { mcp: [], night: true })).toContain(NIGHT_TONE_RULE);
  });
});

const view = (over: Partial<DayNightSettingsView> = {}): DayNightSettingsView => ({ prefs, override: null, saved: true, core_mode: "day", write_path: "/api/settings/day-night", ...over });

describe("menu bar section", () => {
  it("uses the same text as the page (the .mjs cannot import the .ts table)", () => {
    const m = VOICE_VOLUME_TEXT.manual;
    expect(DAY_NIGHT_TEXT).toEqual({
      group: m.group, auto: m.auto, day: m.day, night: m.night, tonightDay: m.tonightDay, autoLine: m.autoLine,
      manual_day: VOICE_VOLUME_TEXT.modeLine.manual_day, manual_night: VOICE_VOLUME_TEXT.modeLine.manual_night,
    });
  });

  it("status line and four radios that send the right patch", () => {
    const patches: unknown[] = [];
    const items = dayNightMenu(view(), { setDayNight: (p) => patches.push(p), now: at(12) });
    expect(items.map((i) => i.label ?? i.type)).toEqual(["separator", "日夜間模式", "自動：依夜間時段 22:00–07:00 與各裝置的鏡頭", "自動", "現在是白天", "切到夜間", "今晚維持日間"]);
    expect(items[3]).toMatchObject({ type: "radio", checked: true });
    for (const item of items.slice(3)) (item.click as () => void)();
    expect(patches).toEqual([{ override: "auto" }, { override: "day", scope: "now" }, { override: "night", scope: "now" }, { override: "day", scope: "tonight" }]);
    const manual = dayNightMenu(view({ override: { mode: "day", until: at(7, 0, 9), scope: "tonight" } }), { now: at(21) });
    expect(manual[2]!.label).toBe("手動切換：維持日間模式到 07:00");
    expect(manual.find((i) => i.checked)?.label).toBe("今晚維持日間");
    const expired = dayNightMenu(view({ override: { mode: "night", until: at(22) } }), { now: at(22) });
    expect(expired.find((i) => i.checked)?.label).toBe("自動");
  });

  it("appears in the settings menu only when the core gives settings.day_night; English has no Chinese", () => {
    const base = { seconds: [] } as unknown as SettingsView;
    const labels = (s: SettingsView) => settingsMenu(s, { command: () => {}, setMenuPref: () => {} }).map((i) => i.label);
    expect(labels(base)).not.toContain("日夜間模式");
    expect(labels({ ...base, day_night: view() })).toContain("日夜間模式");
    const en = dayNightMenu(view({ override: { mode: "night", until: at(22) } }), { translate: (s: string, ...v: unknown[]) => translate(s, "en", ...v), now: at(12) });
    for (const item of en) if (item.label) expect(item.label).not.toMatch(/[一-鿿]/u);
    const desktopEn = JSON.parse(readFileSync(new URL("../desktop/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const source of [...Object.values(DAY_NIGHT_TEXT), "日夜間設定沒有保存"]) expect(desktopEn[source], source).toBeTruthy();
  });
});

describe("page text", () => {
  it("reason line for manual, hours, camera and day", () => {
    const tt = (s: string, ...a: string[]) => a.reduce((out, v, i) => out.replace(`{${i}}`, v), s);
    expect(dayNightReasonText({ mode: "night", reason: "manual", camera: false }, prefs, { mode: "night", until: at(22) }, tt)).toBe("手動切換：維持夜間模式到 22:00");
    expect(dayNightReasonText({ mode: "night", reason: "hours", camera: false }, prefs, null, tt)).toBe("現在用夜間音量：在夜間時段（22:00–07:00）");
    expect(dayNightReasonText({ mode: "night", reason: "camera_dark", camera: true }, prefs, null, tt)).toBe("現在用夜間音量：鏡頭量到環境很暗");
    expect(dayNightReasonText({ mode: "day", reason: "day", camera: false }, prefs, null, tt)).toBe("現在用日間音量");
  });

  it("every new page string has English", () => {
    const en = JSON.parse(readFileSync(new URL("../src/messages.en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const source of [...Object.values(VOICE_VOLUME_TEXT.manual), VOICE_VOLUME_TEXT.modeLine.manual_day, VOICE_VOLUME_TEXT.modeLine.manual_night, "這個核心不支援手動切換日夜間模式", "日夜間設定沒有保存：{0}"]) {
      expect(en[source], source).toBeTruthy();
      expect(en[source]).not.toMatch(/\p{Script=Han}/u);
    }
  });
});

// ───────────── DN-3：Pi 深夜關螢幕 ─────────────
import { isScreenState, SCREEN_IDLE_MS, SCREEN_REPORT_MS, SCREEN_STALE_MS, screenWanted } from "../shared/day-night.ts";
import { TerminalDisplay } from "../server/terminal-display.ts";
import { ScreenReporter } from "../src/screen-reporter.ts";

describe("DN-3 screen off late at night", () => {
  it("off only at night, with the setting on, not busy and idle for 5 minutes", () => {
    const on = { screen_off: true };
    expect(SCREEN_IDLE_MS).toBe(300_000);
    expect(screenWanted({ mode: "night", prefs: on, busy: false, idleMs: SCREEN_IDLE_MS })).toBe("off");
    expect(screenWanted({ mode: "night", prefs: on, busy: false, idleMs: SCREEN_IDLE_MS - 1 })).toBe("on");
    expect(screenWanted({ mode: "night", prefs: on, busy: true, idleMs: SCREEN_IDLE_MS * 2 })).toBe("on");
    expect(screenWanted({ mode: "day", prefs: on, busy: false, idleMs: SCREEN_IDLE_MS * 2 })).toBe("on");
    expect(screenWanted({ mode: "night", prefs: { screen_off: false }, busy: false, idleMs: SCREEN_IDLE_MS * 2 })).toBe("on");
    expect(DEFAULT_DAY_NIGHT_PREFS.screen_off).toBe(true);
    expect(parseDayNightPatch({ screen_off: false })).toEqual({ screen_off: false });
    expect(isScreenState("off")).toBe(true);
    expect(isScreenState("dim")).toBe(false);
  });

  it("the page reporter (fake clock): reports changes at once, refreshes every 10 s, and activity or busy wakes the screen", () => {
    let now = at(23);
    const sent: string[] = [];
    const r = new ScreenReporter({ send: async (s) => void sent.push(s), now: () => now });
    const night = { mode: "night" as const, prefs: { screen_off: true, fan_off: false }, busy: false };
    expect(r.update(night)).toBe("on");
    now += SCREEN_REPORT_MS - 1;
    r.update(night);
    expect(sent).toEqual(["on"]);
    now = at(23) + SCREEN_IDLE_MS;
    expect(r.update(night)).toBe("off");
    expect(sent).toEqual(["on", "off"]);
    now += 1_000;
    r.activity();
    expect(r.update(night)).toBe("on");
    now += SCREEN_IDLE_MS;
    expect(r.update({ ...night, busy: true })).toBe("on");
    now += SCREEN_IDLE_MS - 1;
    expect(r.update(night)).toBe("on");
    now += 1;
    expect(r.update(night)).toBe("off");
    expect(sent.at(-1)).toBe("off");
  });

  it("the core keeps the last report per terminal and falls back to on when it is stale or missing", () => {
    let now = 0;
    const d = new TerminalDisplay({ now: () => now });
    expect(d.view("rpi4")).toEqual({ screen: "on", fresh: false, window: null, fan: "auto" });
    d.report("rpi4", "off");
    expect(d.view("rpi4")).toEqual({ screen: "off", fresh: true, window: null, fan: "auto" });
    expect(d.view("other")).toEqual({ screen: "on", fresh: false, window: null, fan: "auto" });
    now = SCREEN_STALE_MS;
    expect(d.view("rpi4")).toEqual({ screen: "on", fresh: false, window: null, fan: "auto" });
  });
});

// ───────────── FAN-1：夜間關 Pi 風扇（George 2026-12-27） ─────────────
import { FAN_GUARD_HIGH_C, FAN_GUARD_LOW_C, FAN_STATUS_STALE_MS, fanWanted, isFanState, isFanTemp, isFanWant, parseDayNightPrefs } from "../shared/day-night.ts";

describe("FAN-1 Pi fan off at night", () => {
  it("the pref defaults to off, validates like the others and old saved data loads the default", () => {
    expect(DEFAULT_DAY_NIGHT_PREFS.fan_off).toBe(false);
    expect(parseDayNightPatch({ fan_off: true })).toEqual({ fan_off: true });
    expect(() => parseDayNightPatch({ fan_off: "on" })).toThrow(DayNightPatchError);
    expect(() => parseDayNightPatch({ fan_off: 1 })).toThrow(DayNightPatchError);
    expect(parseDayNightPrefs({ night_start_h: 23, night_end_h: 6, use_camera: true, night_effects: true, screen_off: true }).fan_off).toBe(false);
    expect(parseDayNightPrefs({ fan_off: "yes" }).fan_off).toBe(false);
    expect(parseDayNightPrefs({ fan_off: true }).fan_off).toBe(true);
  });

  it("an old day-night.json without fan_off loads the default; a saved value survives a reopen", () => {
    writeFileSync(join(root, "day-night.json"), JSON.stringify({ schema_version: 1, prefs: { night_start_h: 23, night_end_h: 6, screen_off: false } }));
    const store = new DayNightSettingsStore({ dir: root, onChange: () => {}, now: () => at(12) });
    expect(store.prefs()).toEqual({ ...prefs, night_start_h: 23, night_end_h: 6, screen_off: false, fan_off: false });
    store.update({ fan_off: true });
    expect(new DayNightSettingsStore({ dir: root, onChange: () => {}, now: () => at(12) }).prefs().fan_off).toBe(true);
  });

  it("the fan decision uses the same night decision as screen-off: hours, camera dark and manual override; night_effects does not matter", () => {
    const george = { ...prefs, night_start_h: 23, night_end_h: 6, fan_off: true };
    const fanAt = (hour: number, p = george, light: "dark" | "bright" | null = null, override: Parameters<typeof decideDayNight>[3] = null) =>
      fanWanted({ mode: decideDayNight(hour, light, p, override, at(hour)).mode, prefs: p });
    expect(fanAt(23)).toBe("off");
    expect(fanAt(3)).toBe("off");
    expect(fanAt(6)).toBe("auto");
    expect(fanAt(14)).toBe("auto");
    expect(fanAt(23, { ...george, fan_off: false })).toBe("auto");
    expect(fanAt(23, { ...george, night_effects: false })).toBe("off");
    expect(fanAt(14, george, "dark")).toBe("off");
    expect(fanAt(14, { ...george, use_camera: false }, "dark")).toBe("auto");
    expect(fanAt(14, george, null, { mode: "night", until: at(23) })).toBe("off");
    expect(fanAt(23, george, null, { mode: "day", until: at(23) + 3_600_000 })).toBe("auto");
    expect(fanAt(14, george, null, { mode: "night", until: at(13) })).toBe("auto");
  });

  it("the page reporter sends the fan with the screen and re-sends at once when only the fan changes", () => {
    let now = at(23);
    const sent: [string, string][] = [];
    const r = new ScreenReporter({ send: async (s, f) => void sent.push([s, f]), now: () => now });
    r.update({ mode: "night", prefs: { screen_off: true, fan_off: true }, busy: false });
    expect(sent).toEqual([["on", "off"]]);
    now += 1_000;
    r.update({ mode: "night", prefs: { screen_off: true, fan_off: false }, busy: false });
    expect(sent.at(-1)).toEqual(["on", "auto"]);
    now += 1_000;
    r.update({ mode: "day", prefs: { screen_off: true, fan_off: true }, busy: false });
    expect(sent.length).toBe(2);
  });

  it("the core relays the page's fan and falls back to auto when the report is stale or missing", () => {
    let now = 0;
    const d = new TerminalDisplay({ now: () => now });
    expect(d.view("rpi4").fan).toBe("auto");
    d.report("rpi4", "on", "off");
    expect(d.view("rpi4")).toEqual({ screen: "on", fresh: true, window: null, fan: "off" });
    d.report("rpi4", "off");
    expect(d.view("rpi4").fan).toBe("auto");
    d.report("rpi4", "on", "off");
    now = SCREEN_STALE_MS;
    expect(d.view("rpi4")).toEqual({ screen: "on", fresh: false, window: null, fan: "auto" });
  });

  it("the fan status from aios-fan: shown while fresh, gone when stale, and only real changes notify", () => {
    let now = 0;
    let changes = 0;
    const d = new TerminalDisplay({ now: () => now, onFanChange: () => changes++ });
    expect(d.fanStatus()).toBeNull();
    d.reportFan("rpi4", "forced_off", 52.3);
    expect(d.fanStatus()).toEqual({ terminal: "rpi4", state: "forced_off", temp_c: 52.3 });
    expect(changes).toBe(1);
    d.reportFan("rpi4", "forced_off", 52.4);
    expect(changes).toBe(1);
    d.reportFan("rpi4", "forced_off", 53.1);
    expect(changes).toBe(2);
    d.reportFan("rpi4", "thermal", 75.2);
    expect(changes).toBe(3);
    now = FAN_STATUS_STALE_MS;
    expect(d.fanStatus()).toBeNull();
  });

  it("boundary checks and the shared thresholds", () => {
    expect(isFanWant("off") && isFanWant("auto") && !isFanWant("on")).toBe(true);
    expect(["forced_off", "auto", "thermal", "unavailable", "error"].every(isFanState) && !isFanState("off")).toBe(true);
    expect(isFanTemp(52.3) && isFanTemp(-5) && !isFanTemp(Number.NaN) && !isFanTemp(151) && !isFanTemp("50")).toBe(true);
    expect([FAN_GUARD_HIGH_C, FAN_GUARD_LOW_C]).toEqual([75, 65]);
    // terminals/rpi4/lib/common.sh（aios-fan）用同樣的門檻（毫度）。
    const script = readFileSync(new URL("../../../terminals/rpi4/lib/common.sh", import.meta.url), "utf8");
    expect(script).toContain(`readonly FAN_GUARD_HIGH_MC=${FAN_GUARD_HIGH_C * 1000}`);
    expect(script).toContain(`readonly FAN_GUARD_LOW_MC=${FAN_GUARD_LOW_C * 1000}`);
  });
});
