import { parseFramelessEvent, type FramelessEvent } from "../shared/frameless.ts";
import { RESULT_UNKNOWN_TEXT, type ApprovalReport, type FallbackOffer, type HostCall, type LiveCoreEvent, type LiveInputKind, type StopEvidence, type StopReplyTurn } from "../shared/realtime-route.ts";
import type { ApprovalOutcome, ApprovalRequest, CallCloseCode, RealtimeCallbacks, RealtimeDeps, RealtimePhase } from "./realtime.ts";
import { CONNECTING_SPEECH_HINT, EARLY_SPEECH_RMS, EarlySpeech, earlySpeechLogLine } from "./early-speech.ts";
import type { GreetingOnce, RealtimeSession } from "./realtime-session.ts";
import { FallbackOfferError, GREETING_SETTLE_MS } from "./realtime-session.ts";
import { ApprovalQueue, executeRealtimeTool } from "./realtime-tools.ts";
import { CALL_MAX_TEXT, CallGuard } from "./call-guard.ts";
import { isPromptEcho } from "../shared/zh-tw.ts";
import { parsePageEndReason, type PageEndReason } from "../shared/voice-cost.ts";
import { normalizeSpeech } from "./echo.ts";
import { getLocale } from "./i18n.ts";
import { taiwanText } from "./zh-tw.ts";

// ChatGPT 方案路徑（gpt-live-1-codex）的頁面模組。和 RealtimeVoice 用同一份 RealtimeCallbacks（main.ts 建一次）、
// 同一個 ApprovalQueue 與 executeRealtimeTool。差別只在事件的來源：
//  - 模型事件以 frameless 格式在 oai-events 資料通道上到達（parseFramelessEvent）；核心也會轉送 sideband 的逐字稿；
//  - 工具呼叫由核心送來（SSE realtime.host），結果用 POST 交回；
//  - 打字、通知與背景資訊送給核心（POST /api/realtime/input），不寫在資料通道上；
//  - 資料通道上的 delegation.created 一律忽略：核心的 sideband 才是交辦的擁有者。
// 狀態只看裝置與真實事件：麥克風軌道＋peer 已連線＋session.started 才是「聆聽中」；遠端音量才是「回覆中」。

export interface LiveDeps extends Pick<RealtimeDeps, "getMicrophone" | "releaseMicrophone" | "createPeer" | "playRemote"> {
  /** POST /api/realtime/call {sdp, session_id, owner}；核心提議改路徑時丟 FallbackOfferError。 */
  exchange(offerSdp: string): Promise<string>;
  input(kind: LiveInputKind, text: string): Promise<void>;
  hostResult(callId: string, output: Record<string, unknown>): Promise<void>;
  /** POST /api/realtime/approval；失敗時 LiveVoice 會再試一次。 */
  approval(report: ApprovalReport): Promise<void>;
  /** POST /api/realtime/end；reason：費用防護自己結束時的原因（idle、max_duration），交給核心的費用紀錄。 */
  end(reason?: PageEndReason): Promise<void>;
  /** 只收這個工作階段的 SSE realtime.host／realtime.live。回傳取消訂閱。 */
  subscribe(handlers: { host(call: HostCall): void; core(event: LiveCoreEvent): void }): () => void;
  /**
   * 音量（AnalyserNode RMS）：遠端是「回覆中」的證據；F2／F10 起也用來看本機麥克風在連線中與問候送出前是不是有人開口
   * （只比較門檻，不保存、不轉送聲音）。回傳停止。
   */
  watchLevel(stream: MediaStream, onLevel: (rms: number) => void): () => void;
  /** F7：POST /api/realtime/stop-reply：手掌停止，核心把這一輪還沒回來的交辦結果改成不念出的背景（任務照常）。 */
  /** turn：HIST-1 Mac F1 的本機畫面指令，只有這一輪；沒有時是手掌停止。 */
  stopReply?(turn?: StopReplyTurn): Promise<void>;
  /** Esc：這條路徑沒有 response.cancel，只能把本機播放靜音到下一輪。 */
  setMuted(muted: boolean): void;
  /** 說出結束原因（瀏覽器語音合成）。 */
  speak(text: string): void;
  /** 費用防護：macOS App 主視窗：Mac 鎖定或睡眠結束時不念出原因（Mac 前沒有人）；Pi 與瀏覽器照念。 */
  quietPowerEnd?: boolean;
  /** MEM-2：記憶撤銷後的停播回報（POST /api/realtime/stopped）；回傳核心是否採用。 */
  stopped?(evidence: StopEvidence): Promise<boolean>;
  /** MEM-2：播放元素在停播後是不是已暫停（核對用）。 */
  audioPaused?(): boolean;
  /** MEM-2：取消瀏覽器語音合成（speechSynthesis.cancel）。 */
  cancelSpeech?(): void;
  /** MEM-2：記憶事件（狀態、卡片 ID、固定句提示、交辦封鎖）交給主程式顯示；內容由主程式經 IPC 取得。 */
  memoryEvent?(event: Extract<LiveCoreEvent, { kind: "memory" | "memory_card" | "memory_default" | "memory_notice" | "delegate_blocked" | "delegate_card" | "delegated" }>): void;
  /**
   * MEM-2：停播並回報之後：顯示原因、清掉字幕與卡片；rebuild 時主程式開一通新的（只一次）。
   * 只有核心採用了停播回報（accepted）才重建；沒採用時不重建，等核心逾時後的「停止未確認」通知。
   */
  revoked?(message: string, rebuild: boolean, accepted: boolean): void;
}

