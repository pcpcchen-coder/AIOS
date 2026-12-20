// 即時語音的兩條路徑（核心、頁面與桌面選單共用）：路徑是什麼、誰計費、頁面看得到的事件。
// 這裡沒有任何線路格式、權杖或帳號 ID；線路細節只在 server/live-route.ts 與 server/codex-responses.ts。

import type { Task } from "./types.ts";
import type { VoiceUsage } from "./voice-cost.ts";

/** 兩條路徑。標籤、計費、聲音的表都以這份清單為鍵。 */
export const ROUTE_IDS = ["live", "api_key"] as const;
export type RouteId = (typeof ROUTE_IDS)[number];

/** 使用者偏好（realtime.json；預設來自 NOUS_REALTIME_ROUTE，再沒有就是 auto）。 */
export const ROUTE_PREFERENCES = ["auto", "live", "api_key"] as const;
export type RoutePreference = (typeof ROUTE_PREFERENCES)[number];

export const ROUTE_PREFERENCE_LABEL: Record<RoutePreference, string> = {
  auto: "自動（先用 ChatGPT 方案，不能用時改用 API key 並告知）",
  live: "ChatGPT 方案（Codex 額度）",
  api_key: "OpenAI API key（依用量計費）",
};

export type Billing = "chatgpt_plan" | "openai_api";

export const ROUTE_BILLING: Record<RouteId, Billing> = { live: "chatgpt_plan", api_key: "openai_api" };

/**
 * 每個畫面（設定、即時語音列、選單列、引擎列）印的同一句話；推導出來，不另外保存。
 * billingLine("live", "gpt-live-1-codex") → 「ChatGPT 方案（Codex 額度）· gpt-live-1-codex」
 */
export function billingLine(route: RouteId, model: string): string {
  return route === "live" ? `ChatGPT 方案（Codex 額度）· ${model}` : `OpenAI API key 計費 · ${model}`;
}

/**
 * gpt-live-1-codex 的聲音（OpenClaw realtime-quicksilver.ts:33-43，與 Codex protocol.rs 的 v1 清單相同）。
 * 這條路徑不能查聲音清單；送出清單外的聲音會得到語意不明的 403，所以核心只送清單內的值。
 */
export const LIVE_VOICES = ["arbor", "breeze", "cove", "ember", "juniper", "maple", "sol", "spruce", "vale"] as const;
export type LiveVoiceId = (typeof LIVE_VOICES)[number];
export const DEFAULT_LIVE_VOICE: LiveVoiceId = "cove";

export function isLiveVoice(value: unknown): value is LiveVoiceId {
  return typeof value === "string" && (LIVE_VOICES as readonly string[]).includes(value);
}

/** 一條路徑現在為什麼不能開始；每個原因對應一句使用者看得懂的話（unavailableText）。 */
export type UnavailableReason =
  | "not_logged_in"
  | "needs_reauth"
  | "no_account_id"
  | "usage_limit"
  | "forbidden"
  | "model_rejected"
  | "network"
  | "upstream"
  | "no_api_key"
  | "api_key_rejected"
  | "session_busy";

export function unavailableText(reason: UnavailableReason, detail: { voice?: string; resetsInMin?: number | null; message?: string } = {}): string {
  switch (reason) {
    case "not_logged_in":
      return "ChatGPT 方案路徑尚未登入（設定 → 即時語音 → 用 ChatGPT 方案登入）";
    case "needs_reauth":
      return "ChatGPT 方案登入已失效，請重新登入";
    case "no_account_id":
      return "這個登入沒有 ChatGPT 帳號 ID，無法使用方案額度";
    case "usage_limit":
      return `ChatGPT 方案額度已用完${typeof detail.resetsInMin === "number" ? `，約 ${detail.resetsInMin} 分鐘後重置` : ""}`;
    case "forbidden":
      return `ChatGPT 方案拒絕這次即時語音（403）：帳號、方案或聲音（${detail.voice ?? DEFAULT_LIVE_VOICE}）其中之一不被接受，伺服器沒有說是哪一個`;
    case "model_rejected":
      return "NOUS_LIVE_MODEL 的值不被接受；清空它（預設不送 model）";
    case "network":
      return "無法連線到 chatgpt.com 或 api.openai.com（網路中斷或被阻擋）";
    case "upstream":
      return `ChatGPT 方案即時語音暫時無法使用${detail.message ? `：${detail.message}` : ""}`;
    case "no_api_key":
      return "未設定 OPENAI_API_KEY";
    case "api_key_rejected":
      return `OpenAI API key 路徑失敗${detail.message ? `：${detail.message}` : ""}`;
    case "session_busy":
      return "已經有一個 ChatGPT 方案即時語音在進行中（一次只能一個）";
  }
}

