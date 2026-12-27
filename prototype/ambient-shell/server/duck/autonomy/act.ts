import type { StateMessage } from "../../../shared/duck-link.ts";
import type { ToolResult } from "../../../shared/integrations.ts";
import type { CodexResponses } from "../../codex-responses.ts";
import type { IntegrationDispatcher } from "../../integrations/dispatcher.ts";
import { localToday } from "../../local-date.ts";
import { LIGHT_TOOL } from "../light.ts";
import { AUTONOMY_ACT_SYSTEM, createDecide, lightFor, optionsFor } from "./decide.ts";
import { blockedNow, gate, QUOTA_PAUSE_MS, quotaIsLow, type AutonomyTrigger } from "./gate.ts";
import { AUTONOMY_ACT_LOG_FILE, AutonomyLog, type AutonomyActRecord } from "./log.ts";
import { summarize } from "./snapshot.ts";
import { watchTriggers, type AutonomyLink } from "./triggers.ts";

// 真的執行（ADR-0036 階段 1 的一部分）：鴨子自己轉頭、換表情、做動作、開關身上的燈。和影子模式（service.ts）是兩個服務、兩個旗標。
// - 只有 ACTIONS 這幾種；燈要另外打開 NOUS_DUCK_LIGHT，而且鴨子回報有燈。沒有移動、去某處、回家，也還不會說話：做不到靠這張表，不靠提示詞。
// - 一律經整合層的 Dispatcher 走現有的 app.duck.* 工具，安全判斷仍在鴨子本機；鴨子拒絕就是拒絕，這裡不重試
//   （app.duck.look 自己會在頭正要出力時等一下再送一次，和語音說的一樣）。
// - 結果照 ToolResult 的語意記：只有 confirmed 是有回讀確認，unconfirmed 與 unknown 不能當成做完。

type ActTool = "look" | "express" | "gesture" | "light";

/** 表情幾秒後回到平常（鴨子建議 5 秒）；不給時間的話會一直停在那個表情。 */
export const EXPRESS_S = 5;

/** 選項 → 工具與參數。這張表就是全部做得到的事。 */
const ACTIONS: Record<ActTool, { tool: string; args: (choice: string) => Record<string, unknown> }> = {
  look: { tool: "app.duck.look", args: (c) => ({ direction: c === "front" ? "center" : c }) },
  express: { tool: "app.duck.express", args: (c) => ({ expression: c, duration_s: EXPRESS_S }) },
  gesture: { tool: "app.duck.gesture", args: (c) => ({ name: c }) },
  light: { tool: LIGHT_TOOL, args: (c) => ({ on: c === "on" }) },
};
const isAct = (tool: string | null | undefined): tool is ActTool => typeof tool === "string" && Object.hasOwn(ACTIONS, tool);

const TALKING = new Set(["wake", "listening", "thinking", "speaking", "working"]);
const NOT_READY = new Set(["booting", "walking", "paused", "fallen", "estop"]);

/** 鴨子正在忙別的：任務中要看路，頭不能被轉走；喚醒詞剛響時通話可能還沒登記，看鴨子自己回報的對話狀態。燈不占用頭也不會動，只看有沒有在對話。 */
export function duckBusy(state: StateMessage, tool?: ActTool): "mission" | "not_ready" | "in_call" | null {
  if (tool !== "light") {
    if (state.mission) return "mission";
    if (NOT_READY.has(state.mode)) return "not_ready";
  }
  return TALKING.has(state.presence ?? "") ? "in_call" : null;
}

export interface AutonomyActOptions {
  configDir: string;
  link: AutonomyLink;
  /** 任何頁面有沒有通話（包括 Mac）。 */
  inCall: () => boolean;
  responses: Pick<CodexResponses, "available" | "turn">;
  /** 整合層的 Dispatcher；整合層沒開時是 null。 */
  tools: Pick<IntegrationDispatcher, "execute" | "handles"> | null;
  /** NOUS_DUCK_LIGHT：鴨子有燈時可以自己開關。 */
  light?: boolean;
  /** 影子模式也開著：這個服務就不啟動。 */
  shadow: boolean;
  log: (line: string) => void;
  now?: () => number;
}

