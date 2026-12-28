import { localToday } from "../../local-date.ts";
import type { CodexResponses } from "../../codex-responses.ts";
import { contextFor, shadow2System, TalkTracker } from "./context.ts";
import { AUTONOMY_SYSTEM, createDecide, lightFor, optionsFor, type Decide } from "./decide.ts";
import { gate, QUOTA_PAUSE_MS, quotaIsLow, type AutonomyTrigger } from "./gate.ts";
import { AUTONOMY_SHADOW2_LOG_FILE, AutonomyLog, type AutonomyRecord } from "./log.ts";
import type { SendItem } from "./send-items.ts";
import { summarize } from "./snapshot.ts";
import { watchTriggers, type AutonomyLink } from "./triggers.ts";

// 影子模式（ADR-0036 階段 0）：觸發、閘門、模型決策照跑，只留紀錄。不動、不出聲、不送任何指令。
// 「不執行」由結構保證：這裡拿到的 link 型別上沒有 sendCommand，也沒有工具的 dispatcher。
// 真的執行是另一個服務（act.ts），不是在這裡加一個開關。
// 新版（shadow2）走同一套流程，一樣只記不做；差別是說明文字、多出來的理由（context.ts）、沒有一天的上限，和另一個紀錄檔。

export type { AutonomyLink };

/** 主動說話一天最多幾次（使用者 2026-12-24）。影子模式不會真的說，只記下超過了。 */
export const SAY_PER_DAY = 6;

export interface AutonomyShadowOptions {
  configDir: string;
  link: AutonomyLink;
  /** 鴨子終端現在有沒有通話。 */
  inCall: () => boolean;
  /** ChatGPT 方案的 Codex 連線（和語音交辦同一個）。沒登入時只跑閘門、記 no_model。 */
  responses: Pick<CodexResponses, "available" | "turn">;
  /** NOUS_DUCK_LIGHT：鴨子有燈時，選項多出開燈與關燈（一樣只記不做）。 */
  light?: boolean;
  /** 有給就是新版（NOUS_DUCK_AUTONOMY=shadow2）：鴨子終端的頁面，與使用者同意送出的項目。 */
  v2?: { page: string; send: readonly SendItem[] };
  log: (line: string) => void;
  now?: () => number;
}

export interface AutonomyShadow {
  /** 鴨子終端的通話事件與頁面回報的語音狀態；只有新版會用。 */
  call(event: Parameters<TalkTracker["event"]>[0]): void;
  phase(...args: Parameters<TalkTracker["phase"]>): void;
  stop(): void;
}