/** 超過這個 RMS 至少 SPEAKING_ON_MS 算在說話；低於它至少 SPEAKING_OFF_MS 算說完。實際門檻在 George 的家中測試調整並記錄。 */
export const SPEAKING_RMS = 0.02;
export const SPEAKING_ON_MS = 150;
export const SPEAKING_OFF_MS = 600;
/** 本機的道別備援：整句是這些時，念完道別就結束（模型也會交辦 end_conversation）。 */
export const LOCAL_GOODBYES = ["再見", "掰掰", "拜拜", "結束對話"] as const;
const END_GRACE_MS = 1_500;
const END_FALLBACK_MS = 10_000;
const DEDUP_TEXT_MS = 10_000;
/**
 * HIST-1 Mac F1：本機畫面指令之後，播放最多靜音這麼久（毫秒；上限，審查 M2）。平常在這一輪的回覆（第一則助理逐字稿）之後
 * LOCAL_COMMAND_DRAIN_MS 就恢復；使用者再開口、打字、系統通知、之前各輪的交辦結束、記憶卡或確認卡出現時立刻恢復。
 */
export const LOCAL_COMMAND_QUIET_MS = 8_000;
/** 這一輪的回覆逐字稿到了之後，再等這麼久讓它的聲音尾巴播完（靜音中）才恢復。 */
export const LOCAL_COMMAND_DRAIN_MS = 1_500;

/** 逐字稿的來源：資料通道（oai-events）或核心轉送的 sideband。 */
type TranscriptSource = "channel" | "core";

export class LiveVoice implements RealtimeSession {
  private phase: RealtimePhase = "off";
  private peer: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private stopAudio: (() => void) | null = null;
  private stopLevel: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  /** 費用防護：閒置（只算真的使用者一輪）與每通上限（src/call-guard.ts）。 */
  private readonly guard: CallGuard;
  /** 費用防護：這個回覆的助理整句逐字稿已到、聲音還在播：說完時算回覆結束。 */
  private replyFinished = false;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  /** 逐字稿轉台灣繁體用的語言：開始這次通話時固定。 */
  private transcriptLocale: string = getLocale();
  private readonly approvals: ApprovalQueue;
  /** 核心回報正在進行的交辦（真實事件）：「思考中」與閒置暫停。 */
  private readonly delegations = new Set<string>();
  /** 核心送來、頁面還在執行的工具。 */
  private hostCalls = 0;
  private homePending = 0;
  private endRequested = false;
  private speaking = false;
  private levelSince: number | null = null;
  private muted = false;
  /** MEM-2：核心要求暫停（更正、忘記 commit 前）：播放靜音到恢復或通話結束。 */
  private held = false;
  /**
   * HIST-1 Mac F1：本機已執行使用者說的畫面指令：這一輪的模型回答靜音（這條路徑沒有 response.cancel）。
   * text 是那句指令（正規化後），用來分辨晚到的同一句未完成逐字稿與使用者真的又開口。
   */
  private quiet: {
    text: string;
    timer: ReturnType<typeof setTimeout>;
    /** 這一輪（使用者開口之後）才開始的交辦：它們的結果是這一輪的回答，也靜音。 */
    own: Set<string>;
    /** 這一輪的回覆已經到了，正在等聲音尾巴。 */
    draining: boolean;
  } | null = null;
  /** 這一輪使用者開口的時間（speech.started 或第一則未完成的使用者逐字稿）；交辦開始的時間。 */
  private turnStartedAt = 0;
  private userSpeaking = false;
  private readonly delegationStartedAt = new Map<string, number>();
  /** 聆聽中的證據。 */
  private evidence = { mic: false, peer: false, started: false };
  /** 逐字稿去重：資料通道與核心可能各送一次。有 item_id 時依 item_id。 */
  private readonly seenItems = new Set<string>();
  /**
   * 沒有 item_id 時：每個來源各自記下還沒被另一個來源配對到的逐字稿。另一個來源送來同一句、而且還有沒配對的那一份，
   * 才算同一個事件的重複；同一個來源的重複（使用者 10 秒內又說一次「確認執行」）是真的又說了一次。
   */
  private readonly unmatched: Record<TranscriptSource, Map<string, number[]>> = { channel: new Map(), core: new Map() };
  /** 確認卡狀態的回報要先於工具結果到達核心。 */
  private approvalSync: Promise<void> = Promise.resolve();
  /** 看著說話開始的工作階段：進入聆聽後請核心送一句招呼（核心組句，用 session.context.append speakable，同 OpenClaw triggerGreeting）。 */
  private readonly greeting: GreetingOnce | null;
  /** 進入聆聽之後等 GREETING_SETTLE_MS 才送招呼；使用者逐字稿（含未完成的）、打字、收起都會取消。 */
  private greetTimer: ReturnType<typeof setTimeout> | null = null;
  /** 連線中（進入聆聽之前）打的字：連上後合併成一則送出。 */
  private queuedText: string[] = [];
  /** F2／F10：本機麥克風音量的監看（連線中與問候送出前）。 */
  private stopMicLevel: (() => void) | null = null;
  private readonly earlySpeechRms: number;
  fallbackOffer: FallbackOffer | null = null;
  /** 改路徑時還沒送出的連線中打字（openRealtime 交給 API key 的工作階段）。 */
  unsentText: readonly string[] = [];