/** 設定畫面與桌面選單畫的一條路徑。 */
export interface RouteOption {
  id: RouteId;
  available: boolean;
  /** 可用時為 null。 */
  reason: UnavailableReason | null;
  /** billingLine(id, model)。 */
  billing_line: string;
  model: string;
  voice: string;
  /** live：LIVE_VOICES；api_key：空陣列（聲音清單在桌面選單，沿用原本的設定方式）。 */
  voices: readonly string[];
  /** 這條路徑提供的工具（文字）。 */
  tools: string;
  detail: string;
}

/** 即時語音用的 Codex 登入摘要。永遠不含權杖與帳號 ID。 */
export interface LiveAccountInfo {
  signed_in: boolean;
  email: string | null;
  /** chatgpt_plan_type，例如 plus。 */
  plan: string | null;
  needs_reauth: boolean;
  pending: null | { method: "browser"; port: number } | { method: "device"; user_code: string; verification_url: string };
  last_error: string | null;
}

/**
 * RealtimeInfo 增加的路徑與計費欄位。原本的 available／model／detail 意思是「下一次開始會怎樣」，
 * 選單列與指令表照舊讀它們。
 */
export interface RealtimeRouteFields {
  preference: RoutePreference;
  /** 依 planStart 下一次會用的路徑；都不能用時為 null。 */
  route: RouteId | null;
  billing: Billing | null;
  billing_line: string | null;
  routes: RouteOption[];
  /** 沒有接上 ChatGPT 方案路徑（測試或舊設定）時為 null。 */
  live_account: LiveAccountInfo | null;
  /**
   * 正在進行的工作階段（偏好改了也維持到它結束）。費用防護（2026-11-06）另帶：started_at（連上的時間，epoch ms；連線中為 null）、
   * max_call_s（這通的上限秒數）、usage（API key 路徑頁面最近一次報到的加總，不是帳單；ChatGPT 方案與還沒報到時為 null）、
   * page（開始的頁面：Mac 主視窗與一般瀏覽器是 "main"，終端機是識別碼）。
   */
  active: null | { session_id: string; route: RouteId; billing_line: string; started_at?: number | null; max_call_s?: number; usage?: VoiceUsage | null; page?: string };
}

/** POST /api/realtime/start 的回答：開麥克風前就決定好。 */
export type StartDecision =
  | {
      ok: true;
      session_id: string;
      /** 這個工作階段的擁有者憑證：只有開始它的頁面拿得到；host-result、input、end 都要帶。 */
      owner: string;
      route: RouteId;
      model: string;
      billing_line: string;
      /** auto 改用 API key 時要說出並顯示的計費通知。 */
      notice: string | null;
      /**
       * 看著說話或喚醒開始的互動 ID（ID-02；WK-02 起 source 為 look_to_talk 或 wake_word 時由核心發出），同一次互動改路徑時沿用。
       * 問候決策只接受核心發出、尚未使用、工作階段真的連上 20 秒內的 ID（RealtimeSessions.claimGreeting）。
       */
      interaction?: string | null;
    }
  | {
      ok: false;
      message: string;
      reasons: Partial<Record<RouteId, UnavailableReason>>;
      /** WK-02：喚醒開始的通話超過每分鐘上限（WAKE_START_RATE）；頁面暫停喚醒聆聽 retry_after_ms 後自動恢復。 */
      wake_limited?: true;
      retry_after_ms?: number;
    };

/** POST /api/realtime/call 在 live 建立失敗、auto 可以改路徑時的 409 內容。 */
export interface FallbackOffer {
  error: string;
  fallback: { session_id: string; owner: string; route: "api_key"; model: string; billing_line: string; notice: string } | null;
}

// ---- 核心 → 頁面（SSE /api/events，只送給擁有工作階段的那條串流） ----

