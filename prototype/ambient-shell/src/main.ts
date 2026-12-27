import { t, msg, getLocale, setLocale, onLocaleChange, transcriptText, applyStaticTranslations, type Locale } from "./i18n.ts";
import { AlarmRing } from "./alarm-ring.ts";
import { browserRingSound, browserTickSound } from "./alarm-sound.ts";
import { ALARM_WRITE_PATH, ringPeakVolume } from "../shared/alarm.ts";
import "./style.css";
import { computeProgress, isActive, queueText, sortForProgress } from "../shared/progress.ts";
import { DEFAULT_FACE_TUNING } from "../shared/face-tuning.ts";
import { CHATGPT_USAGE_URL, type Artifact, type ExecutorMode, type ServerEvent, type SettingsView, type Task } from "../shared/types.ts";
import { ApiError, api, newRequestId, streamChat, subscribeEvents, type HomeControlArgs, type RealtimeTicket } from "./api.ts";
import { ConversationSession } from "./conversation.ts";
import { cameraShouldRun, matchCameraCommand, SenseController, zoneOf, type SenseSnapshot } from "./sense/controller.ts";
import type { PreviewTargets, SensePipeline } from "./sense/pipeline.ts";
import { DEFAULT_CAMERA_PREFS, type CameraPrefsPatch, type PointZone, type SensorState } from "../shared/sense.ts";
import { TerminalCameraPrefs } from "./terminal-camera.ts";
import { formatSeconds } from "../shared/prefs.ts";
import { DEFAULT_VOICE_PREFS, idleTimeoutsMs, maxCallMs, type VoicePrefs, type VoicePrefsPatch } from "../shared/voice-prefs.ts";
import { CallLifecycle } from "./call-lifecycle.ts";
import { CALL_METER_TEXT, callMeterText } from "../shared/call-meter.ts";
import {
  browserRealtimeDeps,
  realtimeSupported,
  RealtimeVoice,
  type ApprovalOutcome,
  type ApprovalRequest,
  type HomeResult,
  type RealtimeCallbacks,
  type RealtimePhase,
} from "./realtime.ts";
import { browserWatchLevel, LiveVoice, orphanStopReport } from "./live-voice.ts";
import { greetingFor, idleSession, newInteractionId, openRealtime, wakeTriggerAction, type GreetingOnce, type RealtimeSession, type RealtimeStartSource, type SessionDecision } from "./realtime-session.ts";
import { CALL_END_TEXT, type CallAnswer, type LiveCoreEvent, type LiveMemoryReason, type RealtimeServerEvent, type RouteId } from "../shared/realtime-route.ts";
import { Brain } from "./brain.ts";
import { BrainGate, drawsAtLoad } from "./brain-gate.ts";
import { applyProfile, loadGpuDrawing, loadProfile, memoriesRenderBudget, saveGpuDrawing, saveProfile, type PerformanceProfile, type RenderBudget } from "./performance.ts";
import { MEMORIES_OFF, memoryCaption, stepMemories, wakeMemories, type MemoriesItem, type MemoriesState } from "../shared/memories.ts";
import { MEMORIES_TIMING, MemoriesPresenter, refreshMemoriesItems } from "./memories.ts";
import { MemoriesHoldTracker } from "../shared/memories-hold.ts";
import { ClockCorner } from "./clock-corner.ts";
import { HomeCorner } from "./home-corner.ts";
import { CUE_TIMING, ProcessingCue, processingSource } from "./processing-cue.ts";
import { browserProcessingSound } from "./processing-sound.ts";
import { classifyDomain, DOMAINS, isDomain } from "../shared/domain.ts";
import { activityDescription, collectRegionActivity, type RegionActivity } from "./region-activity.ts";
import { formatCount } from "./format.ts";
import { homeControlLine, homeStatusLine } from "../shared/home.ts";
import { classify, settingsReply } from "./intent.ts";
import { matchVoiceCommand, RealtimeLocalCommands } from "./voice-command.ts";
import { runDesktopCommand } from "./desktop-command.ts";
import { startTerminalHeartbeat } from "./terminal-heartbeat.ts";
import { TerminalResultDismiss } from "./result-dismiss.ts";
import { CallSurfaceGate, callSurfaceToClose, ConnectWatch, IdleInputGuard, inputAfterCall, stopClosesSearch, type CallStopBy } from "./call-end.ts";
import { ScreenReporter } from "./screen-reporter.ts";
import { selectBridges } from "./identity-bridge.ts";
import { PAGE_PACE, pageTerminal, type TerminalPageReport } from "../shared/terminal.ts";
import { FamilyView } from "./family-view.ts";
import { HistoryView } from "./history-view.ts";
import { applyPlaintextDrop, ProtectedTasks, vaultNotice, type PlaintextDropReason } from "./protected-tasks.ts";
import type { TasksRequest, TasksResponse, VaultView } from "../shared/protected-tasks.ts";
import { WakeCalibrationView } from "./wake-calibration-view.ts";
import { conversationPersonLabel, liveMemoryLabel, MemoryView, MEMORY_BROWSER_UNAVAILABLE, memoryText, PresenceNotice, presenceLabel, receiptsText, SuggestionPrompt } from "./memory-view.ts";
import type { MemoryPresenceView, MemoryRequest, MemoryResponse, MemoryStatusView, MemoryTurnView } from "../shared/memory.ts";
import { IdentityClient, type WorkerLike } from "./sense/identity-client.ts";
import { AmbientIdentity } from "./sense/identity-ambient.ts";
import { LookTimeline } from "./look-timeline.ts";
import type { IdentityRequest, IdentityResponse } from "../shared/identity.ts";
import faceRuntime from "../shared/face-runtime.json" with { type: "json" };
import speakerRuntime from "../shared/speaker-runtime.json" with { type: "json" };
import { OWN_MICROPHONE, SPEAKER_RUNTIME_ASSETS, tapStream, type MicSource, type SpeakerWorkerLike } from "./speaker/recorder.ts";
import { WakeVoice } from "./speaker/wake-voice.ts";
import { evaluateSurface } from "./presentation-policy.ts";
import { blocksAutoTalk, initialShell, keepPinnedSettings, reduceShell, type ShellEvent, type ShellState, type Surface } from "./shell-state.ts";
import {
  progressStructureKey,
  refreshTimers,
  renderArtifact,
  renderError,
  renderNotice,
  renderSearch,
  applySearchImage,
  applySearchHighlight,
  renderProgress,
  renderSettings,
  renderConfirm,
  refreshCountdowns,
  refreshPerformanceReadout,
  updateLiveCounts,
  type ConfirmDetail,
  type ViewActions,
  type IntegrationPanelState,
  type VoiceRelayActions,
  type VoiceRelayPanelState,
  emptyVoiceRelayPanel,
  MAX_LISTED,
} from "./views.ts";
import { speakFinished, speakProgress } from "./speech-text.ts";
import { DuckWakeWatch } from "./duck-wake-watch.ts";
import { duckWakeSilenceMs } from "../shared/duck-terminal.ts";
import { DuckSpeechLevel } from "./duck-speech-level.ts";
import { DuckSpeaker } from "./duck-speak-only.ts";
import { DuckSpeechEmotionTracker } from "./duck-speech-emotion.ts";
import type { PowerEvent, WakeCallWatch, WakeController } from "./audio/index.ts";
import { DEFAULT_WAKE_SILENCE_S, WAKE_REASON_LABEL, WAKE_START_RATE, WAKE_TEXT, type WakeReason, type WakeReport, type WakeSettingsView, type WakeTrigger } from "../shared/wake.ts";
import { parsePageEndReason, type PageEndReason } from "../shared/voice-cost.ts";
import { audioDevices, type AudioDeviceEvent } from "./audio-devices.ts";
import { DAY_NIGHT_KEY, dayNightReasonText, loadLumaThresholds, saveLumaThresholds, VOICE_VOLUME_TEXT, voiceVolume } from "./voice-volume.ts";
import { SettingsEntry, settingsEntryEnabled } from "./settings-entry.ts";
import { voiceVolumeOutput } from "../shared/voice-volume.ts";
import { activeOverride, currentLight, dayNightToolOutput, decideDayNight, INITIAL_LIGHT, nextLight, nightEffects, type DayNightOverride, type DayNightPatch, type DayNightPrefs, type DayNightToolRequest, type LightState, type LumaThresholds, type NightEffects } from "../shared/day-night.ts";
import { LightMeter, type LightWorkerLike } from "./light-meter.ts";
import type { TerminalWindowPanelState, VoiceVolumePanelState } from "./views.ts";
import { WINDOW_NO_RESPONSE_MS, windowModeFromSearch } from "../shared/terminal-window.ts";
import { classifyPhotoError, classifySearchError, dismissEmptySearch, planSearchSurface, READ_ALONG_CHARS_PER_S, SEARCH_ERROR_TEXT, SearchPanelController, shouldAutoClose, UtteranceRequests } from "./search-panel.ts";
import { photoSearchToolOutput } from "../shared/photo-search.ts";
import { searchToolOutput, type SearchCandidate } from "../shared/web-search.ts";
import { AUDIO_TEXT, inputStatus, labelBackfill, outputStatus, type AudioMenuReport, type AudioPrefsPatch } from "../shared/audio-devices.ts";
import {
  PushToTalk,
  VoiceConversation,
  hasVoiceConsent,
  onSpeechActivity,
  saveVoiceConsent,
  speakText,
  speechSupported,
  type ConsentKind,
  type ConversationState,
} from "./voice.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** macOS App（Electron）的 preload 提供；在一般瀏覽器裡不存在。 */
interface DesktopBridge {
  readonly initialLocale?: Locale;
  onLocaleChange?(listener: (locale: Locale) => void): () => void;
  openExternal(url: string): void;
  /** settings：設定的版本字串；變了 App 就重新讀取設定，選單列不會留著舊的「（目前）」。 */
  reportState(state: { voice: string; activeTasks: number; settings: string; locale: Locale; wake?: WakeReport; audio?: AudioMenuReport }): void;
  /** 家人辨識（只經 IPC 到 App 的核心；不走 HTTP）。舊版 App 沒有這一項。 */
  identity?(request: IdentityRequest): Promise<IdentityResponse>;
  /** 家庭記憶（docs/16 MEM-1；只經 IPC 到 App 的核心）。舊版 App 與瀏覽器版沒有這一項。 */
  memory?(request: MemoryRequest): Promise<MemoryResponse>;
  /** 本次人物世代改變的通知（不含內容）。 */
  onMemoryChange?(listener: () => void): () => void;
  /** MEM-4a：加密保存的任務（真實標題、成果、App 內搜尋、重做、刪除明文備份）；只經 IPC。舊版 App 與瀏覽器版沒有這一項。 */
  tasks?(request: TasksRequest): Promise<TasksResponse>;
  /** MEM-4c 審查 M1：核心丟棄解密內容（只有原因，不含內容）。舊版 App 與瀏覽器版沒有這一項。 */
  onTasksPlaintextDropped?(listener: (reason: PlaintextDropReason) => void): () => void;
  /** HIST-1 Mac 驗收 F4：成果紀錄刪除的原生確認（主程序的 dialog.showMessageBox，按鈕依目前語言）。舊版 App 與瀏覽器版沒有這一項。 */
  confirmDelete?(request: { title: string }): Promise<{ confirmed: boolean }>;
  /** WK-01a：系統睡眠、醒來、鎖定、解鎖（只有列舉值）。舊版 App 與瀏覽器版沒有這一項。 */
  onPower?(listener: (event: PowerEvent) => void): () => void;
  /** 服務模式：載入時是否已在服務模式（之後的改變經 onService）。舊版 App 與瀏覽器版沒有這一項。 */
  initialService?: boolean;
  /** 服務模式（Mac 交給 Pi 使用）的進入與離開（只有列舉值）。舊版 App 與瀏覽器版沒有這一項。 */
  onService?(listener: (event: "enter" | "exit") => void): () => void;
  /**
   * 打開鏡頭：主程序先顯示原生說明，使用者按「開啟」才由核心保存（HTTP 的 active: true 是 403）。不帶參數。
   * 舊版 App 與瀏覽器版沒有這一項。
   */
  cameraEnable?(): Promise<CameraEnableResult>;
}
type CameraEnableResult = { ok: true } | { ok: false; reason: "cancelled" | "unavailable" | "error"; message?: string };
declare global {
  interface Window {
    nousDesktop?: DesktopBridge;
  }
}

/**
 * RPI-ID：家人辨識與記憶的傳輸。Mac 主視窗是 IPC；Pi 等終端機頁面是 HTTP（只有認人與「正在用 X 的記憶」「不是我」）；
 * 一般瀏覽器是 null。登記、校準、記憶管理、打字聊天的記憶與記憶建議仍只看 window.nousDesktop。
 */
const bridges = selectBridges({ desktop: window.nousDesktop, search: location.search, page: terminalPageReport, http: { identity: api.terminalIdentity, memory: api.terminalMemory } });
/** 終端機頁面給核心的鏡頭回報：這個頁面實際套用的設定（Pi 本機的鏡頭設定）與鏡頭是否真的在跑。 */
function terminalPageReport(): TerminalPageReport {
  const cam = settings?.camera;
  return { camera_active: pipeline?.running === true, look_to_talk: cam?.look_to_talk === true, look_to_talk_greet: cam?.look_to_talk_greet === true, look_to_talk_greet_name: cam?.look_to_talk_greet_name === true };
}
const identityBridge = bridges.identity;
const presenceBridge = bridges.memory;
/** Pi 的效能保護（對話流暢優先）：終端機頁面的感知迴圈與同步辨識取樣頻率減半。 */
const pagePace = bridges.terminal !== null ? PAGE_PACE.terminal : PAGE_PACE.main;
/** 終端機頁面上，Mac 才有的畫面（家人辨識、記憶管理）說明要到 Mac 的 App 操作。 */
const TERMINAL_FAMILY_UNAVAILABLE = "家人辨識：登記與管理請在 Mac 的 Nous App 進行（這台終端機只用來認人）。";
const TERMINAL_MEMORY_UNAVAILABLE = "記憶：管理請在 Mac 的 Nous App 進行（這台終端機只顯示正在用誰的記憶）。";

const canvas = $<HTMLCanvasElement>("brain");
const regionActivity = $<HTMLParagraphElement>("region-activity");
const statusLine = $<HTMLParagraphElement>("status-line");
const caption = $<HTMLDivElement>("caption");
const form = $<HTMLFormElement>("command");
const input = $<HTMLInputElement>("command-input");
const micButton = $<HTMLButtonElement>("mic");
const micIndicator = $<HTMLSpanElement>("mic-indicator");
const consentBox = $<HTMLDivElement>("voice-consent");
const consentText = $<HTMLParagraphElement>("voice-consent-text");
const voiceModeButton = $<HTMLButtonElement>("voice-mode");
const voicePill = $<HTMLButtonElement>("voice-pill");
const subtitle = $<HTMLParagraphElement>("subtitle");
const engineLine = $<HTMLParagraphElement>("engine-line");
const commandError = $<HTMLParagraphElement>("command-error");
const surfaceRoot = $<HTMLDivElement>("surface-root");
const firstHint = $<HTMLParagraphElement>("first-hint");
const startConversation = $<HTMLButtonElement>("start-conversation");
const conversationReply = $<HTMLDivElement>("conversation-reply");
const conversationUser = $<HTMLParagraphElement>("conversation-user");
const conversationAnswer = $<HTMLParagraphElement>("conversation-answer");
const conversationStatus = $<HTMLParagraphElement>("conversation-status");
const conversationPerson = $<HTMLParagraphElement>("conversation-person");
const conversationNotice = $<HTMLParagraphElement>("conversation-notice");
const memoryLine = $<HTMLParagraphElement>("memory-line");
const memoryPersonLabel = $<HTMLLabelElement>("memory-person-label");
const memoryPerson = $<HTMLSelectElement>("memory-person");
/** 記憶的本次人物（核心回的；只在輸入列與對話 Surface 顯示，不建常駐側欄）。 */
let memoryPresence: MemoryPresenceView | null = null;
let memoryProfiles: { id: string; name: string }[] = [];
/** 帶記憶的一輪想交辦：在對話 Surface 裡問「要交辦這件事嗎？」（標題是使用者原句）。 */
let pendingDelegate: { title: string; requestId: string } | null = null;
/** turn 的原句（卡片處理完後，純記憶指令的回條要配這一句顯示）。 */
const memoryTurnText = new Map<string, string>();
/** MEM-5a：回覆下方的記憶建議（內容經 card_view；只有按「記住」才寫入）。 */
const suggestionPrompt = new SuggestionPrompt({
  bridge: window.nousDesktop?.memory ? { memory: (request) => window.nousDesktop!.memory!(request) } : null,
  applied: (view) => {
    if (view.history_reset) session.forgetMemoryHistory();
    setMemoryPresence(view.presence);
  },
  changed: () => render(),
});
/**
 * 記憶預設選人（George 2026-11-02）：一行「即將用／正在用 X 的記憶」與「不是我」（不是卡片、不擋聊天；收起只藏起來）。
 */
const presenceNoticeEl = $<HTMLDivElement>("presence-notice");
const presenceNotice = new PresenceNotice({
  bridge: presenceBridge ? { memory: presenceBridge } : null,
  presence: () => memoryPresence,
  applied: (view) => {
    if (view.history_reset) session.forgetMemoryHistory();
    setMemoryPresence(view.presence, view.status?.profiles.map(p => ({ id: p.id, name: p.name })));
    const receipts = receiptsText(view.receipts);
    if (receipts) showSubtitle(receipts, true);
  },
  changed: () => render(),
});
let developmentProvider: ExecutorMode | null = null;
let conversationEpoch = 0;
let pendingProviderSelection: { epoch: number; account: string } | null = null;

const isPi4 = bridges.terminal === "rpi4";
// DUCK-13：鴨子身上的終端頁面沒有螢幕，不畫電子腦（src/brain-gate.ts）；決定在 applyEffectiveSettings。
const brain = new BrainGate({
  create: () => new Brain(canvas, isPi4 ? 1.5 : 1),
  decided: (drawing) => {
    canvas.hidden = !drawing;
    document.documentElement.classList.toggle("no-decoration", !drawing);
  },
});
// 這台裝置的畫面效能（George 2026-11-05）：只改電子腦的繪製與背景模糊，存在這個頁面；Pi 終端機預設「平衡」。
// MEMO-1：播放回憶時電子腦降到「省電」的每秒格數與光暈，把 Pi 4 的 GPU／CPU 留給照片與影片解碼；收起後回到原本的設定。
// 2026-11-07：解析度維持這台裝置原本的設定（memoriesRenderBudget）。退到角落的那 1.2 秒仍用原本的每秒格數，移動才順，到位後才降。
let memoriesDimmed = false;
const performanceTargets = { setRenderBudget: (budget: RenderBudget) => brain.setRenderBudget(memoriesDimmed ? memoriesRenderBudget(budget) : budget), root: document.documentElement };
let memoriesDimTimer: ReturnType<typeof setTimeout> | null = null;
let performanceProfile: PerformanceProfile = loadProfile({ search: location.search, desktop: !!window.nousDesktop });
applyProfile(performanceProfile, performanceTargets);
// 「使用 GPU 繪製（WebGL）」（方案 B，docs/validation/brain-webgl-2026-11-07.md）：每台裝置預設關閉；沒有硬體 WebGL 或中斷時自動改回 Canvas。
let gpuDrawing = loadGpuDrawing();
brain.setRendererPreference(gpuDrawing);
brain.onRendererChange = (status) => {
  if (shell.surface?.kind === "settings") refreshPerformanceReadout(surfaceRoot, brain.frameStats(), status);
};
if (drawsAtLoad(bridges.terminal)) brain.start();

/**
 * MEMO-1 回憶模式：電子腦閒置 idle_s 後照片與影片從電子腦浮現；任何喚醒立即收起（shared/memories.ts 的狀態機）。
 * 斷線時視為關閉（核心不在就沒有照片可讀，也不留著過時的清單）。照片不點亮任何腦區。
 */
/** CLK-1：右上角的時間、日期與天氣（設定 settings.clock.enabled 打開時才有；被動讀數，不能點）。 */
const clockCorner = new ClockCorner({
  fetchWeather: (signal) => api.weatherNow(signal),
  locale: () => getLocale(),
  enlarged: isPi4,
});
/** HOME-1：左上角的家中狀態（設定 settings.home_corner.enabled 打開時才有；被動讀數，不能點、不能控制）。 */
const homeCorner = new HomeCorner({
  fetchOverview: (signal) => api.homeOverview(signal),
  locale: () => getLocale(),
  enlarged: isPi4,
});

const memoriesRoot = document.createElement("div");
memoriesRoot.id = "memories";
document.body.append(memoriesRoot);
const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
const memoriesPresenter = new MemoriesPresenter({
  root: memoriesRoot,
  reducedMotion: () => reducedMotion?.matches ?? false,
  origin: () => {
    const corner = brain.memoriesCorner();
    return { x: corner.x - window.innerWidth / 2, y: corner.y - window.innerHeight / 2 };
  },
  caption: (item) => memoryCaption(item, new Date(), getLocale()),
  onWake: () => wakeMemoriesNow(),
});
let memoriesState: MemoriesState = MEMORIES_OFF;
let memoriesItems: MemoriesItem[] = [];
let memoriesFetchedAt: number | null = null;
let memoriesFetching = false;
/** 最近一次讀清單失敗或逾時（診斷用；清單保留之前的）。 */
let memoriesFetchFailed = false;
let memoriesTicker: ReturnType<typeof setInterval> | null = null;
/** 回憶卡住 5 分鐘的診斷（只有固定名稱；終端機頁面放進心跳）。 */
const memoriesHold = new MemoriesHoldTracker();
/** 安全網：沒有草稿、沒人操作的空白輸入列約 60 秒後關掉（src/call-end.ts）。 */
const idleInput = new IdleInputGuard();
/** 終端機頁面（Pi kiosk）：沒有鍵盤，安全網即使有錯誤訊息也關空白輸入列（錯誤仍在字幕）。 */
const idleInputTerminal = pageTerminal(location.search, !!window.nousDesktop) !== null;
/**
 * 審查修正 8：終端機頁面（Pi）上，任務成果卡、失敗卡打開 5 分鐘沒人操作就收起（只關視圖，任務與成果都留著）。
 * Mac 主視窗不建立計時器。操作這張卡（點按、捲動、按鍵）重新計時。
 */
const resultDismiss = new TerminalResultDismiss(idleInputTerminal);
if (idleInputTerminal) {
  setInterval(() => {
    if (resultDismiss.step(performance.now(), shell.surface)) dispatch({ type: "dismiss" });
  }, 1000);
  for (const type of ["pointerdown", "wheel", "scroll", "keydown", "touchstart"] as const) {
    surfaceRoot.addEventListener(type, () => resultDismiss.touch(performance.now()), { capture: true, passive: true });
  }
}
let inputComposing = false;
for (const type of ["keydown", "pointerdown", "input", "wheel", "touchstart"] as const) {
  window.addEventListener(type, () => idleInput.touch(performance.now()), { capture: true, passive: true });
}
input.addEventListener("compositionstart", () => { inputComposing = true; });
input.addEventListener("compositionend", () => { inputComposing = false; });

/**
 * 背景處理中的提示（George 2026-11-02；docs/validation/brain-processing-cue-2026-11-02.md）：電子腦的「處理中」樣子與輕聲的聲納提示音。
 * 來源只有真的在執行的任務與還沒回來的即時語音查詢；聲音跟著「聲音輸出」設定，每一響期間喚醒防護不接受喚醒詞。
 */
/** 還沒回來的即時語音查詢（每次查詢一個遞增編號；最多算 CUE_TIMING.searchTimeoutMs）。 */
const realtimeSearches = new Set<number>();
let nextRealtimeSearch = 0;
/**
 * 即時語音的查詢結果畫面（George 2026-11-09）：編號候選 → 使用者選一則 → 重點跟讀 → 播放結束 N 秒後收起。
 * searchSurfaceId：目前顯示查詢結果的那張畫面；倒數到了只收起同一張。searchEpoch：通話結束就加一，晚到的查詢結果不再顯示。
 * searchRequests：使用者說完的每一句登記的 request id；打開查詢畫面要取用一個（模型自己決定的查詢不能自己打開畫面）。
 */
let searchSurfaceId: string | null = null;
let searchEpoch = 0;
const searchRequests = new UtteranceRequests(() => userRequest());
const searchPanel = new SearchPanelController({
  closeAfterMs: () => voicePrefs().search_close_s * 1000,
  charsPerSecond: () => READ_ALONG_CHARS_PER_S[getLocale() === "en" ? "en" : "zh-TW"],
  changed: () => {
    const state = searchPanel.state;
    if (shell.surface?.kind === "search" && state?.mode === "reading") applySearchHighlight(surfaceRoot, state.active);
  },
  autoClose: () => {
    if (shouldAutoClose(shell.surface, searchSurfaceId)) dispatch({ type: "dismiss" });
  },
});
/** 念話中的句數（speakText 可能重疊；同喚醒防護的計數）。 */
let speechActive = 0;
const processingCue = new ProcessingCue({
  createSound: () => browserProcessingSound({ sink: (ctx) => audioDevices.sink(ctx), release: (ctx) => audioDevices.release(ctx) }),
  guard: {
    // 每一響開始時的那一個喚醒控制器負責結束（中途換掉或關閉時，計數跟著舊的控制器一起丟掉）。
    begin: () => {
      cueGuardOwners.push(wake);
      wake?.begin("cue");
    },
    end: () => cueGuardOwners.shift()?.end("cue"),
  },
  onPing: () => brain.cuePing(),
});
const cueGuardOwners: (WakeController | null)[] = [];
voiceVolume.onChange(() => alarmRing.refreshVolume());

/**
 * ALARM-1：這個頁面的響鈴與倒數（真相在核心的 settings.alarms）。響鈴期間：喚醒偵測暫停（鈴聲不能觸發喚醒）、回憶模式收起、
 * 處理中音效暫停、通話不掛斷但 Nous 的聲音靜音（George 2026-11-09「較溫和」）。
 */
let alarmGuardOwner: WakeController | null = null;
/** 即時語音自己要的靜音（停播、記憶 hold、本機指令那一輪）；鈴響時另外疊上靜音，兩者合成，不互相蓋掉。 */
let liveWantsMuted = false;
function applyLiveMute(): void {
  if (liveAudio) liveAudio.muted = liveWantsMuted || alarmRing.ringing;
}
/** 鈴響時喚醒控制器必須帶著 alarm 防護（中途才建立或重建的控制器也要補上）。 */
function syncAlarmGuard(): void {
  // ALARM-3：倒數的滴答與試聽鈴聲也一樣不能觸發喚醒（倒數的前 20 秒沒有聲音，喚醒照常，可以說「取消」「再加 5 分鐘」）。
  const want = alarmRing.ringing || alarmRing.audible ? wake : null;
  if (alarmGuardOwner === want) return;
  alarmGuardOwner?.end("alarm");
  alarmGuardOwner = want;
  want?.begin("alarm");
}
const alarmRing = new AlarmRing({
  createSound: () => browserRingSound({ sink: (ctx) => audioDevices.sink(ctx), release: (ctx) => audioDevices.release(ctx) }),
  post: (path, body) => api.alarmPost(path, body).then((value) => {
    applySettings(value, true);
    render();
  }),
  peak: (kind, alarmMin) => ringPeakVolume(voiceVolume.current, kind === "alarm" ? alarmMin : 0),
  createTicks: () => browserTickSound({ sink: (ctx) => audioDevices.sink(ctx), release: (ctx) => audioDevices.release(ctx) }),
  onCountdownChange: () => {
    syncAlarmGuard();
    if (alarmRing.countingDown) wakeMemoriesNow();
    syncMemories();
    syncProcessingCue();
    syncScreen();
  },
  onRingingChange: (ringing) => {
    syncAlarmGuard();
    applyLiveMute();
    if (ringing) {
      globalThis.speechSynthesis?.pause();
      wakeMemoriesNow();
    } else {
      globalThis.speechSynthesis?.resume();
    }
    syncMemories();
    syncProcessingCue();
    // DN-3：Pi 夜間關著螢幕時，響鈴算「忙」，螢幕立刻亮起來。
    syncScreen();
  },
});

const tasks = new Map<string, Task>();
const artifacts = new Map<string, Artifact>();
const artifactErrors = new Map<string, string>();
/** 只有真實的使用者輸入會登記在這裡；Presentation Policy 以此驗證 user_request。 */
const userRequestIds = new Set<string>();
/** WIN-1：設定頁「離開全螢幕」按下後的狀態（頁面重新載入就清掉）。 */
let terminalWindowStatus: TerminalWindowPanelState["status"] = null;
let terminalWindowTimer: ReturnType<typeof setTimeout> | null = null;
/** 這個頁面的終端識別碼（Mac 視窗是 null，不畫全螢幕這一段）。 */
const windowTerminal = pageTerminal(location.search, !!window.nousDesktop);
/** 使用者打開的設定畫面；不是 null 時其他事件不會把它收起（見 keepPinnedSettings）。只在 Pi 等終端頁面釘住。 */
let pinnedSettings: Surface | null = null;
const pinSettingsOnThisPage = settingsEntryEnabled({ search: location.search, desktop: !!window.nousDesktop });
let shell: ShellState = initialShell;
let settings: SettingsView | null = null;
const terminalCamera = new TerminalCameraPrefs({ search: location.search, desktop: !!window.nousDesktop, storage: () => localStorage });
/** applySettings 收到不同的設定就加一；連同每次載入頁面不同的 pageLoadId 回報給 App（重新整理後版本重算也不會撞號）。 */
let settingsRevision = 0;
const pageLoadId = Math.random().toString(36).slice(2, 10);
let connected = false;
let renderedKey: string | null = null;