  constructor(
    private readonly callbacks: RealtimeCallbacks,
    private readonly deps: LiveDeps,
    options: { idleMs: number; maxCallMs?: number; approvalMs?: number; greeting?: GreetingOnce | null; earlySpeechRms?: number },
  ) {
    this.guard = new CallGuard(
      {
        busy: () => this.speaking || this.delegations.size > 0 || this.hostCalls > 0 || this.homePending > 0,
        idle: () => this.close("一段時間沒有說話，即時語音已結束（避免持續使用額度）。", true, "idle"),
        warn: (ms) => this.callbacks.onCallWarning?.(ms),
        max: () => this.close(CALL_MAX_TEXT, true, "max_duration"),
      },
      { idleMs: options.idleMs, maxMs: options.maxCallMs },
    );
    this.earlySpeechRms = options.earlySpeechRms ?? EARLY_SPEECH_RMS;
    this.greeting = options.greeting ?? null;
    // 審查 M2：確認卡（Action Gate）出現時要聽得到模型說明：本機指令的靜音結束。
    const approvalCallbacks: RealtimeCallbacks = Object.assign(Object.create(callbacks) as RealtimeCallbacks, {
      onApprovalPrompt: (request: ApprovalRequest, expiresAt: number) => {
        this.endQuiet();
        callbacks.onApprovalPrompt(request, expiresAt);
      },
    });
    this.approvals = new ApprovalQueue(
      approvalCallbacks,
      {
        generation: () => this.generation,
        notify: (text) => this.notify(text),
        addContext: (text) => this.addContext(text),
        resetIdle: () => this.guard.activity(),
        pendingChanged: (kind, delta) => {
          if (kind === "home") this.homePending = Math.max(0, this.homePending + delta);
        },
        cardChanged: (report) => {
          const generation = this.generation;
          const post = () => (generation === this.generation ? this.deps.approval(report) : undefined);
          // 送不到就再試一次；仍然失敗時，核心會在卡片自己的時限後把它當成已關閉（不會永遠以為卡還開著）。
          this.approvalSync = this.approvalSync
            .then(post)
            .catch(post)
            .catch(() => undefined);
        },
      },
      options.approvalMs ?? 60_000,
    );
  }

  get current(): RealtimePhase {
    return this.phase;
  }

  get on(): boolean {
    return this.phase !== "off";
  }

  get capturing(): boolean {
    return this.on && this.phase !== "connecting";
  }

  get playing(): boolean {
    return this.phase === "speaking";
  }

  get pendingApproval(): ApprovalRequest | null {
    return this.approvals.current;
  }

  setIdleMs(ms: number): void {
    this.guard.setIdleMs(ms);
  }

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

  /** 和 RealtimeVoice.start 一樣：麥克風 → peer → oai-events → offer → 核心 → answer；再加上核心事件與音量。 */
  async start(): Promise<void> {
    if (this.on) return;
    const generation = ++this.generation;
    this.transcriptLocale = getLocale();
    this.fallbackOffer = null;
    this.unsentText = [];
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
      this.evidence.mic = mic.getAudioTracks().some((t) => (t as { readyState?: string }).readyState !== "ended");
      this.unsubscribe = this.deps.subscribe({
        host: (call) => {
          if (generation === this.generation) this.onHostCall(call, generation);
        },
        core: (event) => {
          if (generation === this.generation) this.onCore(event);
        },
      });
      const peer = this.deps.createPeer();
      this.peer = peer;
      peer.ontrack = (e) => {
        if (this.peer !== peer) return;
        this.stopAudio?.();
        this.stopLevel?.();
        this.stopAudio = this.deps.playRemote(e.streams[0]);
        this.stopLevel = this.deps.watchLevel(e.streams[0], (rms) => this.onLevel(rms));
      };
      peer.onconnectionstatechange = () => {
        if (this.peer !== peer) return;
        if (peer.connectionState === "connected") {
          this.evidence.peer = true;
          this.checkListening();
        }
        if (peer.connectionState === "failed" || peer.connectionState === "closed") this.close("即時語音連線中斷。", true);
      };
      for (const track of mic.getAudioTracks()) peer.addTrack(track, mic);
      const channel = peer.createDataChannel("oai-events");
      this.channel = channel;
      channel.onmessage = (e) => {
        if (this.channel !== channel) return;
        let raw: unknown;
        try {
          raw = JSON.parse(String(e.data));
        } catch {
          return;
        }
        const event = parseFramelessEvent(raw);
        if (event) this.handle(event);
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
      if (err instanceof FallbackOfferError && err.offer.fallback) {
        // 核心提議改用 API key：安靜地關掉這次（麥克風也關），由 openRealtime 先說計費通知再開新的。
        this.fallbackOffer = err.offer;
        this.unsentText = this.queuedText.splice(0);
        this.generation++;
        this.teardown();
        this.setPhase("off");
        return;
      }
      const name = (err as { name?: string }).name;
      const reason =
        name === "NotAllowedError" ? "麥克風權限被拒絕，無法使用即時語音。"
        : name === "NotFoundError" ? "找不到可用的麥克風。"
        : err instanceof Error ? err.message : "無法開始即時語音。";
      this.close(reason);
    }
  }

