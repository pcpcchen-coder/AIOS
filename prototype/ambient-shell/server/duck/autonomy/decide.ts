import Anthropic from "@anthropic-ai/sdk";
import type { HelloMessage } from "../../../shared/duck-link.ts";
import type { AutonomySummary } from "./snapshot.ts";

// 一輪模型決策（ADR-0036 §3.3）：給狀態摘要，從固定清單選一項。沒有工具、沒有自由文字、沒有多輪。
// 清單裡沒有 move、go_to、return_home：做不到靠這份清單，不靠提示詞。清單外的回覆一律是 invalid。

export type SayCode = "battery_low" | "mission_done" | "mission_failed";
export type AutonomyTool = "look" | "express" | "gesture" | "say";

const LOOKS = ["left", "right", "up", "front"] as const;
const GESTURES = ["nod", "shake", "tilt", "look_around"] as const;
const EXPRESSIONS = ["neutral", "happy", "curious", "sleepy"] as const;

/**
 * 這一輪可以選的全部選項（「工具:選項」）。動作與表情只取固定清單和鴨子回報清單的交集：
 * 使用者自己取名的動作不會送出去。
 */
export function optionsFor(hello: Pick<HelloMessage, "gestures" | "expressions"> | null, summary: Pick<AutonomySummary, "sayable">): string[] {
  return [
    "none",
    ...LOOKS.map((c) => `look:${c}`),
    ...EXPRESSIONS.filter((c) => hello?.expressions?.includes(c)).map((c) => `express:${c}`),
    ...GESTURES.filter((c) => hello?.gestures?.includes(c)).map((c) => `gesture:${c}`),
    ...summary.sayable.map((c) => `say:${c}`),
  ];
}

export const AUTONOMY_SYSTEM = `You decide whether a small home robot duck should do something on its own right now.
You get one JSON status summary and must pick exactly one action from the allowed list.
Pick "none" unless there is a clear reason to act. The duck lives with a family, so needless movement or talk is annoying.
look turns the head, express changes the eyes, gesture plays a short head move, say speaks one fixed sentence that the program writes.
A null value means the reading is not known. Never treat an unknown reading as a problem.`;

export type DecideError = "no_model" | "auth" | "rate_limit" | "timeout" | "network" | "bad_request" | "server" | "refused" | "truncated" | "invalid" | "aborted" | "failed";

export interface Decision {
  decision: "act" | "none" | "error";
  tool: AutonomyTool | null;
  choice: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  error: DecideError | null;
}

export type Decide = (summary: AutonomySummary, options: string[], signal: AbortSignal) => Promise<Decision>;

/** 只用到的那一個方法；測試給假的。 */
export type MessagesClient = { messages: Pick<Anthropic["messages"], "create"> };

const TIMEOUT_MS = 20_000;

/** 送到 Anthropic 的完整內容。測試逐欄檢查它。 */
export function requestFor(model: string, summary: AutonomySummary, options: string[]): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    // 思考也算在裡面；答案本身只有一個短字串。
    max_tokens: 2_000,
    system: AUTONOMY_SYSTEM,
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: { type: "object", properties: { action: { type: "string", enum: options } }, required: ["action"], additionalProperties: false } },
    },
    messages: [{ role: "user", content: JSON.stringify(summary) }],
  };
}

/** 錯誤只留種類：SDK 的錯誤訊息可能帶請求內容，不進 log 也不進紀錄檔。 */
export function errorKind(error: unknown, signal?: AbortSignal): DecideError {
  if (signal?.aborted || error instanceof Anthropic.APIUserAbortError) return "aborted";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (error instanceof Anthropic.APIConnectionError) return "network";
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return "auth";
  if (error instanceof Anthropic.RateLimitError) return "rate_limit";
  if (error instanceof Anthropic.APIError && typeof error.status === "number") return error.status >= 500 ? "server" : "bad_request";
  return "failed";
}

/** 模型回的字串 → 決定。只認這一輪給過的選項。 */
export function parseAction(text: string, options: readonly string[]): Pick<Decision, "decision" | "tool" | "choice" | "error"> {
  const invalid = { decision: "error", tool: null, choice: null, error: "invalid" } as const;
  let action: unknown;
  try {
    action = (JSON.parse(text) as { action?: unknown } | null)?.action;
  } catch {
    return invalid;
  }
  if (typeof action !== "string" || !options.includes(action)) return invalid;
  if (action === "none") return { decision: "none", tool: null, choice: null, error: null };
  const [tool, choice] = action.split(":") as [AutonomyTool, string];
  return { decision: "act", tool, choice, error: null };
}

const failed = (error: DecideError, usage?: { input_tokens: number; output_tokens: number }): Decision => ({ decision: "error", tool: null, choice: null, inputTokens: usage?.input_tokens ?? null, outputTokens: usage?.output_tokens ?? null, error });

/**
 * 金鑰只從呼叫端給的值來。SDK 會自己讀 ANTHROPIC_AUTH_TOKEN 與 ANTHROPIC_BASE_URL，這裡固定掉：不混用別的憑證，也不把金鑰送到別的主機。
 * 不重試：一輪最多一次計費的呼叫，失敗就等下一次觸發。
 */
export function anthropicClient(apiKey: string): MessagesClient {
  return new Anthropic({ apiKey, authToken: null, baseURL: "https://api.anthropic.com", timeout: TIMEOUT_MS, maxRetries: 0, logLevel: "off" });
}

export function createDecide(client: MessagesClient, model: string): Decide {
  return async (summary, options, signal) => {
    try {
      const message = await client.messages.create(requestFor(model, summary, options), { signal });
      if (message.stop_reason === "refusal") return failed("refused", message.usage);
      if (message.stop_reason === "max_tokens") return failed("truncated", message.usage);
      // 其他不是正常結束的（含 SDK 型別還沒有的 schema_enforcement_failed）都不採用內容。
      if (message.stop_reason !== "end_turn") return failed("invalid", message.usage);
      const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      return { ...parseAction(text, options), inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
    } catch (error) {
      return failed(errorKind(error, signal));
    }
  };
}
