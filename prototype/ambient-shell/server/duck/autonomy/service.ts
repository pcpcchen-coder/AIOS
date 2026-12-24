import type { EventMessage, StateMessage } from "../../../shared/duck-link.ts";
import { localToday } from "../../local-date.ts";
import type { DuckLink } from "../link.ts";
import { anthropicClient, createDecide, optionsFor, type Decide, type Decision } from "./decide.ts";
import { gate, privacyOf, TICK_MS, type AutonomyTrigger } from "./gate.ts";
import { AutonomyLog, type AutonomyRecord } from "./log.ts";
import { summarize, voltageFresh } from "./snapshot.ts";

// 影子模式（ADR-0036 階段 0）：觸發、閘門、模型決策照跑，只留紀錄。不動、不出聲、不送任何指令。
// 「不執行」由結構保證：這裡拿到的 link 型別上沒有 sendCommand，也沒有工具的 dispatcher。
// 真的執行（live）還沒有做；到時候是另一個服務，不是在這裡加一個開關。

export type AutonomyLink = Pick<DuckLink, "snapshot" | "onState" | "onEvent">;

/** 主動說話一天最多幾次（使用者 2026-12-24）。影子模式不會真的說，只記下超過了。 */
export const SAY_PER_DAY = 6;

const EVENT_TRIGGERS: Partial<Record<EventMessage["event"], AutonomyTrigger>> = {
  charging_started: "charging_started",
  charging_stopped: "charging_stopped",
  mission_done: "mission_done",
  mission_failed: "mission_failed",
};

export interface AutonomyShadowOptions {
  configDir: string;
  link: AutonomyLink;
  /** 鴨子終端現在有沒有通話。 */
  inCall: () => boolean;
  model: string;
  /** NOUS_DUCK_AUTONOMY_API_KEY；沒有就只跑閘門。 */
  apiKey: string | null;
  log: (line: string) => void;
  now?: () => number;
  /** 測試用：假模型。 */
  decide?: Decide;
}

export interface AutonomyShadow {
  stop(): void;
}

export function startAutonomyShadow(o: AutonomyShadowOptions): AutonomyShadow | null {
  const now = o.now ?? Date.now;
  const records = new AutonomyLog({ dir: o.configDir, now, log: o.log });
  records.prune();
  const past = records.list();
  if (past === null) {
    o.log("自主（影子模式）：沒有啟動，讀不到舊紀錄（不會覆蓋它）");
    return null;
  }
  const decide = o.decide ?? (o.apiKey ? createDecide(anthropicClient(o.apiKey), o.model) : null);
  o.log(`自主（影子模式）：開始，只記錄想做什麼，不動也不出聲${decide ? `（模型 ${o.model}）` : "（沒有 NOUS_DUCK_AUTONOMY_API_KEY，只跑規則、不呼叫模型）"}`);

  const day = (ms: number) => localToday(new Date(ms));
  // 重開 Nous 不會讓一天的上限重新算。
  const rounds = past.filter((r) => r.gate === "pass" && day(Date.parse(r.at)) === day(now())).map((r) => ({ at: Date.parse(r.at), trigger: r.trigger }));
  const says = past.filter((r) => r.tool === "say").map((r) => Date.parse(r.at));
  const abort = new AbortController();
  let busy = false;
  let stopped = false;

  const write = (record: AutonomyRecord): void => {
    if (records.add(record) || stopped) return;
    o.log("自主（影子模式）：紀錄寫不進去，停止（不會在沒有紀錄的情況下繼續呼叫模型）");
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
      privacy: privacyOf(state),
      inCall: o.inCall(),
      busy,
      roundsToday: rounds.length,
      recent: rounds,
    });
    const base: AutonomyRecord = { at: clock.toISOString(), trigger, gate: "pass", would_block: [], decision: null, tool: null, choice: null, model: null, input_tokens: null, output_tokens: null, ms: null, error: null };
    if (!result.pass || !state) {
      write({ ...base, gate: result.pass ? "stale_state" : result.reason });
      return;
    }
    rounds.push({ at, trigger });
    base.would_block = [...result.wouldBlock];
    if (!decide) {
      write({ ...base, error: "no_model" });
      return;
    }
    busy = true;
    try {
      const saidToday = says.filter((t) => day(t) === today).length;
      const summary = summarize(state, trigger, { hour: clock.getHours(), minute: clock.getMinutes() }, saidToday);
      const d: Decision = await decide(summary, optionsFor(s.hello, summary), abort.signal);
      if (d.tool === "say") {
        if (saidToday >= SAY_PER_DAY) base.would_block.push("say_limit");
        says.push(at);
      }
      write({ ...base, decision: d.decision, tool: d.tool, choice: d.choice, model: o.model, input_tokens: d.inputTokens, output_tokens: d.outputTokens, ms: Math.max(0, now() - at), error: d.error });
    } finally {
      busy = false;
    }
  };
  // 觸發來自 hub 的監聽器與計時器：這裡的錯誤不能往外丟。錯誤內容不進 log。
  const fire = (trigger: AutonomyTrigger): void => void run(trigger).catch(() => o.log("自主（影子模式）：這一輪出錯，略過"));

  // 電量：看鴨子自己的預警等級，每次變低只觸發一次；讀值新鮮而且回到 ok 才重置（沒讀過電壓時等級也是 ok）。
  let level = 0;
  const onState = (state: StateMessage): void => {
    const alert = state.battery?.alert_level;
    if (alert === "ok" && voltageFresh(state)) level = 0;
    const next = alert === "critical" ? 2 : alert === "warn" ? 1 : 0;
    if (next <= level) return;
    level = next;
    fire(next === 2 ? "battery_critical" : "battery_warn");
  };
  const offState = o.link.onState(onState);
  const offEvent = o.link.onEvent((event) => {
    const trigger = EVENT_TRIGGERS[event.event];
    if (trigger) fire(trigger);
  });
  const timer = setInterval(() => fire("tick"), TICK_MS);
  timer.unref?.();

  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    offState();
    offEvent();
    abort.abort();
    records.flush();
  }
  return { stop };
}