export function startAutonomyShadow(o: AutonomyShadowOptions): AutonomyShadow | null {
  const now = o.now ?? Date.now;
  const name = o.v2 ? "自主（新版影子模式）" : "自主（影子模式）";
  const send = new Set(o.v2?.send);
  const records = new AutonomyLog({ dir: o.configDir, ...(o.v2 ? { file: AUTONOMY_SHADOW2_LOG_FILE } : {}), now, log: o.log });
  records.prune();
  const past = records.list();
  if (past === null) {
    o.log(`${name}：沒有啟動，讀不到舊紀錄（不會覆蓋它）`);
    return null;
  }
  const decide: Decide = createDecide(o.responses, o.v2 ? shadow2System(send) : AUTONOMY_SYSTEM);
  o.log(`${name}：開始，只記錄想做什麼，不動也不出聲${o.responses.available ? "（決策走 ChatGPT 方案，和語音對話共用額度）" : "（ChatGPT 方案還沒登入，先只跑規則、不呼叫模型）"}${o.v2 ? `；另外送出的項目：${o.v2.send.join("、") || "沒有"}` : ""}`);

  const day = (ms: number) => localToday(new Date(ms));
  // 重開 Nous 不會讓一天的上限重新算。
  const rounds = past.filter((r) => r.gate === "pass" && day(Date.parse(r.at)) === day(now())).map((r) => ({ at: Date.parse(r.at), trigger: r.trigger }));
  const says = past.filter((r) => r.tool === "say").map((r) => Date.parse(r.at));
  const acts = past.filter((r) => r.decision === "act").map((r) => ({ at: Date.parse(r.at), action: `${r.tool}:${r.choice}` }));
  const abort = new AbortController();
  let busy = false;
  /** 額度偏低或被拒絕時，到這個時間之前不想。 */
  let quotaUntil = 0;
  let stopped = false;

  const write = (record: AutonomyRecord): void => {
    if (records.add(record) || stopped) return;
    o.log(`${name}：紀錄寫不進去，停止（不會在沒有紀錄的情況下繼續呼叫模型）`);
    stop();
  };

  const run = async (trigger: AutonomyTrigger): Promise<void> => {
    if (stopped) return;
    const at = now();
    const clock = new Date(at);
    const s = o.link.snapshot();
    // 上一次連線留下的 state 不算。
    const state = s.connected && s.stateAt !== null && s.connectedAt !== null && s.stateAt >= s.connectedAt ? s.state : null;
    const today = day(at);
    while (rounds.length && day(rounds[0]!.at) !== today) rounds.shift();
    const result = gate({
      run: "shadow",
      trigger,
      now: at,
      hour: clock.getHours(),
      connected: s.connected,
      stateAgeMs: state ? at - s.stateAt! : null,
      inCall: o.inCall(),
      busy,
      quotaLow: at < quotaUntil,
      roundsToday: rounds.length,
      recent: rounds,
      ...(o.v2 ? { perDay: null } : {}),
    });
    const base: AutonomyRecord = { at: clock.toISOString(), trigger, gate: "pass", would_block: [], decision: null, tool: null, choice: null, model: null, input_chars: null, output_chars: null, input_tokens: null, output_tokens: null, quota_primary_pct: null, quota_secondary_pct: null, ms: null, error: null };
    if (!result.pass || !state) {
      write({ ...base, gate: result.pass ? "stale_state" : result.reason });
      return;
    }
    rounds.push({ at, trigger });
    if (!o.responses.available) {
      write({ ...base, error: "no_model" });
      return;
    }
    busy = true;
    try {
      const saidToday = says.filter((t) => day(t) === today).length;
      const summary = { ...summarize(state, trigger, { hour: clock.getHours(), minute: clock.getMinutes() }, saidToday, lightFor(o.light, s)), ...(talk ? contextFor(send, talk, acts, at) : {}) };
      const d = await decide(summary, optionsFor(s.hello, summary), abort.signal);
      if (d.error === "usage_limit" || quotaIsLow(d.quota)) quotaUntil = now() + QUOTA_PAUSE_MS;
      if (d.decision === "act") acts.push({ at, action: `${d.tool}:${d.choice}` });
      if (d.tool === "say") {
        if (saidToday >= SAY_PER_DAY) base.would_block.push("say_limit");
        says.push(at);
      }
      write({ ...base, decision: d.decision, tool: d.tool, choice: d.choice, model: d.model, input_chars: d.inputChars, output_chars: d.outputChars, input_tokens: d.usage?.input_tokens ?? null, output_tokens: d.usage?.output_tokens ?? null, quota_primary_pct: d.quota?.primary_pct ?? null, quota_secondary_pct: d.quota?.secondary_pct ?? null, ms: Math.max(0, now() - at), error: d.error });
    } finally {
      busy = false;
    }
  };
  // 觸發來自 hub 的監聽器與計時器：這裡的錯誤不能往外丟。錯誤內容不進 log。
  const fire = (trigger: AutonomyTrigger): void => void run(trigger).catch(() => o.log(`${name}：這一輪出錯，略過`));

  const talk = o.v2 ? new TalkTracker({ page: o.v2.page, send, fire, now }) : null;
  const unwatch = watchTriggers(o.link, fire, { tick: true });

  function stop(): void {
    if (stopped) return;
    stopped = true;
    unwatch();
    talk?.stop();
    abort.abort();
    records.flush();
  }
  return { stop, call: (event) => talk?.event(event), phase: (id, phase) => talk?.phase(id, phase) };
}
