import type { Locale } from "../shared/i18n.mjs";
import { exactApproval } from "../shared/approval.ts";
import { HOST_TOOL_NAMES, RESULT_UNKNOWN_TEXT, SIDE_EFFECT_TOOLS, type HostToolName } from "../shared/realtime-route.ts";
import type { Task } from "../shared/types.ts";
import { CodexError, type CodexInputItem, type CodexResponses, type CodexToolSpec, type FunctionToolSpec } from "./codex-responses.ts";
import { buildRealtimeTools, realtimeToolRules, SCREENLESS_RECALL_NAME_RULE, taskLines, withPage, type RealtimeCapabilities } from "./realtime.ts";
import { delegatePolicy, DELEGATE_ONCE_OUTPUT, exactVoiceConfirm, MAX_RECALLS, type VoiceDelegatePort } from "./memory/live.ts";
import { parseDuckMemoryText } from "./memory/duck-parse.ts";
import { DUCK_SENTENCES } from "./memory/duck-voice.ts";
import { HOST_TIMEOUT_MS, HostGone, type ApprovalSnapshot, type LiveCallerMemory, type ToolHost } from "./realtime-contracts.ts";
import { fromWireName } from "../shared/integrations.ts";
import { toModelOutput, type IntegrationDispatcher } from "./integrations/dispatcher.ts";
import { todayLine } from "./local-date.ts";

// gpt-live-1-codex 不能呼叫函式；它把使用者的請求用文字交辦（delegation.created）。
// LiveToolCaller 用同一個 Codex 登入的 Codex Responses，把這段文字變成 API key 路徑的語音模型會做的
// 同一組函式呼叫，並且每個呼叫都交給同一個執行器（頁面，經 ToolHost）。它是 live 路徑上
// 「內建函式呼叫」的替代品：不是第二個執行器，也不是第二個背景 agent（背景工作仍是 TaskRunner，經 delegate_task）。

export interface TranscriptTurn {
  role: "user" | "assistant";
  text: string;
  /** 看著說話的開場問候（核心送出、模型念出的那一則）：交辦時不附給 Codex（可能含家人的名字，ADR-0001 §2.4.1）。 */
  greeting?: true;
}

export interface DelegationRequest {
  id: string;
  /** delegation.created 的內容，或使用者打的字。 */
  text: string;
  source: "voice" | "typed";
  /** sideband 回報的最近幾輪逐字稿（由舊到新）。 */
  transcript: readonly TranscriptTurn[];
  /**
   * 交辦「排進佇列時」的確認卡狀態與時間（不是輪到它執行時）：前一個交辦跑了很久，
   * 「確認執行」仍依使用者說出它的那一刻判斷。沒有時用執行當下的狀態。
   */
  approval?: ApprovalSnapshot;
  at?: number;
  /**
   * MEM-2：觸發這次交辦的使用者原句（打字：打的字；語音：交辦送到之前 sideband 最近一則還沒對應過交辦的使用者 final 逐字稿）。
   * 帶記憶的通話交辦被封鎖時，交辦卡的標題用它；找不到時是 null（不出卡、請使用者再說一次完整的要求）。
   */
  userText?: string | null;
}

/** 給 log 與驗證用。腦區只由頁面的執行器依實際執行的工具亮起。 */
export interface ExecutedTool {
  /** 頁面工具，或 AIL-1 的整合工具（app__<service>__<action>，由核心執行）。 */
  name: HostToolName | string;
  ok: boolean;
  ms: number;
}

/**
 * 交回語音模型的內容。每個交辦都以一則 speakable 結束（同 OpenClaw realtime-quicksilver-delegation-controller.ts
 * runDelegation：成功、失敗都用 speakable 送回該交辦 ID），模型才會把這次交辦說完。
 */
