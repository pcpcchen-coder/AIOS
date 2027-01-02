import { normalizeLocale, type Locale } from "../shared/i18n.mjs";
import { appendBriefing } from "../shared/proactive.ts";
import { liveGreetingText } from "../shared/sense.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { parseEnv } from "node:util";
import { createApp } from "./app.ts";
import { startDockPlug } from "./duck/dock-plug-service.ts";
import { sendDuckPresence, sendDuckSpeechEmotion } from "./duck/exec.ts";
import { DuckLinkHub } from "./duck/link.ts";
import { DuckErrands } from "./duck/errands.ts";
import { ErrandReporter, type DuckNotification } from "./duck/errand-reporter.ts";
import { DuckPowerNotifier } from "./duck/power-notify.ts";
import { ErrandTools } from "./duck/errand-tools.ts";
import { DuckSee } from "./duck/see/see.ts";
import { SeeTiming } from "./duck/voice-timing.ts";
import { DuckPlacesFile } from "./duck/places.ts";
import { DuckPlacesEditor } from "./duck/places-editor.ts";
import { DuckMissionSpeech } from "./duck/mission-speech.ts";
import { CallDirectory } from "./call-directory.ts";
import { startAutonomyAct } from "./duck/autonomy/act.ts";
import { startAutonomyShadow } from "./duck/autonomy/service.ts";
import { isMoveText } from "./integrations/adapters/duck.ts";
import { PresenceDriver } from "./duck/presence.ts";
import { createPresenceBridge } from "./duck/session-bridge.ts";
import { DuckWakeGate } from "./duck/wake-gate.ts";
import { DuckSpeakOnly } from "./duck/speak-only.ts";
import { DUCK_SPEAK_TRIAL_SENTENCE } from "../shared/duck-speak-only.ts";
import { DUCK_WAKE_SILENCE_MAX_S, DUCK_WAKE_SILENCE_MIN_S, isDuckWakeSilence, resolveDuckWakeSilence } from "../shared/duck-terminal.ts";
import { CameraSettingsStore } from "./camera-settings.ts";
import { FaceTuningStore } from "./face-tuning-settings.ts";
import { VoiceSettingsStore } from "./voice-settings.ts";
import { ChatGPTAuth } from "./chatgpt-auth.ts";
import { ChatGPTExecutor } from "./chatgpt-executor.ts";
import { ClaudeExecutor } from "./claude-executor.ts";
import { loadConfig } from "./config.ts";
import { writeAtomic } from "./fs-atomic.ts";
import { MockExecutor } from "./mock-executor.ts";
import { ProviderManager } from "./providers.ts";
import { buildLiveInstructions, RealtimeBridge, withPage } from "./realtime.ts";
import { ApiKeyRoute, type RealtimeSessions, type SessionContext } from "./realtime-routes.ts";
import type { RouteId } from "../shared/realtime-route.ts";
import { CodexAuth } from "./codex-auth.ts";
import { CodexResponses, type CodexModelCache } from "./codex-responses.ts";
import { LiveRoute, type LiveGreeting } from "./live-route.ts";
import { GreetingPicker } from "./greeting-picker.ts";
import { VoiceCostLog } from "./voice-cost-log.ts";
import { CALLER_LIMITS, LiveToolCaller } from "./live-tool-caller.ts";
import { RealtimeSettingsStore } from "./realtime-settings.ts";
import { WEB_SEARCH_TIMEOUT_MS, WebSearch } from "./web-search.ts";
import { ImageProxy } from "./image-proxy.ts";
import { PhotoSearch } from "./photo-search.ts";
import { HomeBridge } from "./home-bridge.ts";
import { TaskRunner } from "./runner.ts";
import { memoryTaskViews, TaskStore, type PlaintextDropReason } from "./store.ts";
import { checkFaceRuntime, FACE_MODEL_VERSION } from "./face-runtime.ts";
import { checkSpeakerRuntime, SPEAKER_MODEL_VERSION } from "./speaker-runtime.ts";
import { checkWakeRuntime } from "./wake-runtime.ts";
import { WakeSettingsStore } from "./wake-settings.ts";
import { AudioSettingsStore } from "./audio-settings.ts";
import { GalleryStore, type SecretBox } from "./identity-store.ts";
import { IdentityService, type ConfirmFn, type IdentityContext, type IdentityMemoryLink } from "./identity-service.ts";
import type { IdentityResponse } from "../shared/identity.ts";
import type { MemoryResponse } from "../shared/memory.ts";
import { MemoryService, type MemoryConfirmFn, type MemoryIdentityHooks } from "./memory/service.ts";
import { MemoryStore, type MemorySecretBox } from "./memory/store.ts";
import { claudeAccountKey, codexTarget, openaiRealtimeTarget } from "./providers.ts";
import { MemoryBoundary } from "./memory/boundary.ts";
import { DuckNoMemoryPort } from "./memory/duck-no-memory.ts";
import { duckMemoryGate, duckMemoryWrites } from "./memory/duck-voice.ts";
import type { DuckOwnMemory } from "./memory/duck-own-memory.ts";
import { DuckMemoryPage } from "./memory/duck-page.ts";
import type { LiveMemoryPort } from "./memory/live.ts";
import { SealedVault, VaultError, type VaultFailure } from "./sealed-vault.ts";
import type { MemoryLockProvider } from "./memory/store.ts";
import { createTaskIpc } from "./task-ipc.ts";
import { createIntegrations } from "./integrations/index.ts";
import type { TasksResponse } from "../shared/protected-tasks.ts";
import { TerminalPresence } from "./terminal-presence.ts";
import { MemoriesHoldLog } from "./memories-hold-log.ts";
import { isTerminalId, type TerminalStatus } from "../shared/terminal.ts";
import { WeatherService, weatherNowView } from "./weather.ts";
import { ClockSettingsStore } from "./clock-settings.ts";
import { DayNightSettingsStore } from "./day-night-settings.ts";
import { TerminalDisplay } from "./terminal-display.ts";
import { HomeCornerSettingsStore } from "./home-corner-settings.ts";
import { HomeOverview } from "./home-overview.ts";
import { systemTimeZone } from "./local-date.ts";
import { calendarReaderFrom } from "./proactive-calendar.ts";
import { FolderMemoriesSource, memoriesFeature, MemoriesSettingsStore } from "./memories.ts";
import { GooglePhotosCache, googleMemories, GooglePicker, SIPS_PATH, sipsConverter } from "./memories-google.ts";
import { defaultGogRunner, resolveGogPath } from "./integrations/gog/runner.ts";
import { MEMORIES_GOOGLE_REASON } from "../shared/memories.ts";
import { AlarmCenter } from "./alarms.ts";
import { TimerAdapter } from "./integrations/adapters/timer.ts";
import { AlarmAdapter } from "./integrations/adapters/alarm.ts";
import type { RingRecord } from "../shared/alarm.ts";
import { MAIN_SOURCE } from "../shared/terminal.ts";
import { fitBriefing, fitsLiveAppend, ProactiveBriefing, ProactiveDailyLog, ProactiveSettingsStore, type BriefingPort } from "./proactive.ts";

// 啟動本機核心。終端機版（index.ts）與 macOS App 共用：路徑、連接埠與設定都由呼叫端決定。

export interface NousOptions {
  /** .env 檔；不存在時忽略。 */
  envFile: string | null;
  dataDir: string;
  distDir: string;
  /** 覆寫 .env 與環境變數的設定（例如 App 選單裡選的即時語音模型）。 */
  overrides?: Record<string, string | undefined>;
  /** 指定的連接埠被占用時改用其他空閒埠（App 用）；終端機版維持報錯。 */
  fallbackPort?: boolean;
  log?: (line: string) => void;
  /**
   * 家人辨識（ADR-0001；只有 macOS App 注入）。核心持有資料與比對；身分資料只經 Electron IPC（handle），不走 HTTP。
   * 沒有注入（瀏覽器版）時 settings.identity 回報「瀏覽器版不可用」。
   */
  identity?: IdentityInjection;
  /**
   * 家庭記憶層（docs/16 MEM-1；只有 macOS App 注入）。store 第一次收到記憶 IPC 才開（啟動時不碰 Keychain）。
   * 沒有注入（瀏覽器版）時 settings.memory 回報不可用，一般聊天照舊。
   */
  memory?: MemoryInjection;
  /**
   * 鴨子自己的記憶（ADR-0005；只有 npm start 給）。NOUS_DUCK=on、沒有 NOUS_DUCK_MEMORY=off，而且沒有注入 memory 時才用。
   * 只有鴨子終端的通話用得到，其他頁面和沒有記憶層時一樣。回 null＝這台機器不能安全保存。
   */
  duckMemory?: (configDir: string) => DuckOwnMemory | null;
  /** MEM-2：即時語音停播未確認時強制靜音（App：主視窗 webContents.setAudioMuted）；沒有注入時只記 log。 */
  audio?: { setMuted(muted: boolean): void };
  /**
   * MEM-4a：任務加密保存（只有 macOS App 注入；George 2026-10-30 決定全部任務都加密）。沒有注入（瀏覽器版）時照舊明文，
   * 也不搬遷。
   */
  tasks?: TasksInjection;
  /**
   * WK-01a：喚醒引擎檔案的資料夾（App：userData/wake-runtime）。只有 NOUS_WAKE=on 時使用；WK-01a 的清單是空的，
   * 所以一律回報 runtime missing，頁面不開麥克風。
   */
  wakeRuntimeDir?: string | null;
  /**
   * 誰能打開鏡頭：macOS App 傳 "main_process"（HTTP 的 active: true 回 403，只有主程序經 NousHandle.camera 在原生說明之後打開）；
   * 未提供或 "http"（終端機／瀏覽器版）時頁面照舊可以經 HTTP 打開，由瀏覽器的鏡頭權限提示與畫面指示點把關。
   */
  cameraEnable?: "main_process" | "http";
  /**
   * 服務模式：終端機的連線狀態改變（只來自 POST /api/terminal/heartbeat 的心跳，含逾時斷線）。App 用它更新選單列的
   * 「服務模式：Pi 已連線／已斷線」。
   */
  onTerminalChange?: (status: TerminalStatus) => void;
  /** PRO-1：查天氣用的 fetch（測試注入假的 Open-Meteo；未提供時用全域 fetch）。 */
  weatherFetch?: typeof fetch;
  /**
   * ALARM-1：定時器的 App 掛勾。onRingStart：開始響鈴（App 發系統通知當備援）；onAwakeChange：有定時器在跑或正在響
   * （App 據此阻止系統閒置睡眠）。未提供時只在頁面響。
   */
  alarms?: { onRingStart?(ring: RingRecord): void; onAwakeChange?(needed: boolean): void };
  /**
   * ADR-0035：鴨子預約的系統通知（只有 macOS App 注入；NOUS_DUCK_ERRANDS=on 才會用到）。macOS 收下、沒有回錯誤回 true，
   * 不代表使用者看到了。沒有注入時不通知，也不對鴨子說 Mac 收下了。
   */
  duckNotify?(note: DuckNotification): Promise<boolean>;
  /** 鴨子電量過低的通知（NOUS_DUCK_POWER_NOTIFY=on 才會用到）。npm start 用 osascript；沒給時用 duckNotify（App）。 */
  duckPowerNotify?(note: DuckNotification): Promise<boolean>;
}