export function startAutonomyAct(o: AutonomyActOptions): { stop(): void } | null {
  const refuse = (why: string): null => (o.log(`自主（真的執行）：沒有啟動，${why}`), null);
  if (o.shadow) return refuse("影子模式開著，只跑影子模式");
  const tools = o.tools;
  if (!tools || !Object.values(ACTIONS).every((a) => (a.tool === LIGHT_TOOL && !o.light) || tools.handles(a.tool, "live"))) return refuse("整合層沒有打開鴨子的工具（NOUS_AIL、NOUS_AIL_SERVICES）");
  const now = o.now ?? Date.now;
  const records = new AutonomyLog({ dir: o.configDir, file: AUTONOMY_ACT_LOG_FILE, now, log: o.log });
  records.prune();
  const past = records.list();
  if (past === null) return refuse("讀不到舊紀錄（不會覆蓋它）");
  const decide = createDecide(o.responses, AUTONOMY_ACT_SYSTEM);
  o.log(`自主（真的執行）：開始，鴨子會自己轉頭、換表情、做動作${o.light ? "、開關燈" : ""}；不移動、不說話${o.responses.available ? "" : "（ChatGPT 方案還沒登入，先只跑規則）"}`);

  const day = (ms: number) => localToday(new Date(ms));
  const rounds = past.filter((r) => r.gate === "pass" && day(Date.parse(r.at)) === day(now())).map((r) => ({ at: Date.parse(r.at), trigger: r.trigger }));
  const abort = new AbortController();
  let busy = false;
  let quotaUntil = 0;
  let stopped = false;

  /** 這一刻的狀態；上一次連線留下的 state 不算。 */
  const look = () => {
    const at = now();
    const s = o.link.snapshot();
    const state = s.connected && s.stateAt !== null && s.connectedAt !== null && s.stateAt >= s.connectedAt ? s.state : null;
    return { at, hello: s.hello, state, connected: s.connected, stateAgeMs: state ? at - s.stateAt! : null, hour: new Date(at).getHours(), inCall: o.inCall(), light: lightFor(o.light, s) };
  };

  const write = (record: AutonomyActRecord): void => {
    if (records.add(record) || stopped) return;
    o.log("自主（真的執行）：紀錄寫不進去，停止（不會在沒有紀錄的情況下繼續動作）");
    stop();
  };

  const run = async (trigger: AutonomyTrigger): Promise<void> => {
    if (stopped) return;
    const before = look();
    const at = before.at;
    while (rounds.length && day(rounds[0]!.at) !== day(at)) rounds.shift();
    const result = gate({ ...before, run: "live", trigger, now: at, busy, quotaLow: at < quotaUntil, roundsToday: rounds.length, recent: rounds });
    const base: AutonomyActRecord = { at: new Date(at).toISOString(), trigger, gate: "pass", would_block: [], decision: null, tool: null, choice: null, model: null, input_chars: null, output_chars: null, input_tokens: null, output_tokens: null, quota_primary_pct: null, quota_secondary_pct: null, ms: null, error: null, skipped: null, result: null, result_reason: null, result_mock: null };
    if (!result.pass || !before.state) return write({ ...base, gate: result.pass ? "stale_state" : result.reason });
    rounds.push({ at, trigger });
    if (!o.responses.available) return write({ ...base, error: "no_model" });
    busy = true;
    try {
      const clock = new Date(at);
      const summary = { ...summarize(before.state, trigger, { hour: clock.getHours(), minute: clock.getMinutes() }, 0, before.light), sayable: [] };
      const d = await decide(summary, optionsFor(before.hello, summary), abort.signal);
      if (d.error === "usage_limit" || quotaIsLow(d.quota)) quotaUntil = now() + QUOTA_PAUSE_MS;
      const record: AutonomyActRecord = { ...base, decision: d.decision, tool: d.tool, choice: d.choice, model: d.model, input_chars: d.inputChars, output_chars: d.outputChars, input_tokens: d.usage?.input_tokens ?? null, output_tokens: d.usage?.output_tokens ?? null, quota_primary_pct: d.quota?.primary_pct ?? null, quota_secondary_pct: d.quota?.secondary_pct ?? null, ms: Math.max(0, now() - at), error: d.error };
      if (d.decision !== "act" || !isAct(d.tool) || d.choice === null) return write(record);
      // 模型想了幾秒：這段時間可能有人叫了喚醒詞、鴨子斷線或開始任務，送出之前重看一次。
      const after = look();
      const skipped = stopped ? "stopped" : !after.state ? "disconnected" : (blockedNow(after) ?? duckBusy(after.state, d.tool));
      if (skipped) return write({ ...record, skipped });
      const action = ACTIONS[d.tool];
      const outcome: ToolResult = await tools.execute({ tool: action.tool, args: action.args(d.choice), route: "live", actor: "agent", sessionId: "duck-autonomy", signal: abort.signal });
      write({ ...record, result: outcome.status, result_reason: outcome.reason ?? null, result_mock: (outcome.data as { mock?: unknown } | null | undefined)?.mock === true });
    } finally {
      busy = false;
    }
  };
  // 觸發來自 hub 的監聽器：這裡的錯誤不能往外丟。錯誤內容不進 log。
  const unwatch = watchTriggers(o.link, (trigger) => void run(trigger).catch(() => o.log("自主（真的執行）：這一輪出錯，略過")), { tick: false });

  function stop(): void {
    if (stopped) return;
    stopped = true;
    unwatch();
    abort.abort();
    records.flush();
  }
  return { stop };
}