export type DelegationResult =
  | { ok: true; channel: "speakable"; text: string; tools: ExecutedTool[]; ended?: true }
  /** DUCK-MEM-8：只有鴨子的記憶指令用：核心自己會念結果，這個交辦安靜結束，不和核心搶著說話。 */
  | { ok: true; channel: "commentary"; text: string; tools: ExecutedTool[]; ended?: undefined }
  | { ok: false; channel: "speakable"; text: string; reason: "timeout" | "usage_limit" | "auth" | "upstream" | "unknown" | "closed"; tools: ExecutedTool[] };

export const CALLER_LIMITS = {
  /** 每次交辦的模型輪數：呼叫 → 結果 →（第二個呼叫，例如「開冷氣 26 度」＝power 再 ac_temperature）→ 最後的話。 */
  maxTurns: 3,
  turnTimeoutMs: 20_000,
  /** 每次交辦最多幾個工具呼叫（家電指令一個一個來，最多兩個）。 */
  maxHostCalls: 2,
  /** 送回結果（appends）的餘裕。 */
  marginMs: 3_000,
} as const;

/** 最慢的工具等待時間。 */
export const MAX_HOST_TIMEOUT_MS = Math.max(...Object.values(HOST_TIMEOUT_MS));

/**
 * 每次交辦的上限，由常數推導（tests/live-tool-caller.test.ts 用常數重算，不是寫死的數字）：
 * maxTurns × turnTimeoutMs ＋ maxHostCalls × 最慢的工具等待 ＋ 餘裕
 * ＝ 3 × 20 000 ＋ 2 × 62 000 ＋ 3 000 ＝ 187 000 ms。
 */
export const DELEGATION_BUDGET_MS = CALLER_LIMITS.maxTurns * CALLER_LIMITS.turnTimeoutMs + CALLER_LIMITS.maxHostCalls * MAX_HOST_TIMEOUT_MS + CALLER_LIMITS.marginMs;

/** 看東西的工具（server/duck/see/see.ts 的 SEE_TOOL.see）在模型工具表裡的名稱。 */
const SEE_WIRE_NAME = "app__duck__see";

/** 確認卡結束後多久內，「確認執行／取消」的交辦算是在回答那張卡。 */
export const APPROVAL_WINDOW_MS = 8_000;

/** 交給頁面執行的工具：shared/realtime-route.ts 的單一名單（只用在 includes，順序沒有作用）。 */
const HOST_TOOLS: readonly HostToolName[] = HOST_TOOL_NAMES;

/**
 * 工具表：buildRealtimeTools(caps) 去掉 MCP（MCP 在 ChatGPT 方案路徑不可用）。名稱、說明、參數都和 API key 路徑相同：
 * 同一份 server/realtime.ts。
 */
export function liveCallerTools(caps: RealtimeCapabilities, locale: Locale = "zh-TW"): CodexToolSpec[] {
  return buildRealtimeTools({ ...caps, mcp: [] }, locale)
    .filter((tool) => tool.type === "function")
    .map((tool) => {
      const t = tool as unknown as FunctionToolSpec;
      return { type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: false } satisfies FunctionToolSpec;
    });
}

/** DUCK-MEM-9：核心的問句可能比交辦早一點送出。 */
const CORE_SPOKE_BEFORE_MS = 3_000;
/** DUCK-MEM-8：鴨子沒有畫面，取代「由畫面確認卡處理」那一句（使用者 2027-01-01 實測：鴨子叫他看畫面上的確認卡）。 */
export const SCREENLESS_CALLER_MEMORY_RULE = "保存、更正與忘記記憶由 Nous 核心處理，核心會自己問使用者、自己說結果；你沒有寫入記憶的工具，不能說已記住或已忘記，也不要請使用者說確認詞。使用者問你記不記得什麼，或問他以前說過的事（例如他喜歡什麼）時，先呼叫 recall_memory，照查到的回答；查不到就說沒有查到。";
/** DUCK-MEM-8：放在最後，蓋過前面共用規則裡提到畫面的地方。 */
export const SCREENLESS_CALLER_RULE = "使用者現在是對著一隻沒有螢幕的鴨子說話：不要叫他看畫面、按按鈕或看確認卡；前面的規則提到畫面時，改成直接用說的。";

