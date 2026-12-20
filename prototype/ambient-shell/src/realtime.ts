import type { DayNightToolRequest } from "../shared/day-night.ts";
import type { HomeControlResult } from "../shared/home.ts";
import { audioDevices } from "./audio-devices.ts";
import { voiceVolume } from "./voice-volume.ts";
import type { VoiceVolumeRequest } from "../shared/voice-volume.ts";
import { RESULT_UNKNOWN_TEXT, type ApprovalReport, type HostCall, type LiveCoreEvent, type StopEvidence, type StopReplyTurn } from "../shared/realtime-route.ts";
import type { HomeControlArgs } from "./api.ts";
import { CONNECTING_SPEECH_HINT, EARLY_SPEECH_RMS, EarlySpeech, earlySpeechLogLine } from "./early-speech.ts";
import { GREETING_SETTLE_MS, type GreetingOnce } from "./realtime-session.ts";
import { ApprovalQueue, executeRealtimeTool } from "./realtime-tools.ts";
import { getLocale } from "./i18n.ts";
import { taiwanText } from "./zh-tw.ts";
import { isPromptEcho } from "../shared/zh-tw.ts";
import { addResponseUsage, emptyVoiceUsage, type PageEndReason, type VoiceUsage } from "../shared/voice-cost.ts";
import { CALL_MAX_TEXT, CallGuard } from "./call-guard.ts";

// 即時語音模式（OpenAI Realtime）：像 ChatGPT 語音模式，語音直接對語音。
// 麥克風音訊經 WebRTC 串流到 OpenAI，由伺服器端 VAD 判斷你何時說完；你一開口，
// 正在播放的回覆就會被 OpenAI 截斷（插話）。SDP 交換經本機核心，API key 不進瀏覽器。
// 上網查詢、交辦工作與查進度用 function calling：查詢經本機核心代為呼叫 web_search，
// 交辦與進度呼叫既有的任務 API，任務仍用目前選擇的引擎執行。
// 設定了遠端 MCP 伺服器時，由 OpenAI 端直接呼叫；需要核准的動作顯示確認卡，
// 使用者說出固定語句（「確認執行」或「取消」）才回覆 OpenAI，不需要按任何東西。
// 家電控制（home_control）由本機核心執行；設為需要確認的設備用同一張確認卡，答案交給本機核心，不經 OpenAI。
// 這是 API key 路徑的頁面模組；工具執行與確認卡在 src/realtime-tools.ts，ChatGPT 方案路徑（src/live-voice.ts）共用同一份。
// MEM-3：記憶開著時，記憶的控制面是核心的旁路（server/apikey-call.ts），不是這個頁面：
//  - 核心處理的工具（coreTools：recall_memory、delegate_task）在資料通道上一律略過，不計入 pendingTools；
//  - 核心經 SSE 送來工具呼叫（realtime.host，例如還沒帶記憶時的交辦）與記憶事件（realtime.live）；
//  - 撤銷時（closed{memory_revoked}）可靠停播並回報（POST /api/realtime/stopped），和 LiveVoice.revoke 同樣的順序；
//  - session.*、system 角色項目只看 type：不存、不記 log、不經 SSE 或 HTTP 轉出（上游可能把 instructions 與記憶區塊回送到資料通道）。

export type RealtimePhase = "off" | "connecting" | "listening" | "hearing" | "thinking" | "speaking";

export interface RealtimeCallbacks {
  onPhase(phase: RealtimePhase): void;
  onUserTranscript(text: string): void;
  /**
   * HIST-1 Mac F1：使用者自己的 final 逐字稿（onUserTranscript 之後、同一則事件）。回傳 true＝Nous 已在本機執行畫面指令
   * （src/voice-command.ts），這一輪的模型回答要不出聲：API key 路徑取消回應（同手掌停止），ChatGPT 方案路徑把播放靜音到下一輪。
   * 助理逐字稿、未完成的逐字稿不會進來。沒有提供時行為和之前相同。
   */
  onLocalCommand?(text: string): boolean;
  onAssistantTranscript(text: string): void;
  /** HIST-1 Mac F1（審查 M3）：助理說到一半的文字片段（只給本機指令的回音判斷；不顯示）。 */
  onAssistantPartial?(text: string): void;
  /** 模型決定交辦工作；回傳的內容會交還給模型，讓它用一句話告訴使用者。 */
  onDelegate(title: string): Promise<Record<string, unknown>>;
  onGetTasks(): Promise<Record<string, unknown>>;
  /** VOL-1：模型要調這台裝置的對話音量（同步）；沒有提供時工具回報這個畫面不能調。 */
  onVoiceVolume?(request: VoiceVolumeRequest): Record<string, unknown>;
  /** DN-2：模型要切換日夜間模式（核心共用的手動切換）；沒有提供時工具回報這個畫面不能切換。 */
  onDayNight?(request: DayNightToolRequest): Promise<Record<string, unknown>>;
  /** 模型要上網查詢；回傳答案與來源，交還給模型。 */
  onWebSearch(query: string): Promise<Record<string, unknown>>;
  /** 模型要找照片（Wikimedia Commons）；回傳張數與編號標題，交還給模型（模型看不到圖）。 */
  onSearchPhotos?(query: string, queryEn: string | null): Promise<Record<string, unknown>>;
  /**
   * 使用者選了第幾則／第幾張（查詢候選 1–3，照片方格 1–6）：畫面換成那一則的重點或放大那一張照片；
   * 回傳內容，或這次通話還沒有結果、沒有這一則。
   */
  onShowSearchResult?(index: number): Record<string, unknown>;
  /** 模型要查家電狀態（唯讀）；回傳中控的真實讀值，交還給模型。 */
  onHomeStatus(target: string, metric: string | null): Promise<Record<string, unknown>>;
  /** 模型要控制一台家電；回傳中控的真實結果（或需要確認），交還給模型。 */
  onHomeControl(args: HomeControlArgs): Promise<HomeResult>;
  /** 家電確認卡結束（每種結果都會呼叫，不同意時本機核心也要忘掉這張卡）。 */
  onHomeConfirm(confirmId: string, approve: boolean): Promise<HomeResult>;
  /** 需要確認（MCP 工具或家電）：顯示確認卡，等使用者說「確認執行」或「取消」。 */
  onApprovalPrompt(request: ApprovalRequest, expiresAt: number): void;
  /** 確認卡結束：同意、拒絕、逾時、畫面被收起或對話結束。 */
  onApprovalResolved(request: ApprovalRequest, approved: boolean, outcome: ApprovalOutcome): void;
  /**
   * AIL-1：核心整合層在 API key 路徑上提供的函式名稱（app__<service>__<action>；NOUS_AIL 關閉時沒有提供）。
   * 這些名稱的工具呼叫交給 onIntegrationTool 轉交核心執行，頁面自己不執行。
   */
  integrationTools?(): readonly string[];
  onIntegrationTool?(name: string, rawArgs: string): Promise<Record<string, unknown>>;
  /** 工具活動的短說明（例如「上網查詢：新竹天氣」），顯示在字幕。 */
  onToolActivity(text: string): void;
  /**
   * 模式因錯誤、閒置、上限或道別而關閉。code：費用防護自己結束時的原因（idle、max_duration，交給核心的費用紀錄），
   * 或使用者道別後正常結束（goodbye，只在頁面用，不送核心）；真正的錯誤沒有 code。
   */
  onClosed(reason: string, code?: CallCloseCode): void;
  /** 費用防護：快到每通上限（剩下的毫秒數）；主程式顯示字幕並提示一聲。 */
  onCallWarning?(remainingMs: number): void;
}