// 按下說話的語音輸入（明確啟動，不做背景喚醒）。
const voice = new PushToTalk({
  onCaptureChange: () => render(),
  onInterim: (text) => {
    input.value = text;
  },
  onFinal: (text) => {
    input.value = text;
    // 語音來源：不經記憶 IPC、不送 memory_turn（即時語音的記憶見 MEM-2；按下說話與語音模式要等 MEM-3）。
    void handleCommand(text, "speech");
  },
  onListeningChange: (listening) => {
    // WK-01a：Web Speech 自己開擷取：開始前完全讓出常駐聆聽的麥克風，結束後重新取得。
    wake?.webSpeech(listening || conversation.on);
    micIndicator.hidden = !listening;
    micButton.classList.toggle("recording", listening);
    micButton.setAttribute("aria-label", t(listening ? "停止收音" : "按下開始說話"));
    render();
  },
  onError: showCommandError,
});

/** 語音閒置秒數（voice.json，選單列或設定畫面可改）；收到核心的設定前用預設值。 */
function voicePrefs(): VoicePrefs {
  return settings?.voice ?? DEFAULT_VOICE_PREFS;
}

// 連續語音對話模式：開啟後不用按鍵，說完一句就處理一句，並用語音簡短回覆。
const conversation = new VoiceConversation(
  {
    onCaptureChange: () => render(),
    onPlaybackChange: () => render(),
    onUtterance: (text) => {
      session.interrupt();
      showTranscript("user", text);
      void handleCommand(text, "speech");
    },
    onInterim: (text) => showTranscript("user", text, true, true),
    onStateChange: renderVoiceState,
    onBargeIn: () => {
      session.interrupt();
      brain.pulse("step");
    },
    onSentenceSpoken: () => brain.pulse("stream", "language"),
    onClosed: (reason, code) => {
      showSubtitle(reason);
      session.interrupt();
      // 閒置自動關閉（code idle）和即時語音一樣只關空白輸入列；錯誤照實顯示、可以打字重試。
      if (inputAfterCall(code, input.value, shell.surface) === "close") {
        dispatch({ type: "input.close" });
        return;
      }
      dispatch({ type: "input.open" });
      showCommandError(reason);
    },
  },
  { idleMs: idleTimeoutsMs(undefined).voice_mode },
);
let pendingConsent: ConsentKind = "push";

// 即時語音模式：「開始語音對話」改用語音直接對語音。兩條路徑：ChatGPT 方案（Codex 登入，gpt-live-1-codex）
// 與 OpenAI API key（gpt-realtime）。路徑在開始時由本機核心決定（/api/realtime/start），之後不中途換。
/** 即時語音中交辦的任務：完成時請模型用語音轉告。 */
const realtimeTaskIds = new Set<string>();
/**
 * HIST-1 Mac F1：即時語音中使用者自己說的畫面指令（「進度如何」「看結果」「搜尋成果 晚餐」「收起」），和打字一樣在本機打開或關掉畫面：
 * 每一則逐字稿事件用 userRequest() 登記一個真實的請求 id（user_request）。只開關畫面，不停止任務、不結束通話。
 */
const realtimeCommands = new RealtimeLocalCommands({
  userRequest,
  dispatch,
  openHistory: (requestId, query) => openHistory(requestId, query),
  latestArtifact: () => {
    const task = latestArtifactTask();
    return task?.artifact_id ? { task_id: task.task_id, artifact_id: task.artifact_id } : null;
  },
  // 確認卡開著時換畫面＝拒絕：進度、成果、成果紀錄交給模型（「收起」仍和 Esc 一樣關掉並拒絕）。
  confirmOpen: () => shell.surface?.kind === "confirm",
});
/** 兩條路徑共用的 callbacks（工具、字幕、確認卡、腦區光脈衝都在這裡）：只建一次。 */
const realtimeCallbacks: RealtimeCallbacks = {
  onPhase: (phase) => {
    // DUCK-2：鴨子終端的頁面把真實的語音狀態回報給核心（→ 鴨子的互動狀態，含真的「說話中」）。失敗不影響通話。
    if (settings?.duck?.terminal && phase !== "off" && realtimeTicket) void api.realtimePhase(ticketOf(realtimeTicket), phase).catch(() => undefined);
    // DUCK-3：說話中才定時回報音量；其他階段停。
    if (settings?.duck?.terminal) duckSpeechLevel.phase(phase);
    // DUCK-7：開始播放＝這段回話的第 0 秒（逐句的情緒照估計的時間點送）；離開 speaking＝這段回話結束。
    if (settings?.duck?.terminal) duckSpeechEmotion.phase(phase);
    // HIST-1 Mac F1（審查 M3）：播放與開口的時間給本機指令的回音判斷。
    realtimeCommands.notePhase(phase);
    searchPanel.setPhase(phase);
    renderRealtimeState(phase);
  },
  onUserTranscript: (text) => {
    showTranscript("user", text);
    searchRequests.noted();
    // ALARM-1：通話中鈴響時，整句是「停」「關掉」「知道了」就在本機停鈴（不等模型）。
    alarmRing.stopByText(text, "voice");
    handleCameraCommand(text);
    // 說「收起」：記憶預設選人那一行也只藏起來（核心照常選定）。
    if (matchVoiceCommand(text)?.kind === "dismiss") presenceNotice.hide();
  },
  // 鏡頭指令照舊（本機照做、這句話仍送到 AI）；其他只有整句是明確的畫面指令、而且不是剛才助理念的話（回音）才在本機執行。
  onLocalCommand: (text) => matchCameraCommand(text) === null && realtimeCommands.handle(text) !== null,
  onAssistantPartial: (text) => {
    realtimeCommands.noteAssistantPartial(text);
    searchPanel.assistantPartial(text);
    if (settings?.duck?.terminal) duckSpeechEmotion.partial(text);
  },
  onAssistantTranscript: (text) => {
    if (settings?.duck?.terminal) duckSpeechEmotion.final();
    realtimeCommands.noteAssistant(text);
    searchPanel.assistantFinal(text);
    showTranscript("assistant", text);
  },
  onDelegate: delegateFromRealtime,
  // VOL-1：說「你講話大聲一點」「音量 60」：調這台裝置的對話音量（立即套用、保存在這個頁面）。
  // DN-2：說「切到夜間模式」「現在是白天」「今晚維持日間」「恢復自動」：改核心共用的手動切換。
  onDayNight: (request) => dayNightFromRealtime(request),
  onVoiceVolume: (request) => {
    const result = voiceVolume.change(request);
    const output = voiceVolumeOutput(result.outcome, { period: result.period, active: result.active });
    if (shell.surface?.kind === "settings") render();
    return output;
  },
  // MEM-4a：App 裡由核心依這條路徑的記憶同意給真實標題或外殼（George 2026-10-30）；瀏覽器版照舊。
  onGetTasks: async () => ({ ok: true, tasks: protectedTasks.available ? taskSummary(await protectedTasks.voiceTasks(realtimeTicket?.route === "live" ? "live" : "api_key")) : taskSummary() }),
  onWebSearch: webSearchFromRealtime,
  onSearchPhotos: searchPhotosFromRealtime,
  onShowSearchResult: (index) => {
    return searchPanel.pick(index, showSearchSurface);
  },
  onHomeStatus: homeStatusFromRealtime,
  onHomeControl: homeControlFromRealtime,
  onHomeConfirm: homeConfirmFromRealtime,
  onApprovalPrompt: showApproval,
  onApprovalResolved: closeApproval,
  onToolActivity: (text) => showSubtitle(text),
  // AIL-1：只有 NOUS_AIL=on（settings.integrations）時才有名稱；關閉時清單為空，行為和之前相同。
  integrationTools: () => settings?.integrations?.tools ?? [],
  onIntegrationTool: integrationFromRealtime,
  // 費用防護：快到每通上限：字幕＋提示音（只提醒一次，到上限頁面與核心都會結束）。
  onCallWarning: () => {
    showSubtitle(t(CALL_END_TEXT.warn, Math.round(realtime.maxCallMs / 60_000)), true);
    playCallWarning();
  },
  onClosed: (reason, code) => {
    // 費用防護自己結束（idle、max_duration）：原因交給 API key 路徑的費用紀錄（live 由 LiveVoice 的 end 帶）。
    const pageReason = parsePageEndReason(code);
    if (pageReason && realtimeTicket?.route === "api_key") noteEndReason(realtimeTicket.session_id, pageReason);
    realtimeCommands.reset();
    endCallSurfaces("system");
    wakeGreetingInteraction = null;
    connectWatch.cancel();
    ambient.endInteraction();
    endRealtimeTicket();
    sense.conversationEnded();
    showSubtitle(reason);
    // 正常結束（閒置、上限、道別）而且沒有草稿與畫面：只關空白輸入列（Pi 沒有鍵盤，開著會讓回憶一直「忙碌」）。
    // 真正的錯誤（斷線、開始失敗、伺服器錯誤）照實顯示原因並打開輸入列；之後沒人操作由 idleInput 安全網關掉。
    if (inputAfterCall(code, input.value, shell.surface) === "close") {
      dispatch({ type: "input.close" });
      return;
    }
    dispatch({ type: "input.open" });
    showCommandError(reason);
  },
};
/** 還沒開始過時是閒置物件，載入時讀 on／current 都安全。 */
let realtime: RealtimeSession = idleSession();
/**
 * WK-01a 常駐喚醒聆聽：只有核心給了 settings.wake（NOUS_WAKE=on）才以動態 import 載入 src/audio/；旗標關閉時一直是 null，
 * 頁面不載入任何音訊模組、不建立指示圖示、不回報喚醒狀態。
 */
let wake: WakeController | null = null;
/**
 * 服務模式（App 主程序的 nous:service）：Mac 的麥克風、喚醒與鏡頭停止，開始語音或鏡頭的指令一律忽略；不改任何保存的設定。
 * App 另外在權限處理器拒絕 media，這裡只是讓頁面照實停下來。
 */
let servicePaused = window.nousDesktop?.initialService === true;
/** SP-02a：喚醒時認聲音（喚醒詞片段＋連線前的話）；只有桌面版、喚醒控制器存在時有。 */
let wakeVoice: WakeVoice | null = null;
let wakeLoading = false;
/** 載入時已經有一通即時語音（它用的是原本的 getMicrophone）：等它結束才開始常駐聆聽，避免同時有兩個來源。 */
let wakeDeferred = false;
/** 通話中核心關掉了旗標：等這通結束才結束常駐聆聽（不停掉通話正在用的複製品）。 */
let wakeDisposePending = false;
/** 第一次看到的 settings.wake（載入完成前保留）。 */
let wakeInitial: WakeSettingsView | null = null;
let wakeReport: WakeReport | null = null;
let wakeIndicator: HTMLSpanElement | null = null;
/** 這次工作階段的路徑、計費與擁有者憑證（只在這個頁面）。 */
let realtimeTicket: SessionDecision | null = null;
let realtimeStarting = false;
let realtimeLocale: Locale = getLocale();
/** 進行中的開始流程；stopRealtime 中止它，之後的 await 回來時不會再開麥克風。 */
let realtimeStart: AbortController | null = null;
/** 費用防護：頁面正在關閉（pagehide）：結束通話的請求用 keepalive 送出。 */
let pageClosing = false;
/** 連線逾時：麥克風或 SDP 交換卡住時，REALTIME_CONNECT_TIMEOUT_MS 後照實結束，不永遠停在「連線中」。 */
const connectWatch = new ConnectWatch(() => {
  if (!realtimeStarting && realtime.current !== "connecting") return;
  stopRealtime(undefined, "system");
  showSubtitle(t(CONNECT_TIMEOUT_TEXT), true);
});
const CONNECT_TIMEOUT_TEXT = "即時語音連線逾時，已停止連線；請稍後再試。";
/**
 * 費用防護（src/call-lifecycle.ts）：App 鎖定／睡眠、瀏覽器與 Pi 背景超過 30 秒或關閉時結束通話；通話中每 15 秒向核心報到。
 */
const callLifecycle = new CallLifecycle({
  desktop: !!window.nousDesktop,
  active: () => realtime.on || realtimeStarting,
  connected: () => realtimeTicket !== null && realtime.callStartedAt !== null,
  callKey: () => realtimeTicket?.session_id ?? null,
  stop: (reason, message, keepalive) => {
    if (keepalive) pageClosing = true;
    stopRealtime(reason ?? undefined);
    showSubtitle(t(message), true);
  },
  alive: async (signal) => {
    const ticket = realtimeTicket;
    if (!ticket) return "ok";
    try {
      await api.realtimeAlive(ticketOf(ticket), ticket.route === "api_key" ? (realtime.usage ?? null) : null, signal);
      return "ok";
    } catch (err) {
      // 報到期間換了一通：舊的結果不影響新的。
      if (realtimeTicket !== ticket) return "ok";
      return err instanceof ApiError && err.status === 404 ? "gone" : "error";
    }
  },
});
/** WK-02：喚醒開始的通話的「沒人出聲就結束」計時（通話結束時停止）與它的麥克風音量來源（租到的那一份）。 */
let wakeCall: WakeCallWatch | null = null;
/** DUCK-2：鴨子喚醒開始的通話的「沒人出聲就結束」計時（只看通話階段，不碰音訊）。 */
let duckWakeWatch: DuckWakeWatch | null = null;
/**
 * DUCK-3：鴨子終端的頁面在 Nous 說話時回報回話的音量（遠端串流的 RMS，不是麥克風），鴨子跟著點頭。
 * 只有鴨子終端的頁面建立；量測掛在 trackedPlayRemote（兩條即時語音路徑都經過它，而且只拿到遠端串流）。
 */
const duckSpeechLevel = new DuckSpeechLevel({
  send: (rms) => {
    if (!settings?.duck?.terminal || !realtimeTicket) return;
    void api.realtimePhase(ticketOf(realtimeTicket), "speaking", rms).catch(() => undefined);
  },
});
/**
 * DUCK-7：鴨子終端的頁面在 Nous 說話時，依回話的逐字稿逐句判斷情緒（關鍵詞規則，shared/duck-speech-emotion.ts），
 * 照估計的時間點把情緒名稱與秒數交給核心 → 鴨子的眼睛跟著那句話換表情（Nous Duck ADR-0023）。不送文字。
 */
const duckSpeechEmotion = new DuckSpeechEmotionTracker({
  send: (emotion, durationS) => {
    if (!settings?.duck?.terminal || !realtimeTicket) return;
    void api.realtimeEmotion(ticketOf(realtimeTicket), emotion, durationS).catch(() => undefined);
  },
});
let wakeLevel: { stream: MediaStream; stop(): void } | null = null;
/** WK-02：喚醒開始、問候還沒決定的互動（這段時間同步辨識不需要「看著說話」設定，稱名設定仍要開）。 */
let wakeGreetingInteraction: string | null = null;
/** WK-02：沒有即時語音同意時由喚醒打開的同意說明（同意後以 wake_word 開始）與上次因喚醒打開說明的時間（每個限速時窗最多一次）。 */
let pendingWakeConsent: WakeTrigger | null = null;
let wakeConsentAskedAt: number | null = null;
/** WK-02（F6）：頁面說明的結束原因（session_id → no_voice），結束時交給核心的費用紀錄。 */
const realtimeEndReasons = new Map<string, PageEndReason>();
/** 這個頁面的 SSE 串流 ID（hello 帶來）；開始 ChatGPT 方案路徑時交給核心。 */
let sseClientId: string | null = null;
const liveListeners = new Set<(event: RealtimeServerEvent) => void>();
let liveAudio: HTMLAudioElement | null = null;
/** MEM-2：最後一個即時語音播放元素拆掉時是不是已暫停（停播核對用；MEM-3 起兩條路徑共用）。 */
let liveAudioPaused = true;
/** MEM-2：這通即時語音通話的記憶狀態（只有筆數與原因代碼；人物名稱來自 IPC 的 memoryPresence）。MEM-3 起兩條路徑共用。 */
let liveMemory: { used: number; reason: LiveMemoryReason | null } | null = null;
/** MEM-3：這通 API key 通話由核心處理、頁面略過的工具（POST /api/realtime/call 的回應帶來）。 */
let realtimeCoreTools: readonly string[] = [];
/** MEM-2：這個頁面開過的工作階段憑證（結束後收到記憶撤銷時仍要回報停播；MEM-3 起兩條路徑都記）。 */
const liveTickets = new Map<string, RealtimeTicket>();
/** 「這次沒有用到記憶：…尚未允許」每條路徑每次執行只說一次。 */
const consentNoticeShown = new Set<RouteId>();

/** MEM-3：沒有同意、沒有帳號時的原因依路徑不同（同意對象與帳號不同）。 */
const ROUTE_MEMORY_REASON: Record<RouteId, Partial<Record<LiveMemoryReason, string>>> = {
  live: {},
  api_key: {
    no_consent: "未用記憶（OpenAI API key 即時語音尚未允許）",
    no_account: "未用記憶（沒有設定 OPENAI_API_KEY）",
  },
};
const CONSENT_NOTICE: Record<RouteId, string> = {
  live: "這次沒有用到記憶：ChatGPT 方案即時語音尚未允許",
  api_key: "這次沒有用到記憶：OpenAI API key 即時語音尚未允許",
};
/**
 * 記憶沒設定或已關閉：狀態列什麼都不顯示（和 MEM-2 的 live 一樣）。記憶不可用（unavailable）照實顯示「未用記憶（記憶目前不可用）」，
 * 不說成「此路徑未啟用記憶」。
 */
const QUIET_MEMORY_REASONS: ReadonlySet<LiveMemoryReason> = new Set(["not_setup", "disabled"]);

function memoryReasonText(route: RouteId, reason: LiveMemoryReason): string {
  return ROUTE_MEMORY_REASON[route][reason] ?? LIVE_MEMORY_REASON[reason];
}

/** MEM-2：即時語音通話沒有用到記憶的原因（固定句，頁面翻譯）。 */
const LIVE_MEMORY_REASON: Record<LiveMemoryReason, string> = {
  not_setup: "未用記憶（記憶尚未設定）",
  disabled: "未用記憶（記憶已關閉）",
  unavailable: "未用記憶（記憶目前不可用）",
  no_consent: "未用記憶（ChatGPT 方案即時語音尚未允許）",
  no_account: "未用記憶（沒有 ChatGPT 方案登入）",
  route_disabled: "未用記憶（這次執行期間已停用）",
  waiting_candidate: "未用記憶（等你確認本次人物）",
  no_pinned: "未用記憶（沒有釘選的記憶；需要時才查）",
  route_off: "此路徑未啟用記憶",
  no_control: "未用記憶（接不上核心的控制連線，這通不帶記憶）",
  busy: "未用記憶（另一通即時語音正在使用記憶）",
};

/** MEM-2：live 通話的記憶事件。SSE 只帶卡片 ID、筆數與固定句；卡片內容經 IPC card_view 取得。 */
function onLiveMemoryEvent(event: Extract<LiveCoreEvent, { kind: "memory" | "memory_card" | "memory_default" | "memory_notice" | "delegate_blocked" | "delegate_card" | "delegated" }>): void {
  switch (event.kind) {
    case "memory":
      liveMemory = { used: event.used, reason: event.reason };
      noteConsentNotice(event.reason);
      render();
      break;
    case "memory_card": {
      if (!event.open) {
        if (memoryView.showing(event.card) && shell.surface?.kind === "memory") dispatch({ type: "dismiss" });
        break;
      }
      // 卡片內容非同步取回：期間通話結束（或換了一通）就不打開（審查修正 2）。
      const epoch = callSurfaces.capture();
      void memoryView.showLiveCard(event.card).then((shown) => { if (shown) showCallMemory(epoch); });
      break;
    }
    case "memory_default":
      // 記憶預設選人：等選定時經 IPC 取人物名；選定後重讀本次人物，只有就是卡上那位家人才顯示「正在用」。
      if (event.phase === "proposed") void presenceNotice.propose(event.card);
      else if (event.phase === "selected") { const card = event.card; void refreshMemoryStatus().then(() => presenceNotice.confirm(card, memoryPresence)); }
      else presenceNotice.clear();
      break;
    case "memory_notice":
      showSubtitle(t(event.message));
      break;
    case "delegate_blocked": {
      const title = event.title;
      memoryView.showDelegate(title, () => void delegateDirect(title));
      showCallMemory(callSurfaces.capture());
      break;
    }
    case "delegate_card": {
      // MEM-4b：受保護原句卡：SSE 只有卡片 ID，標題經 IPC 從核心取；按「交辦」也經 IPC（核心用自己持有的原句）。
      const card = event.card;
      const epoch = callSurfaces.capture();
      void protectedTasks.cardTitle(card).then((title) => {
        if (!callSurfaces.canOpen(epoch, realtime.on || realtimeStarting)) return;
        memoryView.showDelegate(title, () => void delegateCard(card));
        showCallMemory(epoch);
      }, (err: unknown) => showSubtitle(err instanceof Error ? err.message : t("這張卡片已失效（可能換了人物或超過時間）；請再說一次")));
      break;
    }
    case "delegated": {
      // MEM-4b：核心已用使用者的語音原句建立受保護交辦（外殼；畫面經 IPC 讀回真實標題）。完成時照即時語音的任務通知。
      // SSE 的 task.updated 可能比這個事件先到：用比較新的那一份；已經結束的任務立刻通知（不會再有 task.updated）。
      const task = tasks.get(event.task.task_id) ?? event.task;
      if (!tasks.has(task.task_id)) tasks.set(task.task_id, task);
      protectedTasks.noteUpdate(task);
      const requestId = userRequest();
      dispatch({ type: "task.submitted", task_id: task.task_id, request_id: requestId });
      dispatch({ type: "task.updated", task });
      if (isActive(task)) realtimeTaskIds.add(task.task_id);
      else if (realtime.on) realtime.notify(speakFinished(task));
      break;
    }
  }
}

/** 通話自己打開的記憶卡、交辦卡的 request id：通話結束時只收這些（使用者在通話外打開的畫面不收）。 */
const callSurfaceRequests = new Set<string>();
/** 通話世代：事件到達時記下，非同步取回的卡在通話結束後才回來就不打開。 */
const callSurfaces = new CallSurfaceGate();

/** epoch：事件到達時的 callSurfaces.capture()；通話已結束或換了一通就不打開。 */
function showCallMemory(epoch: number): void {
  if (!callSurfaces.canOpen(epoch, realtime.on || realtimeStarting)) return;
  const requestId = userRequest();
  callSurfaceRequests.add(requestId);
  dispatch({ type: "show.memory", request_id: requestId });
}

/**
 * 通話結束：收起這通通話打開的記憶卡、交辦卡（「收起」只關視圖，不取消任務）。查詢結果只在系統結束時收起；
 * 使用者自己掛斷時留著（stopClosesSearch）。之後才回來的通話卡不再打開（callSurfaces.end）。
 */
function endCallSurfaces(by: CallStopBy): void {
  callSurfaces.end();
  if (stopClosesSearch(by)) endSearchPanel();
  if (callSurfaceToClose(shell.surface, callSurfaceRequests)) dispatch({ type: "dismiss" });
  callSurfaceRequests.clear();
}

/** 沒有同意：每條路徑每次執行只說一次。 */
function noteConsentNotice(reason: LiveMemoryReason | null): void {
  const route = realtimeTicket?.route ?? "live";
  if (reason !== "no_consent" || consentNoticeShown.has(route)) return;
  consentNoticeShown.add(route);
  showSubtitle(t(CONSENT_NOTICE[route]));
}

/**
 * MEM-2：記憶撤銷後頁面已停播並回報：清掉字幕、逐字稿畫面、交辦卡與記憶卡，顯示原因（不念）。
 * rebuild：自動開一通新的（核心走被撤銷那通的路徑、不問候；第一句是固定句：live 由核心送，API key 由頁面送）。
 */
function onLiveRevoked(message: string, rebuild: boolean, accepted: boolean): void {
  liveMemory = null;
  wakeGreetingInteraction = null;
  pendingDelegate = null;
  ambient.endInteraction();
  endRealtimeTicket();
  connectWatch.cancel();
  endSearchPanel();
  callSurfaces.end();
  callSurfaceRequests.clear();
  if (shell.surface?.kind === "memory") dispatch({ type: "dismiss" });
  hideSubtitle();
  showSubtitle(t(message), true);
  // 停播回報沒被採用：不重建（核心逾時後會強制靜音並另外通知），避免和強制靜音、停用路徑互相競爭。
  if (rebuild && accepted) startRealtime("user", { rebuild: true });
  else {
    sense.conversationEnded();
    dispatch({ type: "input.open" });
  }
  render();
}

function ticketOf(decision: SessionDecision): RealtimeTicket {
  return { session_id: decision.session_id, owner: decision.owner };
}

/** API key 路徑的工作階段結束時告訴核心（設定畫面的「進行中」才會清掉）；live 由 LiveVoice 自己結束。 */
function endRealtimeTicket(): void {
  const ticket = realtimeTicket;
  realtimeTicket = null;
  // 通話在記憶預設選人選定之前結束：核心不會選定，那一行收掉。
  presenceNotice.callEnded();
  // WK-02（F6）：結束原因（no_voice）與這通加總的 usage 交給核心的費用紀錄。
  // F6 一律記錄（George 2026-10-31，不綁喚醒開關）：usage 不論旗標都送。
  if (ticket?.route === "api_key") void api.realtimeEnd(ticketOf(ticket), { reason: takeEndReason(ticket.session_id), usage: realtime.usage ?? null, keepalive: pageClosing }).catch(() => undefined);
  render();
}

function takeEndReason(sessionId: string): PageEndReason | null {
  const reason = realtimeEndReasons.get(sessionId) ?? null;
  realtimeEndReasons.delete(sessionId);
  return reason;
}

function noteEndReason(sessionId: string, reason: PageEndReason): void {
  realtimeEndReasons.set(sessionId, reason);
  if (realtimeEndReasons.size > 8) realtimeEndReasons.delete(realtimeEndReasons.keys().next().value!);
}

/**
 * reason：WK-02 喚醒開始的通話沒人出聲而自動結束（no_voice），或費用防護（hidden、os_lock、suspend），記入費用紀錄。
 * by：誰結束的。system（預設）收起查詢結果；使用者自己掛斷走 hangUpRealtime()（by＝user），查詢結果留著。
 */
function stopRealtime(reason?: PageEndReason, by: CallStopBy = "system"): void {
  const hadCall = realtime.on || realtimeStarting;
  if (reason && realtimeTicket) noteEndReason(realtimeTicket.session_id, reason);
  stopWakeCall();
  // 通話在問候決定前就結束：同步辨識不再放寬（ambientEnabled）。
  wakeGreetingInteraction = null;
  realtimeCommands.reset();
  ambient.endInteraction();
  connectWatch.cancel();
  realtimeStart?.abort();
  realtimeStart = null;
  realtimeStarting = false;
  realtime.stop();
  endRealtimeTicket();
  if (hadCall) endCallSurfaces(by);
}

/** 使用者自己掛斷（點按、選單、說「收起」、關語音模式、手掌）：通話卡收起，查詢結果留著（審查修正 3）。 */
function hangUpRealtime(): void {
  stopRealtime(undefined, "user");
}

function makeRealtimeSession(decision: SessionDecision, greeting: GreetingOnce | null, rebuild = false): RealtimeSession {
  const next = createRealtimeSession(decision, greeting, rebuild);
  // 和其他計時器一樣：建構時用預設值，再套用目前的設定（applySettings 之後的改動也走 setIdleMs）。
  next.setIdleMs(idleTimeoutsMs(settings?.voice).realtime);
  next.setMaxCallMs(maxCallMs(settings?.voice));
  return next;
}

/** 播放遠端聲音並記下播放元素（MEM-2 停播核對、靜音；MEM-3 起兩條路徑共用）。 */
function trackedPlayRemote(stream: MediaStream): () => void {
  // WK-01a：遠端播放期間丟掉喚醒偵測（自我觸發防護）；停止時剛好結束一次。
  const guardOwner = wake;
  guardOwner?.begin("playback");
  let guarded = guardOwner !== null;
  const endGuard = () => {
    if (!guarded) return;
    guarded = false;
    guardOwner?.end("playback");
  };
  const audio = new Audio();
  // 「聲音輸出」選定的裝置（系統預設時不呼叫 setSinkId）；改設定或裝置中斷時 audioDevices 重新套用到這個元素。
  void audioDevices.sink(audio);
  // VOL-1：對話音量（說「你講話大聲一點」或設定頁），改了立即套用到這個元素。
  const detachVolume = voiceVolume.attach(audio);
  audio.autoplay = true;
  audio.srcObject = stream;
  liveAudio = audio;
  // 新的通話從沒有靜音開始；鈴正在響時照樣靜音。
  liveWantsMuted = false;
  applyLiveMute();
  liveAudioPaused = false;
  void audio.play().catch(() => {});
  // DUCK-3：鴨子終端的頁面量這個遠端串流（Nous 的回話）的音量；只比大小、不保存聲音。
  const stopDuckLevel = settings?.duck?.terminal ? browserWatchLevel(stream, (rms) => duckSpeechLevel.feed(rms)) : null;
  return () => {
    stopDuckLevel?.();
    duckSpeechLevel.stop();
    duckSpeechEmotion.stop();
    // MEM-2：先靜音再暫停、拿掉來源（停播核對要看 paused）。
    audio.muted = true;
    audio.pause();
    audio.srcObject = null;
    liveAudioPaused = audio.paused;
    if (liveAudio === audio) liveAudio = null;
    audioDevices.release(audio);
    detachVolume();
    endGuard();
  };
}

