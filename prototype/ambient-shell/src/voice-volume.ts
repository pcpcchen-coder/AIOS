import { clockText, DEFAULT_DAY_NIGHT_PREFS, DEFAULT_LUMA_THRESHOLDS, parseLumaThresholds, validLumaThresholds, type LumaThresholds, NIGHT_VOLUME_DEFAULT, parseDayNightPrefs, type DayNightDecision, type DayNightMode, type DayNightOverride, type DayNightPrefs } from "../shared/day-night.ts";
import { clampVoiceVolume, nextVoiceVolume, VOICE_VOLUME_DEFAULT, type VoiceVolumeOutcome, type VoiceVolumeRequest } from "../shared/voice-volume.ts";

// VOL-1：對話音量的頁面狀態（shared/voice-volume.ts 是規則）。播放 AI 語音的元素（兩條即時語音路徑）向這裡登記，
// 改音量時立即套用到正在播的元素；值存在這個頁面的 localStorage，每台裝置各自保存，不送核心。
// VOL-2：分日間與夜間兩個音量（shared/day-night.ts 決定現在是哪一個）。日間沿用 VOL-1 的鍵，所以舊值不必遷移。

export const VOICE_VOLUME_KEY = "nous.voice-volume.v1";
export const NIGHT_VOLUME_KEY = "nous.voice-volume.night.v1";
export const DAY_NIGHT_KEY = "nous.day-night.v1";
/** LUX-1：鏡頭亮暗門檻（每台裝置各自保存）。 */
export const LUMA_THRESHOLDS_KEY = "nous.light-thresholds.v1";

/** 設定頁的文字（原文；畫面上經 t() 翻譯，英文在 src/messages.en.json）。 */
export const VOICE_VOLUME_TEXT = {
  title: "這台裝置的對話音量",
  current: "目前 {0}",
  down: "小聲一點",
  up: "大聲一點",
  reset: "恢復預設",
  note: "只調即時語音中 Nous 說話的聲音，最大就是系統音量；即時語音中也可以說「你講話大聲一點」「音量 60」。語音模式的系統朗讀、提示音與系統音量不變。",
  day: "日間音量",
  night: "夜間音量",
  inUse: "使用中",
  /** 右上角時鐘下方的圖示文字（VOL-2；George 2026-11-07）。 */
  badge: { day: "日間模式", night: "夜間模式" },
  modeLine: {
    day: "現在用日間音量",
    hours: "現在用夜間音量：在夜間時段（{0}:00–{1}:00）",
    camera_dark: "現在用夜間音量：鏡頭量到環境很暗",
    /** DN-2：手動切換（維持到幾點）。 */
    manual_day: "手動切換：維持日間模式到 {0}",
    manual_night: "手動切換：維持夜間模式到 {0}",
  },
  /** DN-2：手動切換（設定頁的按鈕；Mac 選單列 desktop/settings-menu.mjs 有同一份，測試核對）。 */
  manual: {
    title: "手動切換（所有畫面共用）",
    auto: "自動",
    day: "現在是白天",
    night: "切到夜間",
    tonightDay: "今晚維持日間",
    note: "「現在是白天」「切到夜間」維持到下一次時段交界；「今晚維持日間」維持到今晚夜間時段結束。到時自動回到依時段與鏡頭判斷。也可以在即時語音說「切到夜間模式」「現在是白天」「今晚維持日間」「恢復自動」。",
    failed: "日夜間設定沒有保存：{0}",
    group: "日夜間模式",
    autoLine: "自動：依夜間時段 {0}:00–{1}:00 與各裝置的鏡頭",
  },
  /** DN-1：夜間模式一併套用的行為（George 2026-11-08）。 */
  effects: "夜間一併調暗畫面、靜音處理中音效、暫停回憶",
  effectsNote: "夜間模式時整個畫面約 3 秒漸暗、處理中的提示音不出聲（電子腦的樣子照常）、回憶模式不播放。關閉就只換對話音量。",
  effectsLine: "已調暗畫面、處理中音效靜音、回憶暫停",
  /** DN-3：Pi 深夜關螢幕（George 2026-11-08）。 */
  screenOff: "Pi 夜間閒置 5 分鐘關螢幕",
  screenOffNote: "夜間模式時，Pi 等終端機 5 分鐘沒人碰、也沒有對話或任務，就關掉螢幕；碰一下螢幕、按鍵或喚醒 Nous 就亮回來（叫醒螢幕的那一下不算點擊）。需要 Pi 套件的 aios-display；Mac 視窗不受影響。所有畫面共用。",
  /** FAN-1：夜間關 Pi 風扇（George 2026-12-27）。 */
  fanOff: "夜間關閉 Pi 風扇",
  fanOffNote: "夜間模式時關掉 Pi 4 官方機殼風扇；SoC 溫度達 {0} °C 時，aios-fan 讓風扇轉到降至 {1} °C 以下再關。白天或關閉這個選項時，風扇和平常一樣由系統依溫度控制。需要 Pi 套件的 aios-fan；Pi 讀不到核心或服務停止時交還系統控制，風扇先轉起來，之後由系統依溫度決定何時停。所有畫面共用。",
  fanStatus: {
    forced_off: "夜間已關閉風扇（{0}）",
    thermal: "溫度保護：風扇轉動中，降到 {1} °C 以下再關（{0}）",
    auto: "風扇由系統依溫度控制（{0}）",
    unavailable: "這台 Pi 找不到風扇（沒有 gpio-fan 冷卻裝置），風扇維持原樣",
    error: "找到 Pi 的風扇，但 aios-fan 控制不了（不能寫入或寫入沒有生效），所以不控制，交給系統依溫度控制；原因看 Pi 上的 aios-doctor 或 aios-fan 紀錄",
    none: "還沒有收到 Pi 的風扇回報（需要 Pi 套件的 aios-fan），不知道風扇現在的狀態",
    unknownTemp: "溫度不明",
  },
  hoursStart: "夜間開始",
  hoursEnd: "夜間結束",
  hoursNote: "開始和結束選同一個整點就沒有夜間時段。",
  camera: "用鏡頭亮度判斷",
  cameraNote: "鏡頭有開時每 30 秒量一次畫面的平均亮度（只留一個數字，不保存影像）；連續 1 分鐘都很暗就用夜間音量。鏡頭會自動曝光，晚上開著燈仍會亮，所以夜間時段內一律用夜間音量。",
  light: {
    unknown: "鏡頭亮度：—（鏡頭沒開或還沒量到，只看時段）",
    off: "鏡頭亮度：不使用（只看時段）",
    reading: "鏡頭亮度：{0}（{1}）",
    dark: "暗",
    bright: "亮",
    middle: "介於中間",
  },
  /** LUX-1（George 2026-11-09）：亮暗門檻。 */
  thresholds: {
    dark: "低於這個值算暗",
    bright: "高於這個值算亮",
    reset: "門檻恢復預設（{0}／{1}）",
    note: "數字是鏡頭畫面的平均亮度（0–255）。先看上面的「鏡頭亮度」讀數：開燈與關燈各記一個數字，把「算暗」設在關燈值之上、「算亮」設在開燈值之下，中間留一段不切換。只存在這台裝置。",
  },
} as const;