/**
 * 通話結束的代碼（頁面用）：費用防護的 PageEndReason，或 goodbye（使用者說再見、模型道別後正常結束）。
 * goodbye 不是核心認得的 PageEndReason，不送進費用紀錄（核心照舊記自己的 ended）。
 */
export type CallCloseCode = PageEndReason | "goodbye";

export type ApprovalOutcome = "said_approve" | "said_reject" | "timeout" | "dismissed" | "closed";

export type HomeResult = HomeControlResult | { ok: false; error: string };

/** 一個佇列、一次一張卡、同一套固定語句；答案依 kind 交給 OpenAI（MCP）或本機核心（家電）。 */
export type ApprovalRequest =
  | { kind: "mcp"; id: string; server: string; name: string; arguments: string }
  | { kind: "home"; id: string; device: string; room: string | null; action: string; /** 伺服器端確認 ID 失效的時間（毫秒）。 */ expiresAt: number };

/** 可替換的瀏覽器能力，方便在測試中模擬。 */
export interface RealtimeDeps {
  getMicrophone(): Promise<MediaStream>;
  /**
   * WK-01a：麥克風是向 AudioFrontEnd 租用的（NOUS_WAKE=on）時，停掉自己的 track 之後以**自己那一份**串流呼叫，
   * 只歸還這一份（過時的工作階段不會停掉新通話的複製品）。沒有提供時（旗標關閉、測試）行為和之前相同。可重複呼叫。
   */
  releaseMicrophone?(stream: MediaStream): void;
  createPeer(): RTCPeerConnection;
  playRemote(stream: MediaStream): () => void;
  /** 把 SDP offer 交給本機核心，取回 OpenAI 的 SDP answer。 */
  exchange(offerSdp: string): Promise<string>;
  /**
   * F2／F10：本機麥克風音量（AnalyserNode RMS）。只在連線中與問候送出前用來判斷使用者是不是已經開口；
   * 不保存、不轉送聲音。沒有提供時（舊的測試、沒有 AudioContext）不偵測。回傳停止。
   */
  watchLevel?(stream: MediaStream, onLevel: (rms: number) => void): () => void;
  /** MEM-3：經 /api/realtime/start 決定的工作階段才有（核心的事件、工具呼叫、停播回報）；沒有時行為和 MEM-2 之前一樣。 */
  core?: RealtimeCoreDeps;
}

/** MEM-3：API key 路徑和核心之間的接縫（同 LiveDeps 的對應成員）。 */
export interface RealtimeCoreDeps {
  /** 只收這個工作階段的 SSE realtime.host／realtime.live。回傳取消訂閱。 */
  subscribe(handlers: { host(call: HostCall): void; core(event: LiveCoreEvent): void }): () => void;
  hostResult(callId: string, output: Record<string, unknown>): Promise<void>;
  /** POST /api/realtime/approval（確認卡開著時核心不開語音記憶卡，「取消」留給那張卡）。 */
  approval(report: ApprovalReport): Promise<void>;
  /** POST /api/realtime/stopped；回傳核心是否採用。 */
  stopped(evidence: StopEvidence): Promise<boolean>;
  /** POST /api/realtime/playback：資料通道收到播放結束（只會把語音確認時窗往後延）。 */
  playback(): Promise<void>;
  /** 播放靜音（核心要求暫停、撤銷時）。 */
  setMuted(muted: boolean): void;
  /** 播放元素在停播後是不是已暫停（核對用）。 */
  audioPaused(): boolean;
  /** 取消瀏覽器語音合成。 */
  cancelSpeech(): void;
  /** 說出結束原因（瀏覽器語音合成）。 */
  speak(text: string): void;
  /** 費用防護：macOS App 主視窗：Mac 鎖定或睡眠結束時不念出原因（Mac 前沒有人）；Pi 與瀏覽器照念（可能有人在旁邊）。 */
  quietPowerEnd?: boolean;
  /** F7：POST /api/realtime/stop-reply：手掌停止，核心旁路上這一輪還沒回來的工具結果不再請模型念出。 */
  /** turn：HIST-1 Mac F1 的本機畫面指令，只有這一輪（審查 M1）；沒有時是手掌停止。 */
  stopReply?(turn?: StopReplyTurn): Promise<void>;
  /** 記憶事件（狀態、卡片 ID、固定句提示、交辦封鎖）交給主程式顯示；內容由主程式經 IPC 取得。 */
  memoryEvent(event: Extract<LiveCoreEvent, { kind: "memory" | "memory_card" | "memory_default" | "memory_notice" | "delegate_blocked" | "delegate_card" | "delegated" }>): void;
  /** 停播並回報之後：顯示原因、清掉字幕與卡片；rebuild 而且核心採用了回報時主程式開一通新的（只一次）。 */
  revoked(message: string, rebuild: boolean, accepted: boolean): void;
  /** 核心處理、頁面略過的工具（POST /api/realtime/call 的回應帶來，整通固定）。 */
  coreTools(): readonly string[];
}

/** MEM-3：重建的新通話第一句（固定、不含任何記憶內容；核心把它記進回音清單）。 */
export const REBUILD_LINE = "好，已經更新了。";

interface RealtimeOptions {
  /** 多久沒有使用者的一輪就自動結束（毫秒），避免忘記關而持續計費；之後可用 setIdleMs 改。 */
  idleMs: number;
  /** 每通上限（毫秒；預設 20 分鐘）；之後可用 setMaxCallMs 改。 */
  maxCallMs?: number;
  /** 確認卡多久沒回應就自動取消（毫秒），預設 60 秒。 */
  approvalMs?: number;
  /**
   * 看著說話開始的工作階段：session.created 之後再等 GREETING_SETTLE_MS，請模型先說一句招呼（response.create 帶這一輪的 instructions，
   * 不加假的使用者訊息）。使用者先開口或打字就不打；改路徑時共用同一個物件，最多一次。
   */
  greeting?: GreetingOnce | null;
  /** MEM-3：記憶撤銷後自動重建的通話：session.created 之後第一句是固定句（REBUILD_LINE），不問候。 */
  rebuild?: boolean;
  /** 重建固定句的語言版本（預設繁中原文）。 */
  rebuildLine?: string;
  /** F2／F10：本機開口偵測的 RMS 門檻（NOUS_EARLY_SPEECH_RMS）；未提供時用 EARLY_SPEECH_RMS。 */
  earlySpeechRms?: number;
}

