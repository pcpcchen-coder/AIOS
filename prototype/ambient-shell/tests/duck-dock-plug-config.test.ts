import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DOCK_PLUG_DEFAULTS } from "../server/duck/dock-plug.ts";
import { DOCK_PLUG_REFRESH_DEFAULTS } from "../server/duck/dock-plug-monitor.ts";
import { DOCK_PLUG_CONFIG_FILE, loadDockPlugConfig, parseDockPlugConfig } from "../server/duck/dock-plug-config.ts";

// 驗證層級：單元測試。設備 ID 用合成的 test_plug_id，不是真的設備。

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("dock-plug.json", () => {
  it("沒有檔案：沒有設備 ID、用預設值", () => {
    const dir = mkdtempSync(join(tmpdir(), "duck-plug-cfg-"));
    dirs.push(dir);
    expect(loadDockPlugConfig(dir)).toMatchObject({ ok: true, exists: false, config: { deviceId: null, settings: DOCK_PLUG_DEFAULTS, refresh: DOCK_PLUG_REFRESH_DEFAULTS } });
  });

  it("讀設備 ID 與覆寫的門檻", () => {
    const dir = mkdtempSync(join(tmpdir(), "duck-plug-cfg-"));
    dirs.push(dir);
    mkdirSync(join(dir, "duck"));
    writeFileSync(join(dir, DOCK_PLUG_CONFIG_FILE), JSON.stringify({ device_id: "test_plug_id", drawing_min_w: 3, valid_s: { cloud: 600 }, max_refresh_per_day: 200, window_max_refresh: { lan: 0 } }));
    const r = loadDockPlugConfig(dir);
    expect(r.ok && r.config.deviceId).toBe("test_plug_id");
    expect(r.ok && r.config.settings.drawingMinW).toBe(3);
    expect(r.ok && r.config.settings.validS).toEqual({ lan: 90, cloud: 600 });
    expect(r.ok && r.config.refresh.maxRefreshPerDay).toBe(200);
    expect(r.ok && r.config.refresh.windowMaxRefresh).toEqual({ lan: 0, cloud: 8 });
  });

  it("不合理的值整份拒絕，不默默改成別的數字", () => {
    expect(parseDockPlugConfig({ valid_s: { lan: 5 } })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ valid_s: { cloud: 3600 } })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ drawing_min_w: 1, idle_max_w: 2 })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ foreign_load_w: 2 })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ consecutive: 1.5 })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ window_max_refresh: { lan: 1.5 } })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ window_max_refresh: { cloud: 21 } })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ device_id: "has space" })).toMatchObject({ ok: false });
    for (const id of [".", "..", "..."]) expect(parseDockPlugConfig({ device_id: id })).toMatchObject({ ok: false });
    expect(parseDockPlugConfig({ device_id: "a.b" })).toMatchObject({ ok: true });
    expect(parseDockPlugConfig({ token: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("token") });
    expect(parseDockPlugConfig([])).toMatchObject({ ok: false });
  });

  it("壞掉的 JSON 回 error", () => {
    const dir = mkdtempSync(join(tmpdir(), "duck-plug-cfg-"));
    dirs.push(dir);
    mkdirSync(join(dir, "duck"));
    writeFileSync(join(dir, DOCK_PLUG_CONFIG_FILE), "{");
    expect(loadDockPlugConfig(dir)).toMatchObject({ ok: false });
  });

  it("補讀間隔固定 15 s，不能設更短（中控的限制）", () => {
    const r = parseDockPlugConfig({});
    expect(r.ok && r.config.refresh.minRefreshGapS).toBe(15);
  });
});
