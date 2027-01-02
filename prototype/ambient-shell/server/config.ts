import { DEFAULT_DUCK_TERMINAL, DEFAULT_DUCK_WAKE_SILENCE_S, DUCK_WAKE_SILENCE_MAX_S, DUCK_WAKE_SILENCE_MIN_S, isDuckWakeSilence } from "../shared/duck-terminal.ts";
import { isTerminalId } from "../shared/terminal.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExecutorMode } from "../shared/types.ts";
import { DEFAULT_CAMERA_PREFS, type CameraSettings } from "../shared/sense.ts";
import { DEFAULT_MAX_CONCURRENT } from "./runner.ts";
import { DEFAULT_SOLOIST_PORT, parseSoloistPort } from "./integrations/adapters/spotify-soloist.ts";
import { parseGogPath, parseMailSelf } from "./integrations/adapters/gmail-gog.ts";
import { parseLgtvBroadcast, parseLgtvHost, parseLgtvMac, parseYoutubeKey } from "./lgtv/config.ts";
import { pairingFile } from "./lgtv/store.ts";
import { parseCalendarTimeZone, parseGogAccount } from "./integrations/adapters/google-calendar.ts";
import { DEFAULT_LIVE_VOICE, isLiveVoice, LIVE_VOICES, ROUTE_PREFERENCES, type LiveVoiceId, type RoutePreference } from "../shared/realtime-route.ts";