/** 說明：工具執行層的開頭 ＋ realtimeToolRules(caps)（API key 路徑語音模型拿到的同一段文字）＋ 回覆約定 ＋ 任務 ＋ 日期。 */
export function buildCallerInstructions(caps: RealtimeCapabilities, tasks: Iterable<Task>, now: Date, locale: Locale = "zh-TW"): string {
  const list = taskLines(tasks);
  return [
    "你是 Nous 的工具執行層。即時語音模型沒有工具，會把使用者的請求交給你；你用工具完成，你最後一則訊息會交給語音模型用口語轉述給使用者。",
    ...realtimeToolRules({ ...caps, mcp: [] }),
    "外部服務（MCP）在這條路徑不能用；使用者要求時照實說，需要時請他到設定（macOS App：選單列「即時語音」）把路徑切換到 API key。",
    locale === "en" ? "Final response: one to three sentences in English, reporting only facts returned by tools. Do not mention tool names or JSON." : "最後一則訊息：一到三句繁體中文（台灣用語），只講工具回傳的事實；不要提工具名稱或 JSON。",
    ...(caps.webSearch ? [locale === "en"
      ? "Exception for web search results: the final response may list the numbered titles (first…, second…, third…) and ask which one, or read the points returned by show_search_result in order, one short sentence per point starting with the point's own words, numbers verbatim; at most six short sentences."
      : "查詢結果例外：最後一則訊息可以列出編號標題（第一則…第二則…第三則…）並問要看哪一則，或依序念 show_search_result 回傳的 points（每點一句、用那一點開頭的字開始、數字照原文），最多六句短句。"] : []),
    "沒有呼叫工具就不能說做好了；工具失敗照實說；工具回傳 status 是 unknown 時只能說「結果不明，請確認」。",
    ...(caps.memory ? [caps.screenlessMemory ? SCREENLESS_CALLER_MEMORY_RULE : "保存、更正與忘記記憶由畫面確認卡或使用者說出的確認詞處理；你沒有寫入記憶的工具，不能說已記住或已忘記。"] : []),
    ...(caps.memory && caps.screenlessMemory ? [SCREENLESS_RECALL_NAME_RULE] : []),
    caps.screenlessMemory ? "needs_confirmation：說要對哪台設備做什麼，請使用者說「確認執行」；你不能確認。" : "needs_confirmation：說要對哪台設備做什麼，請使用者按畫面上的確認卡或說「確認執行」；你不能確認。",
    "一般聊天或不需要工具的問題，直接簡短回答，不要呼叫工具。",
    "使用者要結束對話時呼叫 end_conversation，最後一則訊息寫一句道別。",
    ...(caps.screenlessMemory ? [SCREENLESS_CALLER_RULE] : []),
    todayLine(now),
    list.length ? `目前的任務：\n${list.join("\n")}` : "目前沒有交辦的任務。",
  ].join("\n");
}

/**
 * 確認語句的交辦（純函式）。只在「整句就是確認或取消」（exactApproval，錨定比對）而且確認卡開著、
 * 或在 APPROVAL_WINDOW_MS 內剛被使用者回答時才攔下；模型與工具都不會被呼叫，所以 agent 沒辦法替使用者確認：
 * - 確認卡剛被回答：這句話就是那張卡的答案（畫面已處理），不重做工具；
 * - 確認卡還開著（交辦比頁面的事件先到）：答案仍只由畫面處理；
 * - 其他情況（沒有卡、句子裡還有別的請求，例如「停止播放音樂」「不用開燈，查一下客廳溫度」）：null，照一般請求交給 Codex。
 * 攔下時回 speakable：每個交辦都要有一句可以說出的結尾。
 */
