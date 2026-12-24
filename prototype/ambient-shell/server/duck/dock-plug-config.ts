import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DOCK_PLUG_DEFAULTS, type DockPlugSettings } from "./dock-plug.ts";
import { DOCK_PLUG_REFRESH_DEFAULTS, type DockPlugRefreshSettings } from "./dock-plug-monitor.ts";

// 充電座插座的本機設定（ADR-0033）：<configDir>/duck/dock-plug.json。只在這台 Nous 上，不進 repo。
// 旗標是環境變數 NOUS_DUCK_DOCK_PLUG=on（預設關）；這個檔放「哪一台設備」與暫定門檻（全部可省略，省略時用預設值）。
//
//   {
//     "device_id": "<中控裡那顆插座的設備 ID>",
//     "drawing_min_w": 2.0, "idle_max_w": 1.0, "foreign_load_w": 20,
//     "consecutive": 2, "between_hold_s": 60,
//     "valid_s": { "lan": 90, "cloud": 360 },
//     "confirm_window_s": { "lan": 60, "cloud": 120 },
//     "window_max_refresh": { "lan": 4, "cloud": 8 }, "cloud_charging_refresh_s": 35,
//     "suspend_s": 1800, "max_refresh_per_day": 1000
//   }
//
// 數字全部暫定、未量測。不合理的值整份拒絕（回 error），不默默改成別的數字。

export const DOCK_PLUG_CONFIG_FILE = join("duck", "dock-plug.json");

export interface DockPlugConfig {
  deviceId: string | null;
  settings: DockPlugSettings;
  refresh: DockPlugRefreshSettings;
}

export type DockPlugConfigResult = { ok: true; config: DockPlugConfig; file: string; exists: boolean } | { ok: false; error: string; file: string };

const DEVICE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function loadDockPlugConfig(configDir: string): DockPlugConfigResult {
  const file = join(configDir, DOCK_PLUG_CONFIG_FILE);
  if (!existsSync(file)) return { ok: true, file, exists: false, config: { deviceId: null, settings: DOCK_PLUG_DEFAULTS, refresh: DOCK_PLUG_REFRESH_DEFAULTS } };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { ok: false, file, error: "dock-plug.json 不是合法的 JSON" };
  }
  const parsed = parseDockPlugConfig(raw);
  return parsed.ok ? { ok: true, file, exists: true, config: parsed.config } : { ok: false, file, error: parsed.error };
}

export function parseDockPlugConfig(raw: unknown): { ok: true; config: DockPlugConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "dock-plug.json 要是一個物件" };
  const r = raw as Record<string, unknown>;
  const known = new Set(["device_id", "drawing_min_w", "idle_max_w", "foreign_load_w", "consecutive", "between_hold_s", "valid_s", "confirm_window_s", "window_max_refresh", "cloud_charging_refresh_s", "suspend_s", "max_refresh_per_day"]);
  const extra = Object.keys(r).filter((k) => !known.has(k));
  if (extra.length) return { ok: false, error: `dock-plug.json 有不認得的欄位：${extra.join("、")}` };

  let deviceId: string | null = null;
  if (r.device_id !== undefined && r.device_id !== null) {
    if (typeof r.device_id !== "string" || !DEVICE_ID.test(r.device_id)) return { ok: false, error: "device_id 要是 1～128 個英數字、底線、點、冒號或連字號" };
    deviceId = r.device_id;
  }
  const errors: string[] = [];
  const number = (key: string, fallback: number, min: number, max: number, integer = false): number => {
    const v = r[key];
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) {
      errors.push(`${key} 要在 ${min}～${max}${integer ? " 的整數" : ""}`);
      return fallback;
    }
    return v;
  };
  const pair = (key: string, fallback: { lan: number; cloud: number }, min: number, max: number, integer = false): { lan: number; cloud: number } => {
    const v = r[key];
    if (v === undefined) return fallback;
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      errors.push(`${key} 要是 { "lan": 數字, "cloud": 數字 }`);
      return fallback;
    }
    const p = v as Record<string, unknown>;
    const one = (k: "lan" | "cloud") => {
      const x = p[k];
      if (x === undefined) return fallback[k];
      if (typeof x !== "number" || !Number.isFinite(x) || x < min || x > max || (integer && !Number.isInteger(x))) {
        errors.push(`${key}.${k} 要在 ${min}～${max}${integer ? " 的整數" : ""}`);
        return fallback[k];
      }
      return x;
    };
    return { lan: one("lan"), cloud: one("cloud") };
  };
  const d = DOCK_PLUG_DEFAULTS;
  const f = DOCK_PLUG_REFRESH_DEFAULTS;
  const settings: DockPlugSettings = {
    drawingMinW: number("drawing_min_w", d.drawingMinW, 0.1, 15),
    idleMaxW: number("idle_max_w", d.idleMaxW, 0, 15),
    foreignLoadW: number("foreign_load_w", d.foreignLoadW, 5, 3_000),
    consecutive: number("consecutive", d.consecutive, 1, 10, true),
    betweenHoldS: number("between_hold_s", d.betweenHoldS, 0, 900),
    // duck-link schema：valid_s 10～900。
    validS: pair("valid_s", d.validS, 10, 900),
  };
  const refresh: DockPlugRefreshSettings = {
    confirmWindowS: pair("confirm_window_s", f.confirmWindowS, 15, 900),
    windowMaxRefresh: pair("window_max_refresh", f.windowMaxRefresh, 0, 20, true),
    windowFirstRefreshS: f.windowFirstRefreshS,
    // 中控限制手動雲端查詢至少隔 15 s，不給設更短。
    minRefreshGapS: f.minRefreshGapS,
    cloudChargingRefreshS: number("cloud_charging_refresh_s", f.cloudChargingRefreshS, 15, 3_600),
    suspendS: number("suspend_s", f.suspendS, 60, 86_400),
    maxRefreshPerDay: number("max_refresh_per_day", f.maxRefreshPerDay, 0, 10_000, true),
  };
  if (settings.idleMaxW > settings.drawingMinW) errors.push("idle_max_w 不能大於 drawing_min_w");
  if (settings.foreignLoadW <= settings.drawingMinW) errors.push("foreign_load_w 要大於 drawing_min_w");
  if (errors.length) return { ok: false, error: errors.join("；") };
  return { ok: true, config: { deviceId, settings, refresh } };
}