/** 只收這個工作階段的 SSE realtime.host／realtime.live（兩條路徑共用）。 */
function subscribeSession(sessionId: string, handlers: { host(call: Extract<RealtimeServerEvent, { type: "realtime.host" }>["call"]): void; core(event: LiveCoreEvent): void }): () => void {
  const listener = (event: RealtimeServerEvent) => {
    if (event.session_id !== sessionId) return;
    if (event.type === "realtime.host") handlers.host(event.call);
    else handlers.core(event.event);
  };
  liveListeners.add(listener);
  return () => liveListeners.delete(listener);
}

function createRealtimeSession(decision: SessionDecision, greeting: GreetingOnce | null, rebuild = false): RealtimeSession {
  const ticket = ticketOf(decision);
  if (decision.route === "api_key") {
    // MEM-3：/call 的回應帶這通的記憶狀態與核心處理的工具（沒有記憶層時為 null 與空陣列，行為和 MEM-2 之前一樣）。
    realtimeCoreTools = [];
    const base = browserRealtimeDeps(async (sdp) => {
      // 帶 ticket 的呼叫一定是 CallAnswer；舊的核心沒有 core_tools／memory 欄位時當成沒有。
      const answer = (await api.realtimeCall(sdp, ticket)) as Partial<CallAnswer> & { sdp: string };
      realtimeCoreTools = answer.core_tools ?? [];
      const status = answer.memory ?? null;
      liveMemory = status && !(status.reason && QUIET_MEMORY_REASONS.has(status.reason)) ? status : null;
      noteConsentNotice(status?.reason ?? null);
      render();
      return answer.sdp;
    });
    const mic = wakeMicrophone();
    return new RealtimeVoice(realtimeCallbacks, {
      ...base,
      ...mic,
      getMicrophone: micOutsideConnectTimeout(mic.getMicrophone ?? base.getMicrophone),
      playRemote: trackedPlayRemote,
      // F2／F10：連線中與問候送出前看本機麥克風音量（只比門檻，不保存聲音）。
      watchLevel: browserWatchLevel,
      core: {
        subscribe: (handlers) => subscribeSession(ticket.session_id, handlers),
        hostResult: async (callId, output) => void (await api.realtimeHostResult(ticket, callId, output)),
        approval: async (report) => void (await api.realtimeApproval(ticket, report)),
        stopped: async (evidence) => (await api.realtimeStopped(ticket, evidence)).accepted,
        playback: async () => void (await api.realtimePlayback(ticket)),
        setMuted: (muted) => {
          liveWantsMuted = muted;
          applyLiveMute();
        },
        audioPaused: () => liveAudioPaused && (!liveAudio || liveAudio.paused),
        cancelSpeech: () => {
          try { globalThis.speechSynthesis?.cancel(); } catch { /* 沒有語音合成 */ }
        },
        speak: (text) => void speakText(text, { locale: realtimeLocale }).catch(() => undefined),
        quietPowerEnd: !!window.nousDesktop,
        stopReply: async () => void (await api.realtimeStopReply(ticket)),
        memoryEvent: onLiveMemoryEvent,
        revoked: onLiveRevoked,
        coreTools: () => realtimeCoreTools,
      },
    }, { idleMs: idleTimeoutsMs(undefined).realtime, greeting, rebuild, rebuildLine: t("好，已經更新了。"), ...earlySpeechOption() });
  }
  const base = browserRealtimeDeps(async (sdp) => (await api.realtimeCall(sdp, ticket)).sdp);
  const mic = wakeMicrophone();
  return new LiveVoice(
    realtimeCallbacks,
    {
      ...mic,
      getMicrophone: micOutsideConnectTimeout(mic.getMicrophone ?? base.getMicrophone),
      createPeer: base.createPeer,
      playRemote: trackedPlayRemote,
      exchange: base.exchange,
      input: async (kind, text) => void (await api.realtimeInput(ticket, kind, text)),
      hostResult: async (callId, output) => void (await api.realtimeHostResult(ticket, callId, output)),
      approval: async (report) => void (await api.realtimeApproval(ticket, report)),
      end: async (code) => void (await api.realtimeEnd(ticket, { reason: takeEndReason(ticket.session_id) ?? code ?? null, keepalive: pageClosing })),
      subscribe: (handlers) => subscribeSession(ticket.session_id, handlers),
      watchLevel: browserWatchLevel,
      setMuted: (muted) => {
        liveWantsMuted = muted;
        applyLiveMute();
      },
      speak: (text) => void speakText(text, { locale: realtimeLocale }).catch(() => undefined),
      quietPowerEnd: !!window.nousDesktop,
      stopReply: async () => void (await api.realtimeStopReply(ticket)),
      stopped: async (evidence) => (await api.realtimeStopped(ticket, evidence)).accepted,
      audioPaused: () => liveAudioPaused && (!liveAudio || liveAudio.paused),
      cancelSpeech: () => {
        try { globalThis.speechSynthesis?.cancel(); } catch { /* 沒有語音合成 */ }
      },
      memoryEvent: onLiveMemoryEvent,
      revoked: onLiveRevoked,
    },
    { idleMs: idleTimeoutsMs(undefined).realtime, greeting, ...earlySpeechOption() },
  );
}

/**
 * 等麥克風（第一次的權限提示可能等很久）不算進連線逾時（審查修正 5）：逾時訊息說的「連線」才是真的連線。
 * 兩條路徑都經過這裡（喚醒租用的麥克風也一樣）。
 */
function micOutsideConnectTimeout(open: () => Promise<MediaStream>): () => Promise<MediaStream> {
  return () => connectWatch.excluding(open);
}

/**
 * WK-01a：常駐喚醒聆聽載入後（NOUS_WAKE=on），兩條即時語音路徑改向 AudioFrontEnd 租用麥克風（來源的複製品），
 * 結束時歸還。旗標關閉時回空物件：getMicrophone 維持 browserRealtimeDeps 原本的函式，行為和之前相同。
 */
function wakeMicrophone(): { getMicrophone?: () => Promise<MediaStream>; releaseMicrophone?: (stream: MediaStream) => void } {
  const owner = wake;
  if (!owner) return {};
  return {
    getMicrophone: async () => {
      const stream = await owner.lease();
      watchWakeLevel(stream);
      return stream;
    },
    releaseMicrophone: (stream) => {
      if (wakeLevel?.stream === stream) stopWakeLevel();
      owner.releaseLease(stream);
    },
  };
}

/** WK-02：喚醒開始的通話期間，把租到的麥克風音量（只有 RMS 數字）交給「沒人出聲就結束」的計時。 */
function watchWakeLevel(stream: MediaStream): void {
  const watch = wakeCall;
  if (!watch) return;
  stopWakeLevel();
  wakeLevel = { stream, stop: browserWatchLevel(stream, (rms) => watch.feed(rms)) };
}

function stopWakeLevel(): void {
  const level = wakeLevel;
  wakeLevel = null;
  level?.stop();
}

function stopWakeCall(): void {
  stopWakeLevel();
  wakeCall?.stop();
  wakeCall = null;
  duckWakeWatch?.stop();
  duckWakeWatch = null;
}

/**
 * WK-02：喚醒觸發（提示音播完、沒取消、仍在本機聆聽）→ 開始 wake_word 即時語音。通話中、開始中或家人辨識畫面開著時忽略；
 * 即時語音不能用時照實說原因。路徑、計費通知、改路徑與同意說明都沿用 startRealtime／openRealtime。
 */
function onWakeTrigger(trigger: WakeTrigger): void {
  // ALARM-1 備援：防護計數萬一不同步（控制器關掉又打開會歸零），鈴響時的喚醒一律不開始通話。
  if (alarmRing.ringing || alarmRing.audible) {
    alarmGuardOwner?.end("alarm");
    alarmGuardOwner = null;
    syncAlarmGuard();
    return;
  }
  wakeMemoriesNow();
  const now = performance.now();
  const action = wakeTriggerAction({
    callActive: realtime.on || realtimeStarting,
    familyOpen: shell.surface?.kind === "family",
    realtimeReady: realtimeReady(),
    consent: hasVoiceConsent("realtime"),
    consentAskedRecently: wakeConsentAskedAt !== null && now - wakeConsentAskedAt < WAKE_START_RATE.window_ms,
  });
  if (action === "ignore") return;
  if (action === "ask_consent") {
    // 同意說明：每個限速時窗最多因喚醒打開一次；使用者同意後以 wake_word 開始（問候與 5 秒計時照常）。
    wakeConsentAskedAt = now;
    pendingWakeConsent = trigger;
    askConsent("realtime");
    return;
  }
  if (action === "unavailable") {
    showSubtitle(t(WAKE_TEXT.unavailable, t(realtimeSupported() ? (settings?.realtime?.detail ?? "未設定") : "這個環境不支援即時語音")));
    return;
  }
  startRealtime("wake_word", { wake: trigger });
}

/** F2／F10：核心設定的開口偵測門檻（NOUS_EARLY_SPEECH_RMS，核心已驗證範圍）；沒有時用頁面預設。 */
function earlySpeechOption(): { earlySpeechRms?: number } {
  const rms = settings?.realtime?.early_speech_rms;
  return typeof rms === "number" && Number.isFinite(rms) ? { earlySpeechRms: rms } : {};
}

/** 說出並顯示計費通知；語音合成卡住時最多等 8 秒，再開麥克風。 */
async function announceRealtime(notice: string): Promise<void> {
  showSubtitle(notice, true);
  await Promise.race([speakText(notice, { locale: realtimeLocale }).catch(() => undefined), new Promise((r) => setTimeout(r, 8_000))]);
}

const session = new ConversationSession({
  stream: streamChat,
  output: () => {
    const reply = conversation.beginReply();
    return { push: (text) => reply.push(text), end: () => reply.end(), cancel: () => reply.cancel() };
  },
  activity: (kind, _requestId, text) => brain.pulse(kind, classifyDomain(text)),
  changed: () => render(),
  delegated: (title, requestId, locale) => void delegateTask(title, requestId, locale),
  // MEM-4a：核心已建立受保護交辦的任務（標題是使用者原句；畫面經 IPC 讀回真實標題）。
  delegatedTask: (task, requestId) => {
    if (!tasks.has(task.task_id)) tasks.set(task.task_id, task);
    protectedTasks.noteUpdate(task);
    dispatch({ type: "task.submitted", task_id: task.task_id, request_id: requestId });
    dispatch({ type: "task.updated", task: tasks.get(task.task_id)! });
  },
  // 帶記憶的一輪不自動交辦（docs/16 §9、M15）：出卡片問使用者，標題用使用者原句。
  delegateBlocked: (title, requestId) => {
    pendingDelegate = { title, requestId };
    render();
  },
});

function accountKey(value: SettingsView): string {
  return JSON.stringify([value.chatgpt.email, value.chatgpt.signed_in, value.chatgpt.plan_usage, value.chatgpt.needs_reauth]);
}

function applySettings(value: SettingsView, preserveEntry = false): void {
  applyEffectiveSettings(terminalCamera.receive(value), preserveEntry);
}

function applyEffectiveSettings(value: SettingsView, preserveEntry = false): void {
  if (settings && (settings.provider !== value.provider || accountKey(settings) !== accountKey(value))) {
    const expectedSelection = settings.provider !== "chatgpt" && value.provider === "chatgpt"
      && pendingProviderSelection?.epoch === conversationEpoch
      && pendingProviderSelection.account === accountKey(value);
    if (!preserveEntry && !expectedSelection) conversationEpoch++;
    session.reset();
    conversation.stop();
    hideSubtitle();
  }
  const wasActive = settings?.camera?.active;
  if (!settings || JSON.stringify(settings) !== JSON.stringify(value)) settingsRevision++;
  settings = value;
  // 鴨子終端沒有螢幕：只給人看的畫面（電子腦、時鐘、家中角落、回憶照片、CSS 動畫）都不跑。
  brain.setDrawing(!value.duck?.terminal);
  // 只有值真的改變、而且語音正開著時才從現在重新倒數（setIdleMs 內判斷）；無關的設定更新不延長倒數。
  const idle = idleTimeoutsMs(value.voice);
  conversation.setIdleMs(idle.voice_mode);
  realtime.setIdleMs(idle.realtime);
  realtime.setMaxCallMs(maxCallMs(value.voice));
  if (value.camera && !value.camera.active) cameraOffPending = false; // 伺服器已保存「關掉」
  if (value.camera && wasActive !== undefined && value.camera.active !== wasActive) cameraFailed = false;
  syncCamera();
  applyFacingTuning();
  bridges.syncPage?.();
  // 設定或家人辨識狀態改變：看著說話時的同步辨識重新向核心確認（不中斷正在進行的取樣）。
  ambient.refresh();
  // DUCK-2：鴨子終端的喚醒由鴨子本機偵測（duck-link），這個頁面不啟動自己的喚醒聆聽（避免兩個偵測器搶同一支麥克風）。
  syncWake(value.duck?.terminal ? undefined : value.wake);
  syncAudioPrefs(value);
  clockCorner.setEnabled(value.clock?.enabled === true && !value.duck?.terminal);
  homeCorner.setEnabled(value.home_corner?.enabled === true && !value.duck?.terminal);
  alarmRing.sync(value.alarms);
  // DN-2：核心的日夜間設定或手動切換可能變了（另一台裝置、選單列、語音）。
  migrateDayNightPrefs();
  syncLightMeter();
  updateDayNight();
}

/**
 * 聲音輸入／輸出（George 2026-11-01）：輸出改了立即套到正在播的聲音與提示音（audioDevices 內）；
 * 麥克風改了，常駐聆聽在閒置時重開，通話中等這通結束——下一通起使用（字幕照實說）。
 */
function syncAudioPrefs(value: SettingsView): void {
  const changed = audioDevices.setPrefs(value.audio?.prefs);
  if (!changed.input) return;
  wake?.inputChanged();
  if (realtime.on || realtimeStarting) {
    const prefs = audioDevices.current;
    const label = prefs.input_device_id === null ? null : audioLabel(prefs.input_device_id, prefs.input_label, "inputs");
    showSubtitle(label === null ? t(AUDIO_TEXT.nextCallDefault) : t(AUDIO_TEXT.nextCall, label));
  }
}

/** 裝置名稱（資料，不翻譯）：清單裡的較新，否則用保存的；都沒有時用「名稱未知的裝置」。 */
function audioLabel(id: string, saved: string | null, kind: "inputs" | "outputs"): string {
  return audioDevices.report()[kind].find((d) => d.id === id)?.label || saved || t(AUDIO_TEXT.unknownDevice);
}

/** 裝置事件：找不到選定的麥克風、輸出中斷或回來時照實顯示字幕；之前找不到的麥克風回來時常駐聆聽在閒置時重開。 */
function onAudioDeviceEvent(event: AudioDeviceEvent): void {
  switch (event.type) {
    case "input_fallback":
      showSubtitle(t(AUDIO_TEXT.missing, event.label ?? t(AUDIO_TEXT.unknownDevice)));
      break;
    case "input_returned":
      wake?.inputChanged();
      if (isPi4) wake?.inputAvailable();
      break;
    case "input_available":
      if (isPi4) wake?.inputAvailable();
      break;
    case "output_lost":
      showSubtitle(t(AUDIO_TEXT.outputLost, event.label ?? t(AUDIO_TEXT.unknownDevice)));
      break;
    case "output_back":
      showSubtitle(t(AUDIO_TEXT.outputBack, event.label ?? t(AUDIO_TEXT.unknownDevice)));
      break;
    case "changed":
      backfillAudioLabels();
      scheduleAudioRender();
      break;
  }
}

let audioRenderPending = false;
/** 裝置清單或使用中的裝置變了：下一個 microtask 重畫一次（選單列回報與設定畫面）。 */
function scheduleAudioRender(): void {
  if (audioRenderPending) return;
  audioRenderPending = true;
  queueMicrotask(() => {
    audioRenderPending = false;
    render();
  });
}

let audioBackfillInFlight = false;
let audioBackfillFailedAt = 0;
/**
 * 選的時候還沒有名稱的裝置（授權麥克風之前選的）：清單有名稱之後補上（deviceId 換掉時才能用名稱找回）。
 * patch 同時帶 deviceId 與名稱，名稱一定對到那一支；成功才算完成，失敗 30 秒後再試，裝置晚一點才出現時下次清單變化再補。
 */
function backfillAudioLabels(): void {
  const prefs = settings?.audio?.prefs;
  if (audioBackfillInFlight || !prefs || Date.now() - audioBackfillFailedAt < 30_000) return;
  const patch = labelBackfill(prefs, audioDevices.report());
  if (!patch) return;
  audioBackfillInFlight = true;
  void api.updateAudio(patch).then(
    (next) => {
      audioBackfillInFlight = false;
      applySettings(next);
    },
    () => {
      audioBackfillInFlight = false;
      audioBackfillFailedAt = Date.now();
    },
  );
}

/** 設定畫面的「聲音輸入／輸出」：送出選定的裝置（id 與名稱；null＝系統預設）。 */
async function updateAudioPrefs(patch: AudioPrefsPatch): Promise<string | null> {
  try {
    applySettings(await api.updateAudio(patch));
    render();
    return null;
  } catch (err) {
    return msg`聲音裝置設定沒有保存：${(err as Error).message}`;
  }
}

/** WK-01a：settings.wake 第一次出現時才載入 src/audio/（動態 import）；之後每次設定都交給控制器。 */
function syncWake(view: WakeSettingsView | undefined): void {
  if (!view) {
    // 核心重新啟動後關掉了旗標：停止一切（收音、指示），回到旗標關閉的樣子。通話中就等它結束。
    if (wake) {
      if (realtime.on || realtimeStarting) wakeDisposePending = true;
      else disposeWake();
    }
    return;
  }
  wakeDisposePending = false;
  if (wake) {
    if (!wakeDeferred) wake.applySettings(view);
    return;
  }
  if (wakeLoading) return;
  wakeLoading = true;
  // 第一次看到的設定才代表「App 啟動時的偏好」：載入期間使用者在選單打開的，之後當成打開處理（不顯示恢復字幕）。
  const initial = view;
  void import("./audio/index.ts").then((module) => {
    wakeLoading = false;
    const latest = settings?.wake;
    if (!latest || wake) return;
    // SP-02a：有家人辨識的頁面（Mac 的 App、RPI-ID 的終端機）才在喚醒時認聲音；speaker worker 跟著喚醒控制器存在，
    // 喚醒詞片段由喚醒 worker 直接送過去。
    const sendIdentity = identityBridge;
    if (sendIdentity && !wakeVoice) {
      wakeVoice = new WakeVoice({
        createWorker: createSpeakerWorker,
        assets: SPEAKER_RUNTIME_ASSETS,
        model: speakerRuntime.model_version,
        send: sendIdentity,
        lease: () => familyMic.acquire(),
        release: (stream) => familyMic.release(stream),
        tap: tapStream,
        now: () => performance.now(),
      });
      wakeVoice.start();
    }
    const voiceForWake = wakeVoice;
    wake = module.createWakeController({
      now: () => performance.now(),
      runtime: () => settings?.wake?.runtime ?? "missing",
      caption: (text, ...values) => showSubtitle(t(text, ...values.map((value) => t(value)))),
      visible: () => document.visibilityState === "visible",
      onVisible: (listener) => {
        const handler = () => { if (document.visibilityState === "visible") listener(); };
        document.addEventListener("visibilitychange", handler);
        return () => document.removeEventListener("visibilitychange", handler);
      },
      state: (report) => {
        wakeReport = report;
        renderWakeIndicator();
        render();
      },
      newId: () => newInteractionId(),
    }, voiceForWake ? () => voiceForWake.keywordPort() : null, {
      // 常駐聆聽的麥克風跟著「聲音輸入」設定（找不到就暫用系統預設），提示音跟著「聲音輸出」設定（src/audio-devices.ts）。
      mic: typeof navigator.mediaDevices?.getUserMedia === "function" ? { open: () => audioDevices.openInput(), preferred: () => audioDevices.preferredInput } : null,
      output: { sink: (ctx) => audioDevices.sink(ctx), release: (ctx) => audioDevices.release(ctx) },
      retryInterruptedInput: isPi4,
    });
    // WK-02：喚醒觸發開始 wake_word 即時語音（取代 WK-01a 預設的「聽到了」字幕）。
    wake.setTriggerHandler(onWakeTrigger);
    // ALARM-1：載入時已經在響（重新整理、晚響）：新的控制器一建立就帶上防護。
    syncAlarmGuard();
    // 載入前已經開始的 Web Speech 或即時語音照實告訴它（不會在通話或 Web Speech 中途搶麥克風）。
    if (voice.active || conversation.on) wake.webSpeech(true);
    if (servicePaused) wake.service(true);
    wakeInitial = initial;
    if (realtime.on || realtimeStarting) wakeDeferred = true;
    else applyWakeFirst(latest);
    render();
  }, () => {
    wakeLoading = false;
    showSubtitle(t(WAKE_TEXT.failed, t("無法開始本機收音")));
  });
}

/** 控制器的第一次設定：先給啟動時看到的那一份（決定是不是自動恢復），之後有變再給最新的。 */
function applyWakeFirst(latest: WakeSettingsView): void {
  if (!wake) return;
  const initial = wakeInitial ?? latest;
  wakeInitial = null;
  wake.applySettings(initial);
  if (JSON.stringify(latest) !== JSON.stringify(initial)) wake.applySettings(latest);
}

function disposeWake(): void {
  if (!wake) return;
  // 喚醒功能關掉了：矯正畫面一起收起（收起時丟掉錄音、還麥克風）。
  if (shell.surface?.kind === "wake_calibration") dispatch({ type: "dismiss" });
  stopWakeCall();
  wakeVoice?.dispose();
  wakeVoice = null;
  wake.dispose();
  if (alarmGuardOwner === wake) alarmGuardOwner = null;
  wake = null;
  wakeDeferred = false;
  wakeDisposePending = false;
  wakeReport = null;
  wakeIndicator?.remove();
  wakeIndicator = null;
  render();
}

/** 電子腦上的最小本機聆聽圖示（17 §5.4）：只在 listening_local 顯示；不點亮聽覺區，也不改變腦區活動。 */
function renderWakeIndicator(): void {
  if (!wake) return;
  if (!wakeIndicator) {
    wakeIndicator = document.createElement("span");
    wakeIndicator.className = "wake-indicator";
    wakeIndicator.setAttribute("role", "status");
    wakeIndicator.dataset.visibilityReason = "sensor_status";
    document.body.append(wakeIndicator);
  }
  const listening = wakeReport?.state === "listening_local";
  wakeIndicator.hidden = !listening;
  wakeIndicator.setAttribute("aria-label", t(WAKE_TEXT.indicator));
  wakeIndicator.title = t(WAKE_TEXT.indicator);
}

function chatGPTAvailable(): boolean {
  return !!settings?.providers.find((provider) => provider.id === "chatgpt")?.available
    && settings.chatgpt.signed_in && settings.chatgpt.plan_usage && !settings.chatgpt.needs_reauth;
}

async function prepareConversation(requestId: string, epoch: number): Promise<boolean> {
  if (!connected || !settings) {
    dispatch({ type: "input.open" });
    showCommandError("尚未連線到本機核心，請稍候再試。");
    return false;
  }
  if (settings.provider === developmentProvider && settings.providers.find((provider) => provider.id === developmentProvider)?.available) return true;
  if (chatGPTAvailable()) {
    if (settings.provider !== "chatgpt") {
      const selection = { epoch, account: accountKey(settings) };
      pendingProviderSelection = selection;
      try {
        const next = await api.selectProvider("chatgpt");
        if (epoch !== conversationEpoch) return false;
        if (accountKey(next) !== selection.account) {
          applySettings(next);
          return false;
        }
        applySettings(next, true);
      } finally {
        if (pendingProviderSelection === selection) pendingProviderSelection = null;
      }
    }
    return epoch === conversationEpoch;
  }
  dispatch({ type: "show.settings", request_id: requestId, message: "請先按 Continue with ChatGPT 登入自己的帳號。完成後按「開始語音對話」，也可直接打字。" });
  return false;
}

/**
 * 一般聊天。桌面版的打字來源先經記憶 IPC（turn）：核心解析「記住／更正／忘記／我是 X」，回回條、卡片與要送的聊天文字，
 * 以及一次性的 memory_turn；/api/chat 帶它，核心才取用記憶。語音來源與瀏覽器版不經記憶（不送 memory_turn）。
 */
async function converse(text: string, requestId: string, source: "typed" | "speech" = "typed"): Promise<void> {
  const requestLocale = conversation.on ? conversation.locale : getLocale();
  const epoch = ++conversationEpoch;
  try {
    const bridge = window.nousDesktop?.memory;
    if (bridge && source === "typed") {
      // 先經記憶：純記憶指令（「記住…」「我是 X」）不需要先登入任何模型服務；要送聊天時才 prepareConversation。
      input.value = "";
      const res = await bridge({ op: "turn", text, request_id: requestId });
      if (epoch !== conversationEpoch) return;
      if (res.ok && res.op === "turn") {
        applyMemoryTurn(res, text, requestId, requestLocale);
        return;
      }
      // 記憶 IPC 失敗：一般聊天照常，照實說這次沒有用到記憶。
      if (!await sendChat(text, requestId, requestLocale, null, epoch)) return;
      showSubtitle(t("記憶目前不可用；這次沒有用到記憶"));
      return;
    }
    if (!await prepareConversation(requestId, epoch) || epoch !== conversationEpoch) return;
    input.value = "";
    dispatch({ type: "dismiss" });
    hideSubtitle();
    await session.send(text, requestId, requestLocale);
  } catch (error) {
    if (epoch !== conversationEpoch) return;
    dispatch({ type: "input.open" });
    showCommandError(error instanceof Error ? error.message : "無法開始對話。");
  }
}

/** 核心的 turn 結果：本次人物、回條、卡片或要送的聊天（帶 memory_turn）。卡片在時先處理卡片，問題稍後再送。 */
function applyMemoryTurn(view: MemoryTurnView & { status?: MemoryStatusView }, userText: string, requestId: string, locale: Locale): void {
  memoryTurnText.set(requestId, userText);
  if (memoryTurnText.size > 32) memoryTurnText.delete(memoryTurnText.keys().next().value!);
  setMemoryPresence(view.presence, view.status?.profiles.map(p => ({ id: p.id, name: p.name })));
  if (view.history_reset) session.forgetMemoryHistory();
  // 記憶預設選人：核心已依鏡頭認出的家人選定（這一句用他的記憶）；顯示一行「正在用 X 的記憶」與「不是我」。
  if (view.auto_selected) presenceNotice.selected(view.presence);
  // MEM-5a：記憶建議只有卡片 ID；這一輪的回覆串流結束後才在回覆下方顯示一行（不擋聊天）。
  if (view.suggestion && view.chat && !view.card) suggestionPrompt.set(requestId, view.suggestion.card);
  else if (suggestionPrompt.requestId !== requestId) suggestionPrompt.clear();
  if (view.card) {
    memoryView.showCard(view.card, requestId, view.chat, view.status ?? null);
    dispatch({ type: "show.memory", request_id: requestId });
    return;
  }
  const receipts = receiptsText(view.receipts);
  const notice = memoryText(view.notice);
  if (view.chat) {
    const extra = [receipts, notice].filter(Boolean).join("\n");
    void sendChat(view.chat.text, requestId, locale, view.chat.memory_turn, conversationEpoch).then((sent) => { if (sent && extra) showSubtitle(extra, true); });
    return;
  }
  dispatch({ type: "dismiss" });
  hideSubtitle();
  // 只有記憶指令：核心的固定回條就是這一輪的回覆（不呼叫模型）。
  session.local(userText, requestId, receipts || notice || t("沒有需要保存的內容。"));
}

/** 送一般聊天（需要時先準備模型服務）；epoch 已換（使用者又做了別的事）就不送。回傳是否送出。 */
async function sendChat(text: string, requestId: string, locale: Locale, memoryTurn: string | null, epoch: number): Promise<boolean> {
  if (!await prepareConversation(requestId, epoch) || epoch !== conversationEpoch) return false;
  dispatch({ type: "dismiss" });
  hideSubtitle();
  await session.send(text, requestId, locale, memoryTurn);
  return true;
}

/**
 * 本次人物世代改變（換人、暫停、OS 鎖定、閒置、刪除家人、更正、忘記）：用過記憶的對話歷史清空，標示更新。
 * 核心的 turn 回應與主程序推來的通知都會帶新的世代。
 */