export interface Config {
  port: number;
  devPort: number;
  /** NOUS_PROVIDER（或舊的 NOUS_EXECUTOR）指定的預設引擎；畫面上切換後以保存的選擇為準。 */
  preferred: ExecutorMode | null;
  apiKey: string | null;
  model: string | null;
  modelFamily: string;
  fallbacks: boolean;
  /** ChatGPT 模型 slug；未設定時取帳號模型清單第一個。 */
  chatgptModel: string | null;
  /** 憑證與設定目錄（預設 ~/.config/nous），不放在 repo 內。 */
  configDir: string;
  /** MEMO-1 回憶模式的本機資料夾（NOUS_MEMORIES_DIR，預設 <configDir>/memories/library）；只從這裡來，不接受 HTTP 指定。 */
  memoriesDir: string;
  /**
   * MEMO-2 Google 相簿：gog 的路徑（NOUS_GOG_PATH）與帳號（NOUS_GOG_ACCOUNT，沒有時 NOUS_MAIL_SELF）。不綁 NOUS_AIL。
   * 設定值格式不對時不讓核心啟動失敗：invalid 帶原因（設定頁顯示為不可用的原因）。
   */
  memoriesGoogle: { gogPath: string | null; account: string | null; invalid: string | null };
  /** Sign in with ChatGPT 的 loopback 回呼埠。 */
  oauthPort: number;
  maxConcurrent: number;
  /** 即時語音模式用的 OpenAI API key（OPENAI_API_KEY）；只留在本機核心。 */
  openaiApiKey: string | null;
  realtimeModel: string;
  realtimeVoice: string;
  /** 即時語音路徑偏好的預設（NOUS_REALTIME_ROUTE：auto、live、api_key）；設定畫面與選單改過後以 realtime.json 為準。 */
  realtimeRoute: RoutePreference;
  /**
   * MEM-3：記憶的放行旗標（NOUS_MEMORY_ROUTES，逗號分隔：live、api_key、task）。API key 即時語音的記憶預設關閉，列出 api_key 才打開
   * （Mac gate 通過後才改預設）；live 維持 MEM-2 的現狀（一律放行），這個旗標不能關掉它。
   * MEM-4a：task＝背景任務自動帶記憶（受保護交辦）；預設關閉，關閉時交辦和 M15 一樣。
   * MEM-5a：suggest＝記憶建議；MEM-5b：work_summary＝工作決定連到任務。兩者都預設關閉。
   * DUCK-MEM-1：duck＝沒有畫面的鴨子終端頁面（NOUS_DUCK_TERMINAL）上，記憶的結果一律用語音照實說（記不了、失敗、確認沒被採用、
   * 超時），不叫使用者看畫面；記憶沒開或沒有記憶層時，模型不能說「記住了」，說了核心念更正。
   * 2027-01-01 起 NOUS_DUCK=on 時預設打開，不必列在這裡（使用者決定）；NOUS_DUCK_MEMORY=off 關掉。NOUS_DUCK 沒開時照舊沒有作用。
   */
  memoryRoutes: { api_key: boolean; task: boolean; suggest: boolean; work_summary: boolean; duck: boolean };
  /** ChatGPT 方案路徑的模型（NOUS_LIVE_MODEL）：一定顯示；只有明確設定時才送出（send）。 */
  liveModel: { display: string; send: string | null };
  /** ChatGPT 方案路徑的聲音預設（NOUS_LIVE_VOICE，Codex 的聲音清單）。 */
  liveVoice: LiveVoiceId;
  /** ChatGPT 方案路徑上替語音模型執行工具的模型（NOUS_LIVE_AGENT_MODEL）；未設定時查 Codex 模型清單。 */
  liveAgentModel: string | null;
  /**
   * F7（ID-02 Mac 2026-10-31）：ChatGPT 方案路徑手掌停止後，這一輪的交辦結果改用 commentary（不念）送回
   * （NOUS_PALM_QUIET_DELEGATION=on）。預設關閉：只靜音，交辦照常以 speakable 結束——docs/validation/live-voice-2026-10-23.md
   * 的結論是每個交辦都以 speakable 結束，只用 commentary 結束交辦沒有在上游驗證過（可能讓上游以為交辦沒完成）。Mac 驗證後才改預設。
   */
  palmQuietDelegation: boolean;
  /**
   * F2／F10：本機開口偵測的 RMS 門檻（NOUS_EARLY_SPEECH_RMS，0.005–0.3）。未設定時 null＝頁面用 src/early-speech.ts 的預設（未校準）。
   */
  earlySpeechRms: number | null;
  /**
   * 查 Codex 模型清單時帶的 client_version（NOUS_CODEX_CLIENT_VERSION）。Codex 只列出支援這個版本的模型，
   * 帶 Nous 自己的版本（0.1.0）會拿到空清單，所以預設用和 OpenClaw 相同的 Codex 版本號。
   */
  codexClientVersion: string;
  /** Nous 自己的版本（package.json），只用在 User-Agent。 */
  nousVersion: string;
  /** 上網查詢用的模型（NOUS_SEARCH_MODEL），經 OPENAI_API_KEY 呼叫 Responses API 的 web_search。 */
  searchModel: string;
  /** 上網查詢的大致位置（NOUS_SEARCH_COUNTRY、NOUS_SEARCH_TIMEZONE）。 */
  searchCountry: string;
  searchTimezone: string;
  /** 掛到即時語音的遠端 MCP 伺服器（NOUS_REALTIME_MCP，JSON 陣列）。 */
  realtimeMcp: McpServerConfig[];
  /** 背景任務是否開放上網搜尋（NOUS_TASK_WEB_SEARCH，預設 on）。 */
  taskWebSearch: boolean;
  /** Claude 背景任務使用的 web search 工具版本（NOUS_CLAUDE_WEB_SEARCH）。 */
  claudeWebSearchTool: string;
  /** 雙目鏡頭（docs/11）：安裝設定與使用者設定的預設；使用者改過的值由 CameraSettingsStore 疊上去。 */
  camera: CameraSettings;
  /** 武陵居中控（docs/12）：SMARTHOME_URL、SMARTHOME_TOKEN；權杖只留在本機核心。 */
  smarthomeUrl: string | null;
  smarthomeToken: string | null;
  /**
   * WK-01a：常駐喚醒聆聽的功能旗標（NOUS_WAKE=on，預設關閉）。關閉時沒有 /api/settings/wake、settings 沒有 wake 欄位、
   * /wake-runtime/ 一律 404、頁面不載入 src/audio；開啟只代表「可以在選單列打開」，偏好預設仍是關閉（docs/17 §5.1）。
   */
  wake: boolean;
  /**
   * AIL-1（docs/18）：App Integration Layer 的功能旗標（NOUS_AIL=on，預設關閉）與啟用的 Adapter（NOUS_AIL_SERVICES，逗號分隔，例如 mock）。
   * 關閉時不建立 Registry：工具表、說明、/api/settings 與 HTTP 路由都和加入整合層之前相同。
   */
  ail: { enabled: boolean; services: string[]; soloistPort: number; vcr?: { mode: "fake" | "mac"; dir: string }; mail?: { self: string | null; gogPath: string | null }; calendar?: { account: string | null; gogPath: string | null; timeZone: string }; tv?: { host: string | null; mac: string | null; broadcast: string | null; pairingFile: string; youtubeApiKey?: string | null } };
  /**
   * DUCK-1：鴨子（Nous Duck，會動的終端）的 duck-link 端點（NOUS_DUCK=on，預設關閉）。關閉時不建立 hub、不掛 WebSocket 升級，
   * duck adapter 不註冊（就算列在 NOUS_AIL_SERVICES），工作階段的觀察點不接：行為和加入之前相同。
   */
  duck: { enabled: boolean; /** DUCK-2：鴨子終端頁面的終端 ID（NOUS_DUCK_TERMINAL，預設 duck）。 */ terminal: string; /** 鴨子喚醒後等使用者開口幾秒（NOUS_DUCK_WAKE_SILENCE_S，預設 10）。 */ wakeSilenceS: number; /** ADR-0033：讀充電座智慧插座的功率、告訴鴨子有沒有在充電（NOUS_DUCK_DOCK_PLUG=on，預設關；NOUS_DUCK 沒開時沒有作用）。 */ dockPlug: boolean; /** ADR-0036：鴨子自己判斷要做什麼的影子模式（NOUS_DUCK_AUTONOMY=shadow，預設 off；NOUS_DUCK 沒開時沒有作用）。 */ autonomy: "off" | "shadow"; /** ADR-0036 階段 1：鴨子自己轉頭、換表情、做動作（NOUS_DUCK_AUTONOMY_ACT=on，預設關；和影子模式同時打開時只跑影子模式）。 */ autonomyAct: boolean; /** ADR-0035：叫人起床的預約（NOUS_DUCK_ERRANDS=on，預設關；NOUS_DUCK 沒開時沒有作用）。 */ errands: boolean; /** ADR-0036 §3.4：只播不收（NOUS_DUCK_SPEAK_ONLY=trial，預設 off；NOUS_DUCK 沒開時沒有作用）。trial 只開試播。 */ speakOnly: "off" | "trial"; /** ADR-0004：請鴨子拍一張、送雲端看圖（NOUS_DUCK_SEE，預設關）。 */ see: boolean; /** 開關鴨子身上的燈（NOUS_DUCK_LIGHT，預設關；NOUS_DUCK 沒開時沒有作用）。 */ light: boolean; /** 鴨子電量過低的 Mac 通知（NOUS_DUCK_POWER_NOTIFY，預設關；NOUS_DUCK 沒開時沒有作用）。 */ powerNotify: boolean };
}