export interface TasksInjection {
  /** 包裝每檔資料金鑰（App：和記憶相同的 safeStorage secretBox）。 */
  secretBox: MemorySecretBox;
  /** 加密檔資料夾；預設 dataDir/sealed（0700）。 */
  dir?: string;
  /** 刪除明文備份前的原生確認（App：dialog.showMessageBox）。回 true 才刪。 */
  confirmDeleteBackups: (count: number) => Promise<boolean>;
  /** 只限測試（同 MemoryStoreOptions.lockProvider）。 */
  lockProvider?: MemoryLockProvider;
  /** 加密檔與明文備份資料夾排除在 Time Machine 之外（App：tmutil addexclusion）。 */
  excludeFromBackup?: (dir: string) => Promise<void>;
  /**
   * MEM-4c 審查 M1：核心丟棄解密內容後（鎖定、睡眠、閒置、關閉記憶、記憶層關閉、結束）通知主程序，主程序再送一個
   * 不含內容的事件給主視窗，讓頁面清掉自己的快取與成果紀錄畫面。
   */
  onPlaintextDropped?: (reason: PlaintextDropReason) => void;
}

export interface MemoryInjection {
  /** 加密快照的資料夾（App：userData/memory；0700）。 */
  dir: string;
  /** 包裝資料金鑰（App：desktop/memory-safe-storage.mjs，只在 darwin 且 safeStorage 可用時 available）。 */
  secretBox: MemorySecretBox;
  /** 刪除人物記憶、全部忘記、連結家人辨識前的原生確認。 */
  confirm: MemoryConfirmFn;
  /** Time Machine 排除（App：tmutil addexclusion）。 */
  excludeFromBackup?: (dir: string) => Promise<void>;
  /** 本次人物世代改變時通知主視窗（App：webContents.send，不含內容）。 */
  onPresence?: () => void;
  /** 開記憶檔之前先做的事（拿金鑰）；失敗就是 key_unavailable。 */
  prepare?: () => Promise<void>;
  /** 開關提示檔；沒給時是 <configDir>/memory-enabled.json。 */
  hintFile?: string;
}

export interface IdentityInjection {
  /** gallery 的資料夾（App：userData/identity）。 */
  dir: string;
  /** 包裝資料金鑰（App：safeStorage；只在 darwin 且可加密時 available）。 */
  secretBox: SecretBox;
  /** Time Machine 排除（App：tmutil addexclusion）。 */
  excludeFromBackup?: (dir: string) => Promise<void>;
  /** 登記、刪除與清除前的原生確認（App：dialog.showMessageBox）。 */
  confirm: ConfirmFn;
  /** 模型與 onnxruntime wasm 的資料夾（App：userData/face-runtime；npm run face:setup -- --product 安裝）。 */
  modelDir?: string | null;
  /** SP-01 講者模型與 onnxruntime wasm 的資料夾（App：userData/speaker-runtime；npm run speaker:setup 安裝）。 */
  speakerModelDir?: string | null;
}

export interface NousHandle {
  port: number;
  url: string;
  close(): Promise<void>;
  /** MEMO-1 回憶資料夾的路徑：只給 App 主程序（選單列「打開回憶資料夾」），不下發頁面。 */
  memoriesDir: string;
  /** 只有注入 identity 時存在；主程序的 IPC 處理器把頁面的請求轉到這裡。 */
  identity?: {
    handle(request: unknown, ctx: IdentityContext): Promise<IdentityResponse>;
    /** 主視窗導覽、重新載入或 renderer 結束時，主程序呼叫它結束管理 session。 */
    closeSessions(): void;
  };
  /** MEM-4a：只有注入 tasks 時存在；主程序的 IPC 處理器（desktop/tasks-ipc.mjs 過濾後）把請求轉到這裡。 */
  tasks?: { handle(request: unknown, ctx?: { userInitiated?: boolean }): Promise<TasksResponse>; closeSessions(): void; /** MEM-4c：OS 鎖定或睡眠時丟棄已結束受保護任務的解密內容。 */ dropPlaintext(reason: PlaintextDropReason): void };
  /** 只有注入 memory 時存在；主程序的 IPC 處理器（desktop/memory-ipc.mjs 過濾後）把請求轉到這裡。 */
  memory?: {
    handle(request: unknown, ctx: { userInitiated?: boolean }): Promise<MemoryResponse>;
    /** 主視窗導覽、重新載入或 renderer 結束：本次人物回到未選定。 */
    closeSessions(): void;
    /** OS 鎖定（powerMonitor lock-screen）：暫停本次人物。 */
    suspendAll(): void;
  };
  /**
   * WK-01a：只有 NOUS_WAKE=on 時存在。「常駐喚醒聆聽」的開關只由 App 主程序在原生說明之後呼叫（同一個行程，不經 HTTP、
   * 不經 preload），頁面拿不到；頁面經 HTTP 只能記下麥克風或關掉（ADR-0003 §2.3）。寫檔失敗時丟錯、設定不變。
   */
  wake?: { setListen(value: boolean): void; setVoiceNameTest(value: boolean): void };
  /**
   * 鏡頭「開關」：App（cameraEnable: "main_process"）由主程序在原生說明之後呼叫（同一個行程，不經 HTTP）；這時頁面經 HTTP
   * 只能關掉或改其他鏡頭設定（POST /api/settings/camera 收到 active: true 一律 403）。先寫 camera.json 再通知 settings；
   * 寫檔失敗時丟錯、設定不變。
   */
  camera?: {
    setActive(value: boolean): void;
    /**
     * 鏡頭現在是否允許運作：.env 啟用（NOUS_CAMERA=on）而且使用者設定為開。每次直接讀 store（不是主程序輪詢來的 settings，
     * 那可能過時）。App 主程序的權限處理器只在這裡是 true 時才把鏡頭（video）權限給頁面。
     */
    isActive(): boolean;
  };
  /** 終端機（Pi kiosk）心跳的連線狀態；不是服務模式開關。 */
  terminals: { status(): TerminalStatus };
  /** ALARM-1：Mac 醒來時檢查錯過的定時器；有定時器在跑或正在響時 awakeNeeded 為 true（App 阻止閒置睡眠）。 */
  alarms: { tick(): void; awakeNeeded(): boolean };
  /**
   * 費用防護（2026-11-06）：App 主程序在 Mac 鎖定（scope "app"：只結束 App 主視窗開始的通話）或睡眠（全部）時結束即時語音
   * （通知頁面、寫費用原因、向上游掛斷）。沒有即時語音時什麼都不做。
   */
  realtime: { endAll(reason: "os_lock" | "suspend", scope?: "app" | "all"): Promise<void> };
}

const LABEL = { claude: "Claude", chatgpt: "ChatGPT（Sign in with ChatGPT）", mock: "模擬（mock）" } as const;

