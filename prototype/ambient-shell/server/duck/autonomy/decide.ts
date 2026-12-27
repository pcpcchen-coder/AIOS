import type { HelloMessage } from "../../../shared/duck-link.ts";
import { CodexError, type CodexFailure, type CodexResponses, type CodexTurn, type CodexTurnRequest } from "../../codex-responses.ts";
import { lightView } from "../light.ts";
import type { LinkSnapshot } from "../link.ts";
import type { AutonomySummary } from "./snapshot.ts";

// 一輪模型決策（ADR-0036 §3.3）：給狀態摘要，從固定清單選一項。
// 走 ChatGPT 方案（使用者 2026-12-24 決定），和語音交辦同一個 Codex 連線。只有一輪：choose_action 只是拿來收固定格式的答案，不會被執行，
// 模型寫的自由文字不採用也不留。
// 清單裡沒有 move、go_to、return_home：做不到靠這份清單，不靠提示詞。清單外的回覆一律是 invalid。

export type AutonomyTool = "look" | "express" | "gesture" | "light" | "say";

const LOOKS = ["left", "right", "up", "front"] as const;
const GESTURES = ["nod", "shake", "tilt", "look_around"] as const;
const EXPRESSIONS = ["neutral", "happy", "curious", "sleepy"] as const;

/**
 * 這一輪可以選的全部選項（「工具:選項」）。動作與表情只取固定清單和鴨子回報清單的交集：
 * 使用者自己取名的動作不會送出去。
 * 燈只有在 summary.light 有值（旗標開著而且鴨子回報有燈）時才列。
 */
export function optionsFor(hello: Pick<HelloMessage, "gestures" | "expressions"> | null, summary: Pick<AutonomySummary, "sayable" | "light">): string[] {
  return [
    "none",
    ...LOOKS.map((c) => `look:${c}`),
    ...EXPRESSIONS.filter((c) => hello?.expressions?.includes(c)).map((c) => `express:${c}`),
    ...GESTURES.filter((c) => hello?.gestures?.includes(c)).map((c) => `gesture:${c}`),
    ...(summary.light ? ["light:on", "light:off"] : []),
    ...summary.sayable.map((c) => `say:${c}`),
  ];
}

const system = (say: boolean) => `You decide whether a small home robot duck should do something on its own right now.
You get one JSON status summary and must call choose_action exactly once with one action from its list. Do not write any text.
Pick "none" unless there is a clear reason to act. The duck lives with a family, so needless movement or talk is annoying.
look turns the head, express changes the eyes, gesture plays a short head move${say ? ", say speaks one fixed sentence that the program writes" : ""}.
A null value means the reading is not known. Never treat an unknown reading as a problem.`;

export const AUTONOMY_SYSTEM = system(true);
/** 真的執行還不會說話（ADR-0036 §3.4 的實測沒過之前），說明裡也不提。 */
export const AUTONOMY_ACT_SYSTEM = system(false);

/** 這一輪可以選燈時才加在說明後面。 */
export const LIGHT_LINE = "\nlight switches the lamp on the duck's own body on or off.";

/** 這一刻給模型看的燈；null＝不列入選項（旗標關著、沒有燈，或鴨子說現在不能用）。 */
export function lightFor(enabled: boolean | undefined, snapshot: LinkSnapshot): AutonomySummary["light"] | null {
  const v = enabled ? lightView(snapshot) : null;
  return !v || v.status === "unsupported" ? null : { on: v.on, mock: v.mock };
}

/** 收答案用的格式；名稱不對、呼叫超過一次或沒有呼叫都是 invalid。 */
const CHOOSE = "choose_action";

export type DecideError = CodexFailure["kind"] | "no_model" | "invalid" | "failed";

export interface Decision {
  decision: "act" | "none" | "error";
  tool: AutonomyTool | null;
  choice: string | null;
  /** 實際回答的模型；沒有拿到回覆時是 null。 */
  model: string | null;
  inputChars: number;
  outputChars: number | null;
  usage: CodexTurn["usage"] | null;
  quota: CodexTurn["quota"] | null;
  error: DecideError | null;
}

export type Decide = (summary: AutonomySummary, options: string[], signal: AbortSignal) => Promise<Decision>;

/** 這個功能交給 Codex 連線的完整內容（連線層另外加模型名稱與固定參數）。測試逐欄檢查它。 */
export function requestFor(summary: AutonomySummary, options: string[], instructions = AUTONOMY_SYSTEM): Pick<CodexTurnRequest, "instructions" | "input" | "tools"> {
  return {
    instructions: options.some((o) => o.startsWith("light:")) ? `${instructions}${LIGHT_LINE}` : instructions,
    input: [{ role: "user", content: JSON.stringify(summary) }],
    tools: [{ type: "function", name: CHOOSE, description: "Report the chosen action.", strict: false, parameters: { type: "object", properties: { action: { type: "string", enum: options } }, required: ["action"], additionalProperties: false } }],
  };
}

type Choice = Pick<Decision, "decision" | "tool" | "choice" | "error">;

/** 模型的回覆 → 決定。只認這一輪給過的選項。 */
export function parseChoice(calls: CodexTurn["calls"], options: readonly string[]): Choice {
  const invalid: Choice = { decision: "error", tool: null, choice: null, error: "invalid" };
  if (calls.length !== 1 || calls[0]!.name !== CHOOSE) return invalid;
  let action: unknown;
  try {
    action = (JSON.parse(calls[0]!.arguments) as { action?: unknown } | null)?.action;
  } catch {
    return invalid;
  }
  if (typeof action !== "string" || !options.includes(action)) return invalid;
  if (action === "none") return { decision: "none", tool: null, choice: null, error: null };
  const [tool, choice] = action.split(":") as [AutonomyTool, string];
  return { decision: "act", tool, choice, error: null };
}

export function createDecide(responses: Pick<CodexResponses, "turn">, instructions = AUTONOMY_SYSTEM): Decide {
  return async (summary, options, signal) => {
    const request = requestFor(summary, options, instructions);
    const inputChars = JSON.stringify(request).length;
    try {
      const turn = await responses.turn({ ...request, signal });
      const outputChars = turn.text.length + turn.calls.reduce((n, c) => n + c.arguments.length, 0);
      return { ...parseChoice(turn.calls, options), model: turn.model, inputChars, outputChars, usage: turn.usage ?? null, quota: turn.quota ?? null };
    } catch (error) {
      // 只留種類：錯誤訊息的原文不進 log 也不進紀錄檔。
      return { decision: "error", tool: null, choice: null, model: null, inputChars, outputChars: null, usage: null, quota: null, error: error instanceof CodexError ? error.failure.kind : "failed" };
    }
  };
}