/** OpenAI Realtime 的 mcp 工具設定；require_approval 預設 always，外部動作要在畫面上確認。 */
export interface McpServerConfig {
  server_label: string;
  server_url: string;
  server_description?: string;
  authorization?: string;
  allowed_tools?: string[];
  require_approval: "always" | "never";
}

const PROVIDERS: readonly ExecutorMode[] = ["claude", "chatgpt", "mock"];

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const raw = (env.NOUS_PROVIDER ?? env.NOUS_EXECUTOR)?.trim().toLowerCase() || null;
  if (raw && !PROVIDERS.includes(raw as ExecutorMode)) {
    throw new Error(`NOUS_PROVIDER 只能是 claude、chatgpt 或 mock，收到 "${raw}"`);
  }
  const apiKey = env.ANTHROPIC_API_KEY?.trim() || null;
  if (raw === "claude" && !apiKey) throw new Error("NOUS_PROVIDER=claude 需要設定 ANTHROPIC_API_KEY");

  return {
    port: intOr(env.PORT, 8787),
    devPort: intOr(env.NOUS_DEV_PORT, 5173),
    preferred: raw as ExecutorMode | null,
    apiKey,
    model: env.NOUS_MODEL?.trim() || null,
    modelFamily: env.NOUS_MODEL_FAMILY?.trim() || "opus",
    fallbacks: (env.NOUS_FALLBACKS ?? "on").trim().toLowerCase() !== "off",
    chatgptModel: env.NOUS_CHATGPT_MODEL?.trim() || null,
    configDir: env.NOUS_CONFIG_DIR?.trim() || join(homedir(), ".config", "nous"),
    memoriesDir: env.NOUS_MEMORIES_DIR?.trim() || join(env.NOUS_CONFIG_DIR?.trim() || join(homedir(), ".config", "nous"), "memories", "library"),
    memoriesGoogle: parseMemoriesGoogle(env.NOUS_GOG_PATH, env.NOUS_GOG_ACCOUNT, env.NOUS_MAIL_SELF),
    oauthPort: intOr(env.NOUS_OAUTH_PORT, 1455),
    maxConcurrent: Math.max(1, intOr(env.NOUS_MAX_CONCURRENT, DEFAULT_MAX_CONCURRENT)),
    openaiApiKey: env.OPENAI_API_KEY?.trim() || null,
    realtimeModel: env.NOUS_REALTIME_MODEL?.trim() || "gpt-realtime",
    realtimeVoice: env.NOUS_REALTIME_VOICE?.trim() || "marin",
    realtimeRoute: parseRoute(env.NOUS_REALTIME_ROUTE),
    memoryRoutes: withDuckMemory(parseMemoryRoutes(env.NOUS_MEMORY_ROUTES), (env.NOUS_DUCK ?? "off").trim().toLowerCase() === "on", env.NOUS_DUCK_MEMORY),
    liveModel: { display: env.NOUS_LIVE_MODEL?.trim() || "gpt-live-1-codex", send: env.NOUS_LIVE_MODEL?.trim() || null },
    liveVoice: parseLiveVoice(env.NOUS_LIVE_VOICE),
    liveAgentModel: env.NOUS_LIVE_AGENT_MODEL?.trim() || null,
    palmQuietDelegation: ["on", "1", "true"].includes((env.NOUS_PALM_QUIET_DELEGATION ?? "off").trim().toLowerCase()),
    earlySpeechRms: parseEarlySpeechRms(env.NOUS_EARLY_SPEECH_RMS),
    codexClientVersion: env.NOUS_CODEX_CLIENT_VERSION?.trim() || DEFAULT_CODEX_CLIENT_VERSION,
    nousVersion: packageVersion(),
    searchModel: env.NOUS_SEARCH_MODEL?.trim() || "gpt-5.5",
    searchCountry: env.NOUS_SEARCH_COUNTRY?.trim().toUpperCase() || "TW",
    searchTimezone: env.NOUS_SEARCH_TIMEZONE?.trim() || "Asia/Taipei",
    realtimeMcp: parseMcp(env.NOUS_REALTIME_MCP),
    taskWebSearch: (env.NOUS_TASK_WEB_SEARCH ?? "on").trim().toLowerCase() !== "off",
    claudeWebSearchTool: env.NOUS_CLAUDE_WEB_SEARCH?.trim() || "web_search_20250305",
    smarthomeUrl: parseHttpUrl(env.SMARTHOME_URL, "SMARTHOME_URL"),
    smarthomeToken: env.SMARTHOME_TOKEN?.trim() || null,
    wake: (env.NOUS_WAKE ?? "off").trim().toLowerCase() === "on",
    ail: parseAil(env.NOUS_AIL, env.NOUS_AIL_SERVICES, env.NOUS_SPOTIFY_SOLOIST_PORT, env.NOUS_VCR, env.NOUS_CONFIG_DIR?.trim() || join(homedir(), ".config", "nous"), { self: env.NOUS_MAIL_SELF, gog: env.NOUS_GOG_PATH, account: env.NOUS_GOG_ACCOUNT, calendarTz: env.NOUS_CALENDAR_TZ }, { host: env.NOUS_LGTV_HOST, mac: env.NOUS_LGTV_MAC, broadcast: env.NOUS_LGTV_BROADCAST, youtubeKey: env.NOUS_YOUTUBE_API_KEY }),
    duck: { enabled: (env.NOUS_DUCK ?? "off").trim().toLowerCase() === "on", terminal: parseDuckTerminal(env.NOUS_DUCK_TERMINAL), wakeSilenceS: parseDuckWakeSilence(env.NOUS_DUCK_WAKE_SILENCE_S), dockPlug: (env.NOUS_DUCK_DOCK_PLUG ?? "off").trim().toLowerCase() === "on", autonomy: parseDuckAutonomy(env.NOUS_DUCK_AUTONOMY), autonomyAct: parseDuckAutonomyAct(env.NOUS_DUCK_AUTONOMY_ACT), errands: (env.NOUS_DUCK_ERRANDS ?? "off").trim().toLowerCase() === "on", speakOnly: parseDuckSpeakOnly(env.NOUS_DUCK_SPEAK_ONLY), see: parseDuckSee(env.NOUS_DUCK_SEE), light: parseDuckLight(env.NOUS_DUCK_LIGHT), powerNotify: parseDuckPowerNotify(env.NOUS_DUCK_POWER_NOTIFY) },
    camera: {
      enabled: (env.NOUS_CAMERA ?? "off").trim().toLowerCase() === "on",
      label: env.NOUS_CAMERA_LABEL?.trim() || "CCB Camera",
      left_first: (env.NOUS_CAMERA_LEFT_FIRST ?? "true").trim().toLowerCase() !== "false",
      screen_width_mm: positiveOr(env.NOUS_SCREEN_WIDTH_MM, 398),
      screen_offset_mm: numberOr(env.NOUS_CAMERA_OFFSET_MM, 140),
      ...DEFAULT_CAMERA_PREFS,
      // .env 只提供這一個使用者設定的預設；使用者在設定畫面改過後以 camera.json 為準。
      look_to_talk: (env.NOUS_LOOK_TO_TALK ?? "on").trim().toLowerCase() !== "off",
    },
  };
}