interface ServerEvent {
  type: string;
  [key: string]: unknown;
}

export class RealtimeVoice {
  private phase: RealtimePhase = "off";
  private peer: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private stopAudio: (() => void) | null = null;
  /** 費用防護：閒置（只算真的使用者一輪）與每通上限（src/call-guard.ts）。 */
  private readonly guard: CallGuard;
  /** 費用防護：回答真的使用者一輪的回應 ID（它們的工具結果才算一輪）。 */
  private readonly creditedResponses = new Set<string>();
  private lastResponseCredited = false;
  /** 一輪回覆中呼叫的工具：全部回覆後才請模型接著說。 */
  private pendingTools = 0;
  /** 本機執行的 function 工具（含 home_control）交回了結果：不用等 OpenAI 端的 MCP。 */
  private functionsCalled = false;
  /** OpenAI 端的 MCP 呼叫或確認：等 mcpPending 歸零才接著回應。 */
  private mcpCalled = false;
  private responding = false;
  private notices: string[] = [];
  private generation = 0;
  /** WK-02（F6）：這次通話 response.done 的 usage 加總（只有數字；start() 時歸零，結束後保留給費用紀錄）。 */
  private usageTotal: VoiceUsage | null = null;
  /** 逐字稿轉台灣繁體用的語言：開始這次通話時固定（中途切換介面語言不影響這通）。 */
  private transcriptLocale: string = getLocale();
  /** 模型呼叫了 end_conversation：念完道別就結束。 */
  private endRequested = false;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  /** 已送出 response.create、還沒收到 response.created。 */
  private awaitingCreated = false;
  /** OpenAI 端正在執行的 MCP 呼叫或等待核准的數量。 */
  private mcpPending = 0;
  /** 開著或排隊中的家電確認卡，加上確認後還在執行的家電指令：期間不計閒置。 */
  private homePending = 0;
  private handledApprovals = new Set<string>();
  /** 等待使用者語音確認的請求：一次只顯示一張確認卡，其餘排隊（兩條路徑共用的佇列）。 */
  private readonly approvals: ApprovalQueue;

  private readonly greeting: GreetingOnce | null;
  /** session.created 之後等 GREETING_SETTLE_MS 才送招呼；使用者開口、打字、收起都會取消。 */
  private greetTimer: ReturnType<typeof setTimeout> | null = null;
  /** 連線中（session.created 之前）打的字：連上後合併成一輪送出。 */
  private queuedText: string[] = [];
  /** MEM-3：核心事件的訂閱（取消用）。 */
  private unsubscribe: (() => void) | null = null;
  /** MEM-3：核心要求暫停（更正、忘記 commit 前）：播放靜音到恢復或通話結束。 */
  private held = false;
  /** MEM-3：核心送來、頁面還在執行的工具。 */
  private hostCalls = 0;
  private readonly rebuild: boolean;
  private readonly rebuildLine: string;
  private readonly earlySpeechRms: number;
  /** 確認卡狀態的回報要先於工具結果到達核心。 */
  private approvalSync: Promise<void> = Promise.resolve();
  /** F2／F10：本機麥克風音量的監看（連線中與問候送出前）。 */
  private stopMicLevel: (() => void) | null = null;
  /** F7：手掌停止的次數；工具開始時記下，結果回來時不同就只交回結果、不請模型接著說。 */
  private replyEpoch = 0;
  /**
   * F7：手掌停止之後、下一輪（使用者開口、打字、系統通知或說出確認卡的回答）之前：事件沒有 response_id 時，
   * 晚到的工具呼叫也算停止前的（有 response_id 時以 stoppedResponses 為準）。
   */
  private quietTurn = false;
  /** F7：目前（已建立、還沒結束）的回應 ID。 */
  private currentResponse: string | null = null;
  /** F7：被手掌停止的回應：它們的工具結果（含 cancel 之後才到的 function_call）只交回、不念。 */
  private readonly stoppedResponses = new Set<string>();
  /**
   * F7（審查 minor 4a）：停止時還沒有建立的回應（已送出 response.create，或伺服器 VAD 正要回答）：下一個沒有核心標記的
   * response.created 一建立就取消。使用者再開口、打字或系統通知時解除。
   */
  private cancelNextCreated = false;
  /** HIST-1 Mac F1：這一輪是本機畫面指令（到下一輪為止）：被取消的回應的助理逐字稿不顯示。 */
  private localCommandTurn = false;
  /** HIST-1 Mac F1（審查 M1）：這一輪的回應還沒建立：下一個沒有核心標記的 response.created 一建立就取消（只它一個）。 */
  private localCancelNext = false;
  /** 下指令時頁面自己已經送出、還沒建立的請求（例如之前各輪工具的接續回應）：它建立時不取消，取消再下一個。 */
  private localSkipOwn = false;
  /** HIST-1 Mac F1（審查 minor 3）：這一輪（使用者開口、打字或通知之後）已經建立過沒有核心標記的回應。 */
  private turnResponseSeen = false;
  /** HIST-1 Mac F1（審查 M1）：最近一個回應建立之前，之前各輪的工具還要不要請模型接著說（取消這一輪的回應時還原）。 */
  private carried = { functions: false, mcp: false };
  /** F1（審查 minor 6）：問候那一輪的 response.create 的 event_id 與指示；上游拒絕新參數時只退回一次。 */
  private greetRequest: { eventId: string; instructions: string } | null = null;
  private greetSeq = 0;
  private greetFallbackUsed = false;

  constructor(
    private readonly callbacks: RealtimeCallbacks,
    private readonly deps: RealtimeDeps,
    options: RealtimeOptions,
  ) {
    this.guard = new CallGuard(
      {
        busy: () => this.responding || this.phase === "speaking" || this.pendingTools > 0 || this.mcpPending > 0 || this.homePending > 0 || this.hostCalls > 0,
        idle: () => this.close("一段時間沒有說話，即時語音已結束（避免持續計費）。", "idle"),
        warn: (ms) => this.callbacks.onCallWarning?.(ms),
        max: () => this.close(CALL_MAX_TEXT, "max_duration"),
      },
      { idleMs: options.idleMs, maxMs: options.maxCallMs },
    );
    this.greeting = options.greeting ?? null;
    this.rebuild = options.rebuild === true;
    this.rebuildLine = options.rebuildLine ?? REBUILD_LINE;
    this.earlySpeechRms = options.earlySpeechRms ?? EARLY_SPEECH_RMS;
    this.approvals = new ApprovalQueue(
      callbacks,
      {
        generation: () => this.generation,
        notify: (text) => this.notify(text),
        addContext: (text) => this.addContext(text),
        resetIdle: () => this.guard.activity(),
        pendingChanged: (kind, delta) => {
          if (kind === "mcp") this.mcpPending = delta > 0 ? this.mcpPending + 1 : Math.max(0, this.mcpPending - 1);
          else this.homePending = delta > 0 ? this.homePending + 1 : Math.max(0, this.homePending - 1);
        },
        // MEM-3：確認卡狀態回報給核心（沒有核心接縫時不送）。
        cardChanged: (report) => {
          const core = this.deps.core;
          if (!core) return;
          const generation = this.generation;
          const post = () => (generation === this.generation ? core.approval(report) : undefined);
          this.approvalSync = this.approvalSync.then(post).catch(post).catch(() => undefined);
        },
        sendMcpApproval: (request, approve, reason) =>
          this.send({
            type: "conversation.item.create",
            item: {
              id: `mcp_approval_${request.id}`,
              type: "mcp_approval_response",
              approval_request_id: request.id,
              approve,
              ...(approve ? {} : { reason }),
            },
          }),
        mcpResolved: (outcome) => {
          // F7（審查 minor 4c）：停止之後才說出確認卡的回答＝新的一輪，結果照常念。
          if (outcome === "said_approve" || outcome === "said_reject") this.newTurn();
          this.mcpCalled = true;
          // 說出確認語句的這一輪已經（或即將）有回應：等它結束再接著回應，避免重疊的 response.create。
          this.finishMcp(outcome !== "said_approve" && outcome !== "said_reject");
        },
      },
      options.approvalMs ?? 60_000,
    );
  }