  /** 收起：關閉並請核心結束（sideband 送 session.close）。 */
  stop(): void {
    if (!this.on) return;
    this.generation++;
    this.teardown();
    this.setPhase("off");
    void this.deps.end().catch(() => undefined);
  }

  /** 這條路徑沒有 response.cancel：只把本機播放靜音到下一輪回覆，字幕照實說是靜音、不是打斷。 */
  interrupt(): void {
    if (this.phase !== "speaking") return;
    this.muted = true;
    this.deps.setMuted(true);
    this.callbacks.onToolActivity("已靜音這段回覆");
    this.speaking = false;
    this.setPhase(this.delegations.size ? "thinking" : "listening");
  }

  /**
   * F7：手掌停止（停止回覆）。這條路徑沒有 response.cancel：正在念就和 Esc 一樣把本機播放靜音到這一輪結束；
   * 另外請核心把這一輪還沒回來的交辦結果改成不念出的背景（commentary），所以「我查一下」之後的查詢結果不會再念出。
   * 交辦本身不中止：背景任務照常建立、照常執行；之後的系統通知照常。
   */
  stopReply(): void {
    if (!this.capturing) return;
    if (this.phase === "speaking") this.interrupt();
    void this.deps.stopReply?.().catch(() => undefined);
  }

  /** 打字：先比對確認卡（打「確認執行」照樣有效），再交給核心（核心當成請求處理）。連線中打的先排隊，進入聆聽後送出。打字一律取消還沒送出的招呼。 */
  sendText(text: string): void {
    this.skipGreeting();
    if (!this.on) return;
    if (!this.capturing) {
      this.queuedText.push(text);
      return;
    }
    this.guard.activity();
    this.endQuiet();
    this.approvals.check(text);
    void this.deps.input("user_text", text).catch(() => undefined);
    if (this.phase !== "speaking") this.setPhase("thinking");
  }

  addContext(text: string): void {
    if (!this.capturing) return;
    void this.deps.input("context", text).catch(() => undefined);
  }

  /** 系統通知（任務完成、確認卡的結果）：和 API key 路徑同一句話，經核心送給模型。 */
  notify(text: string): void {
    if (!this.capturing) return;
    // 系統通知（任務完成等）要聽得到：本機指令的靜音到此為止。
    this.endQuiet();
    void this.deps.input("notice", text).catch(() => undefined);
  }

  resolveApproval(approve: boolean, outcome: ApprovalOutcome): void {
    this.approvals.resolve(approve, outcome);
  }