export async function startNous(options: NousOptions): Promise<NousHandle> {
  const log = options.log ?? console.log;
  const fileEnv = options.envFile && existsSync(options.envFile) ? parseEnv(readFileSync(options.envFile, "utf8")) : {};
  const env: NodeJS.ProcessEnv = { ...process.env, ...fileEnv };
  for (const [key, value] of Object.entries(options.overrides ?? {})) if (value !== undefined) env[key] = value;
  const config = loadConfig(env);
  // 只限測試的旗標（NOUS_TEST_DROP_STOP_REPORT、NOUS_TEST_RENDERER_IGNORE_REVOKE）只在明確的測試模式（NOUS_TEST_MODE=1）下生效；
  // 一般啟動時就算設了也忽略，避免正式使用時誤開而關掉停播保護。
  const testMode = env.NOUS_TEST_MODE === "1";
  const dropStopReport = testMode && env.NOUS_TEST_DROP_STOP_REPORT === "1";
  const hideRevokeFromPage = testMode && env.NOUS_TEST_RENDERER_IGNORE_REVOKE === "1";
  const port = options.fallbackPort ? await freePort(config.port) : config.port;

  let notify = () => {};
  /** 鴨子設定頁的記憶開關與記憶狀態有變時重送 Nous 的 hello（回讀）。 */
  let syncDuckMemory = () => {};
  let notifyPresence = () => {};
  const auth = new ChatGPTAuth({ dir: config.configDir, callbackPort: config.oauthPort, onChange: () => notify() });
  const providers = new ProviderManager({
    claude: config.apiKey
      ? new ClaudeExecutor({
          apiKey: config.apiKey,
          model: config.model,
          modelFamily: config.modelFamily,
          fallbacks: config.fallbacks,
          webSearchTool: config.taskWebSearch ? config.claudeWebSearchTool : null,
        })
      : null,
    chatgpt: new ChatGPTExecutor(auth, { model: config.chatgptModel, webSearch: config.taskWebSearch }),
    mock: new MockExecutor(),
    auth,
    dir: config.configDir,
    preferred: config.preferred,
    onChange: () => notify(),
    claudeAccount: config.apiKey ? claudeAccountKey(config.apiKey) : null,
  });
  // 即時語音的 ChatGPT 方案路徑：Nous 自己的 Codex 登入（不讀 ~/.codex），語音、交辦的推論與上網查詢都算 Codex 額度。
  const codexAuth = new CodexAuth({ dir: config.configDir, onChange: () => notify(), log });
  // 交辦與上網查詢共用一份模型快取（/models 只查一次）；每一輪的時限都涵蓋查詢本身。
  const modelCache: CodexModelCache = { model: null };
  const codex = new CodexResponses(codexAuth, { model: config.liveAgentModel, clientVersion: config.codexClientVersion, userAgentVersion: config.nousVersion, turnTimeoutMs: CALLER_LIMITS.turnTimeoutMs, modelCache });
  const codexSearch = new CodexResponses(codexAuth, { model: config.liveAgentModel, clientVersion: config.codexClientVersion, userAgentVersion: config.nousVersion, turnTimeoutMs: WEB_SEARCH_TIMEOUT_MS, modelCache });
  const realtimePrefs = new RealtimeSettingsStore({
    dir: config.configDir,
    defaults: { route: config.realtimeRoute, live_voice: config.liveVoice },
    onChange: () => notify(),
    log,
  });
  const webSearch = new WebSearch({
    apiKey: config.openaiApiKey,
    model: config.searchModel,
    country: config.searchCountry,
    timezone: config.searchTimezone,
    codex: codexSearch,
  });
  // 找照片（George 2026-12-20）：Wikimedia Commons 不需要金鑰，兩條路徑都可用；圖片經同一個本機代理取回。
  const images = new ImageProxy();
  const photoSearch = new PhotoSearch({ images });
  // LGTV-1：lg_tv 有設定電視 IP 時，電視改由 app.tv.* 控制，中控的 home_control 不再控制電視（George 2026-11-07）。
  const home = new HomeBridge({ url: config.smarthomeUrl, token: config.smarthomeToken, tvHandledElsewhere: config.ail.services.includes("lg_tv") && !!config.ail.tv?.host });
  // AIL-1（docs/18）：NOUS_AIL=on 才有外部服務的 Adapter。ALARM-1 起整合層一定建立（內建的定時器 app.timer.*）；
  // NOUS_AIL 關閉時只有它（settings.integrations.builtin_only），其他工具表、說明與 HTTP 路由和之前相同。
  // AIL-2：HomeBridge 交給整合層包成 Facade（NOUS_AIL_SERVICES 列出 home 才註冊）。
  // PRO-1：主動提醒（招呼後接今天的天氣）。天氣快取一份，招呼與整合層的 app.weather.today 共用。
  const weather = new WeatherService({ log, ...(options.weatherFetch ? { fetch: options.weatherFetch } : {}) });
  const proactiveSettings = new ProactiveSettingsStore({ dir: config.configDir, onChange: () => notify(), log });
  // CLK-1：右上角時鐘與天氣（顯示設定 clock.json；天氣和招呼共用同一份快取）。
  const clockSettings = new ClockSettingsStore({ dir: config.configDir, onChange: () => notify(), log });
  // DN-2：日夜間模式的共用設定與手動切換（day-night.json；Mac 與 Pi 共用）。
  const dayNight = new DayNightSettingsStore({ dir: config.configDir, onChange: () => notify(), log });
  // HOME-1：左上角家中狀態（顯示設定 home-corner.json；讀值來自 HomeBridge 的快照，唯讀、快取 30 秒）。
  const homeCornerSettings = new HomeCornerSettingsStore({ dir: config.configDir, onChange: () => notify(), log });
  const homeOverview = new HomeOverview({ source: home });
  // MEMO-1：回憶模式。資料夾不存在時以 0o700 建立（狀態「資料夾是空的」，比「找不到」好處理）。
  // MEMO-2：Google 相簿（經 gog）。找不到 gog 或沒有帳號時仍有快取（之前挑選的照樣播放），挑選回報不可用的原因。
  const googleCache = new GooglePhotosCache({ dir: join(config.configDir, "memories", "google"), log, onChange: () => notify() });
  const gogPath = config.memoriesGoogle.invalid ? null : resolveGogPath(config.memoriesGoogle.gogPath);
  const googleAccount = config.memoriesGoogle.account;
  const googlePicker = config.memoriesGoogle.invalid ? { unavailable: config.memoriesGoogle.invalid }
    : !gogPath ? { unavailable: MEMORIES_GOOGLE_REASON.noGog }
    : !googleAccount ? { unavailable: MEMORIES_GOOGLE_REASON.noAccount }
    : new GooglePicker({
      gogPath, account: googleAccount, runner: defaultGogRunner, cache: googleCache, onChange: () => notify(),
      // macOS 才有 sips：HEIC 轉 JPEG、縮到長邊 2048 px。其他系統不轉（HEIC 會被略過）。
      ...(process.platform === "darwin" && existsSync(SIPS_PATH) ? { convertPhoto: sipsConverter(defaultGogRunner) } : {}),
    });
  const memories = memoriesFeature(
    new MemoriesSettingsStore({ dir: config.configDir, onChange: () => notify(), log }),
    new FolderMemoriesSource({ dir: config.memoriesDir, create: true, log }),
    googleMemories(googleCache, googlePicker),
  );
  // ALARM-1：定時器由核心保存與排程（不需要 NOUS_AIL）；工具是整合層的內建 Adapter（app.timer.*），兩條語音路徑共用。
  let pageConnected: (source: string) => boolean = () => false;
  const alarms = new AlarmCenter({
    dir: config.configDir,
    log,
    isConnected: (source) => pageConnected(source),
    onRingStart: (ring) => options.alarms?.onRingStart?.(ring),
    // 有定時器在跑、正在響、貪睡中或 12 小時內有鬧鐘：App 阻止閒置睡眠（AlarmCenter 每次檢查都重算）。
    onAwakeChange: (needed) => options.alarms?.onAwakeChange?.(needed),
    onChange: () => notify(),
  });
  // DUCK-1：duck-link hub（NOUS_DUCK=on 才建立）。鴨子是 WebSocket client，經 SSH 通道連到核心的 /duck-link；
  // hub 先建立（duck adapter 要拿它），等核心的 http server 建好再掛上去。presence 只由下面的工作階段觀察點驅動。
  const duckLink = config.duck.enabled ? new DuckLinkHub({ log: (line) => log(`鴨子：${line}`) }) : null;
  // DUCK-3：說話音量約 10 Hz（頁面每 100 ms 回報一次、變化夠大才送）；driver 再以 0.05 一格、變化 0.1 才轉送給鴨子。
  const duckPresence = duckLink ? new PresenceDriver({ send: (state, level) => sendDuckPresence(duckLink, state, level), log: (line) => log(`鴨子：${line}`), levelIntervalMs: 100 }) : null;
  // DUCK-7：說話時的情緒表情。鴨子沒宣告 speech_emotions 就不送；失敗只記一行（不影響通話、不重送：下一句會再送）。
  const duckBridge = duckPresence && duckLink ? createPresenceBridge({
    handle: (event) => duckPresence.handle(event),
    emotion: (expression, durationS) => {
      void sendDuckSpeechEmotion(duckLink, expression, durationS)
        .then((result) => {
          if (result.status !== "confirmed" && (result.data as { sent?: boolean } | undefined)?.sent !== false) log(`鴨子：說話情緒 ${expression} ${result.status}`);
        })
        .catch(() => undefined);
    },
  }) : null;
  const duckWakes = duckLink ? new DuckWakeGate() : null;
  // 鴨子（重新）連上時把目前的 presence 再送一次：它不知道 Nous 這時候在做什麼。
  duckLink?.onLink((change) => {
    if (change.up) duckPresence?.resend();
  });
  // 鴨子設定頁的「喚醒後等你開口」（hello.wake_silence_s）：以鴨子的為準；值變了就推給鴨子終端的頁面（下一通喚醒就用新值，
  // 進行中的通話不變）。回讀：Nous 自己的 hello 帶「現在在用的秒數」，和鴨子上次收到的不同就重送（鴨子設定頁靠它顯示已生效）。
  const duckWakeSilence = (): { seconds: number; source: "duck" | "config" } => resolveDuckWakeSilence(duckLink?.snapshot().hello?.wake_silence_s, config.duck.wakeSilenceS);
  duckLink?.setHelloFields(() => ({ wake_silence_s: duckWakeSilence().seconds, ...duckMemoryHello(), ...(config.duck.errands ? { errands: {} } : {}) }));
  // 鴨子設定頁的記憶開關（hello.memory）：鴨子有送才回報。值就是 duckGate／duckMemoryWrites 現在照著做的；status 說記憶能不能用。
  let duckMemoryStatus = (): string => "no_layer";
  function duckMemoryHello(): { memory?: { use: boolean; write: boolean; status: string } } {
    const set = duckLink?.snapshot().hello?.memory;
    return set ? { memory: { use: set.use, write: set.write, status: duckMemoryStatus() } } : {};
  }
  let duckWakeSilenceSeen: number | null = null;
  duckLink?.onHello((hello) => {
    const raw = hello.wake_silence_s;
    if (raw !== undefined && !isDuckWakeSilence(raw)) log(`鴨子：hello 的 wake_silence_s 不合法（要 ${DUCK_WAKE_SILENCE_MIN_S}～${DUCK_WAKE_SILENCE_MAX_S} 的整數），用 ${config.duck.wakeSilenceS} 秒`);
    const { seconds, source } = duckWakeSilence();
    if (seconds !== duckWakeSilenceSeen) {
      duckWakeSilenceSeen = seconds;
      log(`鴨子：喚醒後等使用者開口 ${seconds} 秒（${source === "duck" ? "鴨子設定頁" : "NOUS_DUCK_WAKE_SILENCE_S 或預設"}）`);
      notify();
    }
    if (duckLink.nousHello()?.wake_silence_s !== seconds) duckLink.resendHello();
  });
  // ADR-0033：充電座插座監看（NOUS_DUCK_DOCK_PLUG=on 才建立）。只讀插座，不開關；設備 ID 在本機 duck/dock-plug.json。
  const dockPlug = duckLink && config.duck.dockPlug ? startDockPlug({ configDir: config.configDir, link: duckLink, hub: { url: config.smarthomeUrl, token: config.smarthomeToken }, log: (line) => log(`鴨子：${line}`) }) : null;
  // DUCK-9：語音出發任務的結果。通話名冊只在 NOUS_DUCK 打開時建立並傳給兩條路徑；關閉時兩條路徑和之前一樣。
  const duckCalls = duckLink ? new CallDirectory() : null;
  // ADR-0036：自主的影子模式（NOUS_DUCK_AUTONOMY=shadow 才建立）。只記錄想做什麼；只給 link 的唯讀部分，送不出指令。
  const duckAutonomy = duckLink && duckCalls && config.duck.autonomy === "shadow" ? startAutonomyShadow({ configDir: config.configDir, link: { snapshot: () => duckLink.snapshot(), onState: (l) => duckLink.onState(l), onEvent: (l) => duckLink.onEvent(l) }, inCall: () => duckCalls.activeOnPage(config.duck.terminal) !== null, responses: codex, light: config.duck.light, log: (line) => log(`鴨子：${line}`) }) : null;
  // 鴨子電量過低的 Mac 通知，以及斷線是不是它自己關機（NOUS_DUCK_POWER_NOTIFY=on 才建立）。只讀，不送指令、不說話。
  const duckPowerShow = options.duckPowerNotify ?? options.duckNotify;
  const duckPowerNotes = duckLink && config.duck.powerNotify ? new DuckPowerNotifier({ link: duckLink, log: (line) => log(`鴨子：${line}`), ...(duckPowerShow ? { show: duckPowerShow } : {}) }) : null;
  const duckPlaces = duckLink ? new DuckPlacesFile(config.configDir, isMoveText, (line) => log(line)) : null;
  // 編輯頁（/duck-places）：完整網址（含這次啟動的鑰匙）只寫進設定目錄的 0600 檔。
  const duckPlacesEditor = duckLink ? new DuckPlacesEditor({ dir: config.configDir, isText: isMoveText, link: duckLink }) : null;
  const duckMissions = duckLink && duckCalls && duckPlaces ? new DuckMissionSpeech({ link: duckLink, calls: duckCalls, terminal: config.duck.terminal, placeName: (place) => duckPlaces.spokenName(place), log }) : null;
  // ADR-0035：叫人起床的預約（NOUS_DUCK_ERRANDS=on 才建立）。關著時 hello 不帶 errands，鴨子不會送事件，也沒有工具。
  const duckErrands = duckLink && config.duck.errands ? new DuckErrands({ link: duckLink, log: (line) => log(`鴨子：${line}`) }) : null;
  const duckErrandTools = duckErrands ? new ErrandTools({ errands: duckErrands, ...(duckPlaces ? { places: duckPlaces } : {}) }) : null;
  const duckErrandReporter = duckErrands ? new ErrandReporter({ errands: duckErrands, configDir: config.configDir, terminal: config.duck.terminal, log: (line) => log(`鴨子：${line}`), ...(options.duckNotify ? { show: options.duckNotify } : {}), ...(duckCalls ? { calls: duckCalls } : {}), ...(duckPlaces ? { placeName: (place: string) => duckPlaces.spokenName(place) } : {}) }) : null;
  // ADR-0004：看東西（NOUS_DUCK_SEE=on 才建立）。看圖只用 ChatGPT 方案的 codex 連線。
  const seeTiming = duckLink && config.duck.see ? new SeeTiming({ log: (line) => log(`鴨子：${line}`) }) : null;
  const duckSee = duckLink && config.duck.see ? new DuckSee({ link: duckLink, responses: codex, onStep: (step) => seeTiming?.see(step) }) : null;
  const ail = createIntegrations(config.ail, log, undefined, { home, weather: { service: weather, place: () => proactive.place()?.id ?? null }, ...(duckLink ? { duck: duckLink, duckTerminal: config.duck.terminal, ...(duckPlaces ? { duckPlaces } : {}), ...(duckMissions ? { duckMissions } : {}), ...(dockPlug ? { duckPower: dockPlug } : {}), ...(duckPowerNotes ? { duckDown: () => duckPowerNotes.down() } : {}), ...(duckErrandTools ? { duckErrands: duckErrandTools } : {}), ...(duckSee ? { duckSee } : {}), ...(config.duck.light ? { duckLight: true } : {}) } : {}) }, [{ adapter: new TimerAdapter(alarms), enabled: () => alarms.enabled }, { adapter: new AlarmAdapter(alarms), enabled: () => alarms.enabled }]);
  // ADR-0036 階段 1：鴨子自己轉頭、換表情、做動作（NOUS_DUCK_AUTONOMY_ACT=on 才建立）。動作一律經整合層的 Dispatcher。
  const duckAct = duckLink && duckCalls && config.duck.autonomyAct ? startAutonomyAct({ configDir: config.configDir, link: { snapshot: () => duckLink.snapshot(), onState: (l) => duckLink.onState(l), onEvent: (l) => duckLink.onEvent(l) }, inCall: () => duckCalls.anyActive(), responses: codex, tools: ail?.dispatcher ?? null, shadow: config.duck.autonomy === "shadow", light: config.duck.light, log: (line) => log(`鴨子：${line}`) }) : null;
  // PRO-2：CAL-1 有註冊時，認出行程擁有者（George）才說今天的行程（核心自己讀，不經模型）。
  const calendarReader = calendarReaderFrom(ail?.registry);
  const proactive = new ProactiveBriefing({ settings: proactiveSettings, log: new ProactiveDailyLog({ dir: config.configDir, log }), weather, calendar: calendarReader, logLine: log });
  // DUCK-MEM-1：NOUS_DUCK 打開時預設如此（NOUS_DUCK_MEMORY=off 關掉）：鴨子終端頁面的通話是「沒有畫面」：記憶的結果照實念出、
  // 沒有記憶時模型不能說記住了（server/memory/duck-voice.ts）。關掉時一律 false，兩條路徑和加入之前一個位元組都不差。
  const duckMemoryHonest = config.memoryRoutes.duck && config.duck.enabled;
  // DUCK-MEM-2：鴨子的隱私模式（state.privacy_mode）與設定頁的開關（hello.memory）；沒收到過的都當作可以用。
  const duckGate = () => duckMemoryGate(duckLink?.snapshot());
  const duckScreenless = (page: string | undefined): boolean => duckMemoryHonest && page === config.duck.terminal;
  // ADR-0005：npm start 沒有注入記憶時，鴨子用自己的一份；其他頁面照舊沒有記憶。
  const ownMemory = !options.memory && duckMemoryHonest ? options.duckMemory?.(config.configDir) ?? null : null;
  // 管理頁（/duck-memory）：完整網址（含這次啟動的鑰匙）只寫進設定目錄的 0600 檔。
  const duckMemoryPage = ownMemory ? new DuckMemoryPage({ dir: config.configDir, memory: () => memory, account: () => liveTarget() }) : null;
  const memoryOpts: MemoryInjection | undefined = options.memory ?? (ownMemory ? { ...ownMemory, confirm: duckMemoryPage!.confirm } : undefined);
  const memoryFor = (page: string | undefined): boolean => !ownMemory || duckScreenless(page);
  const realtime = new RealtimeBridge({
    apiKey: config.openaiApiKey,
    model: config.realtimeModel,
    voice: config.realtimeVoice,
    webSearch: webSearch.available,
    mcp: config.realtimeMcp,
    taskWebSearch: config.taskWebSearch,
    home: home.available,
    ...(ail ? { integrations: (locale: Locale, page?: string) => ail.registry.functionSpecs("api_key", locale, page) } : {}),
    ...(calendarReader ? { calendarBriefing: true } : {}),
    night: () => dayNight.coreMode() === "night",
    ...(duckMemoryHonest ? { screenlessPage: duckScreenless } : {}),
  });
  /** DUCK-MEM-1：鴨子終端、沒有記憶 binding 時（只有 ChatGPT 方案路徑；API key 路徑沒有旁路就聽不到逐字稿）。 */
  const duckNoMemory = (ctx: SessionContext): LiveMemoryPort | null => duckScreenless(ctx.page) ? new DuckNoMemoryPort({ now: ctx.now, ...(ctx.locale ? { locale: ctx.locale } : {}) }) : null;
  const liveCaps = () => ({ webSearch: true, mcp: [], taskWebSearch: config.taskWebSearch, home: home.available, ...(ail ? { integrations: (locale: Locale, page?: string) => ail.registry.functionSpecs("live", locale, page) } : {}) });
  // MEM-2：ChatGPT 方案即時語音的記憶同意鍵（provider codex，獨立於 chatgpt）；沒有 Codex 登入時為 null。
  const liveTarget = () => codexTarget(codexAuth.accountSubject());
  // 開場句挑選（固定清單、依本機時段、避開上一次）：家人辨識的決策與 live 保底共用一個。
  const greetings = new GreetingPicker();
  const live = new LiveRoute({
    auth: codexAuth,
    voice: () => realtimePrefs.view().live_voice,
    model: config.liveModel,
    clientVersion: config.nousVersion,
    capabilities: () => ({ webSearch: true, home: home.available }),
    // memoryOn：這通記憶開著而且有 codex 同意（LiveMemoryBinding.memoryActive）才加記憶規則；否則和 MEM-2 之前一樣。
    instructions: (ctx, memoryOn) => buildLiveInstructions(ctx.tasks(), new Date(), {
      integrations: withPage(liveCaps(), ctx.page).integrations,
      mcp: config.realtimeMcp,
      memory: !!memoryOn,
      calendarBriefing: !!calendarReader,
      night: dayNight.coreMode() === "night",
      ...(duckScreenless(ctx.page) ? { screenlessMemory: true } : {}),
    }, ctx.locale),
    // PRO-2：行程問句的回答（核心從 sideband 聽）。
    followUp: (sessionId: string) => proactive.followUp(sessionId),
    // MEM-4b：voice（受保護的語音交辦）只改 delegate_task 的處理，不影響說明與工具表。
    caller: (ctx, mem, voice) =>
      new LiveToolCaller({ locale: ctx.locale, responses: codex, caps: () => ({ ...liveCaps(), memory: !!mem, ...(duckScreenless(ctx.page) ? { screenlessMemory: true } : {}) }), host: ctx.host, tasks: ctx.tasks, approval: ctx.approval, now: ctx.now, log, ...(mem ? { memory: mem } : {}), ...(voice ? { voice } : {}), ...(ail ? { integrations: { dispatcher: ail.dispatcher, sessionId: ctx.sessionId, ...(ctx.page ? { page: ctx.page } : {}) } } : {}) }),
    // MEM-2：每通通話一個記憶 binding（server/memory/live.ts）；瀏覽器版沒有記憶層。
    // MEM-3：頁面的確認卡（MCP、家電）開著時不開語音記憶卡（兩條路徑一致）。
    // DUCK-MEM-1：鴨子終端的通話帶 screenless；沒有記憶層（瀏覽器版）時鴨子終端改用 DuckNoMemoryPort（只照實說記不了）。
    ...(memoryOpts
      ? { memory: (ctx: SessionContext) => !memoryFor(ctx.page) ? null : memory?.openLive({ lookToTalk: !!ctx.lookToTalk, rebuild: !!ctx.rebuild, now: ctx.now, locale: ctx.locale, approvalOpen: () => ctx.approval().open, page: ctx.page, ...(duckScreenless(ctx.page) ? { screenless: true } : {}) }) ?? duckNoMemory(ctx) }
      : duckMemoryHonest ? { memory: duckNoMemory } : {}),
    // 看著說話的問候（ID-02）：頁面只帶互動 ID，短句由家人辨識的核心決策組成；瀏覽器版（沒有 identity）一律「我在」。
    greeting: liveGreetingSource(() => identity, greetings, proactive),
    palmQuietDelegation: config.palmQuietDelegation,
    ...(duckLink ? { logLengthOnly: (page: string | undefined) => page === config.duck.terminal } : {}),
    ...(duckCalls ? { calls: duckCalls } : {}),
    log,
  });
  // MEM-3：API key 即時語音的記憶（核心旁路，server/apikey-call.ts）。放行旗標（NOUS_MEMORY_ROUTES）沒開時 binding 一律 route_off，
  // 不開旁路，請求和 MEM-2 之前一樣；瀏覽器版沒有記憶層。
  const apiKeyMemoryReleased = config.memoryRoutes.api_key;
  const apiKeyTarget = () => (apiKeyMemoryReleased ? openaiRealtimeTarget(config.openaiApiKey) : null);
  const apiKeyRoute = new ApiKeyRoute(realtime, !!config.openaiApiKey, config.realtimeVoice, {
    ...(memoryOpts ? { memory: (ctx: SessionContext) => !memoryFor(ctx.page) ? null : memory?.openVoice("api_key", { lookToTalk: !!ctx.lookToTalk, rebuild: !!ctx.rebuild, now: ctx.now, locale: ctx.locale, approvalOpen: () => ctx.approval().open, page: ctx.page, ...(duckScreenless(ctx.page) ? { screenless: true } : {}) }) ?? null } : {}),
    log,
    followUp: (sessionId: string) => proactive.followUp(sessionId),
    ...(duckCalls ? { calls: duckCalls } : {}),
  });
  const camera = new CameraSettingsStore({ base: config.camera, dir: config.configDir, onChange: () => notify(), log });
  const voice = new VoiceSettingsStore({ dir: config.configDir, onChange: () => notify(), log });
  const faceTuning = new FaceTuningStore({ dir: config.configDir, onChange: () => notify(), log });
  // WK-01a：NOUS_WAKE=on 才建立喚醒偏好（wake.json）與核對引擎；關閉時完全不碰這兩樣，settings 與之前相同。
  const wakeRuntime = config.wake ? checkWakeRuntime(options.wakeRuntimeDir ?? null) : null;
  if (wakeRuntime && wakeRuntime.state !== "ok") log(`喚醒引擎：${wakeRuntime.state}（${wakeRuntime.problems.join("、") || "清單沒有檔案或未設定資料夾"}）`);
  const wakeStore = config.wake ? new WakeSettingsStore({ dir: config.configDir, onChange: () => notify(), log }) : null;
  // 聲音輸入／輸出（audio.json，不綁旗標）。wake.json 舊的 device_id 不搬（常駐聆聽跟著這裡，預設＝系統預設）。
  const audio = new AudioSettingsStore({ dir: config.configDir, onChange: () => notify(), log });
  const wake = wakeStore && wakeRuntime
    ? { view: () => wakeStore.view(), update: (patch: Parameters<WakeSettingsStore["update"]>[0]) => wakeStore.update(patch), runtime: () => wakeRuntime.state }
    : undefined;
  // MEM-4a：macOS App 加密保存全部任務（金鑰不可用或鎖被占用時 vault 為 null，TaskStore 照實處理並記 log）。
  let vault: SealedVault | null = null;
  let vaultFailure: VaultFailure | null = null;
  if (options.tasks) {
    try {
      vault = SealedVault.open({ dir: options.tasks.dir ?? join(options.dataDir, "sealed"), secretBox: options.tasks.secretBox, lockProvider: options.tasks.lockProvider });
    } catch (error) {
      vaultFailure = error instanceof VaultError ? error.code : "unavailable";
    }
  }
  const hintFile = memoryOpts?.hintFile ?? join(config.configDir, "memory-enabled.json");
  const store = new TaskStore(options.dataDir, options.tasks ? {
    vault, failure: vaultFailure, log,
    // 審查 M4a：上次執行時記憶已關閉，就在載入時撤回帶記憶的成果（不必等記憶檔開啟）。
    ...(memoryOpts ? { memoryEnabled: () => memoryEnabledHint(hintFile).get() } : {}),
  } : undefined);
  const runner = new TaskRunner(store, providers, config.maxConcurrent);
  // MEM-4c：已結束受保護任務的解密內容閒置 10 分鐘（PLAINTEXT_IDLE_MS）就丟棄；每分鐘檢查一次。
  const plaintextTimer = options.tasks ? setInterval(() => store.dropIfIdle(), 60_000) : null;
  plaintextTimer?.unref?.();
  // MEM-4c 審查 M1：每次丟棄都通知主視窗（只有原因）。
  if (options.tasks?.onPlaintextDropped) {
    const notifyDropped = options.tasks.onPlaintextDropped;
    store.subscribeDropped((reason) => notifyDropped(reason));
  }
  // 審查 minor 4：執行前核對受保護交辦的同意對象仍是目前設定的帳號。
  runner.setTargetCheck((target) => providers.chatTargets().some((t) => t.provider === target.provider && t.account === target.account));
  // 審查 minor 6：加密檔與明文備份排除在 Time Machine 之外（失敗只記 log）。
  if (options.tasks?.excludeFromBackup) {
    const exclude = options.tasks.excludeFromBackup;
    for (const dir of [vault?.dir, ...store.vaultStatus().backups.map((name) => join(options.dataDir, name))]) {
      if (dir) void exclude(dir).catch(() => log("任務保存：Time Machine 排除失敗"));
    }
  }
  // 雜湊核對沒過（缺檔或不符）就不提供 /face-runtime/，頁面也就載不到未核對的模型。
  const runtime = checkFaceRuntime(options.identity?.modelDir ?? null);
  const faceRuntimeDir = runtime.state === "ok" ? (options.identity?.modelDir ?? null) : null;
  if (options.identity && runtime.state !== "ok") log(`家人辨識模型：${runtime.state}（${runtime.problems.join("、") || "未設定資料夾"}）`);
  // SP-01：講者模型另外核對；不通過只停用錄製聲音，不影響臉。
  const speakerRuntime = checkSpeakerRuntime(options.identity?.speakerModelDir ?? null);
  const speakerRuntimeDir = speakerRuntime.state === "ok" ? (options.identity?.speakerModelDir ?? null) : null;
  if (options.identity && speakerRuntime.state !== "ok") log(`家人聲音模型：${speakerRuntime.state}（${speakerRuntime.problems.join("、") || "未設定資料夾"}）`);
  const identity = options.identity
    ? new IdentityService({
        store: new GalleryStore({ dir: options.identity.dir, secretBox: options.identity.secretBox, excludeFromBackup: options.identity.excludeFromBackup, log }),
        confirm: options.identity.confirm,
        // 終端機的鏡頭在 Pi 本機開關：這裡只看 Mac 的鏡頭功能有沒有啟用，鏡頭是否真的在跑由 IdentityService 依那個頁面的回報判斷。
        camera: (source) => {
          const cam = camera.view();
          return cam.enabled && (isTerminalId(source) || cam.active);
        },
        // 只給 Mac 主視窗；終端機的三個設定用頁面的回報（IdentityService）。
        ambient: () => {
          const cam = camera.view();
          return { look_to_talk: cam.look_to_talk, look_to_talk_greet: cam.look_to_talk_greet, look_to_talk_greet_name: cam.look_to_talk_greet_name };
        },
        runtime,
        model: FACE_MODEL_VERSION,
        speakerRuntime,
        speakerModel: SPEAKER_MODEL_VERSION,
        // SP-02a 測試開關（wake.json；只有 NOUS_WAKE=on 才有）：喚醒時認不出臉，只憑聲音也叫名字。
        voiceNameTest: () => wakeStore?.view().voice_name_test === true,
        // SP-02b「通話中辨認說話者」（wake.json）。
        speakerInCall: () => wakeStore?.view().speaker_in_call === true,
        // 問候決策只接受 /api/realtime/start 發出、真的連上的互動 ID（server 在下面建立，呼叫時已存在）。
        claimGreeting: greetingClaims(() => server.realtimeSessions),
        // WK-02：喚醒開始、還沒決策的互動期間，同步辨識不需要「看著說話」設定（稱名設定仍要開）；RPI-ID：只看同一個頁面的喚醒。
        wakeGreetingOpen: (source) => server.realtimeSessions?.wakeGreetingOpen(source) ?? false,
        // MEM-3：API key 路徑的問候決策（有沒有稱名）交給那通的旁路，問候結束後才問臉部候選。
        apiKeyGreeted: (sessionId, named, spoken) => server.realtimeSessions?.greeted(sessionId, named, spoken),
        picker: greetings,
        // PRO-1：招呼後接的主動提醒（只有稱名的家人算認出；其餘用這台裝置今天第一次的規則）。
        briefing: proactive,
        // PRO-2：API key 通話有核心旁路才問行程（聽得到回答）。
        apiKeyListens: (sessionId) => server.realtimeSessions?.apiKeyListens(sessionId) ?? false,
        log,
        onChange: () => notify(),
        memory: (): IdentityMemoryLink | null => memory,
      })
    : null;
  const memory: MemoryService | null = memoryOpts
    ? new MemoryService({
        openStore: async () => {
          await memoryOpts.prepare?.();
          return MemoryStore.open({ dir: memoryOpts.dir, secretBox: memoryOpts.secretBox });
        },
        // ADR-0005：鴨子自己的記憶預設打開，不另外問；只給 ChatGPT 方案即時語音目前登入的帳號。
        ...(ownMemory ? { defaultOn: liveTarget } : {}),
        available: () => memoryOpts.secretBox.available(),
        // 記憶管理只在 API key 路徑已放行時才列出它的同意對象（openai_realtime）。
        targets: () => {
          const live = liveTarget();
          const apiKey = apiKeyTarget();
          return { current: providers.chatTarget(), all: [...providers.chatTargets(), ...(live ? [live] : []), ...(apiKey ? [apiKey] : [])], live, byRoute: { live, api_key: apiKey } };
        },
        boundary: new MemoryBoundary({ release: { api_key: apiKeyMemoryReleased, task: config.memoryRoutes.task } }),
        // MEM-5a：記憶建議與全家共用的「由誰記下」（NOUS_MEMORY_ROUTES 列出 suggest；預設關閉）。
        suggest: config.memoryRoutes.suggest,
        // MEM-5b：工作決定連到任務（NOUS_MEMORY_ROUTES 列出 work_summary；預設關閉）。
        workSummary: config.memoryRoutes.work_summary,
        // DUCK-MEM-2：鴨子終端用自己的一份本次人物（NOUS_MEMORY_ROUTES 列出 duck；預設關閉）。
        ...(duckMemoryHonest ? { duckTerminal: config.duck.terminal, duckGate, duckWrites: () => duckMemoryWrites(duckLink?.snapshot()) } : {}),
        // MEM-4a：受保護交辦的任務端（同意對象沿用目前任務引擎的 claude／chatgpt 同意；模擬引擎不帶記憶）與撤銷傳播。
        // MEM-5b：scopedList（工作決定卡與記憶清單的連結標題；撤回中與讀不到的給外殼）、taskState（不解密，只看在不在）。
        tasks: {
          sealed: () => store.sealed && store.vaultStatus().failure === null, mode: () => runner.mode, target: () => providers.chatTarget(), submit: (input) => runner.submitProtected(input), publicGet: (taskId) => store.publicGet(taskId),
          ...memoryTaskViews(store),
        },
        onResultsWithdrawn: (taskIds) => runner.revokeMemory(taskIds),
        // MEM-4c：撤回提交期間先隱藏、關閉記憶或記憶層關閉時丟棄解密內容。
        holdResults: (taskIds) => store.hold(taskIds),
        onPlaintextDrop: (reason) => store.dropPlaintext(reason),
        confirm: memoryOpts.confirm,
        identity: (): MemoryIdentityHooks | null => identity ? { candidate: (page) => identity.memoryCandidate(page), faceCandidate: (page) => identity.memoryFaceCandidate(page), people: () => identity.memoryPeople(), nameAllowed: (page) => identity.namingAllowed(page) } : null,
        afterOpen: memoryOpts.excludeFromBackup ? () => memoryOpts.excludeFromBackup!(memoryOpts.dir) : undefined,
        // 上次執行時記憶是否開著：加密檔外只留這一個布林值（不含內容），讓重啟後第一次打字就能取用記憶，
        // 而記憶沒開時查狀態、一般聊天都不碰 Keychain。
        enabledHint: memoryEnabledHint(hintFile),
        // RPI-ID：Mac 主視窗照舊經 IPC 通知；另外經 SSE 廣播一個不含內容的事件，Pi 等終端機頁面也會重讀狀態。
        onPresence: () => {
          memoryOpts.onPresence?.();
          notifyPresence();
        },
        log,
        onChange: () => notify(),
      })
    : null;
  if (duckMemoryHonest && duckLink && memory) {
    let last = duckGate();
    const applyGate = () => {
      const now = duckGate();
      if (now === last) return;
      last = now;
      log(`鴨子：${now === "private" ? "隱私模式不准用記憶" : now === "off" ? "設定頁關了記憶" : "可以用記憶了（下一次喚醒起）"}`);
      if (now !== "open") memory.duckMemoryStopped(now === "off" ? "setting" : "privacy");
    };
    duckLink.onState(applyGate);
    duckLink.onHello(applyGate);
  }
  /** 只回報，不開檔：首次設定一直失敗時才不會一直重試。 */
  let reportDuckMemory = () => {};
  let openingDuckMemory = false;
  function openDuckMemory(): void {
    if (!memory || !duckMemoryHonest || openingDuckMemory) return;
    openingDuckMemory = true;
    void memory.duckOpen().catch(() => log("鴨子：記憶檔打不開")).finally(() => {
      openingDuckMemory = false;
      reportDuckMemory();
    });
  }
  if (duckLink) {
    duckMemoryStatus = () => !memory ? "no_layer" : !duckMemoryHonest ? "route_off" : memory.duckStatus();
    syncDuckMemory = () => {
      // 剛登入語音帳號：補做鴨子自己記憶的首次設定。
      if (ownMemory && memory?.duckStatus() === "not_setup") openDuckMemory();
      reportDuckMemory();
    };
    reportDuckMemory = () => {
      const now = duckMemoryHello().memory;
      const sent = duckLink.nousHello()?.memory;
      if (!now || (sent && sent.use === now.use && sent.write === now.write && sent.status === now.status)) return;
      if (duckLink.resendHello()) log(`鴨子：設定頁的記憶開關：使用${now.use ? "開" : "關"}、用說的記住${now.write ? "開" : "關"}（${now.status}）`);
    };
    duckLink.onHello((hello) => {
      syncDuckMemory();
      if (hello.memory || ownMemory) openDuckMemory();
    });
  }
  const terminals = new TerminalPresence({
    onChange: (status) => {
      log(status.connected ? `終端機已連線：${status.terminals.map((t) => t.id).join("、")}` : "終端機已斷線（心跳逾時）");
      options.onTerminalChange?.(status);
      // ALARM-3：終端機連上或斷線（心跳）會改變「到期時在哪裡響」，重推設定讓倒數只出現在會響的頁面。
      notify();
    },
  });
  const memoriesHoldLog = new MemoriesHoldLog(log);
  // ADR-0036 §3.4：只播不收（NOUS_DUCK_SPEAK_ONLY=trial 才建立）。現在只有試播會用；叫人起床說名字要等協定（Open_Duck_Mini 的提案）。
  const duckSpeaker: DuckSpeakOnly | null = duckLink && duckCalls && config.duck.speakOnly === "trial" ? new DuckSpeakOnly({
    terminal: config.duck.terminal,
    request: (action, token) => server.requestSpeak(config.duck.terminal, action, token),
    readiness: () => live.readiness(),
    connect: (sdp, instructions, events, signal) => live.openSpeakOnly(sdp, instructions, events, signal),
    busy: () => duckCalls.anyActive() || server.realtimeSessions?.occupied === true,
    log: (line) => log(`鴨子：${line}`),
  }) : null;
  const server = createApp({
    cameraEnable: options.cameraEnable ?? "http",
    terminals,
    memoriesHold: (terminal, report) => memoriesHoldLog.note(terminal, report),
    ...(duckSpeaker ? { onVoiceClaim: () => duckSpeaker.yield() } : {}),
    ...(duckBridge ? { voiceSessionObserver: (event) => {
      // 鴨子終端開始新的一通：上一通念過的預約草稿作廢。
      if (event.kind === "started" && event.page === config.duck.terminal) duckErrandTools?.dropDraft();
      seeTiming?.call(event);
      duckBridge.observe(event);
    } } : {}),
    // DUCK-2：鴨子當語音終端。喚醒權杖的核對與鴨子終端頁面回報的語音狀態（→ presence，有真的 speaking）。
    ...(duckBridge && duckWakes ? { duck: { terminal: config.duck.terminal, wakeSilenceS: () => duckWakeSilence().seconds, redeemWake: (token, page) => duckWakes.redeem(token, page), onPhase: (sessionId, phase) => {
      seeTiming?.phase(sessionId, phase);
      duckErrandTools?.onPhase(phase);
      duckCalls?.pagePhase(sessionId, phase);
      duckBridge.observe({ kind: "phase", sessionId, phase });
    }, onLevel: (sessionId, rms) => duckBridge.observe({ kind: "level", sessionId, rms }), onEmotion: (sessionId, expression, durationS) => duckBridge.observe({ kind: "emotion", sessionId, expression, durationS }), ...(duckSpeaker ? { speaker: {
      call: (token, page, sdp) => duckSpeaker.call(token, page, sdp),
      report: (token, page, state, reason) => duckSpeaker.report(token, page, state, reason),
      trial: () => duckSpeaker.speak(DUCK_SPEAK_TRIAL_SENTENCE),
    } } : {}) } } : {}),
    ...(duckPlacesEditor ? { duckPlaces: duckPlacesEditor } : {}),
    ...(duckMemoryPage ? { duckMemoryPage } : {}),
    terminalDisplay: new TerminalDisplay(),
    store,
    runner,
    settings: providers,
    auth,
    chat: providers,
    realtime,
    realtimeRoutes: { live, api_key: apiKeyRoute },
    realtimePrefs,
    codexAuth,
    realtimeAudio: options.audio,
    // 只限測試 build：丟掉停播回報，驗證強制靜音（docs/validation/memory-mem2-2026-10-30.md 第 8 步）。
    dropStopReport,
    // 只限測試 build：頁面收不到記憶撤銷（只靠核心 hangup；docs/validation/memory-mem3-2026-10-30.md 第 12 步）。
    hideRevokeFromPage,
    webSearch,
    photoSearch,
    images,
    home,
    ...(ail ? { integrations: ail } : {}),
    alarms,
    camera,
    faceTuning,
    voice,
    audio,
    proactive: { view: () => proactive.view(), update: (patch) => proactiveSettings.update(patch), prefetch: () => proactive.prefetch() },
    clock: {
      view: (source) => clockSettings.view(source),
      update: (patch) => clockSettings.update(patch),
      weatherNow: (locale) => weatherNowView({ service: weather, place: proactive.place()?.id ?? null, locale, now: Date.now, systemTimeZone: systemTimeZone() }),
    },
    dayNight: { view: () => dayNight.view(), update: (patch) => dayNight.update(patch) },
    homeCorner: {
      view: (source) => homeCornerSettings.view(source),
      update: (patch) => homeCornerSettings.update(patch),
      overview: () => homeOverview.view(),
    },
    memories,
    ...(config.earlySpeechRms !== null ? { earlySpeechRms: config.earlySpeechRms } : {}),
    identity: identity ?? undefined,
    // 鴨子自己的記憶不給頁面用：設定與聊天和沒有記憶層時一樣。
    memory: ownMemory ? undefined : memory ?? undefined,
    faceRuntimeDir,
    speakerRuntimeDir,
    // WK-02（F6）：每通即時語音的費用紀錄（configDir/voice-cost.jsonl，最近 500 筆，0600）。George 2026-10-31：
    // 一律記錄，不綁喚醒開關（NOUS_WAKE 關閉時也記；這是旗標關閉「逐位元組相同」唯一刻意的例外）。
    voiceCostLog: new VoiceCostLog({ dir: config.configDir, log }),
    ...(wake ? { wake, wakeRuntimeDir: wakeRuntime?.state === "ok" ? (options.wakeRuntimeDir ?? null) : null } : {}),
    port,
    devPort: config.devPort,
    distDir: options.distDir,
  });
  // DUCK-1：只接 /duck-link 的 WebSocket 升級；Host 必須是核心自己的埠（開發用的 Vite 埠不算），帶 Origin 的一律拒絕。
  duckLink?.attach(server, { hosts: new Set([`127.0.0.1:${port}`, `localhost:${port}`]) });
  // DUCK-2：鴨子本機偵測到喚醒詞（duck-link 的 wake_word 事件）→ 請鴨子終端的頁面開始一通即時語音。
  // 核心不碰音訊：收音與播放都在那個頁面（鴨子 Pi 上的瀏覽器）。頁面沒連著就只記 log，不假裝開始了。
  duckLink?.onEvent((event) => {
    if (event.event !== "wake_word" || !duckWakes) return;
    const terminal = config.duck.terminal;
    if (!server.connectedSources().has(terminal)) return void log(`鴨子：聽到喚醒詞，但終端頁面（?terminal=${terminal}）沒有連著，沒有開始對話`);
    const sent = server.requestVoice(terminal, duckWakes.issue(terminal));
    log(`鴨子：聽到喚醒詞，已請終端頁面（${terminal}）開始對話（${sent} 個頁面）`);
  });
  notify = () => {
    server.notifySettings();
    syncDuckMemory();
  };
  pageConnected = (source) => server.connectedSources().has(source) && (source === MAIN_SOURCE || terminals.status().terminals.some((t) => t.id === source));
  notifyPresence = server.notifyMemoryPresence;

  // 只綁本機位址，不對區域網路開放。
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const view = providers.view();
  log(`Nous 原型已啟動：http://localhost:${port}`);
  log(`目前引擎：${LABEL[view.provider]}（可在畫面上說「設定」切換）`);
  for (const p of view.providers) log(`  - ${p.label}：${p.available ? "可用" : "不可用"}，${p.detail}`);
  // 只印路徑與計費，不印權杖或帳號 ID。
  const rt = server.realtimeSessions?.info();
  const pref = realtimePrefs.view().route;
  log(`即時語音：${rt?.route ? `${rt.billing_line}（路徑偏好：${pref}）` : `不可用，${rt?.detail ?? "未設定"}（路徑偏好：${pref}）`}`);
  for (const option of rt?.routes ?? []) log(`  - ${option.id === "live" ? "ChatGPT 方案（Codex）" : "OpenAI API key"}：${option.available ? "可用" : "不可用"}，${option.detail}`);
  if (duckLink) log(`鴨子：duck-link 已開在 ws://127.0.0.1:${port}/duck-link（只聽本機；等鴨子經 SSH 通道連進來）；語音終端頁面：http://localhost:${port}/?terminal=${config.duck.terminal}`);
  if (duckPlacesEditor) {
    try {
      log(`鴨子：地點叫法編輯頁的網址在 ${duckPlacesEditor.writeUrl(port)}（只有這台 Mac 的使用者讀得到；每次啟動都會換）`);
    } catch (err) {
      log(`鴨子：地點叫法編輯頁的網址寫不進設定目錄（${(err as NodeJS.ErrnoException).code ?? "未知原因"}），這次打不開編輯頁`);
    }
  }
  log(`武陵居中控：${home.available ? "已設定" : "未設定"}，${home.detail}`);
  const cam = camera.view();
  log(`雙目鏡頭：${cam.enabled ? `啟用（${cam.label}，影像只在本機處理${cam.active ? "" : "；使用者已在設定關閉"}）` : "未啟用（NOUS_CAMERA=on 開啟）"}`);
  log(`憑證與設定目錄：${config.configDir}`);
  const idStatus = identity?.status();
  // gallery 要到第一次開 session 才載入：這裡只記模型與鏡頭的狀態，不碰 Keychain。
  if (ownMemory) {
    log(`鴨子自己的記憶：開著，存在 ${ownMemory.dir}（加密，金鑰在 macOS 鑰匙圈；和 Nous.app 的記憶是兩份）。NOUS_DUCK_MEMORY=off 關掉`);
    try {
      log(`鴨子：記憶管理頁的網址在 ${duckMemoryPage!.writeUrl(port)}（只有這台 Mac 的使用者讀得到；每次啟動都會換）`);
    } catch (err) {
      log(`鴨子：記憶管理頁的網址寫不進設定目錄（${(err as NodeJS.ErrnoException).code ?? "未知原因"}），這次打不開管理頁`);
    }
    openDuckMemory();
  }
  log(`家庭記憶：${memory && !ownMemory ? (memory.settingsStatus().available ? "可用（第一次使用時才開啟加密檔）" : "此 Mac 無法加密保存，停用") : "瀏覽器版不可用"}`);
  if (duckMemoryHonest && !memory) log("鴨子的對話：這個 Nous 沒有記憶功能；說「記住…」時會照實說沒有記住");
  if (memory) log(`家庭記憶的路徑：ChatGPT 方案即時語音已放行；OpenAI API key 即時語音${apiKeyMemoryReleased ? "已放行（NOUS_MEMORY_ROUTES，Mac gate 尚未通過）" : "未放行（預設關閉）"}；背景任務${config.memoryRoutes.task ? "已放行（NOUS_MEMORY_ROUTES，Mac gate 尚未通過）" : "未放行（預設關閉）"}；記憶建議${config.memoryRoutes.suggest ? "已放行（NOUS_MEMORY_ROUTES，另需在「記憶…」開啟；Mac gate 尚未通過）" : "未放行（預設關閉）"}；工作決定${config.memoryRoutes.work_summary ? "已放行（NOUS_MEMORY_ROUTES，Mac gate 尚未通過）" : "未放行（預設關閉）"}`);
  const vaultState = store.vaultStatus();
  log(`任務保存：${options.tasks ? (vaultState.mode === "sealed" ? (vaultState.failure ? `加密（金鑰不可用：${vaultState.failure}；新任務內容只留在記憶體）` : "加密") : `明文（這次無法加密：${vaultState.failure ?? (vaultState.migration && !vaultState.migration.ok ? `搬遷失敗於 ${vaultState.migration.step}` : "原因不明")}）`) : "明文（瀏覽器版不加密）"}；明文備份 ${vaultState.backups.length} 個`);
  if (!testMode && (env.NOUS_TEST_DROP_STOP_REPORT === "1" || env.NOUS_TEST_RENDERER_IGNORE_REVOKE === "1")) log("警告：只限測試的旗標沒有生效（需要 NOUS_TEST_MODE=1）");
  if (hideRevokeFromPage) log("警告：NOUS_TEST_RENDERER_IGNORE_REVOKE=1（只限測試）：記憶撤銷不會送給頁面，只靠核心 hangup 停止，1.5 秒後強制靜音");
  if (dropStopReport) log("警告：NOUS_TEST_DROP_STOP_REPORT=1（只限測試）：即時語音的停播回報會被丟掉，用來驗證強制靜音");
  log(`家人辨識：${idStatus ? (idStatus.disabled_reason ?? `可用（模型 ${runtime.state}${idStatus.limited_reason ? `；${idStatus.limited_reason}` : ""}；門檻未校準；家人資料在第一次打開時才載入）`) : "瀏覽器版不可用"}`);

  return {
    port,
    url: `http://localhost:${port}`,
    memoriesDir: config.memoriesDir,
    ...(identity ? { identity: { handle: (request: unknown, ctx: IdentityContext) => identity.handle(request, ctx), closeSessions: () => identity.closeSessions() } } : {}),
    ...(memory ? { memory: { handle: (request: unknown, ctx: { userInitiated?: boolean }) => memory.handle(request, ctx), closeSessions: () => memory.closeSessions(), suspendAll: () => memory.suspendAll() } } : {}),
    ...(wakeStore
      ? { wake: { setListen: (value: boolean) => void wakeStore.update({ wake_listen: value }), setVoiceNameTest: (value: boolean) => void wakeStore.update({ voice_name_test: value }) } }
      : {}),
    camera: {
      setActive: (value: boolean) => void camera.update({ active: value }),
      isActive: () => {
        const view = camera.view();
        return view.enabled && view.active;
      },
    },
    terminals: { status: () => terminals.status() },
    // ALARM-1：Mac 醒來時立刻檢查錯過的定時器；awakeNeeded 給 App 決定要不要阻止閒置睡眠。
    alarms: { tick: () => alarms.tick(), awakeNeeded: () => alarms.awakeNeeded() },
    // 費用防護：Mac 鎖定（只結束 App 主視窗的通話）或睡眠（全部）時，desktop/main.mjs 經這裡結束即時語音。
    realtime: { endAll: (reason: "os_lock" | "suspend", scope?: "app" | "all") => server.realtimeSessions?.endAll(reason, scope) ?? Promise.resolve() },
    ...(options.tasks ? { tasks: (() => {
      const ipc = createTaskIpc({ store, runner, memory, confirmDeleteBackups: options.tasks.confirmDeleteBackups, log });
      // MEM-4c：dropPlaintext＝OS 鎖定與睡眠（desktop/main.mjs 的 powerMonitor）時丟棄解密內容。
      return { handle: (request: unknown, ctx?: { userInitiated?: boolean }) => ipc(request, ctx), closeSessions: () => ipc.closeSessions(), dropPlaintext: (reason: PlaintextDropReason) => { store.dropPlaintext(reason); } };
    })() } : {}),
    close: () =>
      new Promise<void>((resolve) => {
        // 先讓家人辨識進入關閉狀態：結束 session，等待中的原生確認回來後也不寫檔。
        identity?.shutdown();
        void memory?.shutdown();
        terminals.dispose();
        duckBridge?.dispose();
        duckPresence?.stop();
        dockPlug?.stop();
        duckAutonomy?.stop();
        duckPowerNotes?.stop();
        duckErrandReporter?.stop();
        duckErrands?.dispose();
        duckAct?.stop();
        duckSpeaker?.yield();
        void duckLink?.stop();
        alarms.dispose();
        // MEM-4c：結束 App 時丟棄解密內容與索引（只是放掉參照，不是安全抹除）。
        if (plaintextTimer) clearInterval(plaintextTimer);
        store.dropPlaintext("quit");
        vault?.close();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * live 路徑的問候文字來源（ID-02）：頁面 POST greeting 的文字只當互動 ID，連同這個 live 工作階段的 ID 交給
 * IdentityService.takeLiveGreeting；沒有家人辨識（瀏覽器版）或取不到時，由核心從固定清單挑一句不含名字的（例如「我在」「早安」）。
 */
export function liveGreetingSource(identity: () => IdentityService | null, picker: GreetingPicker, proactive?: BriefingPort): (interaction: string, sessionId: string, locale?: Locale, use?: boolean) => LiveGreeting {
  return (interaction, sessionId, locale, use = true) => {
    const decided = identity()?.takeLiveGreeting(interaction, sessionId, use);
    if (decided) return decided;
    // PRO-1：沒有決策（瀏覽器版、決策逾時）：沒認出是誰，用這台裝置今天第一次的規則；真的要送出才組句與記下。
    const composed = use ? (proactive?.compose(null, normalizeLocale(locale)) ?? null) : null;
    // 放不進一段 sideband append：拿掉放不下的段落（不記成說過）。
    const loc = normalizeLocale(locale);
    const plain = picker.plainLive(locale);
    const base = plain.sentence;
    const briefing = composed ? fitBriefing(composed, (extra) => fitsLiveAppend(liveGreetingText(appendBriefing(base, extra, loc), loc))) : null;
    if (!briefing) return plain;
    const sentence = appendBriefing(base, briefing.sentence, loc);
    const greeting = { id: plain.id, sentence, text: liveGreetingText(sentence, loc) };
    proactive?.commit(briefing, { sessionId, spoken: greeting.sentence });
    return greeting;
  };
}

/** IdentityService 的 claimGreeting：把核心發出的互動 ID 換成真的連上的工作階段（RealtimeSessions.claimGreeting）。 */
export function greetingClaims(sessions: () => RealtimeSessions | null): (interaction: string) => { route: RouteId; session_id: string; source: "look_to_talk" | "wake_word"; locale?: Locale } | null {
  return (interaction) => sessions()?.claimGreeting(interaction) ?? null;
}

/** 記憶開關提示（memory-enabled.json，只有 { enabled: boolean }）。讀寫失敗都當成「沒開」。 */
export function memoryEnabledHint(file: string): { get(): boolean; set(enabled: boolean): void } {
  return {
    get: () => {
      try { return (JSON.parse(readFileSync(file, "utf8")) as { enabled?: unknown }).enabled === true; } catch { return false; }
    },
    set: (enabled) => {
      writeAtomic(file, JSON.stringify({ enabled }), { mode: 0o600, mkdir: true });
    },
  };
}

/** 先試指定的埠；被占用時讓系統分配一個空閒埠。 */
async function freePort(preferred: number): Promise<number> {
  const tryListen = (port: number) =>
    new Promise<number | null>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(null));
      probe.listen(port, "127.0.0.1", () => {
        const actual = (probe.address() as { port: number }).port;
        probe.close(() => resolve(actual));
      });
    });
  return (await tryListen(preferred)) ?? (await tryListen(0))!;
}