/**
 * MEM-5a：suggest（打字聊天的記憶建議與全家共用的「由誰記下」）同樣預設關閉。
 * MEM-5b：work_summary（「記住這次選了方案 B」連到最近完成的受保護工作）同樣預設關閉；關閉時照舊記成一般筆記。
 */
function parseMemoryRoutes(raw: string | undefined): { api_key: boolean; task: boolean; suggest: boolean; work_summary: boolean; duck: boolean } {
  const values = (raw ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
  for (const value of values) if (value !== "live" && value !== "api_key" && value !== "task" && value !== "suggest" && value !== "work_summary" && value !== "duck") throw new Error(`NOUS_MEMORY_ROUTES 只能列出 live、api_key、task、suggest、work_summary、duck，收到 "${value}"`);
  return { api_key: values.includes("api_key"), task: values.includes("task"), suggest: values.includes("suggest"), work_summary: values.includes("work_summary"), duck: values.includes("duck") };
}

/**
 * 鴨子終端的記憶規則（memoryRoutes.duck）：NOUS_DUCK=on 時預設打開。這只決定鴨子的對話「照不照實說、用不用鴨子自己的一份本次人物」，
 * 不會替人打開記憶，也不會產生同意。NOUS_DUCK_MEMORY=off 一律關掉（就算 NOUS_MEMORY_ROUTES 列了 duck）；其他值報錯，不要讓人猜。
 */
function withDuckMemory<T extends { duck: boolean }>(routes: T, duckEnabled: boolean, raw: string | undefined): T {
  const mode = raw?.trim().toLowerCase() || "on";
  if (mode !== "on" && mode !== "off") throw new Error(`NOUS_DUCK_MEMORY 只能是 on 或 off，收到 "${mode.slice(0, 20)}"`);
  return { ...routes, duck: mode === "on" && (routes.duck || duckEnabled) };
}

function parseRoute(raw: string | undefined): RoutePreference {
  const value = raw?.trim().toLowerCase();
  if (!value) return "auto";
  if (!(ROUTE_PREFERENCES as readonly string[]).includes(value)) throw new Error(`NOUS_REALTIME_ROUTE 只能是 ${ROUTE_PREFERENCES.join("、")}，收到 "${value}"`);
  return value as RoutePreference;
}

/** NOUS_EARLY_SPEECH_RMS 的合理範圍：低於 0.005 幾乎任何底噪都算說話，高於 0.3 正常說話也到不了。 */
export const EARLY_SPEECH_RMS_RANGE = { min: 0.005, max: 0.3 } as const;

function parseEarlySpeechRms(raw: string | undefined): number | null {
  const value = raw?.trim();
  if (!value) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < EARLY_SPEECH_RMS_RANGE.min || n > EARLY_SPEECH_RMS_RANGE.max) {
    throw new Error(`NOUS_EARLY_SPEECH_RMS 要是 ${EARLY_SPEECH_RMS_RANGE.min}–${EARLY_SPEECH_RMS_RANGE.max} 之間的數字，收到 "${value}"`);
  }
  return n;
}