  private checkListening(): void {
    const { mic, peer, started } = this.evidence;
    if (this.phase === "connecting" && mic && peer && started) {
      this.setPhase("listening");
      const queued = this.queuedText.splice(0);
      if (queued.length) this.sendText(queued.join("\n"));
      this.scheduleGreeting();
    }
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

  /** 真的進入聆聽（三項證據都到）之後：還有待送的招呼就等 GREETING_SETTLE_MS，讓已經在說話的使用者先取消它。 */
  private scheduleGreeting(): void {
    if (this.greeting?.state !== "pending" || this.greetTimer) return;
    this.greetTimer = setTimeout(() => {
      this.greetTimer = null;
      this.greetIfPending();
    }, GREETING_SETTLE_MS);
  }

  /**
   * 等待結束：使用者還沒開口、設定還開著，就請核心送一句可念的招呼。頁面只送互動 ID：短句（核心從固定清單挑，例如「George，我在」「早安」）
   * 由核心依問候決策組成並直接送進 sideband，名字不經過頁面。決策期間開口、打字或收起都會取消。
   */
  private greetIfPending(): void {
    if (!this.greeting) return;
    const generation = this.generation;
    void this.greeting.take("live").then((interaction) => {
      if (interaction === null || generation !== this.generation || !this.capturing) return;
      void this.deps.input("greeting", interaction).catch(() => undefined);
    });
  }

  /** 逐字稿：資料通道或核心，哪個先到用哪個，依 item_id（沒有時依來源配對）去重。 */
  private transcript(source: TranscriptSource, role: "user" | "assistant", text: string, final: boolean, itemId: string | null): void {
    // 中文介面：簡體逐字稿轉成台灣繁體（資料通道與核心兩份都轉，去重比對的是轉換後的文字）。
    const clean = taiwanText(text.trim(), this.transcriptLocale);
    if (!clean) return;
    // 使用者先開口（逐字稿是真實的說話證據，同 OpenClaw 只讓真的逐字稿取消招呼）：這次不打招呼。
    if (role === "user") this.skipGreeting();
    if (!final) {
      if (role === "user") {
        // 使用者又開口（不是本機指令那一句晚到的片段）：靜音結束，新的一輪照常念。
        if (this.quiet && !this.quiet.text.includes(normalizeSpeech(clean))) this.endQuiet();
        // 費用防護：未完成的逐字稿不重新倒數（要等完整的一句）。
        this.noteUserStart();
        if (this.phase === "listening") this.setPhase("hearing");
      } else {
        // HIST-1 Mac F1（審查 M3）：助理說到一半的文字（回音判斷用；使用者逐字稿可能比助理的整句先到）。
        // 傳原文：AssistantEcho 累積片段之後整段轉台灣繁體再比對（逐段轉會把切開的詞轉錯）。
        this.callbacks.onAssistantPartial?.(text.trim());
      }
      return;
    }
    const key = itemId ? `${role}:${itemId}` : null;
    if (key) {
      if (this.seenItems.has(key)) return;
      this.seenItems.add(key);
      if (this.seenItems.size > 200) this.seenItems.delete(this.seenItems.values().next().value!);
    } else if (this.isRelayCopy(source, `${role}:${clean}`)) {
      return;
    }
    if (role === "user") {
      // 新的一則使用者話（已去重）：上一個本機指令的靜音到此為止。
      this.endQuiet();
      this.userSpeaking = false;
      this.callbacks.onUserTranscript(clean);
      const local = this.callbacks.onLocalCommand?.(clean) === true;
      this.approvals.check(clean);
      // 費用防護：完整、不是 prompt 回吐的使用者逐字稿才算一輪。
      if (!isPromptEcho(clean)) this.guard.activity();
      if (local) this.quietLocalCommand(clean);
      else if (this.phase === "hearing" || this.phase === "listening") this.setPhase("thinking");
      if (isLocalGoodbye(clean)) this.requestEnd();
      return;
    }
    // HIST-1 Mac F1：本機指令那一輪的模型回覆已靜音：字幕也不顯示（否則畫面上像是回答了兩次）。審查 M2：只有這一輪的回覆；
    // 之後的（等聲音尾巴時又來一則）照常顯示並恢復聲音。這一輪自己的交辦還沒結束時，等它的結果也念完。
    // 費用防護：這個回覆的整句到了：聲音已經停了就馬上算回覆結束，還在說就等說完。
    if (this.speaking) this.replyFinished = true;
    else this.guard.replyDone();
    if (this.quiet === null) this.callbacks.onAssistantTranscript(clean);
    else if (this.quiet.draining) {
      this.endQuiet();
      this.callbacks.onAssistantTranscript(clean);
    } else if (![...this.quiet.own].some((id) => this.delegations.has(id))) this.drainQuiet();
    if (this.muted) {
      this.muted = false;
      this.deps.setMuted(this.held || this.quiet !== null);
    }
    if (!this.speaking && this.phase === "thinking" && !this.delegations.size) this.setPhase("listening");
    if (this.endRequested) this.scheduleEnd(END_GRACE_MS);
  }

  /** 另一個來源已經送過同一句、還沒配對：這份是同一個事件的另一份，配對掉。否則記成這個來源的一份。 */
  private isRelayCopy(source: TranscriptSource, key: string): boolean {
    const now = Date.now();
    const fresh = (list: number[] | undefined) => (list ?? []).filter((at) => now - at < DEDUP_TEXT_MS);
    const other = this.unmatched[source === "channel" ? "core" : "channel"];
    const waiting = fresh(other.get(key));
    if (waiting.length) {
      waiting.shift();
      if (waiting.length) other.set(key, waiting);
      else other.delete(key);
      return true;
    }
    const own = this.unmatched[source];
    own.set(key, [...fresh(own.get(key)), now]);
    if (own.size > 100) own.delete(own.keys().next().value!);
    return false;
  }

  private handle(event: FramelessEvent): void {
    switch (event.kind) {
      case "session.started":
        this.evidence.started = true;
        this.checkListening();
        break;
      case "transcript":
        this.transcript("channel", event.role, event.text, event.final, event.item_id);
        break;
      case "speech.started":
        // F10：上游的開口事件（資料通道有送時）：和 API key 路徑的 speech_started 一樣，這次不打招呼。
        this.skipGreeting();
        this.noteUserStart();
        // HIST-1 Mac F1：使用者又開口：本機指令的靜音結束。費用防護：開口事件不重新倒數（電視、旁人的聲音也會觸發），
        // 上一輪的 credit 也作廢（真的使用者會再有完整逐字稿）。
        this.guard.dropCredit();
        this.replyFinished = false;
        this.endQuiet();
        if (this.phase === "listening") this.setPhase("hearing");
        break;
      case "audio.cleared":
        if (this.speaking) {
          this.speaking = false;
          this.setPhase(this.delegations.size ? "thinking" : "listening");
        }
        if (this.muted) {
          this.muted = false;
          this.deps.setMuted(this.held || this.quiet !== null);
        }
        break;
      case "delegation":
        // 核心的 sideband 處理交辦；頁面看到的這份忽略，不會執行兩次。
        break;
      case "error":
        console.warn("[live]", event.code, event.message);
        break;
    }
  }

  private onCore(event: LiveCoreEvent): void {
    switch (event.kind) {
      case "started":
        this.evidence.started = true;
        this.checkListening();
        break;
      case "transcript":
        this.transcript("core", event.role, event.text, event.final, event.item_id);
        break;
      case "delegation":
        if (event.state === "started") {
          this.delegations.add(event.id);
          this.delegationStartedAt.set(event.id, Date.now());
          if (this.quiet) this.quiet.own.add(event.id);
          if (this.phase === "listening" || this.phase === "hearing") this.setPhase("thinking");
        } else {
          // 審查 M2：之前各輪的交辦結束了：結果要聽得到，靜音結束（這一輪自己的交辦不算，那是這一輪的回答）。
          if (this.quiet && !this.quiet.own.has(event.id)) this.endQuiet();
          this.delegations.delete(event.id);
          this.delegationStartedAt.delete(event.id);
          this.guard.activity();
        }
        break;
      case "tool_unknown":
        this.callbacks.onToolActivity(`${RESULT_UNKNOWN_TEXT}（${event.name === "home_control" ? "家電指令" : "交辦工作"}沒有在時限內回報）`);
        break;
      case "memory":
      case "memory_card":
      case "memory_default":
      case "memory_notice":
      case "delegate_blocked":
      case "delegate_card":
      case "delegated":
        // 審查 M2：核心的記憶確認問句、交辦卡與提示一定要聽得到、看得到：靜音結束（記憶狀態本身不算）。
        if (event.kind !== "memory" && !(event.kind === "memory_card" && !event.open) && !(event.kind === "memory_default" && event.phase !== "proposed")) this.endQuiet();
        this.deps.memoryEvent?.(event);
        break;
      case "hold":
        // 更正或忘記 commit 前：立刻把播放靜音（核心同時停止 append）；commit 失敗才恢復。
        this.held = event.active;
        this.deps.setMuted(event.active || this.muted || this.quiet !== null);
        break;
      case "closed":
        if (event.reason === "memory_revoked") {
          // 記憶撤銷：可靠停播、回報證據；不說出原因（不 speak 舊內容），需要時重建一次。
          void this.revoke(event.message, event.rebuild === true);
          break;
        }
        // sideband 斷線、登入失效、時間到：結束、拆掉 peer、顯示並說出原因。不改路徑。
        // 費用防護：App 主視窗在 Mac 鎖定或睡眠時不念出原因（Mac 前沒有人）；Pi 與瀏覽器、其他原因照舊念出。
        if (event.reason !== "ended" && !(this.deps.quietPowerEnd && (event.reason === "os_lock" || event.reason === "suspend"))) this.deps.speak(event.message);
        this.close(event.message, false);
        break;
    }
  }

  /**
   * MEM-2：記憶撤銷後可靠停播（16 §8）。順序：generation++ → 播放先靜音、暫停、拿掉 srcObject → 停掉每個遠端軌道 →
   * peer.close、channel.close、麥克風軌道停止 → 取消語音合成。核對（audio 已暫停、peer 已關、遠端軌道都 ended）後
   * 把證據與花費毫秒數 POST stopped，再交給主程式（清字幕、重建）。不呼叫 end（核心已經結束這個工作階段）。
   */
  async revoke(message: string, rebuild: boolean): Promise<void> {
    if (!this.on) return;
    const started = Date.now();
    this.generation++;
    this.deps.setMuted(true);
    this.stopAudio?.();
    this.stopAudio = null;
    const peer = this.peer;
    const receivers = peer?.getReceivers?.() ?? [];
    for (const receiver of receivers) receiver.track?.stop();
    // 已經靜音並拆掉播放：teardown 不要再解除靜音。
    this.muted = false;
    this.held = false;
    this.clearQuiet();
    this.teardown();
    this.deps.cancelSpeech?.();
    this.setPhase("off");
    const evidence: StopEvidence = {
      paused: this.deps.audioPaused?.() ?? true,
      peer_closed: !peer || peer.connectionState === "closed",
      tracks_ended: receivers.every((r) => !r.track || r.track.readyState === "ended"),
      ms: Date.now() - started,
    };
    let accepted = false;
    try {
      accepted = (await this.deps.stopped?.(evidence)) === true;
    } catch {
      // 回報送不到：核心在 1.5 秒後強制靜音並停用這條路徑的記憶。
    }
    this.deps.revoked?.(message, rebuild && accepted, accepted);
  }

  /** 核心請頁面執行一個工具：和 API key 路徑同一個 executeRealtimeTool、同一份 callbacks（字幕、腦區、確認卡、任務）。 */
  private onHostCall(call: HostCall, generation: number): void {
    this.hostCalls += 1;
    const post = (output: Record<string, unknown>) => {
      this.hostCalls = Math.max(0, this.hostCalls - 1);
      if (generation !== this.generation) return;
      this.guard.activity();
      // 確認卡的狀態先送到，核心才知道「確認執行」是在回答這張卡。
      void this.approvalSync
        .then(() => (generation === this.generation ? this.deps.hostResult(call.call_id, output) : undefined))
        .catch(() => undefined);
    };
    void executeRealtimeTool(call.name, call.arguments, {
      callbacks: this.callbacks,
      approvals: this.approvals,
      generation,
      stale: (g) => g !== this.generation,
      end: () => {
        this.requestEnd();
        post({ ok: true });
      },
      deliver: post,
    });
  }

  private requestEnd(): void {
    this.endRequested = true;
    this.scheduleEnd(END_FALLBACK_MS);
  }

  /** 念完道別才結束：還在說話就等音量降下來。 */
  private scheduleEnd(ms: number): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = setTimeout(() => {
      if (this.speaking) {
        this.scheduleEnd(END_GRACE_MS);
        return;
      }
      this.close("對話已結束。", true, "goodbye");
    }, ms);
  }