  /**
   * 改閒置時間（voice.json 改了）。值真的改變而且正在倒數時，從現在起重新倒數新的長度；
   * 同樣的值不延長倒數；沒開著時只記下來，下次連線才用。
   */
  setIdleMs(ms: number): void {
    this.guard.setIdleMs(ms);
  }

  /** 每通上限改了（voice.json）：進行中的通話從連上的時間重新算。 */
  setMaxCallMs(ms: number): void {
    this.guard.setMaxMs(ms);
  }

  /** 費用防護：連上的時間（epoch ms）；沒在通話或還在連線時為 null。 */
  get callStartedAt(): number | null {
    return this.guard.startedAt;
  }

  get maxCallMs(): number {
    return this.guard.maxCallMs;
  }

  get current(): RealtimePhase {
    return this.phase;
  }

  get on(): boolean {
    return this.phase !== "off";
  }

  /** WK-02（F6）：已收到的 usage 加總；還沒有任何 response.done 時為 null。 */
  get usage(): VoiceUsage | null {
    return this.usageTotal;
  }

  /** 麥克風正在把聲音送出（連線完成後）。 */
  get capturing(): boolean {
    return this.on && this.phase !== "connecting";
  }

  get playing(): boolean {
    return this.phase === "speaking";
  }

  async start(): Promise<void> {
    if (this.on) return;
    const generation = ++this.generation;
    this.usageTotal = null;
    this.transcriptLocale = getLocale();
    this.setPhase("connecting");
    try {
      const mic = await this.deps.getMicrophone();
      if (generation !== this.generation) {
        for (const track of mic.getTracks()) track.stop();
        this.deps.releaseMicrophone?.(mic);
        return;
      }
      this.mic = mic;
      this.watchEarlySpeech(mic, generation);
      // MEM-3：先訂閱核心事件再交換 SDP（核心在回 answer 之前就可能送出記憶狀態）。
      const core = this.deps.core;
      if (core) {
        this.unsubscribe = core.subscribe({
          host: (call) => {
            if (generation === this.generation) this.onHostCall(call, generation);
          },
          core: (event) => {
            if (generation === this.generation) this.onCore(event);
          },
        });
      }
      const peer = this.deps.createPeer();
      this.peer = peer;
      peer.ontrack = (e) => {
        if (this.peer !== peer) return;
        this.stopAudio?.();
        this.stopAudio = this.deps.playRemote(e.streams[0]);
      };
      peer.onconnectionstatechange = () => {
        if (this.peer === peer && (peer.connectionState === "failed" || peer.connectionState === "closed")) {
          this.close("即時語音連線中斷。");
        }
      };
      for (const track of mic.getAudioTracks()) peer.addTrack(track, mic);
      const channel = peer.createDataChannel("oai-events");
      this.channel = channel;
      // 結束後舊連線遲到的事件一律忽略，避免狀態「復活」。
      channel.onmessage = (e) => {
        if (this.channel === channel) this.handle(JSON.parse(String(e.data)) as ServerEvent);
      };
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const answer = await this.deps.exchange(offer.sdp ?? "");
      if (generation !== this.generation) return;
      await peer.setRemoteDescription({ type: "answer", sdp: answer });
      // 連上：開始閒置倒數與每通上限。
      this.guard.start();
    } catch (err) {
      if (generation !== this.generation) return;
      const name = (err as { name?: string }).name;
      const reason =
        name === "NotAllowedError" ? "麥克風權限被拒絕，無法使用即時語音。"
        : name === "NotFoundError" ? "找不到可用的麥克風。"
        : err instanceof Error ? err.message : "無法開始即時語音。";
      this.close(reason);
    }
  }

  stop(): void {
    if (!this.on) return;
    this.generation++;
    this.teardown();
    this.setPhase("off");
  }

  /** Esc／點擊打斷：停止正在念的回覆，回到聆聽。 */
  interrupt(): void {
    if (!this.responding && this.phase !== "speaking") return;
    this.send({ type: "response.cancel" });
    this.send({ type: "output_audio_buffer.clear" });
    this.setPhase("listening");
  }

  /**
   * F7：手掌停止（停止回覆）。和 Esc 的打斷一樣停掉正在念或正在產生的回覆（response.cancel＋清掉播放緩衝），另外：
   * 這一輪已經開始、還沒回來的工具結果回來時只交回模型（function_call_output，當背景），不再 response.create 請模型念出；
   * 核心旁路（帶記憶的通話）處理的工具也一樣（POST stop-reply）。工具本身不中止：交辦的背景任務照常建立、照常執行。
   * 排隊中的系統通知（例如任務完成）不屬於這一輪，照常轉告。
   */
  stopReply(): void {
    if (!this.capturing) return;
    this.replyEpoch++;
    this.quietTurn = true;
    this.functionsCalled = false;
    this.mcpCalled = false;
    if (this.currentResponse) this.stoppedResponses.add(this.currentResponse);
    while (this.stoppedResponses.size > 64) this.stoppedResponses.delete(this.stoppedResponses.values().next().value!);
    // 回應還沒建立（已送出請求，或伺服器 VAD 正要回答）：建立時取消。
    if (!this.currentResponse || this.awaitingCreated) this.cancelNextCreated = true;
    if (this.responding || this.phase === "speaking") {
      this.send({ type: "response.cancel" });
      this.send({ type: "output_audio_buffer.clear" });
    }
    if (this.phase === "speaking" || this.phase === "thinking") this.setPhase("listening");
    void this.deps.core?.stopReply?.().catch(() => undefined);
  }