function setMemoryPresence(presence: MemoryPresenceView | null, profiles?: { id: string; name: string }[]): void {
  if (presence && memoryPresence && presence.epoch !== memoryPresence.epoch) {
    session.forgetMemoryHistory(true);
    pendingDelegate = null;
    // 核心換世代時已丟掉記憶建議；畫面上的那一行也一起收掉。
    suggestionPrompt.clear();
    presenceNotice.presenceChanged(presence);
  }
  memoryPresence = presence;
  if (profiles) memoryProfiles = profiles;
  render();
}

/** 讀本次人物（status 不開記憶檔、不碰 Keychain）；記憶沒開時不顯示標示，但仍追蹤世代。 */
async function refreshMemoryStatus(): Promise<void> {
  const bridge = presenceBridge;
  if (!bridge) return;
  const res = await bridge({ op: "status" });
  if (!res.ok || res.op !== "status") return;
  setMemoryPresence(res.presence, res.state === "ready" ? res.profiles.map(p => ({ id: p.id, name: p.name })) : undefined);
}
window.nousDesktop?.onMemoryChange?.(() => void refreshMemoryStatus());

function closeConversation(): void {
  // WK-01a：說「收起」或按收起時，喚醒提示音一併取消（不觸發）。收起只關畫面，不關常駐聆聽。
  wake?.cancelEarcon();
  presenceNotice.hide();
  conversationEpoch++;
  session.dismiss();
  conversation.stop();
  hangUpRealtime();
  voice.abort();
  hideSubtitle();
  dispatch({ type: "dismiss" });
  render();
}

function openConversation(): void {
  dismissFirstHint();
  if (realtimeReady()) {
    startRealtime("user");
    return;
  }
  const requestId = userRequest();
  const epoch = ++conversationEpoch;
  if (settings?.provider === "chatgpt" && chatGPTAvailable() || settings?.provider === developmentProvider) {
    enableVoiceMode();
  } else {
    void prepareConversation(requestId, epoch).then((ready) => {
      if (ready && epoch === conversationEpoch) {
        dispatch({ type: "input.open" });
        showCommandError("ChatGPT 已就緒。按語音按鈕開始，或直接輸入訊息。");
      }
    }).catch((error: unknown) => {
      if (epoch !== conversationEpoch) return;
      dispatch({ type: "input.open" });
      showCommandError(error instanceof Error ? error.message : "無法連線到 ChatGPT。");
    });
  }
}

/** AI 在對話中決定交辦的工作：建立背景任務並在電子腦下方顯示進度。 */
async function delegateTask(title: string, requestId: string, locale: Locale = getLocale()): Promise<void> {
  const epoch = conversationEpoch;
  const stillCurrent = () => {
    const { reply, visible } = session.view;
    return epoch === conversationEpoch && visible
      && (reply.kind === "pending" || reply.kind === "complete") && reply.requestId === requestId;
  };
  try {
    const task = await api.createTask(title, requestId, locale);
    if (!tasks.has(task.task_id)) tasks.set(task.task_id, task);
    if (!stillCurrent()) {
      render();
      return;
    }
    dispatch({ type: "task.submitted", task_id: task.task_id, request_id: requestId });
    dispatch({ type: "task.updated", task: tasks.get(task.task_id)! });
  } catch (err) {
    if (stillCurrent()) showSubtitle(`交辦失敗：${(err as Error).message}`);
  }
}

/** 語音模式開啟時念出回覆並顯示字幕；文字模式下不出聲。 */
function say(text: string): void {
  if (!conversation.on) return;
  showAuthoredSpeech(text);
  void conversation.speak(t(text));
}

type SubtitleSource = { kind: "message" | "authoredSpeech"; text: string } | { kind: "transcript"; speaker: "user" | "assistant"; text: string; interim: boolean };
let subtitleSource: SubtitleSource = { kind: "message", text: "" };
let commandErrorSource = "";
let subtitleTimer: ReturnType<typeof setTimeout> | null = null;
function hideSubtitle(): void {
  if (subtitleTimer) clearTimeout(subtitleTimer);
  subtitleTimer = null;
  subtitle.hidden = true;
}

function renderSubtitle(): void {
  const source = subtitleSource;
  subtitle.textContent = source.kind === "transcript" ? transcriptText(source.speaker, source.text, source.interim)
    : source.kind === "authoredSpeech" ? transcriptText("assistant", t(source.text)) : t(source.text);
}

function showTranscript(speaker: "user" | "assistant", text: string, sticky = false, interim = false): void {
  subtitleSource = { kind: "transcript", speaker, text, interim };
  presentSubtitle(sticky);
}

function showAuthoredSpeech(text: string): void {
  subtitleSource = { kind: "authoredSpeech", text };
  presentSubtitle(false);
}

function showSubtitle(text: string, sticky = false): void {
  subtitleSource = { kind: "message", text };
  presentSubtitle(sticky);
}

function presentSubtitle(sticky: boolean): void {
  renderSubtitle();
  subtitle.hidden = false;
  if (subtitleTimer) clearTimeout(subtitleTimer);
  if (!sticky) subtitleTimer = setTimeout(() => (subtitle.hidden = true), 6000);
}

const VOICE_STATE_LABEL: Record<ConversationState, string> = {
  off: "",
  listening: "● 語音模式 · 聆聽中",
  speaking: "● 語音模式 · 回覆中（可直接插話）",
};

function renderVoiceState(state: ConversationState): void {
  // WK-01a：語音模式開著的整段期間（含句與句之間）都讓出常駐聆聽的麥克風。
  wake?.webSpeech(state !== "off" || voice.active);
  voicePill.hidden = state === "off";
  voicePill.textContent = msg`${t(VOICE_STATE_LABEL[state])}（點此關閉）`;
  voicePill.dataset.state = state;
  voiceModeButton.classList.toggle("recording", state !== "off");
  voiceModeButton.setAttribute("aria-label", state === "off" ? t("開啟語音對話模式") : t("關閉語音對話模式"));
  render();
}

function enableVoiceMode(): void {
  if (servicePaused) return;
  const ready = settings && (settings.provider === "chatgpt" && chatGPTAvailable()
    || settings.provider === developmentProvider && settings.providers.some((provider) => provider.id === developmentProvider && provider.available));
  if (!ready) {
    void prepareConversation(userRequest(), ++conversationEpoch).catch((error: unknown) => showCommandError(error instanceof Error ? error.message : "無法連線。"));
    return;
  }
  if (!speechSupported()) {
    dispatch({ type: "input.open" });
    showCommandError("這個瀏覽器不支援語音辨識，仍可直接打字對話。語音請使用 Chrome 或 Edge。");
    return;
  }
  if (!hasVoiceConsent("continuous")) {
    askConsent("continuous");
    return;
  }
  voice.abort();
  dispatch({ type: "dismiss" });
  conversation.start();
  say("語音模式已開啟，直接跟我說話就好，我說話時你也可以打斷我。");
}

// ───────────── 雙目鏡頭（docs/11） ─────────────
// 影像只在本機處理；這裡只收到在場、面向、手勢、指向等事件。手勢與指向不觸發任何外部動作。

const sensorIndicator = document.createElement("button");
sensorIndicator.type = "button";
sensorIndicator.className = "sensor-indicator";
sensorIndicator.hidden = true;
document.body.append(sensorIndicator);

// SET-1：Pi 終端頁面右下角的設定按鈕（Mac 有選單列，不放）。點一下打開設定畫面，再點一下收起。
const settingsEntry = pinSettingsOnThisPage
  ? new SettingsEntry({
      isOpen: () => shell.surface?.kind === "settings",
      open: () => actions.openSettings(),
      close: () => closeSettings(),
      t: (source) => t(source),
    })
  : null;
if (settingsEntry) document.body.classList.add("has-settings-entry");
let pipeline: SensePipeline | null = null;

// VOL-2：日間／夜間的對話音量。每分鐘依時段重算；鏡頭有開而且設定允許時，每 30 秒量一次環境亮度（只拿回一個數字）。
let lightState: LightState = INITIAL_LIGHT;
/** LUX-1：這台裝置的亮暗門檻（設定頁可調，存在這個頁面）。 */
let lumaThresholds = loadLumaThresholds();
const lightMeter = new LightMeter({
  sampleFrame: () => pipeline?.sampleFrame() ?? Promise.resolve(null),
  createWorker: () => new Worker(new URL("./sense/light-worker.ts", import.meta.url), { type: "module" }) as unknown as LightWorkerLike,
  onLuma: (luma) => {
    lightState = nextLight(lightState, luma, Date.now(), lumaThresholds);
    updateDayNight();
  },
});

/** LUX-1：改門檻。保存後用最近一次讀值重新判斷（暗一樣要連續 1 分鐘才算，亮立即定案）。 */
function setLumaThresholds(next: LumaThresholds): void {
  lumaThresholds = saveLumaThresholds(next);
  const { luma, at } = lightState;
  lightState = luma !== null && at !== null ? nextLight(INITIAL_LIGHT, luma, at, lumaThresholds) : INITIAL_LIGHT;
  updateDayNight();
}

/** DN-2：日夜間設定以核心（settings.day_night，Mac 與 Pi 共用）為準；核心沒有給（舊核心、測試）時用這個頁面保存的。 */
function dayNightPrefs(): DayNightPrefs {
  return settings?.day_night?.prefs ?? voiceVolume.prefs;
}

/** DN-2：還有效的手動切換（核心給的；過期就是 null）。 */
function dayNightOverride(): DayNightOverride | null {
  return activeOverride(settings?.day_night?.override, Date.now());
}

function updateDayNight(): void {
  const prefs = dayNightPrefs();
  const before = voiceVolume.mode;
  const now = Date.now();
  const decision = decideDayNight(new Date(now).getHours(), prefs.use_camera ? currentLight(lightState, now) : null, prefs, dayNightOverride(), now);
  voiceVolume.setMode(decision);
  applyNightEffects();
  renderDayNightBadge();
  if (shell.surface?.kind === "settings" && (before.mode !== decision.mode || before.reason !== decision.reason || before.camera !== decision.camera)) render();
}

/** DN-1：夜間模式一併套用的行為（日間或設定關閉時全部 false）。 */
function currentNightEffects(): NightEffects {
  return nightEffects(voiceVolume.mode.mode, dayNightPrefs());
}

/** DN-1：畫面變暗（CSS 漸變）、處理中音效與回憶模式依夜間模式重算。 */
function applyNightEffects(): void {
  const effects = currentNightEffects();
  document.body.dataset.dayNight = voiceVolume.mode.mode;
  document.body.dataset.nightDim = effects.dim ? "on" : "off";
  syncProcessingCue();
  syncMemories();
}

/** VOL-2：右上角時鐘下方的日間／夜間模式（文字依目前語言；原因放在 title）。 */
function renderDayNightBadge(): void {
  const decision = voiceVolume.mode;
  const title = dayNightReasonText(decision, dayNightPrefs(), dayNightOverride(), t);
  const effects = currentNightEffects();
  const full = effects.dim ? `${title}\n${t(VOICE_VOLUME_TEXT.effectsLine)}` : title;
  clockCorner.setDayNight({ mode: decision.mode, label: t(VOICE_VOLUME_TEXT.badge[decision.mode]), title: full });
}

/**
 * DN-2：改日夜間設定或手動切換。核心有 settings.day_night 時送核心（Mac 與 Pi 一起變）；否則存在這個頁面（VOL-2 的行為）。
 * 回傳核心的回應（失敗時丟錯，呼叫端照實說）。
 */
async function patchDayNight(patch: DayNightPatch): Promise<void> {
  if (settings?.day_night) {
    applySettings(await api.updateDayNight(patch));
  } else {
    const { override: _override, scope: _scope, ...prefs } = patch;
    if (patch.override) throw new Error(t("這個核心不支援手動切換日夜間模式"));
    voiceVolume.setPrefs(prefs);
  }
  syncLightMeter();
  updateDayNight();
}

/** DN-2：核心還沒保存過日夜間設定、這個頁面有 VOL-2 時存的設定時，搬到核心一次（之後以核心為準）。 */
let dayNightMigrated = false;
function migrateDayNightPrefs(): void {
  if (dayNightMigrated || !settings?.day_night || settings.day_night.saved) return;
  dayNightMigrated = true;
  let saved: string | null = null;
  try { saved = localStorage.getItem(DAY_NIGHT_KEY); } catch {}
  if (!saved) return;
  void patchDayNight(voiceVolume.prefs).catch(() => undefined);
}

/** DN-2：即時語音說「切到夜間模式」「現在是白天」「今晚維持日間」「恢復自動」。 */
async function dayNightFromRealtime(request: DayNightToolRequest): Promise<Record<string, unknown>> {
  if (!settings?.day_night) return { ok: false, error: "這個核心不支援切換日夜間模式" };
  try {
    await patchDayNight(request.mode === "auto" ? { override: "auto" } : { override: request.mode, scope: request.scope ?? "now" });
  } catch (err) {
    return { ok: false, error: `沒有切換：${(err as Error).message}` };
  }
  if (shell.surface?.kind === "settings") render();
  return dayNightToolOutput(voiceVolume.mode, dayNightOverride());
}

function syncLightMeter(): void {
  if (dayNightPrefs().use_camera) lightMeter.start();
  else {
    lightMeter.stop();
    lightState = INITIAL_LIGHT;
  }
}

let pointedZone: PointZone | null = null;
/** 最後一次的鏡頭裝置狀態（來自管線事件，不是設定）。 */
let sensorDetail = "";
let sensorState: SensorState = "off";
/**
 * 這個視窗剛說了「鏡頭關掉」但伺服器還沒回報 active=false：防止尚未保存時收到舊的 hello 把鏡頭又打開。
 * 清除：伺服器回報 active=false，或使用者開鏡頭。
 */
let cameraOffPending = false;
/** 上次啟動失敗：不在每次 hello／settings.updated 重試；使用者再次開啟或 active 改變時才重試。 */
let cameraFailed = false;
/** 這個視窗送出、還沒有回應的「關掉」POST 數（cameraEnabledByApp 不在這時撤銷 cameraOffPending）。 */
let cameraOffInFlight = 0;

/**
 * App 主程序剛在原生說明之後保存了 active: true（選單列或頁面的請求，nous:command "camera-enabled"）。
 * 規則：使用者明確打開，撤銷這個視窗先前「關掉但沒保存」留下的 cameraOffPending——只有核心的設定推送分不出這件事
 * （關掉沒保存時核心本來就是開，打開不會讓值改變）。但這個視窗的「關掉」還在送出中時不撤銷：那個關掉晚於核心保存，
 * 以它落到核心的結果為準（成功時核心變關、applySettings 清掉；失敗時維持本機關閉）。
 */
function cameraEnabledByApp(): void {
  if (cameraOffInFlight === 0) cameraOffPending = false;
  cameraFailed = false;
  syncCamera();
}

// 鏡頭畫面：使用者要求才出現（user_request），不保存，重新整理後一定是收起。與 sensorIndicator 一樣是 ShellState 之外的覆蓋層。
const PREVIEW_W = 256;
const PREVIEW_H = 144;
/** 最近一次感知快照（校正人臉辨識讀距離與面向）。 */
let lastSense: SenseSnapshot | null = null;
/** 下一次打開家人辨識畫面時的模式（選單列「校正人臉辨識…」設成 calibrate）。 */
let familyOpenMode: "list" | "calibrate" = "list";
const sensorPreview = document.createElement("div");
sensorPreview.className = "sensor-preview";
sensorPreview.hidden = true;
const previewTargets: PreviewTargets = { live: previewCanvas(), diff: previewCanvas() };
const previewClose = document.createElement("button");
previewClose.type = "button";
previewClose.className = "sensor-preview-close";
previewClose.textContent = "×";
previewClose.setAttribute("aria-label", t("收起鏡頭畫面"));
previewClose.addEventListener("click", () => closePreview());
sensorPreview.append(
  previewClose,
  previewTile(previewTargets.live, "即時影像（左眼）· 只在本機"),
  previewTile(previewTargets.diff, "左右眼差異 · 只在本機"),
);
document.body.append(sensorPreview);
/** 唯一的預覽狀態；null = 收起。 */
let previewRequestId: string | null = null;

function previewCanvas(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = PREVIEW_W;
  c.height = PREVIEW_H;
  return c;
}

function previewTile(target: HTMLCanvasElement, label: string): HTMLElement {
  const figure = document.createElement("figure");
  const stale = document.createElement("span");
  stale.className = "sensor-preview-stale";
  stale.dataset.i18n = "影像中斷";
  stale.textContent = t("影像中斷");
  const text = document.createElement("figcaption");
  text.dataset.i18n = label;
  text.textContent = t(label);
  figure.append(target, stale, text);
  return figure;
}

/** 只在鏡頭運作中（含暫時中斷）時打開；其他狀態說明原因。 */
function openPreview(requestId: string): void {
  if (sensorState !== "ok" && sensorState !== "degraded") {
    showSubtitle(settings?.camera?.enabled ? "鏡頭沒有在運作，無法顯示鏡頭畫面。" : "鏡頭未啟用（.env 設定 NOUS_CAMERA=on 後重新啟動）。");
    return;
  }
  previewRequestId = requestId;
  sensorPreview.dataset.visibilityReason = "user_request";
  sensorPreview.dataset.requestId = requestId;
  sensorPreview.hidden = false;
  document.body.dataset.cameraPreview = "open";
  pipeline?.setPreview(previewTargets);
}

/** 只收起畫面，不關鏡頭（收起 ≠ 停止）。 */
function closePreview(): void {
  previewRequestId = null;
  sensorPreview.hidden = true;
  delete sensorPreview.dataset.visibilityReason;
  delete sensorPreview.dataset.requestId;
  delete document.body.dataset.cameraPreview;
  pipeline?.setPreview(null);
}

sensorIndicator.addEventListener("click", () => (previewRequestId ? closePreview() : openPreview(userRequest())));

/** 家人辨識的推論 worker（ID-01 畫面與 ID-02 看著說話共用同一個檔案；各自建立、各自結束）。 */
function createIdentityWorker(): WorkerLike {
  return new Worker(new URL("./sense/identity-worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike;
}

/**
 * 看著說話時同步辨識（docs/14 ID-02）：只有 macOS App 或終端機頁面（RPI-ID）、三個設定（看著說話、打招呼、稱名）都開、settings.identity 可用而且
 * 沒有限制、家人辨識畫面沒開時才啟用。只在面向停留期間與問候決策前取樣；不延長看著說話的秒數。
 */
function ambientEnabled(): boolean {
  const cam = settings?.camera;
  const id = settings?.identity;
  // WK-02：喚醒開始、問候還沒決定的互動不需要「看著說話」「看著說話時先打招呼」（George 2026-10-31：喚醒後一律打招呼）。
  const greets = (cam?.look_to_talk && cam.look_to_talk_greet) || wakeGreetingInteraction !== null;
  return !!identityBridge && !!cam?.enabled && cam.active && greets && cam.look_to_talk_greet_name
    && !!id?.available && !id.limited_reason && !blocksAutoTalk(shell.surface);
}

/**
 * 字級與內容面板的距離縮放（docs/10 §2：遠一點放大）；電子腦只有頂端縮略圖跟著它。
 * 畫面（進度、成果、設定…）開著時固定不動，收起後才套用最新距離（George 2026-10-31：選單跟著距離一直縮放、
 * 跳動到很難操作）；沒有畫面時，變化不到 0.1 不改，避免距離的小抖動讓字幕跟著跳。
 */
let distanceScaleWanted = 1;
let distanceScaleShown = 1;
function applyDistanceScale(): void {
  if (shell.surface !== null || distanceScaleWanted === distanceScaleShown) return;
  if (Math.abs(distanceScaleWanted - distanceScaleShown) < 0.1 && distanceScaleWanted !== 1) return;
  distanceScaleShown = distanceScaleWanted;
  document.documentElement.style.setProperty("--distance-scale", String(distanceScaleShown));
  brain.setDistanceScale(distanceScaleShown);
}

/** 看著說話問候的時序（只有相對毫秒，印到 DevTools console；Mac 實測用）。 */
const lookTimeline = new LookTimeline(() => performance.now(), (line) => console.info(line));

const ambient = new AmbientIdentity({
  bridge: identityBridge ? { identity: identityBridge } : null,
  enabled: ambientEnabled,
  createSampler: (onFrame, onState) =>
    new IdentityClient({
      source: { sampleFrame: () => pipeline?.sampleFrame() ?? Promise.resolve(null) }, createWorker: createIdentityWorker, onFrame, onState,
      intervalMs: pagePace.identitySampleMs,
      // 看著說話的同步辨識用校正後的品質門檻（登記與試認仍用預設）。
      frameOptions: () => {
        const tuning = settings?.face_tuning;
        return tuning ? { quality: { min_face_px: tuning.min_face_px, max_yaw_offset: tuning.max_yaw_offset } } : {};
      },
    }),
  tuning: () => settings?.face_tuning,
  model: faceRuntime.model_version,
  now: () => performance.now(),
  // 記憶的互動結束：人離開鏡頭或多人入鏡時暫停本次人物（只能降權）。
  onPresenceBreak: (reason) => void presenceBridge?.({ op: "suspend", reason }).then((res) => { if (res.ok && res.op === "suspend") setMemoryPresence(res.presence); }),
});

const sense = new SenseController({
  now: () => performance.now(),
  isTalking: () => realtime.on || conversation.current !== "off",
  // 家人辨識畫面開著時不自動開始對話：startRealtime 會收起畫面，打斷登記或試認。
  canAutoTalk: () => !blocksAutoTalk(shell.surface) && !!settings?.realtime?.available && realtimeSupported() && hasVoiceConsent("realtime"),
  prefs: () => settings?.camera ?? DEFAULT_CAMERA_PREFS,
  // 看著說話開始的對話：連上後依「看著說話時先打招呼」請模型先打一次招呼。
  startTalk: () => startRealtime("look_to_talk"),
  // 同步辨識只讀感知狀態，決定取樣與追蹤世代；看著說話的計時不看它。
  onSense: (snapshot) => {
    lastSense = snapshot;
    ambient.update(snapshot);
  },
  interruptSpeech: () => {
    // ALARM-1：鈴響時舉手掌＝停止響鈴（不再往下打斷其他東西）。
    if (alarmRing.stop("gesture")) return;
    // WK-01a：喚醒提示音播放中張掌＝取消這次喚醒（不觸發）。
    if (wake?.cancelEarcon()) return;
    // 即時語音還在連線（還沒打招呼）時舉手掌：直接結束這次語音，不再打招呼（ID-02 第 9 步）。
    if (realtime.current === "connecting" || (realtime.current === "off" && realtimeStarting)) hangUpRealtime();
    // F7：回覆中或等工具結果（思考中）時舉手掌＝停止回覆：這一輪晚到的結果不再念出；背景任務照常、對話不結束。
    else if (realtime.current === "speaking" || realtime.current === "thinking") realtime.stopReply();
    else if (conversation.current === "speaking") conversation.interrupt();
  },
  onLeave: () => {
    // 人離開：待確認的外部動作不執行、收起畫面、結束即時語音（避免對空房間持續計費）。
    if (realtime.pendingApproval) realtime.resolveApproval(false, "dismissed");
    if (shell.surface) dispatch({ type: "dismiss" });
    if (realtime.on || realtimeStarting) stopRealtime(undefined, "system");
    closePreview();
  },
  setScale: (scale) => {
    distanceScaleWanted = scale;
    applyDistanceScale();
  },
  // 待機的電子腦靠近時放大（設定「靠近時電子腦放大倍率」）。
  setBrainZoom: (factor) => {
    document.body.dataset.brainZoom = String(factor);
    brain.setProximityZoom(factor);
  },
  setPresence: (present) => {
    document.body.dataset.present = present ? "yes" : "no";
    if (present) lookTimeline.mark("present");
  },
  setFacing: (facing) => {
    document.body.dataset.facing = facing ? "yes" : "no";
    if (facing) wakeMemoriesNow();
    if (facing) lookTimeline.mark("facing");
  },
  pointTo: (zone) => {
    pointedZone = zone;
    applyPointing();
  },
  setSensor: (state: SensorState, detail: string) => {
    sensorState = state;
    sensorDetail = detail;
    sensorIndicator.hidden = state === "off";
    sensorIndicator.dataset.state = state;
    sensorIndicator.title = t("{0}（按一下顯示／收起鏡頭畫面）", t(detail));
    sensorIndicator.textContent = state === "ok" ? t("鏡頭") : state === "starting" ? t("鏡頭啟動中") : t("鏡頭：{0}", t(detail));
    sensorPreview.dataset.state = state;
    if (state === "off" || state === "error" || state === "starting") closePreview();
    if (state === "error") {
      cameraFailed = true;
      showSubtitle(detail);
    }
  },
});
setInterval(() => sense.tick(), 200);

// 聲音輸入／輸出：讀裝置清單、聽 devicechange（enumerateDevices 不開麥克風；名稱要授權麥克風後才有）。
audioDevices.on(onAudioDeviceEvent);
audioDevices.start();

// 家人辨識（docs/14 ID-01）：只由選單列打開；畫面收起時停止取樣、丟掉記憶體中的樣本與 session。
/**
 * SP-01 聲音登記的麥克風：常駐喚醒有開時向它租用（KWS 暫停、歸還後自動恢復）；沒有時自己開（src/speaker/recorder.ts）。
 * 記下每條串流是跟誰借的，歸還時才不會還錯地方（喚醒在錄音途中被打開或關掉也一樣）。
 */
const familyMicLeases = new WeakMap<MediaStream, WakeController>();
/** SP-03a：系統朗讀聲音（speechSynthesis）。speak 念完（或出錯、最多 10 秒）就 resolve。 */
function systemVoices(): { voices(): { name: string; lang: string }[]; speak(text: string, voice: string): Promise<void> } {
  return {
    voices: () => speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang })),
    speak: (text, name) =>
      new Promise<void>((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        const v = speechSynthesis.getVoices().find((x) => x.name === name);
        if (v) {
          u.voice = v;
          u.lang = v.lang;
        }
        const timer = setTimeout(resolve, 10_000);
        u.onend = u.onerror = () => {
          clearTimeout(timer);
          resolve();
        };
        speechSynthesis.speak(u);
      }),
  };
}

function createSpeakerWorker(): SpeakerWorkerLike {
  return new Worker(new URL("./speaker/worker.ts", import.meta.url), { type: "module" }) as unknown as SpeakerWorkerLike;
}
const familyMic: MicSource = {
  acquire: async () => {
    const owner = wake;
    if (!owner) return OWN_MICROPHONE.acquire();
    const stream = await owner.lease();
    familyMicLeases.set(stream, owner);
    return stream;
  },
  release: (stream) => {
    const owner = familyMicLeases.get(stream);
    familyMicLeases.delete(stream);
    if (owner) owner.releaseLease(stream);
    else OWN_MICROPHONE.release(stream);
  },
};