function parseLiveVoice(raw: string | undefined): LiveVoiceId {
  const value = raw?.trim().toLowerCase();
  if (!value) return DEFAULT_LIVE_VOICE;
  // 清單外的聲音會讓伺服器回語意不明的 403：啟動時就說清楚。
  if (!isLiveVoice(value)) throw new Error(`NOUS_LIVE_VOICE 只能是 ${LIVE_VOICES.join("、")}，收到 "${value}"`);
  return value;
}

/** 查 Codex 模型清單用的版本號（OpenClaw extensions/openai/base-url.ts 的 OPENAI_CODEX_CLIENT_VERSION）。 */
export const DEFAULT_CODEX_CLIENT_VERSION = "0.162.1";

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function numberOr(value: string | undefined, fallback: number): number {
  const n = Number.parseFloat(value ?? "");
  return Number.isFinite(n) ? n : fallback;
}

function positiveOr(value: string | undefined, fallback: number): number {
  const n = numberOr(value, fallback);
  return n > 0 ? n : fallback;
}

function intOr(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}

/** 解析 NOUS_REALTIME_MCP；格式錯誤時直接報錯，避免默默少掉工具。 */
export function parseMcp(raw: string | undefined): McpServerConfig[] {
  const text = raw?.trim();
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("NOUS_REALTIME_MCP 必須是 JSON 陣列");
  }
  if (!Array.isArray(value)) throw new Error("NOUS_REALTIME_MCP 必須是 JSON 陣列");
  const labels = new Set<string>();
  return value.map((item, i) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const label = typeof o.server_label === "string" ? o.server_label.trim() : "";
    const url = typeof o.server_url === "string" ? o.server_url.trim() : "";
    if (!label || !url) throw new Error(`NOUS_REALTIME_MCP 第 ${i + 1} 項需要 server_label 與 server_url`);
    if (!/^https:\/\//.test(url)) throw new Error(`NOUS_REALTIME_MCP「${label}」的 server_url 必須是 https`);
    if (labels.has(label)) throw new Error(`NOUS_REALTIME_MCP 的 server_label 重複：${label}`);
    labels.add(label);
    const server: McpServerConfig = {
      server_label: label,
      server_url: url,
      require_approval: o.require_approval === "never" ? "never" : "always",
    };
    if (typeof o.server_description === "string") server.server_description = o.server_description;
    if (typeof o.authorization === "string" && o.authorization) server.authorization = o.authorization;
    if (Array.isArray(o.allowed_tools)) server.allowed_tools = o.allowed_tools.filter((t): t is string => typeof t === "string");
    return server;
  });
}