  /**
   * HIST-1 Mac F1：使用者說的是本機畫面指令（已由主程式執行）。重用手掌停止（stopReply）：取消這一輪已建立的回應、
   * 還沒建立的（伺服器 VAD 正要回答）一建立就取消，這一輪的工具結果只交回、不念出；核心旁路也一樣（POST stop-reply）。
   * 逐字稿在模型已經念完之後才到時，已經念出的部分無法收回（殘餘風險，見 docs/validation/history-hist1-mac-2026-10-31.md）。
   */
  private quietLocalCommand(): void {
    if (!this.capturing) return;
    this.localCommandTurn = true;
    const current = this.turnResponseSeen ? this.currentResponse : null;
    if (this.turnResponseSeen && !current) {
      // 審查 minor 3：這一輪的回應已經結束（逐字稿晚到）：只開畫面，不取消之後的任何回應。
      console.info("[realtime] 本機畫面指令：這一輪的回應已經結束，只打開畫面");
      return;
    }
    // 審查 M1：只停這一輪的回應，不是手掌停止：不加 replyEpoch、不清掉之前各輪的工具（它們回來時照常請模型念出）。
    // 這一輪沒有 response_id 的工具呼叫（之後才到）也算這一輪的。
    this.quietTurn = true;
    if (current) {
      this.stoppedResponses.add(current);
      while (this.stoppedResponses.size > 64) this.stoppedResponses.delete(this.stoppedResponses.values().next().value!);
      // 這個回應建立時清掉了之前各輪的「要接著說」：它被取消，不會涵蓋那些結果，還原。
      this.functionsCalled = this.carried.functions;
      this.mcpCalled = this.carried.mcp;
      this.send({ type: "response.cancel", response_id: current });
      this.send({ type: "output_audio_buffer.clear" });
    } else {
      this.localCancelNext = true;
      this.localSkipOwn = this.awaitingCreated;
    }
    if (this.phase === "speaking" || this.phase === "thinking") this.setPhase("listening");
    console.info("[realtime] 本機畫面指令：這一輪不請模型回答");
    void this.deps.core?.stopReply?.({ scope: "turn", response_id: current }).catch(() => undefined);
  }

  /** 打字輸入：當成使用者這一輪說的話送出。連線中打的先排隊，session.created 之後送出。打字一律取消還沒送出的招呼。 */
  sendText(text: string): void {
    this.skipGreeting();
    if (!this.on) return;
    if (this.phase === "connecting") {
      this.queuedText.push(text);
      return;
    }
    if (!this.channel) return;
    this.guard.activity();
    if (this.responding) this.interrupt();
    this.newTurn();
    this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
    this.checkApproval(text);
    this.requestResponse();
  }