const familyView = new FamilyView({
  bridge: window.nousDesktop?.identity ? { identity: (request) => window.nousDesktop!.identity!(request) } : null,
  ...(bridges.terminal !== null ? { unavailableMessage: TERMINAL_FAMILY_UNAVAILABLE } : {}),
  ...(window.nousDesktop?.identity
    ? {
        voice: {
          mic: familyMic,
          createWorker: createSpeakerWorker,
          model: speakerRuntime.model_version,
        },
        // SP-03a 校準的陌生聲音：系統內建的朗讀聲音從喇叭念（不連網；macOS 的語音）。
        ...(typeof speechSynthesis !== "undefined" ? { tts: systemVoices() } : {}),
      }
    : {}),
  source: { sampleFrame: () => pipeline?.sampleFrame() ?? Promise.resolve(null) },
  createWorker: createIdentityWorker,
  model: faceRuntime.model_version,
  dismiss: () => dispatch({ type: "dismiss" }),
  // 校正人臉辨識：感知狀態、鏡頭畫面（與右下角的鏡頭畫面二選一）、校正值與保存。
  sense: () => (lastSense?.sensor_ok ? { present: lastSense.present, facing: lastSense.facing, distance_m: lastSense.distance_m } : null),
  preview: (targets) => {
    if (targets) closePreview();
    pipeline?.setPreview(targets);
  },
  tuning: () => settings?.face_tuning,
  applyTuning: async (change, calibrated) => {
    try {
      applySettings(await api.updateFaceTuning(change, calibrated));
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  },
});

const memoryView = new MemoryView({
  bridge: window.nousDesktop?.memory ? { memory: (request) => window.nousDesktop!.memory!(request) } : null,
  ...(bridges.terminal !== null ? { unavailableMessage: TERMINAL_MEMORY_UNAVAILABLE } : {}),
  dismiss: () => dispatch({ type: "dismiss" }),
  resolved: (view, requestId) => applyMemoryTurn(view, memoryTurnText.get(requestId) ?? "", requestId, getLocale()),
  // MEM-2：即時語音的卡：回條只顯示（模型已經聽到了，不經 /api/chat 續送），語音的固定回條由核心送。
  liveResolved: (view) => {
    setMemoryPresence(view.presence);
    if (shell.surface?.kind === "memory") dispatch({ type: "dismiss" });
    const text = receiptsText(view.receipts);
    if (text) showSubtitle(text);
  },
  changed: (_receipt, historyReset, presence) => {
    if (historyReset) session.forgetMemoryHistory();
    if (presence) setMemoryPresence(presence);
  },
});

// 矯正喚醒詞（George 2026-11-01）：只由選單列「矯正喚醒詞…」在原生說明之後打開。錄音與比較都在喚醒 worker（src/audio/），
// 這裡只拿到結果編號；整個視窗的提示顏色（wakeCue）是 ShellState 之外的覆蓋層，只在「現在念」的 5 秒出現。
const wakeCue = document.createElement("div");
wakeCue.className = "wake-cue";
wakeCue.hidden = true;
wakeCue.setAttribute("aria-hidden", "true");
document.body.append(wakeCue);
const CALIBRATION_START_TEXT: Record<string, string> = {
  busy: "已經在矯正中。",
  cancelled: "已取消。",
};
const wakeCalibrationView = new WakeCalibrationView({
  settings: () => settings?.wake,
  start: async (events) => {
    const owner = wake;
    if (!owner) return "常駐喚醒聆聽沒有載入，無法矯正。";
    try {
      return await owner.startCalibration(events);
    } catch (err) {
      const reason = (err as { reason?: string } | null)?.reason ?? "audio_failed";
      return CALIBRATION_START_TEXT[reason] ?? WAKE_REASON_LABEL[reason as WakeReason] ?? WAKE_REASON_LABEL.audio_failed;
    }
  },
  apply: async (overrides) => {
    try {
      applySettings(await api.updateWake({ keyword_overrides: overrides }));
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  },
  cue: (state) => {
    wakeCue.hidden = state === null;
    if (state) wakeCue.dataset.state = state;
    else delete wakeCue.dataset.state;
  },
  dismiss: () => dispatch({ type: "dismiss" }),
});

// 成果紀錄（HIST-1）：只由使用者的說法、進度卡的「搜尋全部成果」或選單列「成果紀錄…」打開；模型工具不能打開。
/**
 * MEM-4a：macOS App 加密保存任務時，SSE 只給外殼；畫面經 IPC 讀回真實標題與成果（只用來畫畫面）。
 * 給模型的頻道（get_tasks、即時語音的完成通知）照樣用外殼。
 */
const protectedTasks = new ProtectedTasks(window.nousDesktop?.tasks ? (request) => window.nousDesktop!.tasks!(request) : null, () => render());
/** 畫面上顯示的任務（加密任務換成 IPC 讀回的內容；沒有 IPC 時是翻成目前語言的固定句）。 */
const shown = (task: Task): Task => protectedTasks.display(task);

/** 重做：App 經 IPC（核心用自己保存的原句；記憶放行時重新取用目前的記憶）；沒有 IPC 時沿用重試。 */
async function redoTask(taskId: string, requestId: string): Promise<Task> {
  const created = protectedTasks.available ? (await protectedTasks.redo(taskId, requestId)).task : await api.redoTask(taskId, requestId);
  if (!tasks.has(created.task_id)) tasks.set(created.task_id, created);
  dispatch({ type: "task.submitted", task_id: created.task_id, request_id: requestId });
  dispatch({ type: "task.updated", task: tasks.get(created.task_id)! });
  return created;
}

const historyView = new HistoryView({
  // MEM-4a：App 內的成果紀錄經 IPC 搜尋加密任務的真實內容；刪除仍走 HTTP（只有任務 ID）。
  api: protectedTasks.available
    ? { searchHistory: (query) => protectedTasks.search(query), getHistory: (taskId) => protectedTasks.detail(taskId), deleteHistory: (taskId, requestId) => api.deleteHistory(taskId, requestId) }
    : api,
  // F4：macOS App 由主程序跳原生對話框（按鈕依目前語言：「刪除／取消」）；IPC 失敗當成取消（不刪）。
  // 瀏覽器版沒有 IPC，用瀏覽器的確認框（按鈕文字由瀏覽器決定）。
  confirm: (message, subject) => window.nousDesktop?.confirmDelete
    ? window.nousDesktop.confirmDelete({ title: subject.title }).then((r) => r?.confirmed === true, () => false)
    : window.confirm(message),
  requestId: userRequest,
  redo: async (task, requestId) => {
    // 沿用重試：建立新任務（retry_of 指向原任務），換成前景任務的進度。
    await redoTask(task.task_id, requestId);
    return null;
  },
  shells: !protectedTasks.available,
  dismiss: () => dispatch({ type: "dismiss" }),
  // 一般瀏覽器可以另開 /history；macOS App 的視窗不開新分頁。
  browserLink: !window.nousDesktop,
});

// MEM-4c 審查 M1：核心丟棄解密內容（鎖定、睡眠、閒置、關閉記憶、結束）時，畫面的快取與成果紀錄也清掉；
// 正在看受保護成果就收起（只關畫面，任務照常）。之後只為正在顯示的進度卡重讀，不呼叫 loadAll。
window.nousDesktop?.onTasksPlaintextDropped?.((reason) => applyPlaintextDrop(reason, {
  protectedTasks, tasks, artifacts, artifactErrors, history: historyView,
  surface: shell.surface ? { kind: shell.surface.kind, task_id: shell.surface.task_id ?? null } : null,
  dismiss: () => dispatch({ type: "dismiss" }),
  render,
}));

function openHistory(requestId: string, query = "", fromMenu = false): void {
  // MEM-4a（George 的 D2）：只有選單列「成果紀錄…」打開時，才請核心給看其他家人的帶記憶任務（核心再核對點擊時間）。
  protectedTasks.setAllScope(fromMenu);
  historyView.open(query);
  dispatch({ type: "show.history", request_id: requestId });
}

/** 「要交辦這件事嗎？」按「交辦」：用使用者原句建立任務（新的 user_request，不帶記憶、不帶模型改寫）。 */
async function delegateDirect(title: string): Promise<void> {
  const requestId = userRequest();
  try {
    const task = await api.createTask(title, requestId, getLocale());
    if (!tasks.has(task.task_id)) tasks.set(task.task_id, task);
    dispatch({ type: "task.submitted", task_id: task.task_id, request_id: requestId });
    dispatch({ type: "task.updated", task: tasks.get(task.task_id)! });
  } catch (err) {
    showSubtitle(msg`交辦失敗：${(err as Error).message}`);
  }
}

/** MEM-4b：受保護原句卡上按「交辦」（可信主視窗的點擊算直接確認；放行時核心帶記憶交辦，否則照舊不帶記憶）。 */
async function delegateCard(card: string): Promise<void> {
  const requestId = userRequest();
  try {
    const { task, memoryUnavailable } = await protectedTasks.cardDelegate(card, requestId);
    // 不能帶記憶時照舊建立不帶記憶的任務，照實告訴使用者。
    if (memoryUnavailable) showSubtitle(t("這次沒有帶記憶"));
    if (!tasks.has(task.task_id)) tasks.set(task.task_id, task);
    dispatch({ type: "task.submitted", task_id: task.task_id, request_id: requestId });
    dispatch({ type: "task.updated", task: tasks.get(task.task_id)! });
  } catch (err) {
    showSubtitle(msg`交辦失敗：${(err as Error).message}`);
  }
}

memoryPerson.addEventListener("change", () => {
  const bridge = presenceBridge;
  if (!bridge) return;
  const profile = memoryPerson.value === "" ? null : memoryPerson.value;
  // 主視窗的「本次人物」選單：使用者直接選定（換人會撤銷舊世代，用過記憶的對話歷史清空）。
  void bridge({ op: "select", profile, card: memoryPresence?.select_card }).then((res) => {
    if (res.ok && res.op === "select") {
      session.forgetMemoryHistory();
      setMemoryPresence(res.presence, res.status.profiles.map(p => ({ id: p.id, name: p.name })));
    } else if (!res.ok) showCommandError(res.message);
  });
});

/** 把指向的區塊對到畫面上可選的項目；只是選定（亮框），不展開、不送出（06 §4.4）。 */
function applyPointing(): void {
  const items = [...surfaceRoot.querySelectorAll<HTMLElement>("[data-selectable]")];
  let target: HTMLElement | null = null;
  for (const el of items) {
    const rect = el.getBoundingClientRect();
    const hit = pointedZone !== null && zoneOf(rect.left + rect.width / 2, window.innerWidth) === pointedZone;
    el.classList.toggle("pointed", hit && target === null);
    if (hit && target === null) target = el;
  }
  const label = target?.dataset.label ?? null;
  if (realtime.on && label) realtime.addContext(`（系統狀態）使用者正用手指著畫面上的「${label}」。使用者說「這個」時指的是它；指向只是選定，不代表要執行任何動作。`);
}

/** 唯一決定鏡頭開關的地方；冪等（管線的 start／stop 重複呼叫不發事件），每次設定更新與指令都呼叫。 */
/** 面向判斷的寬鬆度：人臉辨識校正值（沒有時用預設）。看著說話與同步辨識共用同一個面向判斷。 */
function applyFacingTuning(): void {
  pipeline?.setFacingYawRatio(settings?.face_tuning?.facing_yaw_ratio ?? DEFAULT_FACE_TUNING.facing_yaw_ratio);
}

function syncCamera(): void {
  if (!servicePaused && cameraShouldRun(settings?.camera, cameraOffPending, cameraFailed)) void startCamera();
  else pipeline?.stop();
}

async function startCamera(): Promise<void> {
  const { SensePipeline } = await import("./sense/pipeline.ts");
  // 載入模組期間可能已收到「鏡頭關掉」。
  if (servicePaused || !settings?.camera || !cameraShouldRun(settings.camera, cameraOffPending, cameraFailed)) return;
  pipeline ??= new SensePipeline(settings.camera, (event) => {
    sense.handle(event);
    if (event.type === "sensor") bridges.syncPage?.();
  }, { frameIntervalMs: pagePace.senseFrameMs });
  applyFacingTuning();
  await pipeline.start();
  if (servicePaused) pipeline.stop();
}

/**
 * 設定畫面、語音、打字、即時語音逐字稿：所有鏡頭使用者設定都走這一條。
 * 「關掉」先在本機釋放鏡頭再送出，不等網路。回傳失敗說明；成功時為 null。
 */
async function updateCameraPrefs(patch: CameraPrefsPatch): Promise<string | null> {
  if (terminalCamera.local) {
    if (patch.active === false) {
      cameraOffPending = true;
      pipeline?.stop();
    }
    try {
      const result = terminalCamera.update(patch);
      if (patch.active === true && !result.error) {
        cameraOffPending = false;
        cameraFailed = false;
      }
      applyEffectiveSettings(result.settings);
      render();
      return result.error;
    } catch (err) {
      return (err as Error).message;
    }
  }
  if (patch.active === true && settings?.camera?.enable_via === "app") {
    // App：打開不經 HTTP（核心回 403）。其他鍵照常保存，鏡頭交給 App 主程序的原生說明。
    const { active: _active, ...rest } = patch;
    if (Object.keys(rest).length > 0) {
      const error = await updateCameraPrefs(rest);
      if (error) return error;
    }
    return enableCamera();
  }
  // 終端機／瀏覽器版：照舊經 HTTP 打開，由瀏覽器自己的鏡頭權限提示與右下角指示點把關。
  if (patch.active === false) {
    cameraOffPending = true;
    cameraOffInFlight++;
  }
  if (patch.active === true) {
    cameraOffPending = false;
    cameraFailed = false;
  }
  syncCamera();
  try {
    applySettings(await api.updateCamera(patch));
    render();
    return null;
  } catch (err) {
    // 保存失敗（核心回 500）與核心未連線都走這裡：核心仍是上次保存的設定。
    return patch.active === false
      ? `鏡頭已在這個視窗關閉，但沒有保存（${(err as Error).message}）；重新整理或重新啟動後，會依上次保存的設定決定是否開啟。`
      : `鏡頭設定沒有保存：${(err as Error).message}`;
  } finally {
    if (patch.active === false) cameraOffInFlight--;
  }
}

/**
 * App 打開鏡頭（settings.camera.enable_via === "app"）：主程序顯示原生說明，使用者按「開啟」後核心才保存 active: true。
 * 在核心保存之前不在本機啟動鏡頭：syncCamera 只看核心回報的設定，取消時什麼都不變。
 */
async function enableCamera(): Promise<string | null> {
  if (terminalCamera.local) return updateCameraPrefs({ active: true });
  if (settings?.camera?.active && !cameraOffPending) {
    // 已經是開：不必再問，只在上次啟動失敗時重試。
    cameraFailed = false;
    syncCamera();
    return null;
  }
  const desktop = window.nousDesktop;
  if (!desktop?.cameraEnable) return "這個版本的 App 不能從頁面打開鏡頭；請用選單列打開";
  let result: CameraEnableResult;
  try {
    result = await desktop.cameraEnable();
  } catch (err) {
    result = { ok: false, reason: "error", message: (err as Error).message };
  }
  if (!result?.ok) {
    if (result?.reason === "cancelled") return "已取消開啟鏡頭";
    if (result?.reason === "unavailable") return "鏡頭不能打開：App 的鏡頭功能不可用";
    return result?.message ? `鏡頭沒有打開：${result.message}` : "鏡頭沒有打開";
  }
  cameraEnabledByApp();
  try {
    applySettings(await api.getSettings());
    render();
  } catch {
    // 讀不到設定時等核心的 settings.updated（核心已保存，會推送）。
  }
  return null;
}

/** 語音閒置秒數（設定畫面的 −／+）。回傳失敗說明；成功時為 null。 */
async function updateVoicePrefs(patch: VoicePrefsPatch): Promise<string | null> {
  try {
    applySettings(await api.updateVoice(patch));
    render();
    return null;
  } catch (err) {
    return `語音秒數沒有保存：${(err as Error).message}`;
  }
}

/** 鏡頭、鏡頭畫面、看著說話、手掌停止：本機規則處理，不經模型。 */
function handleCameraCommand(text: string): boolean {
  const command = matchCameraCommand(text);
  if (!command) return false;
  if ("preview" in command) {
    if (command.preview) openPreview(userRequest());
    else closePreview();
  } else if (!settings?.camera?.enabled) {
    showSubtitle("鏡頭未啟用（.env 設定 NOUS_CAMERA=on 後重新啟動）。");
  } else {
    void updateCameraPrefs(command.set).then((error) => showSubtitle(error ?? command.say));
  }
  return true;
}

// ───────────── 即時語音（OpenAI Realtime） ─────────────

function realtimeReady(): boolean {
  return !!settings?.realtime?.available && realtimeSupported();
}

/**
 * source：看著說話（鏡頭）與喚醒詞（WK-02）開始的會打招呼（George 2026-10-23、2026-10-31）；其他一律 user。
 * rebuild：MEM-2 記憶撤銷後的自動重建（只走 live、不問候、保留「記憶已更新」字幕）。
 * wake：WK-02 這次喚醒（wake_id 交給核心的費用紀錄；限速時暫停喚醒聆聽）。
 */
function startRealtime(source: RealtimeStartSource, options: { rebuild?: boolean; wake?: WakeTrigger; duckWake?: string } = {}): void {
  wakeMemoriesNow();
  if (servicePaused || realtime.on || realtimeStarting) return;
  duckSpeaker.stop();
  if (!hasVoiceConsent("realtime")) {
    // 不是喚醒開始的同意說明：同意後照舊以 user 開始。
    pendingWakeConsent = null;
    askConsent("realtime");
    return;
  }
  const rebuild = options.rebuild === true;
  liveMemory = null;
  conversationEpoch++;
  voice.abort();
  conversation.stop();
  session.dismiss();
  if (!rebuild) {
    hideSubtitle();
    dispatch({ type: "dismiss" });
  }
  realtimeStarting = true;
  realtimeLocale = getLocale();
  const start = new AbortController();
  realtimeStart = start;
  connectWatch.begin();
  // 一次開始一個招呼：改路徑時兩個工作階段共用，所以計費通知之後照樣打招呼、但整次最多一次。
  // ID-02：看著說話開始的互動綁定當下的追蹤世代（頁面的鍵 interaction）；核心在 /api/realtime/start 另外發出互動 ID
  // （coreInteraction），問候決策只認核心發出、工作階段真的連上的那一個。送出前由核心決定稱名或只說「我在」（只有 API key
  // 路徑的 instructions 會帶著組好的短句經過這裡）。同意說明延後的不會走到這裡（上面已 return）。
  const interaction = newInteractionId();
  let coreInteraction: string | null = null;
  const viaWake = source === "wake_word";
  // SP-02a：這次喚醒的聲音（喚醒詞片段與連線前的話）交給核心，問候決策時和臉一起判斷。
  const voiceWakeId = viaWake && !rebuild ? (options.wake?.wake_id ?? null) : null;
  const endWakeGreeting = () => {
    if (wakeGreetingInteraction === interaction) wakeGreetingInteraction = null;
    if (voiceWakeId) wakeVoice?.cancel();
  };
  // WK-02：喚醒開始的通話一律打招呼（greetingFor 不讀「看著說話時先打招呼」）；同步辨識在問候決定前不需要「看著說話」設定。
  if (viaWake && !rebuild) wakeGreetingInteraction = interaction;
  const greeting = rebuild ? null : greetingFor(source, () => (settings?.camera ?? DEFAULT_CAMERA_PREFS).look_to_talk_greet, {
    interaction,
    locale: realtimeLocale,
    decide: async (route) => {
      if (voiceWakeId) await wakeVoice?.finish(voiceWakeId);
      const content = await ambient.decide(interaction, route, coreInteraction);
      lookTimeline.mark("decided");
      return content;
    },
    settled: () => {
      endWakeGreeting();
      ambient.endInteraction(interaction);
      // SP-02b：問候決定（或略過）之後才開始通話中辨認說話者（連線前那一段已經停了，不會共用 worker 的收音）。
      if (settings?.wake?.speaker_in_call === true) void wakeVoice?.startCall();
    },
  });
  if (greeting) {
    ambient.beginInteraction(interaction, realtimeLocale);
    lookTimeline.mark("start");
  }
  if (voiceWakeId && greeting) void wakeVoice?.attach(voiceWakeId);
  // WK-02：喚醒開始的通話第一次就緒後開始「沒人出聲就結束」的倒數（選單列「喚醒後等你開口」，預設 5 秒；Nous 說話時暫停）。
  stopWakeCall();
  if (viaWake && wake) {
    wakeCall = wake.watchCall({
      timeoutMs: (settings?.wake?.wake_silence_s ?? DEFAULT_WAKE_SILENCE_S) * 1000,
      ...(typeof settings?.realtime?.early_speech_rms === "number" ? { rms: settings.realtime.early_speech_rms } : {}),
      onTimeout: () => {
        if (!realtime.on && !realtimeStarting) return;
        stopRealtime("no_voice");
        showSubtitle(t(WAKE_TEXT.noVoice));
      },
    });
  }
  // DUCK-2：鴨子喚醒開始的通話也要「沒人出聲就結束」。這個頁面沒有喚醒控制器、也不載入 src/audio（鴨子自己偵測喚醒），
  // 所以用只看通話階段的計時（src/duck-wake-watch.ts）：上游判斷使用者開口（hearing）就不再倒數。
  // 秒數由核心放在 settings.duck.wake_silence_s（預設 10 秒，NOUS_DUCK_WAKE_SILENCE_S 可改）；鴨子叫醒後要先抬頭，5 秒常常不夠。
  if (viaWake && !wake && options.duckWake && !rebuild) {
    duckWakeWatch = new DuckWakeWatch({
      timeoutMs: duckWakeSilenceMs(settings?.duck),
      onTimeout: () => {
        if (!realtime.on && !realtimeStarting) return;
        stopRealtime("no_voice");
        showSubtitle(t(WAKE_TEXT.noVoice));
      },
    });
  }
  // 路徑在開麥克風前決定；auto 改用 API key 時先說出計費通知。
  void openRealtime({
    start: async () => {
      const decision = await api.realtimeStart(sseClientId, source, realtimeLocale, rebuild, options.wake?.wake_id, options.duckWake);
      coreInteraction = decision.ok ? (decision.interaction ?? null) : null;
      // WK-02：核心已發出喚醒的互動 ID，重新問一次同步辨識能不能做（之前問的時候核心還不知道這次喚醒）。
      if (viaWake && decision.ok) ambient.refresh();
      // WK-02：喚醒開始的通話超過每分鐘上限：暫停喚醒聆聽，時間到自動恢復。
      if (!decision.ok && decision.wake_limited) wake?.pauseFor("rate_limited", decision.retry_after_ms ?? WAKE_START_RATE.window_ms);
      return decision;
    },
    makeSession: (decision) => makeRealtimeSession(decision, greeting, rebuild),
    announce: announceRealtime,
    refused: (message) => {
      endWakeGreeting();
      stopWakeCall();
      ambient.endInteraction(interaction);
      showSubtitle(message);
      // 喚醒開始的：只說原因（使用者沒有在打字，不打開輸入框）。
      if (viaWake) return;
      dispatch({ type: "input.open" });
      showCommandError(message);
    },
    began: (next, decision) => {
      realtime = next;
      realtimeTicket = decision;
      // 每個工作階段（含改路徑的第二個）各有一次連線時限。
      connectWatch.begin();
      // SP-02b：沒有問候的通話（使用者自己開始的）在連上時開始通話中辨認說話者。
      if (!greeting && settings?.wake?.speaker_in_call === true) void wakeVoice?.startCall();
      // MEM-3：兩條路徑都記下憑證（結束後收到記憶撤銷時仍要回報停播）。
      liveTickets.set(decision.session_id, ticketOf(decision));
      if (liveTickets.size > 8) liveTickets.delete(liveTickets.keys().next().value!);
      render();
    },
  }, start.signal)
    .catch((err: unknown) => {
      endWakeGreeting();
      ambient.endInteraction(interaction);
      if (start.signal.aborted) return;
      const message = `無法開始即時語音：${err instanceof Error ? err.message : String(err)}`;
      showSubtitle(message);
      showCommandError(message);
    })
    .finally(() => {
      // 只清自己的狀態：中止之後又開始了新的一次時，不動新的那次。
      if (realtimeStart === start) {
        realtimeStart = null;
        realtimeStarting = false;
        // 開始流程結束：沒有在連線中的通話就不必再等（失敗、拒絕或已經連上）。
        connectWatch.phase(realtime.current, false);
      }
      // 開始失敗或被中止：時序照實印出已有的部分（改路徑成功時要等 API key 的就緒、決策與首音，見 renderRealtimeState）。
      if (!realtime.on) lookTimeline.end();
      render();
    });
}

const REALTIME_STATE_LABEL: Record<Exclude<RealtimePhase, "off">, string> = {
  connecting: "● 即時語音 · 連線中",
  listening: "● 即時語音 · 聆聽中",
  hearing: "● 即時語音 · 正在聽你說",
  thinking: "● 即時語音 · 思考中",
  speaking: "● 即時語音 · 回覆中（可直接插話）",
};

function renderRealtimeState(phase: RealtimePhase): void {
  // WK-01a：通話結束一定歸還麥克風（兩條路徑在 teardown 時已各自歸還自己的那一份；這裡是保險，
  // 只在已經沒有任何進行中或開始中的通話時才歸還剩下的，不會停掉新通話的複製品）。
  // WK-02：喚醒開始的通話的「沒人出聲就結束」只看真的通話階段（改路徑時的 off 不算結束）。
  if (phase !== "off") wakeCall?.phase(phase);
  if (phase !== "off") duckWakeWatch?.phase(phase);
  connectWatch.phase(phase, realtimeStarting);
  // SP-02b：Nous 說話時的那一段不拿來辨認說話者。
  wakeVoice?.setSpeaking(phase === "speaking");
  if (phase === "off" && !realtime.on && !realtimeStarting) {
    stopWakeCall();
    wakeVoice?.cancel();
    wakeVoice?.stopCall();
    wake?.releaseAllLeases();
    if (wakeDisposePending) {
      wakeDisposePending = false;
      disposeWake();
    } else if (wakeDeferred && wake && settings?.wake) {
      wakeDeferred = false;
      applyWakeFirst(settings.wake);
    }
  }
  if (phase === "listening") lookTimeline.mark("ready");
  else if (phase === "speaking") lookTimeline.mark("first_audio");
  // live 建立失敗、正在改用 API key 時（realtimeStarting）不結束：要記到 API key 路徑的就緒、問候決策與首音。
  else if (phase === "off" && !realtimeStarting) lookTimeline.end();
  voicePill.hidden = phase === "off";
  if (phase !== "off") renderRealtimePill(phase);
  syncCallMeter();
  voicePill.dataset.state = phase === "off" ? "off" : phase === "speaking" ? "speaking" : "listening";
  voiceModeButton.classList.toggle("recording", phase !== "off");
  voiceModeButton.setAttribute("aria-label", phase === "off" ? t("開始語音對話") : t("結束即時語音"));
  render();
}

/**
 * 即時語音的指示：階段＋（連上之後）通話時間／上限與約略 tokens（API key 路徑頁面加總的 usage，不是帳單；
 * ChatGPT 方案照實說用量不明）。瀏覽器與 Pi 都看得到。
 */
function renderRealtimePill(phase: Exclude<RealtimePhase, "off">): void {
  const meter = realtimeTicket ? callMeterText({ route: realtimeTicket.route, startedAt: realtime.callStartedAt, maxMs: realtime.maxCallMs, usage: realtime.usage ?? null }, Date.now(), t) : "";
  voicePill.textContent = t("{0}（點此結束）", t(REALTIME_STATE_LABEL[phase])) + (meter ? ` · ${meter}` : "");
  if (meter && realtimeTicket?.route === "api_key") voicePill.title = t(CALL_METER_TEXT.tokensNote);
  else voicePill.removeAttribute("title");
}

/** 通話中每秒更新一次指示上的時間（只改文字，不重畫整個畫面）。 */
let callMeterTimer: ReturnType<typeof setInterval> | null = null;
function syncCallMeter(): void {
  if (realtime.on && !callMeterTimer) {
    callMeterTimer = setInterval(() => {
      if (realtime.current === "off") syncCallMeter();
      else renderRealtimePill(realtime.current);
    }, 1_000);
  } else if (!realtime.on && callMeterTimer) {
    clearInterval(callMeterTimer);
    callMeterTimer = null;
  }
}

/**
 * 快到每通上限的提示音：用處理中提示的同一個合成音（經「聲音輸出」選定的裝置，src/processing-sound.ts），響一次就收掉。
 * 瀏覽器暫停了 AudioContext（沒有使用者手勢）時不出聲，只有字幕。
 */
function playCallWarning(): void {
  try {
    const sound = browserProcessingSound({ sink: (ctx) => audioDevices.sink(ctx), release: (ctx) => audioDevices.release(ctx) });
    sound.resume();
    setTimeout(() => sound.ping(), 100);
    setTimeout(() => sound.stop(), 2_000);
  } catch {
    // 沒有可用的音訊輸出：只有字幕
  }
}

/** 模型在即時語音中決定交辦的工作：建立任務、顯示進度，並把真實狀態交還給模型。 */
async function delegateFromRealtime(title: string): Promise<Record<string, unknown>> {
  const requestId = userRequest();
  const created = await api.createTask(title, requestId, realtimeLocale);
  if (!tasks.has(created.task_id)) tasks.set(created.task_id, created);
  realtimeTaskIds.add(created.task_id);
  dispatch({ type: "task.submitted", task_id: created.task_id, request_id: requestId });
  dispatch({ type: "task.updated", task: tasks.get(created.task_id)! });
  const task = tasks.get(created.task_id)!;
  return {
    ok: true,
    title: task.title,
    status: task.status,
    engine: PROVIDER_LABEL[task.mode],
    note: task.status === "queued" ? queueText(task, tasks.values()) : "已開始處理，進度顯示在電子腦下方",
  };
}

/** 模型要上網查詢：本機核心代查，字幕顯示來源；失敗時照實交還給模型。 */
async function webSearchFromRealtime(query: string): Promise<Record<string, unknown>> {
  brain.pulse("step", classifyDomain(query));
  // 查詢還沒回來的期間算「處理中」（電子腦的樣子；通話中只有畫面、不出聲）。請求一直沒回來時 30 秒後不再算。
  const searchId = nextRealtimeSearch++;
  const epoch = searchEpoch;
  const releaseSearch = () => {
    clearTimeout(searchTimer);
    if (realtimeSearches.delete(searchId)) render();
  };
  const searchTimer = setTimeout(releaseSearch, CUE_TIMING.searchTimeoutMs);
  realtimeSearches.add(searchId);
  render();
  try {
    // ChatGPT 方案路徑的查詢帶工作階段憑證：本機核心改用 Codex 額度查（不需要 OPENAI_API_KEY）。
    // MEM-3：帶記憶的 API key 通話也帶憑證：工作階段被撤銷後核心回 403，晚到的查詢不再執行。沒有記憶的 API key 通話照舊不帶
    // （事件串流重連時核心會結束它的紀錄，但通話本身還在，查詢不能因此失敗）。
    const ticketed = realtimeTicket && (realtimeTicket.route === "live" || realtimeCoreTools.length > 0);
    const result = await api.webSearch(query, ticketed ? ticketOf(realtimeTicket!) : undefined);
    const candidates = result.candidates ?? [];
    const current = epoch === searchEpoch;
    const panel = current ? searchPanel.results(query, candidates) : null;
    const token = searchPanel.resultsToken;
    // 有答案但沒有任何候選：收起上一次的查詢畫面（不留空白卡），由模型用說的回答。
    if (current && dismissEmptySearch(panel, shell.surface)) dispatch({ type: "dismiss" });
    const shown = !!panel && showSearchSurface();
    if (!shown && result.sources.length) showSubtitle(`來源：${result.sources.map((s) => s.title).slice(0, 3).join("、")}`);
    // 代表圖在畫面顯示之後才抓（語音回答不等它）；沒有代表圖或抓不到就不放圖。
    if (shown) void fillSourceImages(candidates, token);
    return searchToolOutput({ answer: result.answer, candidates }, shown);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const kind = classifySearchError(err instanceof ApiError ? err.status : null, message);
    const shown = epoch === searchEpoch && (searchPanel.failed(query, kind), showSearchSurface());
    if (!shown) showSubtitle(SEARCH_ERROR_TEXT[kind]);
    return { ok: false, error: message };
  } finally {
    releaseSearch();
  }
}

/**
 * 模型要找照片（George 2026-12-20）：本機核心查 Wikimedia Commons，畫面排出編號方格；模型看不到圖，
 * 交回的內容只有張數、標題與作者。沒有照片、來源暫時不可用或逾時都照實顯示並交還給模型。
 */
async function searchPhotosFromRealtime(query: string, queryEn: string | null): Promise<Record<string, unknown>> {
  brain.pulse("step", "visual");
  const searchId = nextRealtimeSearch++;
  const epoch = searchEpoch;
  const releaseSearch = () => {
    clearTimeout(searchTimer);
    if (realtimeSearches.delete(searchId)) render();
  };
  const searchTimer = setTimeout(releaseSearch, CUE_TIMING.searchTimeoutMs);
  realtimeSearches.add(searchId);
  render();
  try {
    const result = await api.searchPhotos(query, queryEn);
    const current = epoch === searchEpoch;
    if (!result.photos.length) {
      const shownFailure = current && (searchPanel.failed(query, "no_photos"), showSearchSurface());
      if (!shownFailure) showSubtitle(SEARCH_ERROR_TEXT.no_photos);
      return photoSearchToolOutput(result, false);
    }
    const panel = current ? searchPanel.photos(query, result.photos) : null;
    const shown = !!panel && showSearchSurface();
    return photoSearchToolOutput(result, shown);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const kind = classifyPhotoError(err instanceof ApiError ? err.status : null, message);
    const shown = epoch === searchEpoch && (searchPanel.failed(query, kind), showSearchSurface());
    if (!shown) showSubtitle(SEARCH_ERROR_TEXT[kind]);
    return { ok: false, error: message };
  } finally {
    releaseSearch();
  }
}

/**
 * 查詢結果來源頁的代表圖（og:image）：核心只抓它自己從這次查詢登記過的網址。失敗、沒有代表圖或畫面已經換掉時
 * 就不放圖（這只是裝飾，不顯示錯誤）。
 * 每則平行抓（最多 3 則）：晚到的圖由 token 擋在自己那一批之外，不必靠一則一則等來維持順序。
 */
async function fillSourceImages(candidates: readonly SearchCandidate[], token: number): Promise<void> {
  const epoch = searchEpoch;
  await Promise.all(candidates.map(async (candidate) => {
    const id = await api.pageImage(candidate.url).then((r) => r.id, () => null);
    if (!id || epoch !== searchEpoch) return;
    if (!searchPanel.noteCandidateImage(token, candidate.n, candidate.url, id)) return;
    if (shell.surface?.kind === "search") applySearchImage(surfaceRoot, token, candidate.n, id, candidate.title);
  }));
}

/** 通話結束：晚到的查詢結果不再顯示，結果與還沒用的使用者那一句話清掉，查詢畫面收起。 */
function endSearchPanel(): void {
  searchEpoch++;
  searchPanel.clear();
  searchRequests.clear();
  if (shell.surface?.kind === "search") dispatch({ type: "dismiss" });
}

/**
 * 顯示查詢結果畫面。確認卡開著時不換掉它（換掉＝拒絕）：結果留著，使用者之後選一則時再顯示。
 * 要打開新的畫面必須有使用者剛說完、還沒用過的一句話（user_request 的 request id）；沒有就不打開，交回模型「畫面沒有顯示」。
 * 已經顯示查詢結果時沿用同一張畫面（內容由 renderSurface 依狀態重畫）；釘住的設定畫面會蓋回來，那時也只留著結果。
 */
function showSearchSurface(): boolean {
  const step = planSearchSurface(shell.surface, searchSurfaceId, searchRequests);
  if (step.action === "reuse") {
    render();
    return true;
  }
  if (step.action !== "open") {
    searchPanel.hidden();
    return false;
  }
  dispatch({ type: "show.search", request_id: step.requestId });
  if (shell.surface?.kind !== "search") {
    searchPanel.hidden();
    return false;
  }
  searchSurfaceId = shell.surface.surface_id;
  return true;
}

/** AIL-1：API key 路徑的整合工具轉交核心執行；頁面只顯示核心回的固定句（不是模型的話）。 */
async function integrationFromRealtime(name: string, rawArgs: string): Promise<Record<string, unknown>> {
  const ticket = realtimeTicket;
  if (!ticket || ticket.route !== "api_key") return { ok: false, status: "refused", message: t("沒有開始即時語音的工作階段，整合工具沒有執行。") };
  showSubtitle(t("整合工具：{0}", name), true);
  try {
    const result = await api.integrationCall(ticketOf(ticket), name, rawArgs);
    if (typeof result.message === "string") showSubtitle(t(result.message));
    return result;
  } catch (err) {
    // 核心回 4xx：請求被拒，確定沒有執行。其他（連線中斷、核心沒有回覆、5xx）：核心可能已經執行，只能說結果不明。
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      showSubtitle(t("整合工具沒有執行。"));
      return { ok: false, status: "refused", message: "整合工具沒有執行。" };
    }
    showSubtitle(t("結果不明，請確認"));
    return { ok: false, status: "unknown", message: "結果不明，請確認" };
  }
}

/** 模型要查家電狀態：本機核心帶權杖問中控，字幕顯示讀值與資料時間；失敗時照實交還給模型。 */
async function homeStatusFromRealtime(target: string, metric: string | null): Promise<Record<string, unknown>> {
  brain.pulse("step", classifyDomain(target));
  try {
    const result = await api.homeStatus(target, metric);
    showSubtitle(homeStatusLine(result, getLocale()));
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showSubtitle(message);
    return { ok: false, error: message };
  }
}

/**
 * 模型要控制家電：本機核心帶權杖送到中控，等中控回讀（可能要十幾秒），字幕先顯示「控制中」再換成真實結果。
 * 結果只放字幕，不換畫面：換掉開著的確認卡會被當成拒絕。
 */
async function homeControlFromRealtime(args: HomeControlArgs): Promise<HomeResult> {
  brain.pulse("step", classifyDomain(args.target));
  showSubtitle(`控制中：${args.target}`, true);
  try {
    const result = await api.homeControl(args);
    showSubtitle(homeControlLine(result, getLocale()));
    homeCorner.refreshSoon();
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showSubtitle(message);
    return { ok: false, error: message };
  }
}

/** 家電確認卡的答案交給本機核心；同意時字幕顯示執行中與真實結果（對話已結束也照樣顯示）。 */
async function homeConfirmFromRealtime(confirmId: string, approve: boolean): Promise<HomeResult> {
  const detail = pendingConfirms.get(confirmId);
  if (approve && detail?.kind === "home") showSubtitle(`控制中：${detail.device}`, true);
  try {
    const result = await api.homeConfirm(confirmId, approve);
    if (approve) showSubtitle(homeControlLine(result, getLocale()));
    if (approve) homeCorner.refreshSoon();
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (approve) showSubtitle(message);
    return { ok: false, error: message };
  }
}

/** 目前顯示中的確認卡（OpenAI 的 mcp_approval_request，或家電的 needs_confirmation）。 */
const pendingConfirms = new Map<string, ConfirmDetail>();

/** 需要確認的動作：顯示確認卡，等使用者說「確認執行」或「取消」，不需要按任何東西。 */
function showApproval(request: ApprovalRequest, expiresAt: number): void {
  if (request.kind === "home") {
    pendingConfirms.set(request.id, { kind: "home", device: request.device, room: request.room, action: request.action, expiresAt });
    dispatch({ type: "show.confirm", request_id: request.id, message: `武陵居 · ${request.device}：${request.action}` });
    return;
  }
  pendingConfirms.set(request.id, { kind: "mcp", server: request.server, name: request.name, arguments: request.arguments, expiresAt });
  dispatch({ type: "show.confirm", request_id: request.id, message: `${request.server} · ${request.name}` });
}

function closeApproval(request: ApprovalRequest, _approved: boolean, outcome: ApprovalOutcome): void {
  pendingConfirms.delete(request.id);
  if (outcome === "timeout") showSubtitle("確認逾時，沒有執行。");
  if (shell.surface?.kind === "confirm" && shell.surface.request_id === request.id) dispatch({ type: "dismiss" });
  else render();
}

/** get_tasks 工具的回傳：最近的任務與真實進度。 */
function taskSummary(source: Iterable<Task> = tasks.values()): Record<string, unknown>[] {
  return sortForProgress(source).slice(0, 8).map((task) => {
    const p = computeProgress(task);
    return {
      title: task.title,
      status: task.status,
      progress: p.total === null ? null : `${p.done}/${p.total}`,
      ...(task.status === "queued" ? { note: queueText(task, tasks.values()) } : {}),
      ...(task.error ? { error: task.error } : {}),
    };
  });
}

function disableVoiceMode(): void {
  if (realtime.on) {
    hangUpRealtime();
    showSubtitle("即時語音已結束。");
    return;
  }
  if (!conversation.on) return;
  session.interrupt();
  conversation.stop();
  showSubtitle("語音模式已關閉。");
}

/** 同意說明裡的計費句：依下一次會用的路徑。 */
function realtimeBillingSentence(): string {
  const rt = settings?.realtime;
  if (rt?.route === "live") {
    const fallback = rt.preference === "auto" && rt.routes.some((r) => r.id === "api_key" && r.available) ? t("；ChatGPT 方案不能用時會改用 OPENAI_API_KEY 依用量計費，並先告訴你") : "";
    return msg`這次計費：${t(rt.billing_line ?? "")}，用你在 Nous 登入的 ChatGPT 方案${fallback}`;
  }
  return msg`這次計費：${t(rt?.billing_line ?? "OpenAI API key 計費")}，使用你在 .env 設定的 OPENAI_API_KEY，依用量計費`;
}

/** 同意說明；閒置秒數用目前的設定（選單列可改），不寫死。 */
function consentMessage(kind: ConsentKind): string {
  const idle = voicePrefs();
  switch (kind) {
    case "realtime":
      return msg`即時語音模式像 ChatGPT 語音模式：開啟期間麥克風音訊會即時串流到 OpenAI（${realtimeBillingSentence()}），AI 直接用語音回答，你隨時可以插話。要它做較長的工作時會交辦成背景任務，仍用目前選擇的引擎執行。說「再見」（由 AI 判斷）、點右上角指示、按 Esc 或 ${t(formatSeconds(idle.realtime_idle_s))}沒說話就會結束。本系統不保存音訊。要開啟嗎？`;
    case "push":
      return t("語音辨識使用瀏覽器內建服務；在 Chrome／Edge 中，音訊會傳到瀏覽器供應商（例如 Google）的雲端辨識。只有在你按下麥克風時才收音，本系統不保存音訊。要啟用嗎？");
    case "continuous":
      return msg`語音模式是對話：開啟期間會持續收音（包含 Nous 說話時，才能讓你插話），你說的話會傳到瀏覽器供應商（例如 Google）的雲端辨識，並送到目前的 AI 引擎回答，回覆用電腦語音念出。建議戴耳機，插話會更準。說「關閉語音模式」、點右上角指示或 ${t(formatSeconds(idle.voice_idle_s))}沒說話就會關閉。本系統不保存音訊。要開啟嗎？`;
  }
}

function askConsent(kind: ConsentKind): void {
  pendingConsent = kind;
  consentText.textContent = t(consentMessage(kind));
  dispatch({ type: "input.open" });
  consentBox.hidden = false;
}

function userRequest(): string {
  const id = newRequestId();
  userRequestIds.add(id);
  return id;
}

/** 使用者按設定畫面的「收起」或右下角齒輪：解除釘住再收起。 */
function closeSettings(): void {
  pinnedSettings = null;
  dispatch({ type: "dismiss" });
}

function dispatch(event: ShellEvent): void {
  if (event.type.startsWith("show.")) {
    conversationEpoch++;
    session.dismiss();
    hideSubtitle();
  }
  let next = reduceShell(shell, event);
  // 釘住的設定畫面：使用者打開後，只有按「收起」或齒輪（closeSettings）才關（George 2026-11-08）。
  // 只在 Pi 等終端頁面釘住：Mac 的 App 用選單列打開家人辨識、記憶、成果等畫面，釘住會讓那些指令沒有反應。
  if (event.type === "show.settings" && next.surface?.kind === "settings" && pinSettingsOnThisPage) pinnedSettings = next.surface;
  next = keepPinnedSettings(next, pinnedSettings);
  if (next === shell) return;
  const wasListening = shell.listening;
  const leftConfirm = shell.surface?.kind === "confirm" && next.surface?.surface_id !== shell.surface.surface_id ? shell.surface.request_id : null;
  const leftFamily = shell.surface?.kind === "family" && next.surface?.surface_id !== shell.surface.surface_id;
  const leftMemory = shell.surface?.kind === "memory" && next.surface?.surface_id !== shell.surface.surface_id;
  const leftSearch = shell.surface?.kind === "search" && next.surface?.kind !== "search";
  const enteredFamily = next.surface?.kind === "family" && next.surface.surface_id !== shell.surface?.surface_id;
  const leftWakeCalibration = shell.surface?.kind === "wake_calibration" && next.surface?.surface_id !== shell.surface.surface_id;
  const enteredWakeCalibration = next.surface?.kind === "wake_calibration" && next.surface.surface_id !== shell.surface?.surface_id;
  shell = next;
  // 收起矯正畫面：停止錄音、丟掉 worker 的錄音、恢復常駐聆聽。
  if (leftWakeCalibration) wakeCalibrationView.close();
  if (enteredWakeCalibration) wakeCalibrationView.open();
  wakeMemoriesNow();
  // 收起只關畫面：停止取樣並丟掉記憶體中的樣本與 session，不刪已存的家人資料。
  if (leftFamily) familyView.close();
  if (leftMemory && next.surface?.kind !== "memory") memoryView.close();
  if (leftSearch) searchPanel.hidden();
  if (enteredFamily) familyView.open(familyOpenMode);
  familyOpenMode = "list";
  // 家人辨識畫面開著時不做看著說話的同步辨識（核心也拒絕）；收起後重新確認（gallery 可能剛改過）。
  if (leftFamily || enteredFamily) ambient.refresh();
  // 確認卡被收起或被其他畫面取代：視為不同意，外部動作不執行。
  if (leftConfirm && pendingConfirms.has(leftConfirm) && realtime.pendingApproval?.id === leftConfirm) {
    realtime.resolveApproval(false, "dismissed");
  }
  if (!wasListening && shell.listening) {
    form.hidden = false;
    input.focus();
    // 第一次打開輸入列時讀本次人物：status 不開記憶檔、不碰 Keychain。
    if (!memoryPresence) void refreshMemoryStatus();
  }
  if (wasListening && !shell.listening) {
    voice.abort();
    consentBox.hidden = true;
    commandError.hidden = true;
  }
  render();
}

// ───────────── 伺服器事件 ─────────────

/**
 * DUCK-2：核心請這個頁面開始一通即時語音（只會送給鴨子終端的頁面；起因是鴨子本機偵測到喚醒詞）。
 * 規則和頁面自己的喚醒觸發相同（onWakeTrigger）：通話中、開始中、家人辨識畫面開著時忽略；鈴響時不開始；
 * 即時語音不能用時照實顯示原因。鴨子沒有螢幕可以按同意，所以還沒同意過即時語音時不開始，只顯示同意說明。
 */
function onDuckWake(duckWake: string): void {
  if (alarmRing.ringing || alarmRing.audible) return;
  const action = wakeTriggerAction({
    callActive: realtime.on || realtimeStarting,
    familyOpen: shell.surface?.kind === "family",
    realtimeReady: realtimeReady(),
    consent: hasVoiceConsent("realtime"),
    consentAskedRecently: false,
  });
  if (action === "ignore") return;
  if (action === "ask_consent") {
    askConsent("realtime");
    return;
  }
  if (action === "unavailable") {
    showSubtitle(t(WAKE_TEXT.unavailable, t(realtimeSupported() ? (settings?.realtime?.detail ?? "未設定") : "這個環境不支援即時語音")));
    return;
  }
  startRealtime("wake_word", { duckWake });
}

/** DUCK-12：核心請鴨子終端的頁面念一句話（只收聲音、不開麥克風）。旗標沒開時核心不會送。 */
const duckSpeaker = new DuckSpeaker({
  createPeer: () => new RTCPeerConnection(),
  playRemote: trackedPlayRemote,
  audible: () => liveAudio !== null && !liveAudio.muted && !liveAudio.paused && liveAudio.volume > 0,
  watchLevel: browserWatchLevel,
  exchange: async (token, sdp) => (await api.duckSpeakCall(token, sdp)).sdp,
  report: async (token, state, reason) => void (await api.duckSpeakReport(token, state, reason)),
  blocked: () => !settings?.duck?.terminal ? "not_duck_terminal" : realtime.on || realtimeStarting ? "busy" : alarmRing.ringing || alarmRing.audible ? "alarm" : hasVoiceConsent("realtime") ? null : "no_consent",
});

function onServerEvent(event: ServerEvent): void {
  if (event.type === "duck.speak") {
    if (event.action === "open") void duckSpeaker.open(event.token);
    else if (event.action === "play") duckSpeaker.play(event.token);
    else duckSpeaker.stop(event.token);
    return;
  }
  if (event.type === "voice.request") {
    if (event.action === "start" && event.source === "wake_word") onDuckWake(event.duck_wake);
    return;
  }
  if (event.type === "realtime.host" || event.type === "realtime.live") {
    // 只有擁有工作階段的頁面會收到（核心只送到開始它的 SSE 串流）。
    // MEM-2：已結束的工作階段（停播未確認）的固定句回條沒有人訂閱，直接顯示。
    // MEM-2：已經不在這通上（同時按了結束、已拆掉）時收到記憶撤銷：仍回報停播，避免被當成停播未確認而停用整條路徑。
    if (event.type === "realtime.live") {
      const orphan = orphanStopReport(event, realtime.on ? realtimeTicket?.session_id ?? null : null, liveTickets, !liveAudio || liveAudio.paused);
      if (orphan) {
        void api.realtimeStopped(orphan.ticket, orphan.evidence).catch(() => undefined);
        return;
      }
    }
    // PRO-2：核心真的念今天的行程（真實事件）：點亮規劃區。
    if (event.type === "realtime.live" && event.event.kind === "briefing") brain.pulse("step", "planning");
    if (event.type === "realtime.live" && event.event.kind === "memory_notice" && event.session_id !== realtimeTicket?.session_id) {
      showSubtitle(t(event.event.message), true);
      return;
    }
    for (const listener of liveListeners) listener(event);
    return;
  }
  if (event.type === "settings.updated") {
    const wasPending = settings?.chatgpt.pending_login;
    applySettings(event.settings);
    // 使用者按下的登入剛完成：切換到 ChatGPT，沿用該次點擊的請求顯示設定與說明。
    if (wasPending && !event.settings.chatgpt.pending_login && loginRequestId) {
      const requestId = loginRequestId;
      loginRequestId = null;
      if (event.settings.chatgpt.signed_in && event.settings.chatgpt.plan_usage && event.settings.provider !== "chatgpt") {
        void selectProvider("chatgpt", requestId);
      } else {
        dispatch({ type: "show.settings", request_id: requestId });
      }
      if (event.settings.chatgpt.signed_in) {
        showCommandError("已登入 ChatGPT，按「開始語音對話」後才會收音。");
      }
    }
    render();
    return;
  }
  if (event.type === "hello") {
    const previous = sseClientId;
    sseClientId = event.client_id ?? null;
    // MEM-3：帶記憶的 API key 通話也一樣（核心已經掛斷）。
    const coreOwned = realtimeTicket?.route === "live" || (realtimeTicket?.route === "api_key" && realtimeCoreTools.length > 0);
    if (previous && previous !== sseClientId && coreOwned && realtime.on) {
      // 事件串流斷過：核心已經結束了這個工作階段（不假裝重連）。
      const message = realtimeTicket?.route === "live" ? "與本機核心的事件連線中斷，ChatGPT 方案即時語音已結束。" : "與本機核心的事件連線中斷，即時語音已結束。";
      realtime.stop();
      realtimeCallbacks.onClosed(message);
      void speakText(message).catch(() => undefined);
    }
    applySettings(event.settings);
    tasks.clear();
    for (const t of event.tasks) tasks.set(t.task_id, t);
    // MEM-4c 審查 M1／minor 5：不一次讀全部任務的真實內容；只為畫面上正在顯示的讀（renderProgress、前景任務）。
    void refreshVault();
    render();
    return;
  }
  if (event.type === "memory.presence_changed") {
    // RPI-ID：Mac 主視窗另有 IPC 通知（onMemoryChange）；終端機頁面靠這個不含內容的事件重讀本次人物。
    if (!window.nousDesktop) void refreshMemoryStatus();
    return;
  }
  if (event.type === "task.deleted") {
    // 成果紀錄裡確認刪除的任務（任何一個頁面刪的都一樣）：從畫面移除；正在看它的成果畫面由 Presentation Policy 收起。
    tasks.delete(event.task_id);
    protectedTasks.forget(event.task_id);
    if (event.artifact_id) {
      artifacts.delete(event.artifact_id);
      artifactErrors.delete(event.artifact_id);
    }
    historyView.taskDeleted(event.task_id);
    render();
    return;
  }
  if (event.type !== "task.updated") return;
  const prev = tasks.get(event.task.task_id);
  tasks.set(event.task.task_id, event.task);
  protectedTasks.noteUpdate(event.task);
  firePulses(prev, event.task);
  const wasForeground = shell.mode === "working" && shell.foreground_task_id === event.task.task_id;
  dispatch({ type: "task.updated", task: event.task });
  historyView.taskUpdated(shown(event.task), protectedTasks.liveContent(event.task));
  if (realtimeTaskIds.has(event.task.task_id) && !isActive(event.task)) {
    // 即時語音中交辦的任務結束：請模型用一句話轉告（不論是否還在前景）。MEM-4a：模型只拿到外殼。
    realtimeTaskIds.delete(event.task.task_id);
    if (realtime.on) realtime.notify(speakFinished(event.task));
  } else if (wasForeground && shell.mode !== "working") {
    // 只有前景任務結束才念；收起後的背景任務保持安靜。本機語音合成，念畫面上的標題。
    say(speakFinished(shown(event.task)));
  }
  render();
}

/** 把真實狀態變化轉成光脈衝；沒有事件就沒有脈衝。 */
function firePulses(prev: Task | undefined, next: Task): void {
  if (!prev) {
    brain.pulse("submit", next.status === "running" && !next.plan_ready ? "planning" : null);
    return;
  }
  if (prev.status !== next.status) {
    if (next.status === "succeeded") brain.pulse("success");
    if (next.status === "failed") brain.pulse("error");
  }
  next.steps.forEach((step, i) => {
    const before = prev.steps[i];
    const domain = isDomain(step.domain) ? step.domain : null;
    if (step.status !== before?.status) {
      if (step.status === "running") {
        brain.pulse("step", domain);
        // 新的步驟真的開始執行：處理中提示音重新響 6 秒（每 15 秒最多一次，src/processing-cue.ts）。
        processingCue.rearm();
      }
      if (step.status === "done") brain.pulse("stepDone", domain);
    }
    if (step.output_chars !== null && step.output_chars !== (before?.output_chars ?? null)) brain.pulse("stream", domain);
  });
}

subscribeEvents({
  onEvent: onServerEvent,
  onConnectionChange(value) {
    connected = value;
    render();
  },
});

// ───────────── 指令 ─────────────

function latestArtifactTask(): Task | undefined {
  return [...tasks.values()]
    .filter((t) => t.status === "succeeded" && t.artifact_id)
    .sort((a, b) => (b.finished_at ?? "").localeCompare(a.finished_at ?? ""))[0];
}

async function handleCommand(text: string, source: "typed" | "speech" = "typed"): Promise<void> {
  // WK-02：喚醒開始的通話中使用者打字＝有人在，這通不再因為沒出聲而自動結束。
  if (source === "typed") wakeCall?.disarm();
  if (source === "typed") duckWakeWatch?.disarm();
  // ALARM-1：鈴響時打「停」「好了」或按麥克風說，就在本機停鈴（不送給 AI）。
  if (alarmRing.stopByText(text, source === "typed" ? "typed" : "voice")) {
    dispatch({ type: "input.close" });
    return;
  }
  if (handleCameraCommand(text)) {
    dispatch({ type: "input.close" });
    return;
  }
  const intent = classify(text);
  if (intent.kind === "empty") {
    dispatch({ type: "input.close" });
    return;
  }
  const requestId = userRequest();
  switch (intent.kind) {
    case "voice_on":
      input.value = "";
      openConversation();
      return;
    case "voice_off":
      input.value = "";
      disableVoiceMode();
      return;
    case "settings":
      input.value = "";
      dispatch({ type: "show.settings", request_id: requestId });
      {
        // macOS App 的設定頁只有帳號與登入：照實指出其他設定在選單列。App 沒有瀏覽器語音模式，say 不會出聲，
        // 所以語音模式沒開時直接顯示字幕。
        const desktop = !!window.nousDesktop;
        const reply = settingsReply(text, { desktop, cameraEnabled: !!settings?.camera?.enabled });
        if (desktop && !conversation.on) showAuthoredSpeech(reply);
        else say(reply);
      }
      return;
    case "use_provider":
      input.value = "";
      await selectProvider(intent.provider, requestId);
      return;
    case "dismiss":
      input.value = "";
      closeConversation();
      return;
    case "progress":
      input.value = "";
      dispatch({ type: "show.progress", request_id: requestId });
      // 即時語音中由 AI 查詢真實進度後用語音回答，對話不中斷。
      if (realtime.on) realtime.sendText(text);
      else say(speakProgress(tasks.values()));
      return;
    case "result": {
      input.value = "";
      const task = latestArtifactTask();
      if (task?.artifact_id) {
        dispatch({ type: "show.artifact", request_id: requestId, task_id: task.task_id, artifact_id: task.artifact_id });
        say(`這是「${task.title.slice(0, 18)}」的成果。`);
      } else {
        const message = "還沒有完成的成果。問「進度如何」可以看目前狀態。";
        dispatch({ type: "show.notice", request_id: requestId, message });
        say(message);
      }
      return;
    }
    case "history":
      input.value = "";
      historyView.open(intent.query);
      dispatch({ type: "show.history", request_id: requestId });
      say(intent.query ? msg`這是「${intent.query.slice(0, 18)}」的搜尋結果。` : t("這是成果紀錄。"));
      return;
    case "stop": {
      input.value = "";
      const active = [...tasks.values()].filter((t) => t.status === "queued" || t.status === "running");
      if (active.length === 0) {
        dispatch({ type: "show.notice", request_id: requestId, message: "目前沒有進行中的任務。" });
        say("目前沒有進行中的任務。");
      } else if (active.length === 1) {
        await cancelTask(active[0].task_id, requestId);
      } else {
        const message = `有 ${active.length} 個任務進行中，請在下方選擇要停止哪一個。`;
        dispatch({ type: "show.progress", request_id: requestId, message });
        say(message);
      }
      return;
    }
    case "task":
      if (realtime.on) {
        input.value = "";
        showTranscript("user", intent.text);
        realtime.sendText(intent.text);
        return;
      }
      await converse(intent.text, requestId, source);
      return;
  }
}

async function cancelTask(taskId: string, requestId: string): Promise<void> {
  try {
    const task = await api.cancelTask(taskId);
    tasks.set(task.task_id, task);
    dispatch({ type: "show.progress", request_id: requestId });
    say(`正在停止：${shown(task).title.slice(0, 18)}。`);
  } catch (err) {
    const message = `無法停止任務：${(err as Error).message}`;
    dispatch({ type: "show.progress", request_id: requestId, message });
    say(message);
  }
}

/** SP-1：設定頁「App 整合」段的狀態。 */
let integrationPanel: IntegrationPanelState = { view: null, loading: false, error: false };
let integrationFetchedAt = 0;
/** 30 秒內不重查（重新整理畫面不會一直打核心）；force＝「重新檢查」。 */
function ensureIntegrationStatus(force = false): void {
  if (!settings?.integrations || settings.integrations.builtin_only || integrationPanel.loading) return;
  if (!force && integrationFetchedAt && Date.now() - integrationFetchedAt < 30_000) return;
  integrationPanel = { ...integrationPanel, loading: true, error: false };
  integrationFetchedAt = Date.now();
  api.integrationStatus().then(
    (view) => void (integrationPanel = { view, loading: false, error: false }),
    () => void (integrationPanel = { view: null, loading: false, error: true }),
  ).finally(() => {
    integrationFetchedAt = Date.now();
    render();
  });
}

/** VCR-2：設定頁「語音中繼（實驗）」段的狀態（核心註冊了 voice_relay 才有；打開設定頁時才查，不在背景輪詢）。 */
let voiceRelayPanel: VoiceRelayPanelState = emptyVoiceRelayPanel();
let voiceRelayFetchedAt = 0;
/** 30 秒內不重查；保存與播放的回覆本身就帶新的檢視。 */
function ensureVoiceRelay(): void {
  if (settings?.voice_relay !== true || voiceRelayPanel.loading || voiceRelayPanel.busy) return;
  if (voiceRelayFetchedAt && Date.now() - voiceRelayFetchedAt < 30_000) return;
  voiceRelayPanel = { ...voiceRelayPanel, loading: true, error: false };
  voiceRelayFetchedAt = Date.now();
  api.voiceRelay().then(
    (view) => void (voiceRelayPanel = { ...voiceRelayPanel, view, loading: false, error: false }),
    () => void (voiceRelayPanel = { ...voiceRelayPanel, view: null, loading: false, error: true }),
  ).finally(() => {
    voiceRelayFetchedAt = Date.now();
    render();
  });
}

/** 一次只送一個操作；核心拒絕（400）或沒有回覆時照實說沒有完成，不顯示舊結果當成新的。 */
function voiceRelayRun<T>(work: () => Promise<T>, done: (value: T) => Partial<VoiceRelayPanelState>, noReply = "核心沒有回覆，這次操作沒有完成。"): void {
  if (voiceRelayPanel.busy) return;
  voiceRelayPanel = { ...voiceRelayPanel, busy: true, notice: null };
  render();
  work().then(
    (value) => void (voiceRelayPanel = { ...voiceRelayPanel, ...done(value), busy: false }),
    (err) => void (voiceRelayPanel = {
      ...voiceRelayPanel,
      busy: false,
      notice: !(err instanceof ApiError) || err.status === 0 || err.status >= 500 ? noReply : err.status === 400 ? "核心拒絕了這次操作（內容沒有通過檢查），沒有完成。" : "核心拒絕了這次操作，沒有完成。",
    }),
  ).finally(() => {
    voiceRelayFetchedAt = Date.now();
    render();
  });
}

const voiceRelayActions: VoiceRelayActions = {
  refresh: () => voiceRelayRun(api.voiceRelayRefresh, (view) => ({ view })),
  createTarget: (body) => voiceRelayRun(() => api.voiceRelayTarget(body), (view) => ({ view })),
  setEnabled: (target_id, enabled) => voiceRelayRun(() => api.voiceRelayEnabled({ target_id, enabled }), (view) => ({ view })),
  saveProfile: (body) => voiceRelayRun(() => api.voiceRelayProfile(body), (view) => ({ view })),
  adopt: (body) => voiceRelayRun(() => api.voiceRelayAdopt(body), (view) => ({ view })),
  unadopt: (body) => voiceRelayRun(() => api.voiceRelayUnadopt(body), (view) => ({ view })),
  chooseProfile: (targetId, profileId) => {
    voiceRelayPanel = { ...voiceRelayPanel, chosen: { ...voiceRelayPanel.chosen, [targetId]: profileId }, played: null };
    render();
  },
  setCreateLocale: (locale) => {
    voiceRelayPanel = { ...voiceRelayPanel, createLocale: locale };
    render();
  },
  setTrial: (patch) => {
    voiceRelayPanel = { ...voiceRelayPanel, trial: { ...voiceRelayPanel.trial, ...patch } };
    render();
  },
  preview: (body) =>
    voiceRelayRun(() => api.voiceRelayPreview(body), ({ result }) => ({
      preview: { target_id: body.target_id, intent_id: body.intent_id, template_id: body.template_id ?? "", result },
    })),
  // 播放只由「測試喚醒／測試整句」按鈕觸發；結果最多是「已送出、未確認」。
  play: (body) => {
    const template = voiceRelayPanel.view?.targets.find((t) => t.id === body.target_id)?.intents.find((i) => i.intent_id === body.intent_id)?.templates.find((t) => t.template_id === body.template_id);
    if (!template || !body.voice_profile_id) return;
    const base = { target_id: body.target_id, intent_id: body.intent_id, template_id: template.template_id, template_version: template.version, voice_profile_id: body.voice_profile_id, part: body.part };
    voiceRelayRun(() => api.voiceRelayPlay(body), (reply) => ({
      played: "ok" in reply
        ? { ...base, status: reply.status, reason: null }
        : { ...base, status: "refused", reason: reply.reason },
      trial: { wake: null, command: null, evidence: voiceRelayPanel.trial.evidence },
    }), "核心沒有回覆：不知道有沒有播出聲音。");
  },
  recordTrial: (body) =>
    voiceRelayRun(() => api.voiceRelayTrial(body), (view) => ({ view, played: null, trial: { wake: null, command: null, evidence: voiceRelayPanel.trial.evidence } })),
};

const actions: ViewActions = {
  refreshIntegrations: () => {
    ensureIntegrationStatus(true);
    render();
  },
  voiceRelay: voiceRelayActions,
  cancel: (taskId) => void cancelTask(taskId, userRequest()),
  redo(taskId) {
    const requestId = userRequest();
    void redoTask(taskId, requestId).catch((err) => dispatch({ type: "show.notice", request_id: requestId, message: msg`無法重做：${(err as Error).message}` }));
  },
  async retry(taskId) {
    const requestId = userRequest();
    try {
      // MEM-4a：App 經 IPC 重做（核心用自己保存的原句；記憶放行時重新取用目前的記憶，不沿用舊依賴）。
      if (protectedTasks.available) {
        await redoTask(taskId, requestId);
        return;
      }
      const task = await api.retryTask(taskId, requestId);
      if (!tasks.has(task.task_id)) tasks.set(task.task_id, task);
      dispatch({ type: "task.submitted", task_id: task.task_id, request_id: requestId });
      dispatch({ type: "task.updated", task: tasks.get(task.task_id)! });
    } catch (err) {
      dispatch({ type: "show.notice", request_id: requestId, message: `無法重試：${(err as Error).message}` });
    }
  },
  openArtifact: (taskId, artifactId) =>
    dispatch({ type: "show.artifact", request_id: userRequest(), task_id: taskId, artifact_id: artifactId }),
  showProgress: () => dispatch({ type: "show.progress", request_id: userRequest() }),
  openHistory: () => openHistory(userRequest()),
  dismiss: () => (shell.surface?.kind === "settings" ? closeSettings() : dispatch({ type: "dismiss" })),
  openSettings: () => dispatch({ type: "show.settings", request_id: userRequest() }),
  selectProvider: (provider) => void selectProvider(provider, userRequest()),
  updateCamera(patch) {
    const requestId = userRequest();
    void updateCameraPrefs(patch).then((error) => {
      if (error) dispatch({ type: "show.settings", request_id: requestId, message: error });
    });
  },
  updateVoice(patch) {
    const requestId = userRequest();
    void updateVoicePrefs(patch).then((error) => {
      if (error) dispatch({ type: "show.settings", request_id: requestId, message: error });
    });
  },
  openCameraPreview: () => openPreview(userRequest()),
  setPerformance(profile) {
    performanceProfile = profile;
    applyProfile(profile, performanceTargets);
    saveProfile(profile);
    render();
  },
  setTerminalWindow(mode) {
    if (!windowTerminal) return;
    if (terminalWindowTimer !== null) clearTimeout(terminalWindowTimer);
    terminalWindowStatus = { kind: "sent" };
    render();
    api.terminalWindow(windowTerminal, mode).then(
      () => {
        // 成功時 Pi 會重開 Chromium（頁面重新載入）；這麼久頁面還在就是 Pi 沒有套用。
        terminalWindowTimer = setTimeout(() => {
          terminalWindowTimer = null;
          terminalWindowStatus = { kind: "no_response" };
          render();
        }, WINDOW_NO_RESPONSE_MS);
      },
      (err: unknown) => {
        terminalWindowStatus = { kind: "error", message: err instanceof Error ? err.message : String(err) };
        render();
      },
    );
  },
  setVoiceVolume(request) {
    voiceVolume.change(request);
    render();
  },
  setLumaThresholds(next) {
    const requestId = userRequest();
    try {
      setLumaThresholds(next);
      render();
    } catch (err) {
      dispatch({ type: "show.settings", request_id: requestId, message: msg`門檻沒有保存：${(err as Error).message}` });
    }
  },
  setDayNight(patch) {
    const requestId = userRequest();
    void patchDayNight(patch).then(
      () => render(),
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`日夜間設定沒有保存：${(err as Error).message}` }),
    );
  },
  setGpuDrawing(on) {
    gpuDrawing = on;
    saveGpuDrawing(on);
    brain.setRendererPreference(on);
    render();
  },
  updateAudio(patch) {
    const requestId = userRequest();
    void updateAudioPrefs(patch).then((error) => {
      if (error) dispatch({ type: "show.settings", request_id: requestId, message: error });
    });
  },
  updateWake(patch) {
    const requestId = userRequest();
    void api.updateWake(patch).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`喚醒設定沒有保存：${(err as Error).message}` }),
    );
  },
  updateProactive(patch) {
    const requestId = userRequest();
    void api.updateProactive(patch).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`主動提醒設定沒有保存：${(err as Error).message}` }),
    );
  },
  updateAlarms(patch) {
    const requestId = userRequest();
    void api.alarmPost(ALARM_WRITE_PATH, patch).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`鬧鐘與定時器設定沒有保存：${(err as Error).message}` }),
    );
  },
  previewTone(tone) {
    alarmRing.previewTone(tone);
  },
  addAlarm(input) {
    const requestId = userRequest();
    void api.alarmPost("/api/alarms/alarms/add", input).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`鬧鐘沒有新增：${(err as Error).message}` }),
    );
  },
  setAlarmEnabled(id, enabled) {
    const requestId = userRequest();
    void api.alarmPost("/api/alarms/alarms/enable", { id, enabled }).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`鬧鐘沒有改：${(err as Error).message}` }),
    );
  },
  deleteAlarm(id) {
    const requestId = userRequest();
    void api.alarmPost("/api/alarms/alarms/delete", { id }).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`鬧鐘沒有刪除：${(err as Error).message}` }),
    );
  },
  clearAlarms() {
    const requestId = userRequest();
    void api.alarmPost("/api/alarms/clear", {}).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`沒有清除：${(err as Error).message}` }),
    );
  },
  updateClock(patch) {
    const requestId = userRequest();
    void api.updateClock(patch).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`時鐘設定沒有保存：${(err as Error).message}` }),
    );
  },
  updateHomeCorner(patch) {
    const requestId = userRequest();
    void api.updateHomeCorner(patch).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`家中狀態設定沒有保存：${(err as Error).message}` }),
    );
  },
  updateMemories(patch) {
    const requestId = userRequest();
    void api.updateMemories(patch).then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`回憶模式設定沒有保存：${(err as Error).message}` }),
    );
  },
  memoriesGoogle(action) {
    const requestId = userRequest();
    const call = action === "pick" ? api.googlePick : action === "cancel" ? api.googleCancel : api.googleClear;
    void call().then(
      (next) => {
        applySettings(next);
        render();
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: msg`Google 相簿：${(err as Error).message}` }),
    );
  },
  openExternal(url) {
    if (/^https:\/\//.test(url)) window.nousDesktop?.openExternal(url);
  },
  updateRealtime(patch) {
    const requestId = userRequest();
    void api.updateRealtime(patch).then(
      (next) => {
        applySettings(next);
        const message = realtime.on ? "已保存；這次即時語音維持原本的路徑，下一次開始才改用。" : "已保存；下一次開始即時語音時生效。";
        dispatch({ type: "show.settings", request_id: requestId, message });
      },
      (err: unknown) => dispatch({ type: "show.settings", request_id: requestId, message: `即時語音設定沒有保存：${(err as Error).message}` }),
    );
  },
  codexLogin: (method) => void codexLogin(method, userRequest()),
  async codexCancel() {
    const next = await api.codexCancel().catch(() => null);
    if (next) applySettings(next);
    render();
  },
  async codexLogout() {
    const requestId = userRequest();
    try {
      const result = await api.codexLogout();
      applySettings(result.settings);
      dispatch({ type: "show.settings", request_id: requestId, message: result.revoked ? "已登出即時語音用的 ChatGPT 方案。" : "已在本機登出，但未確認遠端撤銷。" });
    } catch (err) {
      dispatch({ type: "show.settings", request_id: requestId, message: `登出失敗：${(err as Error).message}` });
    }
  },
  chatgptLogin: (mode) => void chatgptLogin(mode, userRequest()),
  async chatgptCancel() {
    const next = await api.chatgptCancel().catch(() => null);
    if (next) applySettings(next);
    render();
  },
  async chatgptLogout() {
    const requestId = userRequest();
    conversationEpoch++;
    session.reset();
    conversation.stop();
    try {
      const result = await api.chatgptLogout();
      applySettings(result.settings);
      dispatch({
        type: "show.settings",
        request_id: requestId,
        message: result.revoked ? "已登出 ChatGPT。" : "已在本機登出，但未確認遠端撤銷；可到 ChatGPT 設定中斷開 Nous。",
      });
    } catch (err) {
      dispatch({ type: "show.settings", request_id: requestId, message: `登出失敗：${(err as Error).message}` });
    }
    render();
  },
  async ackWelcome() {
    const next = await api.chatgptWelcomeAck().catch(() => null);
    if (next) applySettings(next);
    render();
  },
};