/** 中控位址：只接受 http／https，去掉結尾斜線；空白時視為未設定。 */
export function parseHttpUrl(raw: string | undefined, name: string): string | null {
  const text = raw?.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${name} 不是有效的網址：${text}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${name} 必須是 http 或 https 網址`);
  if (url.username || url.password) throw new Error(`${name} 不可內含帳號密碼；權杖請放在 SMARTHOME_TOKEN`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * NOUS_AIL＋NOUS_AIL_SERVICES：只接受小寫英數 Adapter ID；旗標關閉時清單一律為空。
 * VCR-0／VCR-2：NOUS_VCR＝off（預設）｜fake（假輸出，沒有實體喇叭發聲）｜mac（Mac 的 say 實際發聲；只限 macOS）；整合層開著時其他值一律報錯，關著時不看。
 * CAL-1：列出 google_calendar 時才讀 NOUS_GOG_ACCOUNT（gog 的 Google 帳號，沒有時用 NOUS_MAIL_SELF）與 NOUS_CALENDAR_TZ（IANA 時區，預設 Asia/Taipei）。
 * MAIL-1：只有 NOUS_AIL_SERVICES 列出 gmail_gog 時才讀 NOUS_MAIL_SELF（自己的 Gmail，寄件與收件相同）與 NOUS_GOG_PATH（gog 的絕對路徑，可省略）。
 * LGTV-1：列出 lg_tv 時才讀 NOUS_LGTV_HOST（電視的區網 IP，限私有網段）、NOUS_LGTV_MAC（Wake-on-LAN，可省略）、NOUS_LGTV_BROADCAST（可省略）；
 *   配對金鑰固定在 <configDir>/lgtv.json（npm run tv:pair 寫入），不從環境變數讀。
 *   LGTV-2：NOUS_YOUTUBE_API_KEY（YouTube Data API v3 的 key，可省略；沒有時不能依名稱搜尋）。
 * SP-1：NOUS_SPOTIFY_SOLOIST_PORT＝Mac loopback 上經 SSH -R 轉送的 Soloist WebSocket 埠（預設 19090；主機固定 127.0.0.1）。
 */
export function parseAil(flag: string | undefined, services: string | undefined, soloistPort?: string, vcr?: string, configDir?: string, mail?: { self?: string; gog?: string; account?: string; calendarTz?: string }, tv?: { host?: string; mac?: string; broadcast?: string; youtubeKey?: string }): Config["ail"] {
  const enabled = (flag ?? "off").trim().toLowerCase() === "on";
  // 整合層關閉時 NOUS_VCR 整個不看（和 NOUS_AIL_SERVICES 一樣）。
  if (!enabled) return { enabled: false, services: [], soloistPort: DEFAULT_SOLOIST_PORT };
  const vcrMode = (vcr ?? "off").trim().toLowerCase() || "off";
  if (vcrMode !== "off" && vcrMode !== "fake" && vcrMode !== "mac") throw new Error("NOUS_VCR 只接受 off、fake 或 mac");
  const list = (services ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const id of list) if (!/^[a-z][a-z0-9_]{0,31}$/.test(id)) throw new Error(`NOUS_AIL_SERVICES 的 Adapter ID 不合法："${id}"`);
  const unique = [...new Set(list)];
  const base: Config["ail"] = {
    enabled: true,
    services: unique,
    soloistPort: parseSoloistPort(soloistPort),
    ...(unique.includes("gmail_gog") ? { mail: { self: parseMailSelf(mail?.self), gogPath: parseGogPath(mail?.gog) } } : {}),
    // CAL-1：列出 google_calendar 時才讀帳號（NOUS_GOG_ACCOUNT，沒有時用 NOUS_MAIL_SELF）與時區（NOUS_CALENDAR_TZ，預設 Asia/Taipei）。
    ...(unique.includes("google_calendar") ? { calendar: { account: parseGogAccount(mail?.account, mail?.self), gogPath: parseGogPath(mail?.gog), timeZone: parseCalendarTimeZone(mail?.calendarTz) } } : {}),
    ...(unique.includes("lg_tv") ? { tv: { host: parseLgtvHost(tv?.host), mac: parseLgtvMac(tv?.mac), broadcast: parseLgtvBroadcast(tv?.broadcast), pairingFile: pairingFile(configDir ?? join(homedir(), ".config", "nous")), youtubeApiKey: parseYoutubeKey(tv?.youtubeKey) } } : {}),
  };
  // VCR-0／VCR-2（docs/19）：NOUS_VCR=fake（假輸出，mock）或 mac（say 發聲）才加上 vcr；目錄固定在 <configDir>/voice-relay，不來自模型。
  return vcrMode === "fake" || vcrMode === "mac" ? { ...base, vcr: { mode: vcrMode, dir: join(configDir ?? join(homedir(), ".config", "nous"), "voice-relay") } } : base;
}

/** DUCK-2：NOUS_DUCK_TERMINAL 必須是合法的終端 ID（小寫英數與連字號，不能是 main）；沒設定時用 duck。 */
export function parseDuckTerminal(value: string | undefined): string {
  const id = value?.trim() || DEFAULT_DUCK_TERMINAL;
  if (!isTerminalId(id)) throw new Error(`NOUS_DUCK_TERMINAL 不是合法的終端 ID："${String(id).slice(0, 40)}"`);
  return id;
}

/** ADR-0036 影子模式。只認得 off 與 shadow：其他值報錯，不要讓人以為已經打開。 */
export function parseDuckAutonomy(value: string | undefined): "off" | "shadow" {
  const mode = value?.trim().toLowerCase() || "off";
  if (mode !== "off" && mode !== "shadow") throw new Error(`NOUS_DUCK_AUTONOMY 只能是 off 或 shadow，收到 "${mode.slice(0, 20)}"`);
  return mode;
}

/** ADR-0036 階段 1「真的執行」。只認得 on 與 off：其他值報錯，不要讓人猜有沒有打開。 */
export function parseDuckSpeakOnly(value: string | undefined): "off" | "trial" {
  const mode = value?.trim().toLowerCase() || "off";
  if (mode !== "off" && mode !== "trial") throw new Error(`NOUS_DUCK_SPEAK_ONLY 只能是 off 或 trial，收到 "${mode.slice(0, 20)}"`);
  return mode;
}

/** ADR-0004 看東西。只認得 on 與 off：照片會離開家裡，不要讓人猜有沒有打開。 */
export function parseDuckSee(value: string | undefined): boolean {
  const mode = value?.trim().toLowerCase() || "off";
  if (mode !== "on" && mode !== "off") throw new Error(`NOUS_DUCK_SEE 只能是 on 或 off，收到 "${mode.slice(0, 20)}"`);
  return mode === "on";
}

/** 鴨子身上的燈。只認得 on 與 off。 */
export function parseDuckLight(value: string | undefined): boolean {
  const mode = value?.trim().toLowerCase() || "off";
  if (mode !== "on" && mode !== "off") throw new Error(`NOUS_DUCK_LIGHT 只能是 on 或 off，收到 "${mode.slice(0, 20)}"`);
  return mode === "on";
}

/** 鴨子電量過低的 Mac 通知。只認得 on 與 off。 */
export function parseDuckPowerNotify(value: string | undefined): boolean {
  const mode = value?.trim().toLowerCase() || "off";
  if (mode !== "on" && mode !== "off") throw new Error(`NOUS_DUCK_POWER_NOTIFY 只能是 on 或 off，收到 "${mode.slice(0, 20)}"`);
  return mode === "on";
}

export function parseDuckAutonomyAct(value: string | undefined): boolean {
  const mode = value?.trim().toLowerCase() || "off";
  if (mode !== "on" && mode !== "off") throw new Error(`NOUS_DUCK_AUTONOMY_ACT 只能是 on 或 off，收到 "${mode.slice(0, 20)}"`);
  return mode === "on";
}

/** 鴨子喚醒後等使用者開口的秒數（NOUS_DUCK_WAKE_SILENCE_S）：沒設定時 10 秒；只能是 10～60 的整數。鴨子 hello 帶了合法值時以鴨子的為準。 */
export function parseDuckWakeSilence(value: string | undefined): number {
  const raw = value?.trim();
  if (!raw) return DEFAULT_DUCK_WAKE_SILENCE_S;
  const n = Number(raw);
  if (!isDuckWakeSilence(n)) throw new Error(`NOUS_DUCK_WAKE_SILENCE_S 必須是 ${DUCK_WAKE_SILENCE_MIN_S}～${DUCK_WAKE_SILENCE_MAX_S} 的整數（秒）："${raw.slice(0, 20)}"`);
  return n;
}

/** MEMO-2：Google 相簿用的 gog 路徑與帳號；格式不對時 invalid 帶原因（只是回憶模式的一個來源，不擋核心啟動）。 */
export function parseMemoriesGoogle(gogPath: string | undefined, account: string | undefined, mailSelf: string | undefined): Config["memoriesGoogle"] {
  try {
    return { gogPath: parseGogPath(gogPath), account: parseGogAccount(account, mailSelf), invalid: null };
  } catch (err) {
    return { gogPath: null, account: null, invalid: (err as Error).message };
  }
}