  /** 補充背景資訊給模型（例如使用者正指著畫面哪一項），不要求模型回應。 */
  addContext(text: string): void {
    if (!this.channel) return;
    this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text }] } });
  }

  /** 系統通知（例如任務完成）：請模型用一句話轉告；正在回覆時等這輪結束再說。 */
  notify(text: string): void {
    if (!this.channel) return;
    if (this.responding || this.pendingTools > 0) {
      this.notices.push(text);
      return;
    }
    this.sendNotice(text);
  }

  /** F7：新的一輪（使用者開口、打字、系統通知、說出確認卡的回答）：停止回覆的影響到此為止。 */
  private newTurn(): void {
    this.quietTurn = false;
    this.cancelNextCreated = false;
    this.localCommandTurn = false;
    this.localCancelNext = false;
    this.localSkipOwn = false;
    this.turnResponseSeen = false;
  }

  private sendNotice(text: string): void {
    this.newTurn();
    this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: `（系統通知）${text}` }] } });
    this.requestResponse();
  }

  /**
   * 請模型回應。送出當下就視為回應中，直到 response.done：
   * 同時有多則通知時才不會連續送出 response.create（OpenAI 會拒絕重疊的回應）。
   */
  private requestResponse(response?: Record<string, unknown>, eventId?: string): void {
    this.responding = true;
    this.awaitingCreated = true;
    this.send({ type: "response.create", ...(eventId ? { event_id: eventId } : {}), ...(response ? { response } : {}) });
  }

  /** 使用者先開口或打字：這次不打招呼，等待中的計時器也取消。 */
  private skipGreeting(): void {
    this.greeting?.skip();
    this.cancelGreetTimer();
  }

  private cancelGreetTimer(): void {
    if (this.greetTimer) clearTimeout(this.greetTimer);
    this.greetTimer = null;
  }

  /** session.created 之後：還有待送的招呼就等 GREETING_SETTLE_MS，讓已經在說話的使用者先取消它。 */
  private scheduleGreeting(): void {
    if (this.greeting?.state !== "pending" || this.greetTimer) return;
    this.greetTimer = setTimeout(() => {
      this.greetTimer = null;
      this.greetIfPending();
    }, GREETING_SETTLE_MS);
  }

  /**
   * 等待結束：看著說話開始、使用者還沒開口、設定還開著，就向核心要這一輪的指示（只含核心從固定清單挑好的一句，例如「嗨，George」或「我在」），
   * 請模型照念。決策期間開口、打字或收起都會取消；回來時工作階段已換掉或正在回應就不送（也不重送）。
   */
  private greetIfPending(): void {
    if (!this.greeting || this.responding) return;
    const generation = this.generation;
    void this.greeting.take("api_key").then((instructions) => {
      if (!instructions || generation !== this.generation || this.responding) return;
      const eventId = `greet_${++this.greetSeq}`;
      this.greetRequest = { eventId, instructions };
      this.requestResponse(greetingResponse(instructions), eventId);
    });
  }

  private handle(event: ServerEvent): void {
    switch (event.type) {
      case "session.created": {
        // 只看 type：session 的內容（instructions、工具、記憶區塊）不存、不轉出。
        this.setPhase("listening");
        const queued = this.queuedText.splice(0);
        if (queued.length) this.sendText(queued.join("\n"));
        // MEM-3 重建：第一句是不含內容的固定句（不重念被忘記的內容），不問候。
        if (this.rebuild && !queued.length) this.requestResponse({ instructions: `只說這一句，一字不改，不加字、不提問：「${this.rebuildLine}」` });
        this.scheduleGreeting();
        break;
      }
      case "input_audio_buffer.speech_started":
        // 使用者先開口：這次不打招呼（已經送出的招呼照一般插話處理）。
        // 費用防護：開口事件不重新倒數（電視、旁人的聲音也會觸發）；要等真的逐字稿。
        this.skipGreeting();
        this.newTurn();
        this.setPhase("hearing");
        break;
      case "input_audio_buffer.speech_stopped":
        this.setPhase("thinking");
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (typeof event.transcript === "string" && event.transcript.trim()) {
          // 中文介面：簡體逐字稿轉成台灣繁體（字幕、本機指令、確認卡比對都用轉換後的）。
          const heard = taiwanText(event.transcript, this.transcriptLocale);
          // 雜音時上游把語音辨識的 prompt 當逐字稿吐回來：不是使用者說的話，丟掉。
          if (isPromptEcho(heard)) break;
          const transcript = heard.trim();
          // 費用防護：真的使用者一輪（非空、不是 prompt 回吐）才重新倒數。
          this.guard.activity();
          this.callbacks.onUserTranscript(transcript);
          // HIST-1 Mac F1：本機已執行畫面指令：這一輪不讓模型回答（伺服器 VAD 已建立或正要建立的回應一併取消）。
          if (this.callbacks.onLocalCommand?.(transcript)) this.quietLocalCommand();
          this.checkApproval(heard);
        }
        break;
      case "response.created": {
        const response = event.response as { id?: unknown; metadata?: { nous_trigger?: unknown } | null } | undefined;
        const id = typeof response?.id === "string" ? response.id : null;
        this.currentResponse = id;
        const untagged = typeof response?.metadata?.nous_trigger !== "string";
        if (untagged) this.turnResponseSeen = true;
        // HIST-1 Mac F1（審查 M1）：本機畫面指令那一輪還沒建立的回應：一建立就取消。它不會涵蓋之前各輪的工具結果，
        // 所以「要接著說」不清掉（那些結果回來時照常請模型念出）。
        if (this.localCancelNext && untagged && this.localSkipOwn) {
          // 頁面自己先送出的請求（之前各輪的接續）：照常，不取消。
          this.localSkipOwn = false;
        } else if (this.localCancelNext && untagged) {
          this.localCancelNext = false;
          if (id) this.stoppedResponses.add(id);
          this.send({ type: "response.cancel", ...(id ? { response_id: id } : {}) });
          this.send({ type: "output_audio_buffer.clear" });
          this.responding = true;
          this.awaitingCreated = false;
          break;
        }
        this.carried = { functions: this.functionsCalled, mcp: this.mcpCalled };
        // F7：停止時還沒建立的那一個（沒有核心標記；核心自己的接續回應由核心處理）：一建立就取消，它的工具結果也不念。
        if (this.cancelNextCreated && untagged) {
          this.cancelNextCreated = false;
          if (id) this.stoppedResponses.add(id);
          this.send({ type: "response.cancel", ...(id ? { response_id: id } : {}) });
          this.send({ type: "output_audio_buffer.clear" });
        }
        this.responding = true;
        this.awaitingCreated = false;
        this.functionsCalled = false;
        // 還在執行的 MCP 呼叫不算被這輪回應涵蓋：結束後再接著回應一次。
        if (this.mcpPending === 0) this.mcpCalled = false;
        if (this.phase !== "speaking") this.setPhase("thinking");
        break;
      }
      case "output_audio_buffer.started":
        this.setPhase("speaking");
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        // MEM-3：帶記憶的通話補報播放結束（核心只會把語音確認時窗往後延）。
        if (event.type === "output_audio_buffer.stopped" && this.deps.core?.coreTools().length) void this.deps.core.playback().catch(() => undefined);
        if (this.phase === "speaking") this.setPhase(this.responding ? "thinking" : "listening");
        if (this.endRequested && !this.responding) this.close("對話已結束。", "goodbye");
        break;
      case "response.output_audio_transcript.delta":
        // 原文交出：AssistantEcho 累積之後整段轉台灣繁體再比對（src/voice-command.ts）。
        if (typeof event.delta === "string" && event.delta) this.callbacks.onAssistantPartial?.(event.delta);
        break;
      case "response.output_audio_transcript.done":
        // HIST-1 Mac F1：本機指令那一輪被取消的回應（取消前已產生的半句）不顯示字幕。
        if (this.localCommandTurn && this.isStopped(typeof event.response_id === "string" ? event.response_id : null)) break;
        if (typeof event.transcript === "string" && event.transcript.trim()) this.callbacks.onAssistantTranscript(taiwanText(event.transcript.trim(), this.transcriptLocale));
        break;
      case "response.function_call_arguments.done": {
        const name = String(event.name ?? "");
        // MEM-3：核心處理的工具（recall_memory、delegate_task）：頁面略過，不計入 pendingTools；結果由核心經旁路交回。
        if (this.deps.core?.coreTools().includes(name)) break;
        void this.runTool(name, String(event.call_id ?? ""), String(event.arguments ?? "{}"), typeof event.response_id === "string" ? event.response_id : null);
        break;
      }
      case "conversation.item.done":
      case "conversation.item.added": {
        const item = event.item as { type?: string; id?: string; server_label?: string; name?: string; arguments?: string } | undefined;
        if (item?.type === "mcp_approval_request" && item.id && !this.handledApprovals.has(item.id)) {
          this.handledApprovals.add(item.id);
          this.approvals.queue({ kind: "mcp", id: item.id, server: item.server_label ?? "", name: item.name ?? "", arguments: item.arguments ?? "{}" });
        }
        break;
      }
      case "mcp_list_tools.failed":
        this.callbacks.onToolActivity("外部服務（MCP）的工具清單載入失敗");
        break;
      case "response.mcp_call.in_progress":
        this.mcpPending += 1;
        if (!this.isStopped(typeof event.response_id === "string" ? event.response_id : null)) this.mcpCalled = true;
        break;
      case "response.mcp_call.failed":
        this.callbacks.onToolActivity("外部服務（MCP）呼叫失敗");
        this.finishMcp();
        break;
      case "response.output_item.done": {
        const item = event.item as { type?: string; server_label?: string; name?: string } | undefined;
        if (item?.type === "mcp_call") {
          this.callbacks.onToolActivity(`已使用 ${item.server_label ?? "外部服務"}：${item.name ?? ""}`);
          this.finishMcp();
        }
        break;
      }
      case "response.done":
        this.usageTotal = addResponseUsage(this.usageTotal ?? emptyVoiceUsage(), (event.response as { usage?: unknown } | undefined)?.usage);
        this.responding = false;
        this.currentResponse = null;
        // 費用防護：只有真的使用者一輪之後的第一個回覆結束才重新倒數（雜音觸發的回覆不延長）。
        // 記下回答真的使用者一輪的回覆：它的工具結果才算一輪。
        {
          const answered = this.guard.replyDone();
          const doneId = (event.response as { id?: unknown } | undefined)?.id;
          if (answered && typeof doneId === "string") this.creditedResponses.add(doneId);
          this.lastResponseCredited = answered;
          while (this.creditedResponses.size > 64) this.creditedResponses.delete(this.creditedResponses.values().next().value!);
        }
        if (this.phase === "thinking") this.setPhase("listening");
        if (this.endRequested) {
          // 道別的語音可能還在播放；播完（output_audio_buffer.stopped）就結束，沒有聲音時稍等後結束。
          if (this.endTimer) clearTimeout(this.endTimer);
          this.endTimer = setTimeout(() => this.phase !== "speaking" && this.close("對話已結束。", "goodbye"), 1500);
          break;
        }
        this.continueAfterTools();
        break;
      case "error": {
        const error = event.error as { message?: string; code?: string; param?: string; event_id?: string } | undefined;
        // 取消已結束的回覆之類的錯誤不影響對話。
        if (error?.code === "response_cancel_not_active") break;
        // F1（審查 minor 6）：上游不接受問候那一輪的 output_modalities／tool_choice：只退回一次，只帶 instructions 重送。
        const greet = this.greetRequest;
        if (greet && error?.event_id === greet.eventId && /^response\.(output_modalities|tool_choice)/.test(error.param ?? "") && !this.greetFallbackUsed) {
          this.greetFallbackUsed = true;
          this.greetRequest = null;
          console.warn("[realtime] 問候的 response.create 參數被拒絕，改成只帶 instructions 重送一次", error.param);
          this.awaitingCreated = false;
          this.responding = false;
          this.requestResponse({ instructions: greet.instructions }, `greet_${++this.greetSeq}`);
          break;
        }
        console.warn("[realtime]", error?.code, error?.message);
        // 我們要求的回應沒有被建立（例如被拒絕）：不要卡在「回應中」，繼續處理排隊的通知。
        if (this.awaitingCreated) {
          this.awaitingCreated = false;
          this.responding = false;
          this.continueAfterTools();
        }
        break;
      }
    }
  }

  /** 工具呼叫：計數留在這裡（GA 的回應排程），執行交給共用的 executeRealtimeTool。 */
  private runTool(name: string, callId: string, rawArgs: string, responseId: string | null = null): void {
    const generation = this.generation;
    const epoch = this.isStopped(responseId) ? -1 : this.replyEpoch;
    this.pendingTools += 1;
    // F7：被停止的回應（或沒有 response_id、停止之後才到）的工具：照常執行、交回結果，但不排接續回應。
    if (epoch === this.replyEpoch) this.functionsCalled = true;
    void executeRealtimeTool(name, rawArgs, {
      callbacks: this.callbacks,
      approvals: this.approvals,
      generation,
      stale: (g) => g !== this.generation,
      end: () => {
        // 不需要模型再接著說：道別已在同一輪回覆中。
        this.endRequested = true;
        this.pendingTools -= 1;
        this.functionsCalled = false;
        this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: JSON.stringify({ ok: true }) } });
      },
      deliver: (output) => {
        if (generation !== this.generation) return;
        this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: JSON.stringify(output) } });
        this.pendingTools -= 1;
        // 工具結果回來：只有回答真的使用者一輪的回覆（或還在進行、正在回答使用者的回覆）的工具才算一輪；
        // 雜音觸發的回覆呼叫的工具不延長通話。
        if (this.responseCredited(responseId)) this.guard.activity();
        // F7：手掌停止之後才回來：結果已交回模型當背景，不請模型念出（functionsCalled 已在 stopReply 清掉）；排隊的通知照常。
        if (epoch !== this.replyEpoch || this.isStopped(responseId)) console.info("[realtime] 停止回覆之後才回來的工具結果：只交回、不念出");
        this.continueAfterTools();
      },
    });
  }

  /** 費用防護：這個回應是在回答真的使用者一輪？沒有 response_id 時看最近一個結束的回應。 */
  private responseCredited(responseId: string | null): boolean {
    if (responseId && this.creditedResponses.has(responseId)) return true;
    if (responseId && responseId === this.currentResponse) return this.guard.credited;
    return responseId === null && (this.lastResponseCredited || (this.responding && this.guard.credited));
  }

  /** F7：這個回應被手掌停止了？有 response_id 時看 stoppedResponses（不受開口先後影響）；沒有時退回 quietTurn。 */
  private isStopped(responseId: string | null): boolean {
    return responseId ? this.stoppedResponses.has(responseId) : this.quietTurn;
  }

  /** 使用者說的話（或打的字）是否為確認卡的固定語句（共用佇列判斷）。 */
  private checkApproval(text: string): void {
    this.approvals.check(text);
  }

  /** 結束目前的確認卡並回覆 OpenAI；畫面被收起時由呼叫端以 dismissed 拒絕。 */
  resolveApproval(approve: boolean, outcome: ApprovalOutcome): void {
    // F7（審查 minor 4c）：使用者回答確認卡＝新的一輪。
    if (outcome === "said_approve" || outcome === "said_reject") this.newTurn();
    this.approvals.resolve(approve, outcome);
  }

  get pendingApproval(): ApprovalRequest | null {
    return this.approvals.current;
  }

  private finishMcp(continueNow = true): void {
    this.mcpPending = Math.max(0, this.mcpPending - 1);
    if (continueNow) this.continueAfterTools();
  }

  /**
   * 工具結果都交回、這輪回覆也結束後，請模型接著用語音回應；再補上排隊的系統通知。
   * 本機 function 工具（含家電）的結果不等 MCP；OpenAI 端的 MCP 呼叫或確認卡未結束時，
   * MCP 的部分只先送通知（例如請模型說明確認卡），等它結束再接著回應。
   */
  private continueAfterTools(): void {
    if (this.responding || this.pendingTools > 0) return;
    const mcpDone = this.mcpCalled && this.mcpPending === 0;
    if (this.functionsCalled || mcpDone) {
      this.functionsCalled = false;
      if (mcpDone) this.mcpCalled = false;
      this.requestResponse();
      return;
    }
    const notice = this.notices.shift();
    if (notice) this.sendNotice(notice);
  }

  private send(event: Record<string, unknown>): void {
    if (this.channel?.readyState === "open") this.channel.send(JSON.stringify(event));
  }

  /** MEM-3：核心事件（帶記憶的 API key 通話）。 */
  private onCore(event: LiveCoreEvent): void {
    const core = this.deps.core;
    if (!core) return;
    switch (event.kind) {
      case "memory":
      case "memory_card":
      case "memory_default":
      case "memory_notice":
      case "delegate_blocked":
      case "delegate_card":
      case "delegated":
        core.memoryEvent(event);
        break;
      case "hold":
        // 更正或忘記 commit 前：立刻把播放靜音（核心同時停止送出）；commit 失敗才恢復。
        this.held = event.active;
        core.setMuted(event.active);
        break;
      case "tool_unknown":
        this.callbacks.onToolActivity(`${RESULT_UNKNOWN_TEXT}（${event.name === "home_control" ? "家電指令" : "交辦工作"}沒有在時限內回報）`);
        break;
      case "closed":
        if (event.reason === "memory_revoked") {
          void this.revoke(event.message, event.rebuild === true);
          break;
        }
        // 旁路斷線：核心已經掛斷；結束、說出原因。不改路徑。
        // 費用防護：App 主視窗在 Mac 鎖定或睡眠時不念出原因（Mac 前沒有人）；Pi 與瀏覽器、其他原因照舊念出。
        if (event.reason !== "ended" && !(core.quietPowerEnd && (event.reason === "os_lock" || event.reason === "suspend"))) core.speak(event.message);
        this.close(event.message);
        break;
      case "started":
      case "transcript":
      case "delegation":
        break;
    }
  }

  /** MEM-3：核心請頁面執行一個工具（還沒帶記憶時的交辦）：同一個 executeRealtimeTool、同一份 callbacks。 */
  private onHostCall(call: HostCall, generation: number): void {
    const core = this.deps.core;
    if (!core) return;
    this.hostCalls += 1;
    const post = (output: Record<string, unknown>) => {
      this.hostCalls = Math.max(0, this.hostCalls - 1);
      if (generation !== this.generation) return;
      this.guard.activity();
      void this.approvalSync.then(() => (generation === this.generation ? core.hostResult(call.call_id, output) : undefined)).catch(() => undefined);
    };
    void executeRealtimeTool(call.name, call.arguments, {
      callbacks: this.callbacks,
      approvals: this.approvals,
      generation,
      stale: (g) => g !== this.generation,
      end: () => {
        this.endRequested = true;
        post({ ok: true });
      },
      deliver: post,
    });
  }

  /**
   * MEM-3：記憶撤銷後可靠停播（16 §8，和 LiveVoice.revoke 同樣的順序）：generation++ → 播放先靜音、暫停、拿掉 srcObject →
   * 停掉每個遠端軌道 → peer.close、channel.close、麥克風軌道停止 → 取消語音合成。核對（audio 已暫停、peer 已關、遠端軌道都 ended）
   * 後把證據與花費毫秒數 POST stopped，再交給主程式（清字幕、重建）。不呼叫 end（核心已經結束這個工作階段並掛斷）。
   * 已在執行的工具（web_search、家電）因 generation 檢查被丟掉。
   */
  async revoke(message: string, rebuild: boolean): Promise<void> {
    const core = this.deps.core;
    if (!this.on || !core) return;
    const started = Date.now();
    this.generation++;
    core.setMuted(true);
    this.stopAudio?.();
    this.stopAudio = null;
    const peer = this.peer;
    const receivers = peer?.getReceivers?.() ?? [];
    for (const receiver of receivers) receiver.track?.stop();
    // 已經靜音並拆掉播放：teardown 不要再解除靜音。
    this.held = false;
    this.teardown();
    core.cancelSpeech();
    this.setPhase("off");
    const evidence: StopEvidence = {
      paused: core.audioPaused(),
      peer_closed: !peer || peer.connectionState === "closed",
      tracks_ended: receivers.every((r) => !r.track || r.track.readyState === "ended"),
      ms: Date.now() - started,
    };
    let accepted = false;
    try {
      accepted = (await core.stopped(evidence)) === true;
    } catch {
      // 回報送不到：核心在 1.5 秒後強制靜音並停用這條路徑的記憶。
    }
    core.revoked(message, rebuild && accepted, accepted);
  }

  /**
   * F2／F10：取得麥克風之後開始看本機音量，直到連線完成而且問候不會再送出為止。
   * 連線中偵測到開口：取消招呼並提示「還在連線，請稍後再說一次」（那段話伺服器沒聽到，不代為猜內容）；
   * 就緒之後、問候送出前：只取消招呼（聲音已經送到伺服器，照常回答）。
   */
  private watchEarlySpeech(mic: MediaStream, generation: number): void {
    if (!this.deps.watchLevel) return;
    const detector = new EarlySpeech(Date.now, this.earlySpeechRms);
    this.stopMicLevel = this.deps.watchLevel(mic, (rms) => {
      if (generation !== this.generation) return;
      const connecting = this.phase === "connecting";
      if (!connecting && !this.greeting?.open) {
        this.stopEarlySpeech();
        return;
      }
      if (!detector.feed(rms)) return;
      // 只記事件、階段與峰值 RMS（Mac 重測看誤判用），沒有聲音。
      console.info(earlySpeechLogLine(connecting ? "connecting" : "pre-greeting", detector.peak));
      this.skipGreeting();
      if (connecting) this.callbacks.onToolActivity(CONNECTING_SPEECH_HINT);
      this.stopEarlySpeech();
    });
  }

  private stopEarlySpeech(): void {
    const stop = this.stopMicLevel;
    this.stopMicLevel = null;
    stop?.();
  }

  private close(reason: string, code?: CallCloseCode): void {
    if (!this.on) return;
    this.generation++;
    this.teardown();
    this.setPhase("off");
    if (code) this.callbacks.onClosed(reason, code);
    else this.callbacks.onClosed(reason);
  }

  private teardown(): void {
    this.guard.stop();
    this.creditedResponses.clear();
    this.lastResponseCredited = false;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.endRequested = false;
    this.cancelGreetTimer();
    this.stopEarlySpeech();
    this.queuedText = [];
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.held) this.deps.core?.setMuted(false);
    this.held = false;
    this.hostCalls = 0;
    this.channel?.close();
    this.channel = null;
    this.peer?.close();
    this.peer = null;
    for (const track of this.mic?.getTracks() ?? []) track.stop();
    if (this.mic) this.deps.releaseMicrophone?.(this.mic);
    this.mic = null;
    this.stopAudio?.();
    this.stopAudio = null;
    this.pendingTools = 0;
    this.mcpPending = 0;
    this.homePending = 0;
    this.handledApprovals.clear();
    this.approvals.clear();
    this.functionsCalled = false;
    this.mcpCalled = false;
    this.responding = false;
    this.awaitingCreated = false;
    this.notices = [];
    this.currentResponse = null;
    this.cancelNextCreated = false;
    this.quietTurn = false;
    this.stoppedResponses.clear();
    this.greetRequest = null;
  }

  private setPhase(phase: RealtimePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.callbacks.onPhase(phase);
  }
}