type VolumeStorage = Pick<Storage, "getItem" | "setItem">;

function pageStorage(): VolumeStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function loadNumber(storage: VolumeStorage | null, key: string, fallback: number): number {
  try {
    const saved = storage?.getItem(key);
    if (saved !== null && saved !== undefined && saved.trim() !== "" && Number.isFinite(Number(saved))) return clampVoiceVolume(Number(saved));
  } catch {}
  return fallback;
}

export function loadVoiceVolume(storage: VolumeStorage | null = pageStorage()): number {
  return loadNumber(storage, VOICE_VOLUME_KEY, VOICE_VOLUME_DEFAULT);
}

export function loadNightVolume(storage: VolumeStorage | null = pageStorage()): number {
  return loadNumber(storage, NIGHT_VOLUME_KEY, NIGHT_VOLUME_DEFAULT);
}

export function loadDayNightPrefs(storage: VolumeStorage | null = pageStorage()): DayNightPrefs {
  try {
    const saved = storage?.getItem(DAY_NIGHT_KEY);
    if (saved) return parseDayNightPrefs(JSON.parse(saved));
  } catch {}
  return { ...DEFAULT_DAY_NIGHT_PREFS };
}

function save(storage: VolumeStorage | null, key: string, value: string): boolean {
  try {
    storage?.setItem(key, value);
    return !!storage;
  } catch {
    return false;
  }
}

/** 保存失敗（無痕、封鎖儲存）只影響下次開啟，這次仍照設定播放。 */
export function saveVoiceVolume(volume: number, storage: VolumeStorage | null = pageStorage()): boolean {
  return save(storage, VOICE_VOLUME_KEY, String(clampVoiceVolume(volume)));
}

/** 能調音量的播放元素（HTMLMediaElement 的子集，方便測試）。 */
export interface VolumeTarget {
  volume: number;
}

export interface VoiceVolumeChangeResult {
  outcome: VoiceVolumeOutcome;
  /** 調的是哪一個時段的音量。 */
  period: DayNightMode;
  /** 現在用的是哪一個。 */
  active: DayNightMode;
}

export class VoiceVolume {
  private readonly volumes: Record<DayNightMode, number>;
  private decision: DayNightDecision = { mode: "day", reason: "day", camera: false };
  private prefsValue: DayNightPrefs;
  private readonly targets = new Set<VolumeTarget>();
  private readonly listeners = new Set<(volume: number) => void>();