/**
 * 頁面執行的即時語音工具名稱：名稱的唯一執行期來源（docs/23 S8）。加一個工具不是只改這裡，步驟是：
 * 1. 在這個陣列加名稱（server/live-tool-caller.ts 的 HOST_TOOLS 就是這個陣列，不用另外改）；
 * 2. tsc 接著會要求補 server/realtime-routes.ts 的 HOST_TIMEOUT_MS（Record<HostToolName, number>）與
 *    shared/voice-commands.ts 的 ASK_THE_AI（鍵型別 RealtimeToolName 是這個型別的別名）；
 * 3. 自己要加 server/realtime.ts 的工具 schema 與 src/realtime-tools.ts 的分支（沒加時 tests/realtime-tool-names.test.ts
 *    與 tests/voice-commands.test.ts 失敗）；
 * 4. 更新 tests/realtime-tool-names.test.ts 的特徵名單與 snapshot。
 * 這個陣列的順序沒有對外行為（只用在 includes）；模型看到的工具順序在 server/realtime.ts，指令表的列順序在 ASK_THE_AI。
 * 不含核心自己執行的 recall_memory、整合層的 app__ 工具與 MCP。
 */
export const HOST_TOOL_NAMES = ["web_search", "search_photos", "show_search_result", "delegate_task", "get_tasks", "end_conversation", "home_status", "home_control", "set_voice_volume", "set_day_night"] as const;

/** 工具名稱；tests/voice-commands.test.ts 在編譯期比對 server/realtime.ts 的 REALTIME_TOOLS。 */
export type HostToolName = (typeof HOST_TOOL_NAMES)[number];

/** 有外部副作用的工具：逾時或結果遺失時只能說「結果不明，請確認」，不能說失敗。 */
export const SIDE_EFFECT_TOOLS: readonly HostToolName[] = ["home_control", "delegate_task"];

export const RESULT_UNKNOWN_TEXT = "結果不明，請確認";

/** 核心請頁面（共用的工具執行器）執行一個工具。 */
export interface HostCall {
  call_id: string;
  name: HostToolName;
  arguments: string;
}

export interface HostResult {
  output: Record<string, unknown>;
}

/**
 * MEM-2／MEM-3：這通即時語音通話（兩條路徑共用）為什麼沒有用到記憶（頁面依代碼與路徑顯示固定句，不含內容）。
 * not_setup／disabled／unavailable：記憶沒設定、關閉或不可用；no_consent：這條路徑的同意對象
 * （live：「ChatGPT 方案即時語音」；api_key：「OpenAI API key 即時語音」）尚未允許；
 * no_account：沒有這條路徑的帳號（Codex 登入的帳號 ID，或 OPENAI_API_KEY）；route_disabled：這次執行期間停播未確認，已停用這條路徑的記憶；
 * waiting_candidate：等臉部候選確認；no_pinned：沒有釘選的記憶（之後依問題取用）。
 * MEM-3 新增：route_off：這條路徑的記憶還沒放行（NOUS_MEMORY_ROUTES；API key 路徑預設關閉）；
 * no_control：接不上核心的控制連線（API key 路徑的旁路），這通完全不帶記憶；
 * busy：另一通即時語音正在使用記憶（同時只允許一通）。
 */
export type LiveMemoryReason = "not_setup" | "disabled" | "unavailable" | "no_consent" | "no_account" | "route_disabled" | "waiting_candidate" | "no_pinned" | "route_off" | "no_control" | "busy";

/**
 * MEM-3：API key 路徑上由核心（旁路）處理、頁面一律略過的工具。只在這通帶記憶規則（記憶開著、有 openai_realtime 同意、
 * 旁路接上）時才有；由 POST /api/realtime/call 的回應帶給頁面，整通固定不變。
 */
export const CORE_TOOLS = ["recall_memory", "delegate_task"] as const;
export type CoreToolName = (typeof CORE_TOOLS)[number];

/** MEM-3：POST /api/realtime/call 的回答（兩條路徑）。memory 只有原因代碼與筆數，沒有內容。 */
export interface CallAnswer {
  sdp: string;
  model: string;
  route: RouteId;
  session_id: string;
  /** API key 路徑上由核心處理的工具（頁面略過）；沒有記憶時是空陣列。 */
  core_tools: readonly CoreToolName[];
  /** 這通記憶的初始狀態；沒有記憶層（瀏覽器版）時為 null。 */
  memory: { used: number; reason: LiveMemoryReason | null } | null;
}

/**
 * MEM-2：撤銷記憶後等頁面回報「已停播」的最長時間（POST /api/realtime/stopped）。逾時就強制靜音並停用這條路徑的記憶；
 * 這段時間內還沒有結果的撤銷存在時，核心拒絕開始新的即時語音（避免重建和強制靜音互相競爭）。
 */