const PROVIDER_LABEL: Record<ExecutorMode, string> = { claude: "Claude", chatgpt: "ChatGPT", mock: "模擬模式" };

/** 切換 AI 引擎；ChatGPT 未登入時改為顯示設定並請使用者按登入（開新分頁需要使用者點擊）。 */
async function selectProvider(provider: ExecutorMode, requestId: string): Promise<void> {
  const info = settings?.providers.find((p) => p.id === provider);
  if (info && !info.available) {
    const message =
      provider === "chatgpt"
        ? "要先登入 ChatGPT：請按「Continue with ChatGPT」，在新分頁完成登入。"
        : `${info.label} 目前不可用：${info.detail}。`;
    dispatch({ type: "show.settings", request_id: requestId, message });
    say(message);
    return;
  }
  try {
    if (provider !== "chatgpt") developmentProvider = provider;
    else developmentProvider = null;
    applySettings(await api.selectProvider(provider));
    dispatch({ type: "show.settings", request_id: requestId, message: `已切換到 ${PROVIDER_LABEL[provider]}。關閉設定後按「開始語音對話」，或直接打字。` });
    say(`已切換到 ${PROVIDER_LABEL[provider]}。`);
  } catch (err) {
    const message = `無法切換：${(err as Error).message}`;
    dispatch({ type: "show.settings", request_id: requestId, message });
    say(message);
  }
  render();
}