  constructor(private readonly storage: VolumeStorage | null = pageStorage()) {
    this.volumes = { day: loadVoiceVolume(storage), night: loadNightVolume(storage) };
    this.prefsValue = loadDayNightPrefs(storage);
  }

  /** 現在播放用的音量（依日間／夜間）。 */
  get current(): number {
    return this.volumes[this.decision.mode];
  }

  get mode(): DayNightDecision {
    return this.decision;
  }

  get prefs(): DayNightPrefs {
    return this.prefsValue;
  }

  volumeFor(period: DayNightMode): number {
    return this.volumes[period];
  }

  /** 播放元素開始播放時登記（立即套用目前音量）；回傳的函式在停止播放時呼叫。 */
  attach(target: VolumeTarget): () => void {
    this.targets.add(target);
    target.volume = this.current / 100;
    return () => this.targets.delete(target);
  }

  /** 依請求調整（語音工具與設定頁共用）；沒指定時段就調現在用的那一個。成功就保存，並套用到正在播的元素。 */
  change(request: VoiceVolumeRequest): VoiceVolumeChangeResult {
    const period = request.period ?? this.decision.mode;
    const outcome = nextVoiceVolume(this.volumes[period], request, period === "night" ? NIGHT_VOLUME_DEFAULT : VOICE_VOLUME_DEFAULT);
    if (outcome.ok) {
      this.volumes[period] = outcome.volume;
      save(this.storage, period === "night" ? NIGHT_VOLUME_KEY : VOICE_VOLUME_KEY, String(outcome.volume));
      this.applyTargets();
    }
    return { outcome, period, active: this.decision.mode };
  }

  /** VOL-1 的介面：調現在用的那一個。 */
  apply(request: VoiceVolumeRequest): VoiceVolumeOutcome {
    return this.change(request).outcome;
  }

  /** 直接設定現在用的那一個。 */
  set(volume: number): void {
    this.change({ level: volume });
  }

  /** 日間／夜間的判斷改變：換成那一個音量（正在播的元素立即套用）。 */
  setMode(decision: DayNightDecision): void {
    const changed = decision.mode !== this.decision.mode;
    this.decision = decision;
    if (changed) this.applyTargets();
  }

  setPrefs(patch: Partial<DayNightPrefs>): DayNightPrefs {
    this.prefsValue = parseDayNightPrefs({ ...this.prefsValue, ...patch });
    save(this.storage, DAY_NIGHT_KEY, JSON.stringify(this.prefsValue));
    return this.prefsValue;
  }

  onChange(listener: (volume: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private applyTargets(): void {
    for (const target of this.targets) target.volume = this.current / 100;
    for (const listener of this.listeners) listener(this.current);
  }
}

/** 頁面共用的一份。 */
export const voiceVolume = new VoiceVolume();

/** DN-2：一行說明現在是哪個模式與原因（右上角 title 與設定頁共用；文字經 t() 翻譯）。 */
export function dayNightReasonText(
  decision: DayNightDecision,
  prefs: Pick<DayNightPrefs, "night_start_h" | "night_end_h">,
  override: DayNightOverride | null,
  t: (source: string, ...args: string[]) => string,
): string {
  const pad = (h: number) => String(h).padStart(2, "0");
  if (decision.reason === "manual" && override) return t(decision.mode === "night" ? VOICE_VOLUME_TEXT.modeLine.manual_night : VOICE_VOLUME_TEXT.modeLine.manual_day, clockText(override.until));
  if (decision.reason === "hours") return t(VOICE_VOLUME_TEXT.modeLine.hours, pad(prefs.night_start_h), pad(prefs.night_end_h));
  if (decision.reason === "camera_dark") return t(VOICE_VOLUME_TEXT.modeLine.camera_dark);
  return t(VOICE_VOLUME_TEXT.modeLine.day);
}

/** LUX-1：這台裝置的鏡頭亮暗門檻（不合法或讀不到時用預設）。 */
export function loadLumaThresholds(storage: VolumeStorage | null = pageStorage()): LumaThresholds {
  try {
    const saved = storage?.getItem(LUMA_THRESHOLDS_KEY);
    if (saved) return parseLumaThresholds(JSON.parse(saved));
  } catch {}
  return { ...DEFAULT_LUMA_THRESHOLDS };
}

/** 保存（不合法時丟錯，不保存）。 */
export function saveLumaThresholds(value: LumaThresholds, storage: VolumeStorage | null = pageStorage()): LumaThresholds {
  if (!validLumaThresholds(value)) throw new Error("門檻不合法：算暗要比算亮至少低 5");
  try { storage?.setItem(LUMA_THRESHOLDS_KEY, JSON.stringify(value)); } catch {}
  return { dark: value.dark, bright: value.bright };
}