/**
 * F1（ID-02 Mac 2026-10-31）：問候那一輪的 response.create 內容。instructions 是核心組好的嚴格版（strictGreetingInstructions），
 * 另外只要語音輸出（output_modalities）、不准呼叫工具（tool_choice none），讓這一輪只有那一句。模型是否一字不改只能在 Mac 上重測。
 */
export function greetingResponse(instructions: string): Record<string, unknown> {
  return { instructions, output_modalities: ["audio"], tool_choice: "none" };
}

/**
 * 瀏覽器實際使用的能力。麥克風與播放都經 src/audio-devices.ts：跟著「聲音輸入／輸出」設定（系統預設時約束與以前相同、
 * 不呼叫 setSinkId）；選定的麥克風找不到時暫用系統預設並顯示字幕。
 */
export function browserRealtimeDeps(exchange: (sdp: string) => Promise<string>): RealtimeDeps {
  return {
    getMicrophone: () => audioDevices.openInput(),
    createPeer: () => new RTCPeerConnection(),
    playRemote(stream) {
      const audio = new Audio();
      void audioDevices.sink(audio);
      const detachVolume = voiceVolume.attach(audio);
      audio.autoplay = true;
      audio.srcObject = stream;
      void audio.play().catch(() => {});
      return () => {
        audio.pause();
        audio.srcObject = null;
        audioDevices.release(audio);
        detachVolume();
      };
    },
    exchange,
  };
}

export function realtimeSupported(): boolean {
  return typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}