export function approvalGuard(text: string, approval: ApprovalSnapshot, now: number, screenless = false): DelegationResult | null {
  if (!exactApproval(text)) return null;
  if (approval.resolvedAt !== null && now - approval.resolvedAt <= APPROVAL_WINDOW_MS) {
    return { ok: true, channel: "speakable", text: screenless ? "已經收到你的回答，結果會另外通知。" : "畫面已經收到你對確認卡的回答，結果會另外通知。", tools: [] };
  }
  if (approval.open) {
    return { ok: true, channel: "speakable", text: screenless ? "已經收到你的回答，由 Nous 核心處理，結果會另外通知。" : "確認卡的答案由畫面處理，結果會另外通知；我不能替你確認。", tools: [] };
  }
  return null;
}

/** MEM-2：這通 live 通話的記憶接口；S7（2026-11-10）起定義在 server/realtime-contracts.ts，這裡照舊 re-export。 */
export type { LiveCallerMemory };

/** recall_memory 每次交辦最多呼叫幾次（每次都受 8 筆、4 KB 限制；MEM-3 起定義在 server/memory/live.ts，API key 路徑每一輪也用它）。 */
export { MAX_RECALLS };

/** 記憶確認詞的交辦：核心的語音確認已經處理（server/memory/live.ts），不交給 Codex，也不能由模型替使用者確認。 */
export function memoryConfirmGuard(text: string): DelegationResult | null {
  if (exactVoiceConfirm(text) === null) return null;
  return { ok: true, channel: "speakable", text: "記憶的確認由 Nous 核心處理，結果會另外通知。", tools: [] };
}

/**
 * DUCK-MEM-8：鴨子上的記憶指令（「請記住…」）與確認詞。核心從使用者逐字稿處理，而且一定會自己念（問句、已記住，或沒有記住的原因），
 * 這裡不再交給模型，也不另外出聲：原本兩邊同時說話，蓋過確認問句。只攔核心一定會出聲的種類；更正與忘記找不到目標時核心當成一般的話，
 * 不攔。沒有記憶規則的通話（memory 是 null）不走這裡。
 */
export function screenlessMemoryGuard(text: string): DelegationResult | null {
  const quiet: DelegationResult = { ok: true, channel: "commentary", text: "這句是記憶指令，Nous 核心會處理，並用「（記憶確認）」開頭的內容告訴你要說什麼；在那之前不要說話。", tools: [] };
  if (exactVoiceConfirm(text) !== null) return quiet;
  const segments = parseDuckMemoryText(text);
  return segments.length > 0 && segments.every((s) => s.op === "remember" || s.op === "rejected" || s.op === "unclear") ? quiet : null;
}

export interface LiveToolCallerOptions {
  locale?: Locale;
  /** MEM-2：只有 caps().memory 為 true 時才會用到。 */
  memory?: LiveCallerMemory;
  /**
   * MEM-4b：受保護的語音交辦（task 與 live 都放行、記憶開著時才有；不需要 codex 同意，不影響說明與工具表）。
   * 有它時 delegate_task 先交給核心：protected 不呼叫頁面、只交回固定句；run 照舊經頁面；card 出原句卡。
   */
  voice?: VoiceDelegatePort;
  responses: Pick<CodexResponses, "turn">;
  caps: () => RealtimeCapabilities;
  host: ToolHost;
  tasks: () => Task[];
  approval: () => ApprovalSnapshot;
  now?: () => number;
  log?: (line: string) => void;
  /**
   * AIL-1：整合層（NOUS_AIL=on 才有）。app__ 開頭的工具在核心由 Dispatcher 執行（不經頁面），和頁面工具共用 maxHostCalls 上限；
   * 工具時限不超過 60 秒（< MAX_HOST_TIMEOUT_MS），所以 DELEGATION_BUDGET_MS 不變。
   */
  integrations?: { dispatcher: IntegrationDispatcher; sessionId: string; page?: string };
}

export class LiveToolCaller {
  private readonly now: () => number;