  private onLevel(rms: number): void {
    if (!this.on) return;
    const now = Date.now();
    const loud = rms >= SPEAKING_RMS && !this.muted && this.quiet === null;
    if (loud !== this.speaking) {
      if (this.levelSince === null) this.levelSince = now;
      if (now - this.levelSince >= (loud ? SPEAKING_ON_MS : SPEAKING_OFF_MS)) {
        this.speaking = loud;
        this.levelSince = null;
        if (loud) {
          if (this.phase !== "connecting") this.setPhase("speaking");
        } else {
          // 費用防護：回答真的使用者一輪的回覆，每段說完都重新倒數（長回覆中間的停頓不會讓閒置在回覆中途到期）；
          // 助理的整句逐字稿到了才算這個回覆結束（用掉 credit）。
          if (this.replyFinished) {
            this.replyFinished = false;
            this.guard.replyDone();
          } else this.guard.replyGap();
          if (this.phase === "speaking") this.setPhase(this.delegations.size ? "thinking" : "listening");
        }
      }
    } else {
      this.levelSince = null;
    }
  }

  /**
   * F2／F10：取得麥克風之後看本機音量，直到進入聆聽而且問候不會再送出為止（src/early-speech.ts）。
   * 連線中偵測到開口：取消招呼並提示「還在連線，請稍後再說一次」；就緒之後、問候送出前：只取消招呼。
   */
  private watchEarlySpeech(mic: MediaStream, generation: number): void {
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

  /** ended：核心已經知道（closed 事件）時不用再叫 end。code：費用防護自己結束時的原因，或道別（goodbye，不送核心）。 */
  private close(reason: string, tellCore = true, code?: CallCloseCode): void {
    if (!this.on) return;
    this.generation++;
    this.teardown();
    this.setPhase("off");
    const pageReason = parsePageEndReason(code);
    if (tellCore) void (pageReason ? this.deps.end(pageReason) : this.deps.end()).catch(() => undefined);
    if (code) this.callbacks.onClosed(reason, code);
    else this.callbacks.onClosed(reason);
  }

  private teardown(): void {
    this.guard.stop();
    this.replyFinished = false;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.endRequested = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelGreetTimer();
    this.stopEarlySpeech();
    this.queuedText = [];
    this.channel?.close();
    this.channel = null;
    this.peer?.close();
    this.peer = null;
    for (const track of this.mic?.getTracks() ?? []) track.stop();
    if (this.mic) this.deps.releaseMicrophone?.(this.mic);
    this.mic = null;
    this.stopLevel?.();
    this.stopLevel = null;
    this.stopAudio?.();
    this.stopAudio = null;
    const quiet = this.quiet !== null;
    this.clearQuiet();
    if (this.muted || this.held || quiet) this.deps.setMuted(false);
    this.muted = false;
    this.held = false;
    this.speaking = false;
    this.levelSince = null;
    this.delegations.clear();
    this.delegationStartedAt.clear();
    this.userSpeaking = false;
    this.hostCalls = 0;
    this.homePending = 0;
    this.evidence = { mic: false, peer: false, started: false };
    this.unmatched.channel.clear();
    this.unmatched.core.clear();
    this.approvals.clear();
  }

  /**
   * HIST-1 Mac F1：使用者說的是本機畫面指令（主程式已執行）。這條路徑沒有 response.cancel：把播放靜音到下一輪
   * （使用者再開口、打字、系統通知，或 LOCAL_COMMAND_QUIET_MS 到），模型這一輪念的話聽不到；
   * 另外和手掌停止一樣請核心把這一輪還沒回來的交辦結果改成不念出（核心依 NOUS_PALM_QUIET_DELEGATION）。
   * 模型可能仍會查 get_tasks 或想回答；那些只是沒有聲音（殘餘風險見 docs/validation/history-hist1-mac-2026-10-31.md）。
   */
  private quietLocalCommand(text: string): void {
    this.clearQuiet();
    const timer = setTimeout(() => this.endQuiet(), LOCAL_COMMAND_QUIET_MS);
    // 這一輪開口之後才開始的交辦（逐字稿比交辦晚到時）也算這一輪的。
    const own = new Set([...this.delegationStartedAt].filter(([, at]) => at >= this.turnStartedAt).map(([id]) => id));
    this.quiet = { text: normalizeSpeech(text), timer, own, draining: false };
    this.deps.setMuted(true);
    if (this.speaking) {
      this.speaking = false;
      this.levelSince = null;
    }
    if (this.phase === "speaking" || this.phase === "thinking" || this.phase === "hearing") this.setPhase(this.delegations.size ? "thinking" : "listening");
    console.info("[live] 本機畫面指令：這一輪的回覆靜音");
    void this.deps.stopReply?.({ scope: "turn", response_id: null }).catch(() => undefined);
  }

  /** 這一句使用者話的開始（同一句只記第一次）。 */
  private noteUserStart(): void {
    if (this.userSpeaking) return;
    this.userSpeaking = true;
    this.turnStartedAt = Date.now();
  }

  /** 這一輪的回覆到了：再等 LOCAL_COMMAND_DRAIN_MS 讓聲音尾巴在靜音中播完，然後恢復。 */
  private drainQuiet(): void {
    if (!this.quiet || this.quiet.draining) return;
    this.quiet.draining = true;
    clearTimeout(this.quiet.timer);
    this.quiet.timer = setTimeout(() => this.endQuiet(), LOCAL_COMMAND_DRAIN_MS);
  }

  /** 本機指令的靜音結束（沒有在靜音時什麼都不做）。 */
  private endQuiet(): void {
    if (!this.quiet) return;
    this.clearQuiet();
    if (this.on) this.deps.setMuted(this.held || this.muted);
  }

  private clearQuiet(): void {
    if (this.quiet) clearTimeout(this.quiet.timer);
    this.quiet = null;
  }

  private setPhase(phase: RealtimePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.callbacks.onPhase(phase);
  }
}

/**
 * MEM-2：頁面已經不在這通通話上（例如同時按了結束、或已經拆掉）時收到的 closed{memory_revoked}：仍要回報停播，
 * 否則核心會把它當成停播未確認而停用整條路徑。peer 與遠端軌道已經在結束時拆掉；播放是否暫停由頁面的播放元素決定。
 * 回傳要送的回報（ticket 與證據），或 null（不是這種情況、或不認得這個工作階段）。
 */
export function orphanStopReport(
  event: { session_id: string; event: LiveCoreEvent },
  current: string | null,
  tickets: ReadonlyMap<string, { session_id: string; owner: string }>,
  audioPaused: boolean,
): { ticket: { session_id: string; owner: string }; evidence: StopEvidence } | null {
  if (event.event.kind !== "closed" || event.event.reason !== "memory_revoked" || event.session_id === current) return null;
  const ticket = tickets.get(event.session_id);
  if (!ticket) return null;
  return { ticket, evidence: { paused: audioPaused, peer_closed: true, tracks_ended: true, ms: 0 } };
}

export function isLocalGoodbye(text: string): boolean {
  const t = text.replace(/[\s，。、！？!?,.「」『』"'～~]/g, "");
  return (LOCAL_GOODBYES as readonly string[]).includes(t);
}

/** 瀏覽器實際使用的遠端音量量測（AnalyserNode RMS，每 50 毫秒）。 */
export function browserWatchLevel(stream: MediaStream, onLevel: (rms: number) => void): () => void {
  const AudioCtx = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!AudioCtx) return () => {};
  const ctx = new AudioCtx();
  // 有些情況（沒有使用者手勢、背景視窗）AudioContext 一開始是 suspended，量不到音量：明確 resume。
  void ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const buffer = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (const v of buffer) sum += v * v;
    onLevel(Math.sqrt(sum / buffer.length));
  }, 50);
  return () => {
    clearInterval(timer);
    source.disconnect();
    void ctx.close().catch(() => undefined);
  };
}