export const LIVE_STOP_REPORT_MS = 1_500;

/** 頁面停播後的核對結果（POST /api/realtime/stopped）：只有布林值與毫秒數，沒有任何內容。 */
/**
 * HIST-1 Mac F1（審查 M1）：本機畫面指令只讓「這一則逐字稿的那一輪」不出聲，不是手掌停止（之前各輪還沒回來的結果照常念）。
 * response_id：頁面取消的那個回應；null＝這一輪的回應還沒建立（下一個沒有核心標記的回應才算）。只有 API key 路徑用得到它。
 */
export interface StopReplyTurn {
  scope: "turn";
  response_id: string | null;
}

/** POST /api/realtime/stop-reply 的 response_id：上游的回應 ID 形狀（只用來對照，不轉出）。 */
export const STOP_REPLY_RESPONSE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface StopEvidence {
  paused: boolean;
  peer_closed: boolean;
  tracks_ended: boolean;
  ms: number;
}

/**
 * 工作階段在核心發生的真實事件，不是模型的口頭填充。live：sideband 或 LiveToolCaller；MEM-3 起 API key 路徑帶記憶時，
 * 核心的旁路（server/apikey-call.ts）也用同一組事件（SSE realtime.live；名稱沿用，兩條路徑都會用）。
 */
export type LiveCoreEvent =
  | { kind: "started"; expires_at: number | null }
  /** sideband 收到的逐字稿（資料通道沒有送時頁面用這份；依 item_id 去重）。 */
  | { kind: "transcript"; role: "user" | "assistant"; text: string; final: boolean; item_id: string | null }
  | { kind: "delegation"; id: string; state: "started" | "finished" | "failed" | "unknown" }
  /** PRO-2：核心真的讀了今天的行程、請模型念出（只有這個代碼，不含行程內容）；頁面用它點亮規劃區。 */
  | { kind: "briefing"; part: "schedule" }
  /** 有副作用的工具沒有在時限內回覆：照實說結果不明。 */
  | { kind: "tool_unknown"; name: HostToolName; message: string }
  /** MEM-2：這通通話送出的記憶筆數（累計）與沒有用到的原因；只有數字與代碼，人物名稱由頁面經 IPC 取得。 */
  | { kind: "memory"; used: number; reason: LiveMemoryReason | null; epoch: number }
  /** MEM-2：核心建立（open）或作廢（!open）一張記憶卡。只有不透明的卡片 ID；內容由頁面經 IPC card_view 取得。 */
  | { kind: "memory_card"; card: string; open: boolean }
  /**
   * 記憶預設選人（George 2026-11-02）：proposed＝核心問了（或沒有同意時只顯示）「我要用 X 的記憶，好嗎？」，等選定；
   * selected＝已選定；declined＝這次不用（說了不要、按了「不是我」、候選失效或鏡頭和聲音不一致）。只有不透明的卡片 ID：
   * 人物名由可信主視窗經 IPC（card_view 或 status）取得。
   */
  | { kind: "memory_default"; card: string; phase: "proposed" | "selected" | "declined" }
  /** MEM-2：固定句型的提示（拒絕原因、還沒有保存等）；不含使用者的話或記憶內容。 */
  | { kind: "memory_notice"; message: string }
  /** MEM-2：這通通話帶著記憶，交辦改成問使用者；title 是 sideband 最近一則使用者原句（不是模型改寫的文字）。 */
  | { kind: "delegate_blocked"; title: string }
  /**
   * MEM-4b：受保護交辦的原句卡（task 與語音路徑都放行時取代 delegate_blocked）。只有不透明的卡片 ID：原句由核心持有，
   * 可信主視窗經 IPC（tasks 的 card_title）取標題；按「交辦」經 IPC card_delegate（算直接確認），不經 SSE 或 HTTP。
   */
  | { kind: "delegate_card"; card: string }
  /** MEM-4b：核心已用使用者的語音原句建立受保護交辦。task 只有外殼（真實標題經 IPC）。 */
  | { kind: "delegated"; task: Task }
  /** MEM-2：更正或忘記 commit 前先暫停播放（active true），commit 失敗才恢復（false）。 */
  | { kind: "hold"; active: boolean }
  /** rebuild：MEM-2 撤銷記憶後頁面要自動開一通新的（MEM-3：走被撤銷那通的路徑、沒有備援、不問候、第一句是固定句）。 */
  | { kind: "closed"; reason: LiveCloseReason; message: string; rebuild?: boolean };