  constructor(private readonly options: LiveToolCallerOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * 1. 確認語句先過 approvalGuard。
   * 2. 最多 maxTurns 輪：responses.turn → 依序執行每個呼叫（host.call）→ function_call_output；最多 maxHostCalls 個呼叫。
   * 3. 最後的文字 → speakable。
   * 4. 超過 DELEGATION_BUDGET_MS：「沒有完成：處理超過時間」；當時有副作用的工具還沒回報 → 「結果不明，請確認」。
   *    用量上限、登入失效照實說；工具逾時以工具自己的輸出交給模型（不會變成成功）。
   */
  async run(request: DelegationRequest, signal: AbortSignal): Promise<DelegationResult> {
    const screenless = this.options.caps().screenlessMemory === true;
    const guarded = approvalGuard(request.text, request.approval ?? this.options.approval(), request.at ?? this.now(), screenless) ?? (this.options.memory ? (screenless ? screenlessMemoryGuard(request.text) : memoryConfirmGuard(request.text)) : null);
    // DUCK-MEM-9：安靜結束的前提是核心真的出了聲。逐字稿和交辦的文字不一樣、核心沒認出來時，照實說沒有記住，不留白。
    if (guarded?.channel === "commentary" && exactVoiceConfirm(request.text) === null && this.options.memory?.coreSpoke
      && !(await this.options.memory.coreSpoke((request.at ?? this.now()) - CORE_SPOKE_BEFORE_MS, signal)) && !signal.aborted) {
      return { ok: true, channel: "speakable", text: DUCK_SENTENCES.unclear, tools: [] };
    }
    if (guarded) return guarded;
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), DELEGATION_BUDGET_MS);
    const combined = AbortSignal.any([signal, budget.signal]);
    const tools: ExecutedTool[] = [];
    /** 已經執行的工具與它們的輸出：模型來不及轉述時，照這些輸出說（不把已知的結果說成沒做或不明）。 */
    const executed: { name: string; output: Record<string, unknown> }[] = [];
    /** 有副作用的工具已送出、還沒有確定的結果（等待中或 status unknown）：之後的失敗只能說「結果不明」，不能說失敗。 */
    const unsettled = new Set<string>();
    const done = () => summarizeOutputs(executed);
    /** 失敗的話；之前已經有確定的工具結果時，先說那些結果。 */
    const failed = (text: string) => (executed.length ? `已經執行：${done()}。不過${text}` : text);
    try {
      // DUCK-8：工具表只列這通的頁面能用的整合工具（Dispatcher 執行時也會再擋一次）。
      const caps = withPage({ ...this.options.caps(), memory: !!this.options.memory && !!this.options.caps().memory }, this.options.integrations?.page);
      const memory = caps.memory ? this.options.memory! : null;
      const instructions = buildCallerInstructions(caps, this.options.tasks(), new Date(this.now()), this.options.locale);
      const specs = liveCallerTools(caps, this.options.locale);
      const allowed = new Set(specs.map((s) => (s.type === "function" ? s.name : "")));
      const input: CodexInputItem[] = [{ role: "user", content: requestText(request) }];
      let hostCalls = 0;
      let recalls = 0;
      let ended = false;
      /** MEM-4b：這次交辦已經由核心處理過一次 delegate_task（第二次回 delegate_once）。 */
      let voiceDelegated = false;
      for (let turn = 0; turn < CALLER_LIMITS.maxTurns; turn++) {
        const result = await untilAborted(this.options.responses.turn({ instructions, input, tools: specs, signal: combined }), combined);
        this.options.log?.(`即時語音（ChatGPT 方案）：交辦第 ${turn + 1} 輪（${result.model}）${result.calls.length ? `要呼叫 ${result.calls.map((c) => c.name).join("、")}` : "直接回答，沒有呼叫工具"}`);
        if (!result.calls.length) {
          // AIL-1：整合工具沒有 confirmed、模型又沒有說話時，不能說「處理好了」：照工具的固定句說（只限整合工具，頁面工具的行為不變）。
          if (!result.text && executed.some((e) => fromWireName(e.name) && e.output.status !== "confirmed")) {
            const unknown = executed.some((e) => e.output.status === "unknown");
            return { ok: false, channel: "speakable", text: `${done()}。`, reason: unknown ? "unknown" : "upstream", tools };
          }
          // ADR-0004：這次看東西沒有成功時，不用模型自己寫的話（最近的對話裡可能有上一張的描述），只說工具的固定句。
          const look = executed.findLast((e) => e.name === SEE_WIRE_NAME);
          if (look && look.output.status !== "confirmed") {
            const fixed = `${done()}。`;
            return ended ? { ok: true, channel: "speakable", text: fixed, tools, ended: true } : { ok: false, channel: "speakable", text: fixed, reason: look.output.status === "unknown" ? "unknown" : "upstream", tools };
          }
          const text = result.text || (tools.length ? "處理好了，但沒有可以轉述的結果。" : "我沒有聽懂，請再說一次。");
          return ended ? { ok: true, channel: "speakable", text, tools, ended: true } : { ok: true, channel: "speakable", text, tools };
        }
        input.push(...result.replay);
        for (const call of result.calls) {
          let output: Record<string, unknown>;
          const name = call.name as HostToolName;
          // MEM-4b：delegate_task 先交給核心（受保護交辦）；null＝照舊經頁面交辦。同一次交辦的第二次一律 delegate_once。
          const voiceOut = name === "delegate_task" && this.options.voice && allowed.has(name)
            ? (voiceDelegated ? { ...DELEGATE_ONCE_OUTPUT } : await this.voiceDelegate(call.arguments, request, combined))
            : null;
          if (call.name === "recall_memory" && memory && allowed.has("recall_memory")) {
            // 核心工具（不經頁面）：唯讀，結果經 lease.deliver；撤銷後回 ok:false，不交付舊內容。
            if (recalls >= MAX_RECALLS) output = { ok: false, error: `這次交辦查記憶的次數已達上限（${MAX_RECALLS} 次）。` };
            else {
              recalls++;
              let query = "";
              try {
                const parsed = JSON.parse(call.arguments || "{}") as { query?: unknown };
                query = typeof parsed.query === "string" ? parsed.query : "";
              } catch {
                // 參數不是 JSON：用空查詢（只有釘選的）
              }
              output = await untilAborted(memory.recall(query, combined), combined);
              this.options.log?.(`即時語音（ChatGPT 方案）：recall_memory ${output.ok === false ? "沒有取用" : "完成"}`);
            }
          } else if (voiceOut) {
            // MEM-4b：核心已處理（受保護交辦、原句卡或 delegate_once）；不呼叫頁面。模型的描述只記字數。
            output = voiceOut;
            voiceDelegated = true;
          } else if (name === "delegate_task" && memory && allowed.has(name) && !this.options.voice && !delegatePolicy("live", memory.blocked(), null).run) {
            // 這通通話帶著記憶：交辦改成問使用者（16 §9、M15；政策集中在 server/memory/live.ts delegatePolicy），不呼叫頁面、TaskStore 不新增。
            const decision = delegatePolicy("live", true, request.userText ?? null, caps.screenlessMemory === true);
            const title = decision.run ? null : decision.title;
            memory.delegateBlocked(title);
            output = decision.run ? { ok: false } : decision.output;
            this.options.log?.("即時語音（ChatGPT 方案）：交辦被封鎖（這通用到記憶），改成畫面上的交辦卡");
          } else if (this.options.integrations && fromWireName(call.name) && allowed.has(call.name)) {
            // AIL-1：整合工具在核心執行（不經頁面）。逾時或中止由 Dispatcher 回 unknown；有副作用的工具結果不明時整次交辦照「結果不明」處理。
            if (hostCalls >= CALLER_LIMITS.maxHostCalls) {
              output = { ok: false, error: `這次交辦的工具呼叫已達上限（${CALLER_LIMITS.maxHostCalls} 次），沒有執行；請使用者再說一次。` };
            } else {
              hostCalls++;
              const { dispatcher, sessionId, page } = this.options.integrations;
              const started = this.now();
              const key = `${hostCalls}:${call.call_id}`;
              const sideEffect = dispatcher.effectOf(call.name) !== "read";
              if (sideEffect) unsettled.add(key);
              output = toModelOutput(await untilAborted(dispatcher.execute({ tool: call.name, args: call.arguments, route: "live", actor: "agent", sessionId, signal: combined, ...(page ? { page } : {}) }), combined));
              if (output.status !== "unknown") unsettled.delete(key);
              executed.push({ name: call.name, output });
              tools.push({ name: call.name, ok: output.ok === true, ms: this.now() - started });
              this.options.log?.(`即時語音（ChatGPT 方案）：整合工具 ${call.name} → ${String(output.status)}`);
            }
          } else if (!HOST_TOOLS.includes(name) || !allowed.has(name)) {
            output = { ok: false, error: `這條路徑沒有這個工具：${call.name}` };
          } else if (hostCalls >= CALLER_LIMITS.maxHostCalls) {
            output = { ok: false, error: `這次交辦的工具呼叫已達上限（${CALLER_LIMITS.maxHostCalls} 次），沒有執行；請使用者再說一次。` };
          } else {
            hostCalls++;
            let args: Record<string, unknown> = {};
            try {
              const parsed = JSON.parse(call.arguments || "{}") as unknown;
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
            } catch {
              // 參數不是 JSON：交給執行器照常回報缺少參數
            }
            const started = this.now();
            const key = `${hostCalls}:${call.call_id}`;
            if (SIDE_EFFECT_TOOLS.includes(name)) unsettled.add(key);
            output = await untilAborted(this.options.host.call(name, args, combined), combined);
            // 確定的結果（成功、失敗、需要確認…）就不再是「不明」；只有 status unknown 仍然不明。
            if (output.status !== "unknown") unsettled.delete(key);
            executed.push({ name, output });
            tools.push({ name, ok: output.ok !== false, ms: this.now() - started });
            this.options.log?.(`即時語音（ChatGPT 方案）：工具 ${name} ${output.status === "unknown" ? "結果不明" : output.ok === false ? "失敗" : "完成"}`);
            if (name === "end_conversation") ended = true;
          }
          input.push({ type: "function_call_output", call_id: call.call_id, output: JSON.stringify(output) });
        }
      }
      // 輪數用完、模型沒有說最後一句：照已經執行的工具輸出說，已知的結果不說成沒做或不明。
      if (unsettled.size) return { ok: false, channel: "speakable", text: `${RESULT_UNKNOWN_TEXT}。${executed.length ? `已經回報的結果：${done()}。` : ""}`, reason: "unknown", tools };
      // AIL-1：整合工具沒有 confirmed 時不算成功（頁面工具照舊）。
      if (executed.some((e) => fromWireName(e.name) && e.output.status !== "confirmed")) return { ok: false, channel: "speakable", text: `${done()}。`, reason: "upstream", tools };
      if (executed.length) return { ok: true, channel: "speakable", text: `${done()}。`, tools, ...(ended ? { ended: true as const } : {}) };
      return { ok: false, channel: "speakable", text: "沒有完成：處理步驟超過上限，請再說一次。", reason: "upstream", tools };
    } catch (err) {
      if (signal.aborted) return { ok: false, channel: "speakable", text: "即時語音已結束，這次交辦沒有完成。", reason: "closed", tools };
      const sideEffectUnsettled = unsettled.size > 0;
      if (budget.signal.aborted || (err instanceof CodexError && err.failure.kind === "aborted")) {
        if (sideEffectUnsettled) return { ok: false, channel: "speakable", text: `${RESULT_UNKNOWN_TEXT}。`, reason: "unknown", tools };
        return { ok: false, channel: "speakable", text: failed(`沒有完成：處理超過時間（${Math.round(DELEGATION_BUDGET_MS / 1000)} 秒）。`), reason: "timeout", tools };
      }
      if (err instanceof HostGone) return { ok: false, channel: "speakable", text: sideEffectUnsettled ? `${RESULT_UNKNOWN_TEXT}。` : failed("沒有完成：畫面已離開。"), reason: sideEffectUnsettled ? "unknown" : "closed", tools };
      if (err instanceof CodexError) {
        const failure = err.failure;
        this.options.log?.(`即時語音（ChatGPT 方案）：交辦呼叫 Codex 失敗（${failure.kind}${"status" in failure ? ` ${String(failure.status)}` : ""}）：${err.message}`);
        // 有副作用的指令已經送出、結果不明：不管之後哪裡失敗，都不能說沒做。
        if (sideEffectUnsettled) return { ok: false, channel: "speakable", text: `${RESULT_UNKNOWN_TEXT}。`, reason: "unknown", tools };
        if (failure.kind === "usage_limit") return { ok: false, channel: "speakable", text: failed(`沒有完成：${err.message}。`), reason: "usage_limit", tools };
        if (failure.kind === "auth") return { ok: false, channel: "speakable", text: failed("沒有完成：ChatGPT 方案登入已失效，請重新登入。"), reason: "auth", tools };
        return { ok: false, channel: "speakable", text: failed(`沒有完成：${err.message}`), reason: failure.kind === "timeout" ? "timeout" : "upstream", tools };
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * MEM-4b：delegate_task 先交給核心的語音交辦。回傳 null＝照舊經頁面交辦（run）；否則是要交回模型的輸出
   * （protected 的固定句、原句卡的 delegate_blocked 或 delegate_once）。打字觸發的交辦沒有語音原句（卡片標題用打的字）。
   */
  private async voiceDelegate(args: string, request: DelegationRequest, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    const outcome = await untilAborted(this.options.voice!.delegate({ args, arrivedAt: request.at ?? this.now(), ...(request.source === "typed" ? { itemId: null, fallbackTitle: request.text } : {}) }), signal);
    this.options.log?.(`即時語音（ChatGPT 方案）：交辦由核心處理（${outcome.kind}）`);
    return outcome.kind === "run" ? null : outcome.output;
  }
}

/** 工具輸出的一句話摘要（只用工具自己回傳的文字，不加油添醋）。 */
export function summarizeOutputs(executed: readonly { name: string; output: Record<string, unknown> }[]): string {
  return executed
    .map(({ name, output }) => {
      const say = (key: string) => (typeof output[key] === "string" && (output[key] as string).trim() ? (output[key] as string).trim().replace(/[。.]+$/, "") : null);
      if (output.status === "unknown") return RESULT_UNKNOWN_TEXT;
      // AIL-1：整合工具的 message 已經依 status 寫好（unconfirmed 的 ok 是 false，但不是「沒有成功」）。
      if (fromWireName(name)) return say("message") ?? `${name}：${String(output.status)}`;
      if (output.ok === false) return `沒有成功：${say("error") ?? say("message") ?? name}`;
      return say("message") ?? say("answer") ?? `${name} 已執行`;
    })
    .join("；");
}

/** 上限一到就不再等（即使下層沒有回應中止訊號）。 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** 交辦給 Codex 的請求文字：最近 8 則逐字稿（不含開場問候那一則；使用者自己說的話照樣保留）＋這次的請求。 */
export function requestText(request: DelegationRequest): string {
  const recent = request.transcript.filter((t) => !t.greeting).slice(-8).map((t) => `${t.role === "user" ? "使用者" : "Nous"}：${t.text}`);
  return [
    ...(recent.length ? ["最近的對話（裝置回報的逐字稿）：", ...recent, ""] : []),
    request.source === "typed" ? `使用者打字：${request.text}` : `語音模型交辦的請求：${request.text}`,
  ].join("\n");
}