/** 即時語音用的 Codex 登入：瀏覽器流程開授權頁；裝置代碼流程開驗證頁並在設定顯示代碼。結果由伺服器事件回報。 */
async function codexLogin(method: "browser" | "device", requestId: string): Promise<void> {
  const desktop = window.nousDesktop;
  const popup = desktop ? null : window.open("about:blank", "_blank");
  try {
    const result = await api.codexLogin(method);
    const url = result.method === "browser" ? result.authorize_url : result.verification_url;
    if (desktop) desktop.openExternal(url);
    else if (popup) {
      popup.opener = null;
      popup.location.href = url;
    } else window.open(url, "_blank", "noopener");
    const message = result.method === "browser" ? "已開啟 ChatGPT 方案（Codex）登入頁。" : `${result.note ? `${result.note}。` : ""}請在開啟的頁面輸入代碼：${result.user_code}`;
    dispatch({ type: "show.settings", request_id: requestId, message });
  } catch (err) {
    popup?.close();
    dispatch({ type: "show.settings", request_id: requestId, message: `無法開始 ChatGPT 方案登入：${(err as Error).message}` });
  }
}

/**
 * 開始 Sign in with ChatGPT：先在點擊當下開空白分頁（避免被擋彈出視窗），
 * 取得授權網址後再導向；登入結果由伺服器事件回報。
 */
let loginRequestId: string | null = null;

async function chatgptLogin(mode: "auto" | "new", requestId: string): Promise<void> {
  conversationEpoch++;
  session.reset();
  conversation.stop();
  loginRequestId = requestId;
  // App 內用系統瀏覽器登入（Google 等登入頁會擋內嵌視窗）。
  const desktop = window.nousDesktop;
  const popup = desktop ? null : window.open("about:blank", "_blank");
  try {
    const { authorize_url } = await api.chatgptLogin(mode);
    if (desktop) {
      desktop.openExternal(authorize_url);
      return;
    }
    if (popup) {
      popup.opener = null;
      popup.location.href = authorize_url;
    } else {
      window.location.assign(authorize_url);
    }
  } catch (err) {
    popup?.close();
    dispatch({ type: "show.settings", request_id: requestId, message: `無法開始登入：${(err as Error).message}` });
  }
}

function showCommandError(message: string): void {
  commandErrorSource = message;
  commandError.textContent = t(message);
  commandError.hidden = false;
}

// ───────────── 繪製 ─────────────

function render(): void {
  settingsEntry?.refresh();
  const fgRaw = shell.foreground_task_id ? tasks.get(shell.foreground_task_id) : undefined;
  if (fgRaw) protectedTasks.want([fgRaw]);
  const fg = fgRaw ? shown(fgRaw) : undefined;
  const fgProgress = fg ? computeProgress(fg) : null;
  const live = realtime.current;
  const phase = live !== "off"
    ? live === "speaking" ? "speaking" : live === "thinking" || live === "connecting" ? "thinking" : "listening"
    : conversation.current === "speaking" ? "speaking"
    : session.view.reply.kind === "pending" ? "thinking"
    : conversation.on || voice.active ? "listening"
    : session.view.visible && session.view.reply.kind === "error" ? "error" : "idle";
  document.body.dataset.conversationState = phase;
  canvas.dataset.conversationState = phase;
  conversationStatus.textContent = t({ idle: "", listening: "正在聆聽，你可以直接說話", thinking: "正在等待回覆，你可以插話", speaking: "正在回覆，你可以直接插話", error: "對話暫時中斷，可重試或開啟設定" }[phase]);
  conversationStatus.hidden = phase === "idle";
  const processing = syncProcessingCue(phase);
  // 對話閒置時，背景任務真的在執行就照實寫「背景處理中」（排隊或取消中不算）。
  if (phase === "idle" && processing) {
    conversationStatus.textContent = t("背景處理中");
    conversationStatus.hidden = false;
  }
  const activity = collectRegionActivity({
    tasks: [...tasks.values()], reply: session.view.reply,
    conversationVisible: session.view.visible && shell.surface === null,
    capture: { push: voice.capturing, continuous: conversation.capturing || realtime.capturing }, playback: conversation.playing || realtime.playing,
  });
  renderRegionActivity(activity);
  renderPresenceNotice();
  brain.setState({
    activity,
    conversation: phase,
    listening: voice.capturing || conversation.capturing || realtime.capturing,
    working: [...tasks.values()].some(isActive),
    layout: shell.surface ? "top" : "center",
    voice: live === "connecting" || (live === "off" && realtimeStarting) ? "connecting" : live === "off" ? "off" : "live",
    progress:
      shell.mode === "working" && fgProgress?.total ? fgProgress.done / fgProgress.total : null,
    processing,
  });
  canvas.dataset.processing = processing ? "on" : "off";

  document.body.dataset.mode = shell.mode;
  document.body.classList.toggle("listening", shell.listening);
  document.body.classList.toggle("has-surface", shell.surface !== null);
  form.hidden = !shell.listening;
  startConversation.hidden = conversation.on || realtime.on || shell.listening || shell.surface !== null;
  renderConversation();
  renderMemoryLine();

  renderStatusLine();
  renderEngineLine();
  // 費用防護：背景計時跟著每一通（通話結束取消；在背景中開始的從開始時算）。
  callLifecycle.sync(document.visibilityState === "hidden");
  voiceModeButton.setAttribute("aria-label", realtime.current !== "off" ? t("結束即時語音") : conversation.current !== "off" ? t("關閉語音對話模式") : t("開啟語音對話模式"));
  if (realtime.current !== "off") renderRealtimePill(realtime.current);
  else if (conversation.current !== "off") voicePill.textContent = t("{0}（點此關閉）", t(VOICE_STATE_LABEL[conversation.current]));
  reportDesktopState();
  renderCaption(fg);
  renderSurface();
  applyDistanceScale();
  syncMemories();
}

// ───────────── 回憶模式（MEMO-1） ─────────────

/**
 * 電子腦有沒有事：任務、通話、對話、收音、念話、處理中、畫面、輸入列、看著說話。回傳成立的條件（固定名稱，
 * shared/memories-hold.ts 的允許清單）；空陣列＝沒事。
 */
function memoriesBusyFlags(): string[] {
  const flags: string[] = [];
  if ([...tasks.values()].some(isActive)) flags.push("task");
  if (realtime.on) flags.push("realtime");
  if (realtimeStarting) flags.push("realtime_starting");
  if (conversation.current !== "off") flags.push("conversation");
  if (voice.active || voice.capturing) flags.push("voice");
  if (session.view.reply.kind === "pending") flags.push("reply_pending");
  if (processingCue.active) flags.push("processing");
  if (shell.surface !== null) flags.push(`surface:${shell.surface.kind}`);
  if (shell.listening) flags.push("input");
  if (speechActive > 0) flags.push("speech");
  if (alarmRing.ringing || alarmRing.countingDown) flags.push("alarm");
  if (document.body.dataset.facing === "yes") flags.push("facing");
  return flags;
}

function memoriesBusy(): boolean {
  return memoriesBusyFlags().length > 0;
}

/** 卡住時的完整原因：忙碌條件，加上鏡頭狀態、照片數與讀取失敗（只有名稱與數字）。 */
function memoriesHoldNames(): string[] {
  return [...memoriesBusyFlags(), `sensor:${sensorState}`, `items:${memoriesItems.length}`, ...(memoriesFetchFailed ? ["fetch_failed"] : [])];
}

function wakeMemoriesNow(): void {
  memoriesState = wakeMemories(memoriesState, performance.now());
  syncMemories();
}

function syncMemories(): void {
  const prefs = settings?.memories?.prefs ?? null;
  const enabled = !!prefs?.enabled && !settings?.duck?.terminal && connected && !currentNightEffects().pauseMemories;
  const now = performance.now();
  // 安全網：任何原因留下、沒人用的空白輸入列（Pi 沒有鍵盤）關掉；dispatch 會重畫並再進來一次。
  if (idleInput.step(now, {
    listening: shell.listening,
    draft: input.value,
    consent: !consentBox.hidden,
    composing: inputComposing,
    callActive: realtime.on || realtimeStarting || conversation.current !== "off" || voice.active || voice.capturing,
    errorShown: !commandError.hidden,
    terminal: idleInputTerminal,
  })) {
    dispatch({ type: "input.close" });
    return;
  }
  const was = memoriesState.phase;
  memoriesState = stepMemories(memoriesState, { now, enabled, busy: memoriesBusy(), hasItems: memoriesItems.length > 0, idleMs: (prefs?.idle_s ?? 60) * 1000 });
  const phase = memoriesState.phase;
  memoriesHold.step(now, phase, memoriesItems.length > 0, memoriesHoldNames);
  document.body.dataset.memories = phase;
  if (phase === "showing" && prefs) memoriesPresenter.show(memoriesItems, prefs);
  else memoriesPresenter.hide();
  const showing = phase === "showing";
  brain.setMemoriesCorner(showing);
  if (!showing) {
    if (memoriesDimTimer !== null) clearTimeout(memoriesDimTimer);
    memoriesDimTimer = null;
    if (memoriesDimmed) {
      memoriesDimmed = false;
      applyProfile(performanceProfile, performanceTargets);
    }
  } else if (!memoriesDimmed && memoriesDimTimer === null) {
    memoriesDimTimer = setTimeout(() => {
      memoriesDimTimer = null;
      if (memoriesState.phase !== "showing") return;
      memoriesDimmed = true;
      applyProfile(performanceProfile, performanceTargets);
    }, MEMORIES_TIMING.brainMs);
  }
  if (!enabled) {
    if (memoriesTicker !== null) clearInterval(memoriesTicker);
    memoriesTicker = null;
    if (was !== "off") memoriesItems = [];
    memoriesFetchedAt = null;
    return;
  }
  memoriesTicker ??= setInterval(syncMemories, 1000);
  // 清單：開啟時讀一次；之後不在播放時每 fetchRetryMs 重讀（資料夾放了新照片、或之前是空的）。
  if (!memoriesFetching && phase !== "showing" && (memoriesFetchedAt === null || now - memoriesFetchedAt >= MEMORIES_TIMING.fetchRetryMs)) {
    memoriesFetching = true;
    memoriesFetchedAt = now;
    // 失敗或逾時保留之前的清單（不換成空的）；逾時後 memoriesFetching 一定會清掉。
    void refreshMemoriesItems((signal) => api.memoriesItems(signal), memoriesItems).then(({ items, failed }) => {
      memoriesItems = items;
      memoriesFetchFailed = failed;
    }).finally(() => {
      memoriesFetching = false;
      syncMemories();
    });
  }
}

/**
 * 把目前的真實狀態交給處理中提示（render、念話開始／結束、視窗顯示／隱藏時呼叫）。回傳電子腦要不要顯示「處理中」。
 * 聲音暫停：Nous 說話（含之後 1.5 秒）、麥克風收音、即時語音通話（只有畫面）、主視窗看不到；開關關掉時不出聲。
 */
/** 處理中的來源：斷線時不算任務（狀態可能過時），通話結束後不算查詢。 */
function currentProcessingSource(): string[] {
  return processingSource({ tasks: tasks.values(), searches: realtimeSearches, connected, callOn: realtime.on });
}

function syncProcessingCue(phase = document.body.dataset.conversationState): boolean {
  processingCue.update({
    owners: currentProcessingSource(),
    enabled: settings?.audio?.prefs.processing_cue !== false && !currentNightEffects().muteProcessingCue,
    callOn: realtime.on || realtimeStarting,
    speaking: speechActive > 0 || conversation.playing || realtime.playing || phase === "speaking" || alarmRing.ringing || alarmRing.countingDown,
    capturing: voice.capturing || conversation.capturing || realtime.capturing,
    hidden: document.visibilityState === "hidden",
  });
  return processingCue.active;
}

/** 選單列「聲音」：裝置清單、真的在用的裝置，與頁面算好的兩句狀態（選單列只翻譯、不重算）。 */
function audioMenuReport(): AudioMenuReport {
  const report = audioDevices.report();
  const prefs = settings?.audio?.prefs ?? audioDevices.current;
  return { ...report, input_status: inputStatus(prefs, report), output_status: outputStatus(prefs, report) };
}

let reportedDesktopState = "";
/**
 * 告訴 App 目前狀態（選單列圖示在收音時改變樣式），以及設定是否變了：頁面收到核心推送的 settings.updated
 * （設定畫面、語音或打字指令、其他分頁改的都算）時版本加一，App 收到新版本就重新讀取設定、重建選單列。
 */
function reportDesktopState(): void {
  const desktop = window.nousDesktop;
  if (!desktop) return;
  const state = {
    voice: realtime.on ? realtime.current : conversation.on ? conversation.current : "off",
    activeTasks: [...tasks.values()].filter(isActive).length,
    settings: `${pageLoadId}.${settingsRevision}`,
    locale: getLocale(),
    // WK-01a：只有載入了常駐喚醒聆聽才帶（列舉值；preload 再過濾一次）。旗標關閉時與之前完全相同。
    ...(wake && wakeReport ? { wake: wakeReport } : {}),
    // 聲音輸入／輸出的選單：裝置清單（名稱與 deviceId）與真的在用的裝置；preload 再整理一次（每種最多 24 個）。
    audio: audioMenuReport(),
  };
  const key = JSON.stringify(state);
  if (key === reportedDesktopState) return;
  reportedDesktopState = key;
  desktop.reportState(state);
}

// App 選單列的指令。
window.addEventListener("nous:command", (event) => {
  const command = (event as CustomEvent<string>).detail;
  // WK-01a：常駐喚醒聆聽的暫停、繼續與立即停止（主程序不打開視窗；只改收音）。
  if (typeof command === "string" && command.startsWith("wake-")) {
    wake?.command(command);
    return;
  }
  // 鏡頭剛由 App 主程序在原生說明之後打開（不打開視窗、不收起提示）。
  if (command === "camera-enabled") {
    cameraEnabledByApp();
    return;
  }
  dismissFirstHint();
  runDesktopCommand(command, {
    voice: () => (realtime.on || conversation.on ? disableVoiceMode() : openConversation()),
    progress: actions.showProgress,
    settings: actions.openSettings,
    type: () => dispatch({ type: "input.open" }),
    cameraPreview: actions.openCameraPreview,
    family: () => dispatch({ type: "show.family", request_id: userRequest() }),
    // 「校正人臉辨識…」：畫面開著就直接進入校正；沒開就經同一個「家人辨識…」入口打開（只有這一處會 show.family）。
    familyCalibrate() {
      if (shell.surface?.kind === "family") familyView.calibrate();
      else {
        familyOpenMode = "calibrate";
        this.family();
      }
    },
    memory: () => {
      memoryView.openManager();
      dispatch({ type: "show.memory", request_id: userRequest() });
    },
    history: () => openHistory(userRequest(), "", true),
    vault: () => void refreshVault(true),
    // 「矯正喚醒詞…」：只有喚醒功能開著（settings.wake）時才有這個選單項目；畫面打開後由使用者按「開始錄音測試」。
    calibrateWake: () => {
      if (settings?.wake) dispatch({ type: "show.wake_calibration", request_id: userRequest() });
    },
  });
});