/**
 * 費用防護（2026-11-06）：max_duration（核心的每通上限）、client_lost（頁面停止報到）、os_lock／suspend（App 螢幕鎖定、睡眠）。
 * 頁面把不認得的原因當成一般結束（說出並顯示訊息）。
 */
export type LiveCloseReason = "ended" | "expired" | "connection_lost" | "auth" | "usage_limit" | "error" | "page_gone" | "memory_revoked" | "max_duration" | "client_lost" | "os_lock" | "suspend";

/**
 * 費用防護結束通話時的字幕（頁面與核心共用；英文在 shared/messages.en.json）。兩條路徑都用，所以不說「計費」或「額度」。
 * warn：快到上限時（{0}＝上限分鐘數）。
 */
export const CALL_END_TEXT = {
  max_duration: "已達通話上限，即時語音已結束。",
  client_lost: "開始通話的頁面沒有回應，即時語音已結束。",
  os_lock: "螢幕鎖定，即時語音已結束。",
  suspend: "電腦進入睡眠，即時語音已結束。",
  hidden: "頁面已在背景超過 30 秒，即時語音已結束。",
  gone: "本機核心已結束這通即時語音。",
  warn: "通話快滿 {0} 分鐘，一分鐘後會自動結束",
} as const;

/** realtime.host／realtime.live：MEM-3 起兩條路徑都會用（API key 路徑只在帶記憶規則、旁路接上時才有）。 */
export type RealtimeServerEvent =
  | { type: "realtime.host"; sequence: number; session_id: string; call: HostCall }
  | { type: "realtime.live"; sequence: number; session_id: string; event: LiveCoreEvent };

/**
 * 頁面 → 核心（POST /api/realtime/input）。API key 路徑改用資料通道。
 * greeting：看著說話開始時的一次招呼指示（session.context.append speakable，不加「（系統通知）」；核心每個工作階段最多送一次）。
 */
export const LIVE_INPUT_KINDS = ["user_text", "notice", "context", "greeting"] as const;
export type LiveInputKind = (typeof LIVE_INPUT_KINDS)[number];

/** 頁面回報確認卡狀態（POST /api/realtime/approval）：核心據此判斷「確認執行」是不是在回答一張卡。 */
export type ApprovalState = "open" | "resolved";

/** 確認卡結束的方式（同頁面的 ApprovalOutcome）。只有 said_* 是使用者的回答；逾時、收起、結束都不是。 */
export const APPROVAL_CARD_OUTCOMES = ["said_approve", "said_reject", "timeout", "dismissed", "closed"] as const;
export type ApprovalCardOutcome = (typeof APPROVAL_CARD_OUTCOMES)[number];
export const isApprovalAnswer = (outcome: ApprovalCardOutcome) => outcome === "said_approve" || outcome === "said_reject";

/** POST /api/realtime/approval 的內容：打開時帶卡片自己的時限（核心在時限後自動當成已關閉），結束時帶結果。 */
export type ApprovalReport = { state: "open"; timeout_ms: number } | { state: "resolved"; outcome: ApprovalCardOutcome };

// ---- realtime.json（路徑偏好與 ChatGPT 方案路徑的聲音） ----

export interface RealtimePrefs {
  route: RoutePreference;
  live_voice: LiveVoiceId;
}

export type RealtimePrefsPatch = Partial<RealtimePrefs>;

export class RealtimePatchError extends Error {}

/** 邊界驗證（POST /api/settings/realtime、realtime.json）：只接受列舉值。 */
export function parseRealtimePatch(input: unknown): RealtimePrefsPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new RealtimePatchError("即時語音設定必須是 JSON 物件");
  const patch: RealtimePrefsPatch = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "route") {
      if (!(ROUTE_PREFERENCES as readonly unknown[]).includes(value)) throw new RealtimePatchError(`route 只能是 ${ROUTE_PREFERENCES.join("、")}`);
      patch.route = value as RoutePreference;
    } else if (key === "live_voice") {
      if (!isLiveVoice(value)) throw new RealtimePatchError(`live_voice 只能是 ${LIVE_VOICES.join("、")}`);
      patch.live_voice = value;
    } else {
      throw new RealtimePatchError(`未知的即時語音設定：${key}`);
    }
  }
  return patch;
}