function renderRegionActivity(activity: readonly RegionActivity[]): void {
  const ids = DOMAINS.filter((d) => activity.some((a) => a.domain === d)).join(" ");
  document.body.dataset.activeRegions = ids;
  canvas.dataset.activeRegions = ids;
  regionActivity.hidden = activity.length === 0;
  regionActivity.textContent = [...new Set(activity.map(activityDescription))].join("；");
  const topic = activity.find((a) => a.source === "topic");
  const task = activity.find((a) => a.source === "task-step" || a.source === "task-planning");
  const requestId = topic?.owner ?? (task && "requestId" in task ? task.requestId : undefined);
  regionActivity.dataset.visibilityReason = activity.length ? requestId ? "user_request" : "sensor_status" : "";
  if (requestId) regionActivity.dataset.requestId = requestId;
  else delete regionActivity.dataset.requestId;
}

function renderConversation(): void {
  const view = session.view;
  const reply = view.reply;
  const allowed = reply.kind !== "idle" && evaluateSurface({
    surface_id: `conversation_${reply.requestId}`, kind: "conversation", visibility_reason: "user_request",
    request_id: reply.requestId, task_id: null, artifact_id: null, message: null,
  }, { userRequestIds, tasks, pendingConfirmIds: new Set(pendingConfirms.keys()) }).allowed;
  conversationReply.hidden = !view.visible || !allowed || shell.surface !== null;
  document.body.classList.toggle("has-conversation", !conversationReply.hidden);
  if (reply.kind === "idle") return;
  conversationReply.dataset.requestId = reply.requestId;
  conversationReply.dataset.visibilityReason = "user_request";
  conversationReply.dataset.status = reply.kind;
  conversationUser.textContent = msg`你：${reply.user}`;
  // 「本次人物」只在輸入列與這個對話 Surface 顯示（不建常駐側欄）。
  const person = conversationPersonLabel(memoryPresence, { bridge: !!presenceBridge, enabled: !!settings?.memory?.enabled, terminal: bridges.terminal !== null });
  conversationPerson.hidden = !person;
  conversationPerson.textContent = person;
  conversationNotice.hidden = !("notice" in reply && reply.notice);
  conversationNotice.textContent = "notice" in reply && reply.notice ? t(reply.notice) : "";
  const provider = settings?.provider ?? "chatgpt";
  const answer = reply.answer || (reply.kind === "pending" ? "…" : t("沒有收到文字回覆。"));
  conversationAnswer.textContent = `${t(PROVIDER_LABEL[provider])}：${answer}${reply.kind === "error" ? `\n${t(reply.message)}` : reply.kind === "interrupted" ? t("\n已打斷回覆。") : ""}`;
  renderDelegatePrompt(reply.requestId);
  renderSuggestionPrompt(reply.requestId, reply.kind === "complete");
}

/** 記憶預設選人那一行（不是 Surface；不擋聊天）。 */
function renderPresenceNotice(): void {
  const el = presenceNotice.render();
  presenceNoticeEl.hidden = !el;
  if (!el) { presenceNoticeEl.replaceChildren(); return; }
  if (el.parentElement !== presenceNoticeEl) presenceNoticeEl.replaceChildren(el);
}

/** MEM-5a：「要記住『…』嗎？［記住］［不用］」：同一個 request_id 的回覆完成後才出現在回覆下方。 */
function renderSuggestionPrompt(requestId: string, complete: boolean): void {
  const el = suggestionPrompt.render(requestId, complete);
  const existing = conversationReply.querySelector<HTMLElement>(".suggestion-prompt");
  if (existing && existing !== el) existing.remove();
  if (el && el.parentElement !== conversationReply) conversationReply.append(el);
}

/** 「要交辦這件事嗎？」：這一輪用到記憶，所以不自動交辦；按「交辦」才用使用者原句建立任務（docs/16 §9、M15）。 */
function renderDelegatePrompt(requestId: string): void {
  const existing = document.getElementById("delegate-prompt");
  const pending = pendingDelegate && pendingDelegate.requestId === requestId ? pendingDelegate : null;
  const key = pending ? `${getLocale()}:${pending.requestId}` : "";
  if (existing?.dataset.key === key && pending) return;
  existing?.remove();
  if (!pending) return;
  const box = document.createElement("div");
  box.id = "delegate-prompt";
  box.className = "delegate-prompt";
  box.dataset.key = key;
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", t("要交辦這件事嗎？"));
  const question = document.createElement("p");
  question.textContent = msg`要交辦這件事嗎？「${pending.title}」（這一輪用到了記憶，所以沒有自動交辦）`;
  const yes = document.createElement("button");
  yes.type = "button";
  yes.className = "btn btn--primary";
  yes.textContent = t("交辦");
  yes.addEventListener("click", () => { pendingDelegate = null; void delegateDirect(pending.title); render(); });
  const no = document.createElement("button");
  no.type = "button";
  no.className = "btn btn--ghost";
  no.textContent = t("不用");
  no.addEventListener("click", () => { pendingDelegate = null; render(); });
  box.append(question, yes, no);
  conversationReply.append(box);
}

/** 輸入列的記憶狀態：Mac 的 App 或終端機（RPI-ID）且記憶開啟時顯示「本次人物」選單；一般瀏覽器明示不可用。 */
function renderMemoryLine(): void {
  if (!presenceBridge) {
    memoryLine.hidden = false;
    memoryPersonLabel.textContent = t(MEMORY_BROWSER_UNAVAILABLE);
    memoryPerson.hidden = true;
    return;
  }
  const enabled = !!settings?.memory?.enabled && !!memoryPresence;
  memoryLine.hidden = !enabled;
  if (!enabled) return;
  memoryPersonLabel.textContent = presenceLabel(memoryPresence);
  memoryPerson.hidden = false;
  const options: [string, string][] = [["", t("全家共用（不選人物）")], ...memoryProfiles.map(p => [p.id, p.name] as [string, string])];
  const key = JSON.stringify([getLocale(), options]);
  if (memoryPerson.dataset.key !== key) {
    memoryPerson.replaceChildren(...options.map(([value, label]) => { const o = document.createElement("option"); o.value = value; o.textContent = label; return o; }));
    memoryPerson.dataset.key = key;
  }
  memoryPerson.value = memoryPresence?.state === "selected" ? memoryPresence.profile ?? "" : "";
}

function renderStatusLine(): void {
  if (!connected) {
    statusLine.textContent = t("與本機核心的連線中斷，正在重新連線…");
    statusLine.className = "status-line status-line--warn";
    statusLine.hidden = false;
  } else if (settings?.provider === "mock") {
    statusLine.textContent = t("模擬模式 · 未呼叫 AI 模型");
    statusLine.title = t("說「設定」可以切換到 Claude 或 ChatGPT");
    statusLine.className = "status-line status-line--mock";
    statusLine.hidden = false;
  } else {
    statusLine.hidden = true;
  }
}

/** 在輸入列下方標示目前引擎；使用 ChatGPT 方案時依指引顯示並附上管理用量連結。 */
function renderEngineLine(): void {
  if (!settings) {
    engineLine.hidden = true;
    return;
  }
  engineLine.replaceChildren();
  // 路徑與計費一律照實顯示：進行中的工作階段用它自己的路徑；偏好改了只影響下一次。
  const rt = settings.realtime;
  const activeLine = realtimeTicket?.billing_line ?? rt?.active?.billing_line ?? null;
  if (realtime.on) {
    const next = rt?.billing_line && rt.billing_line !== activeLine ? msg`（下次開始時改用：${t(rt.billing_line)}）` : "";
    engineLine.append(msg`即時語音：${t(activeLine ?? rt?.billing_line ?? "—")}${next}｜`);
    // MEM-2／MEM-3：這通即時語音通話的本次人物與記憶筆數（或沒有用到記憶的原因，依路徑）；不含內容。
    const liveMemoryText = liveMemoryLabel({ route: realtimeTicket?.route ?? null, live: liveMemory, presence: memoryPresence, bridge: !!presenceBridge, enabled: !!settings.memory?.enabled, reasonText: memoryReasonText });
    if (liveMemoryText) engineLine.append(liveMemoryText);
    engineLine.append(t("交辦工作："));
  }
  if (settings.provider === "chatgpt") {
    const link = document.createElement("a");
    link.href = CHATGPT_USAGE_URL;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = t("管理用量");
    engineLine.append(t("使用 ChatGPT 方案 · "), link);
  } else {
    engineLine.append(msg`引擎：${t(PROVIDER_LABEL[settings.provider])} · 說「設定」可切換`);
  }
  if (!realtime.on && rt) engineLine.append(msg`｜即時語音：${t(rt.billing_line ?? "不可用")}`);
  engineLine.hidden = false;
}

function renderCaption(fg: Task | undefined): void {
  if (shell.mode !== "working" || !fg || shell.listening) {
    caption.hidden = true;
    return;
  }
  const p = computeProgress(fg);
  let detail: string;
  if (fg.status === "queued") detail = t(queueText(fg, tasks.values()));
  else if (fg.status === "cancelling") detail = t("停止中…");
  else if (p.total === null) detail = t("規劃步驟中…");
  else if (p.current) {
    const chars = p.current.step.output_chars;
    detail = msg`步驟 ${p.current.index} / ${p.total}：${p.current.step.title}${chars ? msg` · 已產生 ${formatCount(chars)} 字` : ""}`;
  } else detail = msg`${p.done} / ${p.total} 步完成`;

  caption.replaceChildren(
    line("caption-title", msg`正在處理：${fg.title}`),
    line("caption-detail", detail),
    line("caption-hint", t("按 Esc 或說「收起」回到桌布，任務會在背景繼續")),
  );
  if (fg.mode === "mock") caption.prepend(line("caption-mock", t("模擬")));
  caption.hidden = false;
}

function line(cls: string, text: string): HTMLElement {
  const el = document.createElement("p");
  el.className = cls;
  el.textContent = text;
  return el;
}

function renderSurface(): void {
  const s = shell.surface;
  const decision = evaluateSurface(s, { userRequestIds, tasks, pendingConfirmIds: new Set(pendingConfirms.keys()) });
  if (!s || !decision.allowed) {
    if (s && !decision.allowed) {
      console.warn(t("[presentation-policy] 拒絕呈現："), decision.reason, s);
      // 被拒絕的設定卡不能再被釘回來（否則會一直拒絕、收起、釘回）。
      if (pinnedSettings?.surface_id === s.surface_id) pinnedSettings = null;
      queueMicrotask(() => dispatch({ type: "dismiss" }));
    }
    if (renderedKey !== null) surfaceRoot.replaceChildren();
    renderedKey = null;
    return;
  }

  const rawTask = s.task_id ? tasks.get(s.task_id) : undefined;
  if (rawTask) protectedTasks.want([rawTask]);
  const task = rawTask ? shown(rawTask) : undefined;
  const key = getLocale() + ":" + (
    s.kind === "family" || s.kind === "memory" || s.kind === "history" || s.kind === "wake_calibration"
      ? s.surface_id // 家人辨識畫面自己更新內容，不隨設定重建（重建會打斷取樣）
      : s.kind === "search"
      ? `${s.surface_id}:${searchPanelKey()}` // 跟讀亮起不重建（applySearchHighlight）；每次換內容（含重選同一則）revision 加一才重畫
      : s.kind === "settings"
      ? `${s.surface_id}:${JSON.stringify(settings)}:${JSON.stringify(audioDevices.report())}:${JSON.stringify(integrationPanel)}:${JSON.stringify(voiceRelayPanel)}:${performanceProfile}:${gpuDrawing}:${voiceVolumeKey()}:${JSON.stringify(terminalWindowStatus)}:${s.message ?? ""}` // WIN-1 全螢幕按下後的狀態；聲音裝置清單、使用中的裝置、整合狀態（SP-1）或這台裝置的音量與亮暗門檻變了也重畫
      : s.kind === "progress"
      ? `${s.surface_id}:${progressStructureKey([...tasks.values()].map(shown))}:${s.message ?? ""}`
      : s.kind === "artifact"
        ? `${s.surface_id}:${artifacts.has(s.artifact_id!)}:${artifactErrors.has(s.artifact_id!)}`
        : `${s.surface_id}:${task?.updated_at ?? ""}:${task?.title ?? ""}`);
  if (key === renderedKey) {
    updateLiveCounts(surfaceRoot, tasks);
    return;
  }

  const previous = surfaceRoot.firstElementChild as HTMLElement | null;
  const sameSurface = renderedKey?.startsWith(`${getLocale()}:${s.surface_id}:`) ?? false;
  const scrollTop = sameSurface && previous ? previous.scrollTop : 0;

  let el: HTMLElement;
  const confirm = s.kind === "confirm" ? pendingConfirms.get(s.request_id) : undefined;
  if (confirm) el = renderConfirm(confirm);
  else if (s.kind === "family") el = familyView.element;
  // 記憶卡與記憶管理自己更新內容（等 IPC 回應、原生確認時不重建）。
  else if (s.kind === "memory") el = memoryView.element;
  // 成果紀錄自己更新內容（搜尋、詳細頁、刪除確認時不重建）。
  else if (s.kind === "history") el = historyView.element;
  else if (s.kind === "search" && searchPanel.state) el = renderSearch(searchPanel.state, actions);
  // 矯正喚醒詞自己更新內容（錄音、比較時不重建）。
  else if (s.kind === "wake_calibration") el = wakeCalibrationView.element;
  // macOS App 的設定以選單列為主體：頁面只畫帳號與登入（瀏覽器版畫完整設定畫面）。
  else if (s.kind === "settings") {
    // SP-1：設定頁打開時才查整合服務狀態（NOUS_AIL=on 才有）；不在背景輪詢。
    ensureIntegrationStatus();
    // VCR-2：語音中繼診斷區也只在設定頁打開時查（核心註冊了 voice_relay 才有）。
    ensureVoiceRelay();
    el = renderSettings(settings, s.message, actions, { desktop: !!window.nousDesktop, terminalCamera: terminalCamera.local, audio: audioDevices.report(), integrations: settings?.integrations ? integrationPanel : null, voiceRelay: settings?.voice_relay === true ? voiceRelayPanel : null, performance: { profile: performanceProfile, stats: brain.frameStats(), gpu: gpuDrawing, renderer: brain.rendererStatus() }, voiceVolume: voiceVolumePanel(), terminalWindow: windowTerminal ? { current: windowModeFromSearch(location.search), status: terminalWindowStatus } : null });
  }
  else if (s.kind === "progress") {
    protectedTasks.want(sortForProgress([...tasks.values()]).slice(0, MAX_LISTED));
    el = renderProgress([...tasks.values()].map(shown), s.message, actions);
  }
  else if (s.kind === "artifact" && task) {
    const artifactId = s.artifact_id!;
    el = renderArtifact(task, artifacts.get(artifactId) ?? null, artifactErrors.get(artifactId) ?? null, actions);
    if (!artifacts.has(artifactId) && !artifactErrors.has(artifactId)) void loadArtifact(artifactId, task);
  } else if (s.kind === "error" && task) el = renderError(task, actions);
  else el = renderNotice(s.message ?? "", actions);

  if (sameSurface) el.classList.add("no-enter");
  surfaceRoot.replaceChildren(el);
  el.scrollTop = scrollTop;
  renderedKey = key;
  if (pointedZone) applyPointing();
}

function searchPanelKey(): string {
  const state = searchPanel.state;
  if (!state) return "none";
  return `${searchPanel.revision}:${state.mode}`;
}

async function loadArtifact(artifactId: string, task?: Task): Promise<void> {
  try {
    // MEM-4a：加密保存的成果只經 IPC（HTTP 一律 404）。
    if (task?.protected && protectedTasks.available) artifacts.set(artifactId, await protectedTasks.artifact(task.task_id));
    else if (task?.protected) throw new Error(t("受保護的任務，請在 App 內查看"));
    else artifacts.set(artifactId, await api.getArtifact(artifactId));
  } catch (err) {
    artifactErrors.set(artifactId, err instanceof ApiError ? `無法載入成果：${err.message}` : err instanceof Error && err.message ? err.message : "無法載入成果");
  }
  render();
}

/** MEM-4a：加密搬遷與明文備份的提示（不是 Surface；和交辦卡一樣是輸入列旁的一個小提示）。 */
let vault: VaultView | null = null;
let vaultDismissed = false;
/** 使用者從選單列「刪除明文備份…」打開（審查 minor 8：平常不在每次啟動都出現）。 */
let vaultManual = false;
async function refreshVault(manual = false): Promise<void> {
  if (manual) { vaultManual = true; vaultDismissed = false; }
  vault = await protectedTasks.status();
  renderVaultPrompt();
}

function renderVaultPrompt(): void {
  const existing = document.getElementById("vault-prompt");
  const notice = vaultDismissed ? null : vaultNotice(vault, vaultManual);
  const key = notice ? `${getLocale()}:${notice.text}:${notice.canDelete}` : "";
  if (existing?.dataset.key === key && notice) return;
  existing?.remove();
  if (!notice) return;
  const box = document.createElement("div");
  box.id = "vault-prompt";
  box.className = "delegate-prompt vault-prompt";
  box.dataset.key = key;
  box.setAttribute("role", "status");
  box.setAttribute("aria-label", t("任務加密保存"));
  const text = document.createElement("p");
  text.textContent = notice.text;
  box.append(text);
  if (notice.canDelete) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn--danger";
    del.textContent = t("刪除明文備份");
    // 核心先跳原生確認；使用者在對話框按「刪除明文備份」才刪。
    del.addEventListener("click", () => void protectedTasks.deleteBackups().then((out) => {
      if (out) { vault = out.vault; showSubtitle(msg`已刪除明文備份（${String(out.deleted)} 個資料夾）`); }
      renderVaultPrompt();
    }));
    box.append(del);
  }
  const later = document.createElement("button");
  later.type = "button";
  later.className = "btn btn--ghost";
  later.textContent = t(notice.canDelete ? "稍後" : "知道了");
  later.addEventListener("click", () => { vaultDismissed = true; vaultManual = false; renderVaultPrompt(); });
  box.append(later);
  document.body.append(box);
}

setInterval(() => {
  refreshTimers(surfaceRoot);
  refreshCountdowns(surfaceRoot);
  if (shell.surface?.kind === "settings") refreshPerformanceReadout(surfaceRoot, brain.frameStats(), brain.rendererStatus());
}, 1000);

// ───────────── 輸入 ─────────────

form.addEventListener("submit", (e) => {
  e.preventDefault();
  wakeMemoriesNow();
  commandError.hidden = true;
  void handleCommand(input.value);
});

input.addEventListener("input", () => {
  commandError.hidden = true;
});

canvas.addEventListener("click", (e) => {
  dismissFirstHint();
  if (brain.hitTest(e.clientX, e.clientY)) openConversation();
  else if (shell.listening && !input.value.trim()) dispatch({ type: "input.close" });
});

window.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  dismissFirstHint();
  // ALARM-1：鈴響時 Esc 或空白鍵＝停止響鈴（只做這件事）。
  if (alarmRing.ringing && (e.key === "Escape" || e.key === " ")) {
    e.preventDefault();
    alarmRing.stop("key");
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    // WK-01a：喚醒提示音播放中按 Esc＝取消這次喚醒（不觸發），其他不動。
    if (wake?.cancelEarcon()) return;
    if (realtime.current === "speaking") realtime.interrupt();
    // 即時語音中有畫面（進度、成果）開著時，Esc 只關畫面，對話繼續。釘住的設定畫面不會被 Esc 關，Esc 就照常結束對話。
    else if (realtime.on && shell.surface !== null && !pinnedSettings) dispatch({ type: "dismiss" });
    else if (conversation.current === "speaking") conversation.interrupt();
    else closeConversation();
    return;
  }
  if (document.activeElement === input || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target as HTMLElement;
  if (target.closest("button, a, summary, details")) return;
  // 畫面裡的輸入欄（成果紀錄的搜尋框、日期、下拉選單等）自己接收按鍵，不打開指令列。
  if (target.closest("input, textarea, select, [contenteditable]")) return;
  const printable = e.key.length === 1 || e.key === "Process";
  if (!shell.listening && (printable || e.key === "Enter")) {
    if (e.key === " " || e.key === "Enter") e.preventDefault();
    dispatch({ type: "input.open" });
  }
});

function dismissFirstHint(): void {
  firstHint.classList.add("gone");
}
setTimeout(dismissFirstHint, 9000);

// ───────────── 語音（按下說話／語音模式） ─────────────

startConversation.addEventListener("click", openConversation);
$<HTMLButtonElement>("conversation-close").addEventListener("click", closeConversation);
$<HTMLButtonElement>("conversation-settings").addEventListener("click", () => dispatch({ type: "show.settings", request_id: userRequest() }));
$<HTMLButtonElement>("conversation-type").addEventListener("click", () => dispatch({ type: "input.open" }));

if (speechSupported()) {
  micButton.hidden = false;
  micButton.addEventListener("click", () => {
    commandError.hidden = true;
    if (conversation.on || realtime.on) return; // 語音模式已在收音
    if (voice.active) {
      voice.stop();
      return;
    }
    if (servicePaused) return;
    if (!hasVoiceConsent("push")) {
      askConsent("push");
      return;
    }
    voice.start();
  });
}
if (speechSupported() || realtimeSupported()) {
  voiceModeButton.hidden = false;
  voiceModeButton.addEventListener("click", () => {
    commandError.hidden = true;
    if (conversation.on || realtime.on) disableVoiceMode();
    else openConversation();
  });
}
voicePill.addEventListener("click", disableVoiceMode);
$<HTMLButtonElement>("consent-yes").addEventListener("click", () => {
  saveVoiceConsent(pendingConsent);
  consentBox.hidden = true;
  const wakeTrigger = pendingWakeConsent;
  pendingWakeConsent = null;
  // WK-02：喚醒打開的同意說明：同意後以 wake_word 開始（問候、沉默 5 秒結束、限速照常）。
  if (pendingConsent === "realtime") startRealtime(wakeTrigger ? "wake_word" : "user", wakeTrigger ? { wake: wakeTrigger } : {});
  else if (pendingConsent === "continuous") enableVoiceMode();
  else if (!servicePaused) voice.start();
});
$<HTMLButtonElement>("consent-no").addEventListener("click", () => {
  pendingWakeConsent = null;
  consentBox.hidden = true;
  input.focus();
});

render();

applyStaticTranslations();
window.nousDesktop?.onLocaleChange?.(setLocale);
// WK-01a：系統電源事件（只有列舉值）交給常駐喚醒聆聽；念話期間告訴防護（避免 Nous 自己說出喚醒詞時觸發）。
window.nousDesktop?.onPower?.((event) => {
  wake?.power(event);
  // 費用防護：螢幕鎖定、睡眠就結束即時語音（視窗隱藏或收起不結束）。
  callLifecycle.power(event);
});
// 費用防護（瀏覽器與 Pi）：頁面在背景超過 30 秒、或頁面關閉，就結束即時語音。
document.addEventListener("visibilitychange", () => callLifecycle.visibility(document.visibilityState === "hidden"));
window.addEventListener("pagehide", () => {
  pageClosing = true;
  callLifecycle.pageHide();
});
window.addEventListener("pageshow", () => {
  pageClosing = false;
});
callLifecycle.startAlive();
// 服務模式：Mac 交給 Pi 使用。進入時停止即時語音、按下說話與語音模式、常駐喚醒聆聽與鏡頭（不改保存的設定）；
// 離開時喚醒和解鎖一樣依偏好恢復，鏡頭依保存的設定重新開。
window.nousDesktop?.onService?.((event) => {
  if (event === "enter") {
    if (servicePaused) return;
    servicePaused = true;
    pendingWakeConsent = null;
    consentBox.hidden = true;
    // 先暫停喚醒：stopRealtime 歸還麥克風時，喚醒不會先重開收音再被關掉。
    wake?.service(true);
    stopRealtime();
    conversation.stop();
    voice.abort();
    closePreview();
    pipeline?.stop();
  } else {
    if (!servicePaused) return;
    servicePaused = false;
    wake?.service(false);
    cameraFailed = false;
    syncCamera();
  }
  render();
});
// 終端機（Pi kiosk，網址帶 ?terminal=）的心跳：Mac 選單列的「Pi 已連線」只以這個為準。
// 心跳時也重送鏡頭回報：核心重新啟動後會忘記回報，頁面的設定卻沒變。
// DN-3：終端機頁面（Pi）依夜間模式與閒置回報螢幕要開或關；Pi 套件的 aios-display 照著開關螢幕。Mac 主視窗不回報。
// FAN-1：同一次回報也帶風扇要關或自動（Pi 套件的 aios-fan 照著做，有溫度保護）。
const screenTerminal = pageTerminal(location.search, !!window.nousDesktop);
const screenReporter = screenTerminal ? new ScreenReporter({ send: (screen, fan) => api.terminalDisplay(screenTerminal, screen, fan) }) : null;
function syncScreen(): void {
  if (!screenReporter || !settings?.day_night) return;
  screenReporter.update({ mode: voiceVolume.mode.mode, prefs: dayNightPrefs(), busy: memoriesBusy() });
}
/** 螢幕關著時叫醒它的那一下不算點擊（不會因此開始對話或打開畫面）。 */
let swallowClicksUntil = 0;
if (screenReporter) {
  for (const type of ["pointerdown", "touchstart", "keydown", "wheel"] as const) {
    window.addEventListener(type, (event) => {
      if (screenReporter.current === "off") {
        swallowClicksUntil = Date.now() + 800;
        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
      }
      screenReporter.activity();
      syncScreen();
    }, { passive: false, capture: true });
  }
  window.addEventListener("click", (event) => {
    if (Date.now() < swallowClicksUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, { capture: true });
  setInterval(syncScreen, 2_000);
}
startTerminalHeartbeat({ desktop: !!window.nousDesktop, search: location.search, send: (terminal) => {
  bridges.syncPage?.(true);
  return api.terminalHeartbeat(terminal, memoriesHold.report(performance.now()));
} });
onSpeechActivity((speaking) => {
  if (speaking) wake?.begin("speech");
  else wake?.end("speech");
  // 處理中提示音：Nous 念話時暫停，念完 1.5 秒後才恢復。
  speechActive = Math.max(0, speechActive + (speaking ? 1 : -1));
  syncProcessingCue();
});
document.addEventListener("visibilitychange", () => syncProcessingCue());
onLocaleChange(() => {
  alarmRing.refreshLocale();
  const selected = getLocale();
  const revision = settingsRevision;
  void api.getSettings(selected).then(value => {
    if (getLocale() !== selected || settingsRevision !== revision) return;
    applySettings(value, true);
    render();
  }).catch(() => {});
  applyStaticTranslations();
  if (!subtitle.hidden) renderSubtitle();
  if (!commandError.hidden) commandError.textContent = t(commandErrorSource);
  if (!consentBox.hidden) consentText.textContent = t(consentMessage(pendingConsent));
  previewClose.setAttribute("aria-label", t("收起鏡頭畫面"));
  micButton.setAttribute("aria-label", t(voice.active ? "停止收音" : "按下開始說話"));
  sensorIndicator.title = t("{0}（按一下顯示／收起鏡頭畫面）", t(sensorDetail));
  sensorIndicator.textContent = sensorState === "ok" ? t("鏡頭") : sensorState === "starting" ? t("鏡頭啟動中") : t("鏡頭：{0}", t(sensorDetail));
  renderWakeIndicator();
  renderDayNightBadge();
  clockCorner.refreshLocale();
  homeCorner.refreshLocale();
  settingsEntry?.refresh();
  render();
});

/** 設定頁重畫用：這台裝置的音量、模式與亮暗門檻（不含每 30 秒變動的亮度數字，免得選單打開時被重畫關掉）。 */
function voiceVolumeKey(): string {
  const panel = voiceVolumePanel();
  return JSON.stringify({ ...panel, light: panel.light ? panel.light.level : null });
}

/** VOL-2：設定頁「這台裝置的對話音量」的狀態。 */
function voiceVolumePanel(): VoiceVolumePanelState {
  const prefs = dayNightPrefs();
  const fresh = currentLight(lightState, Date.now()) !== null;
  return {
    day: voiceVolume.volumeFor("day"),
    night: voiceVolume.volumeFor("night"),
    decision: voiceVolume.mode,
    prefs,
    override: dayNightOverride(),
    shared: !!settings?.day_night,
    fan: settings?.day_night?.fan ?? null,
    light: prefs.use_camera && fresh && lightState.luma !== null ? { luma: lightState.luma, level: lightState.level } : null,
    thresholds: lumaThresholds,
  };
}

// VOL-2：開頁時依時段（之後鏡頭讀值）決定日間／夜間音量，之後每分鐘重算。
syncLightMeter();
updateDayNight();
setInterval(updateDayNight, 60_000);
