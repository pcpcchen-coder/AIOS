import type { EventMessage, StateMessage } from "../../../shared/duck-link.ts";
import type { DuckLink } from "../link.ts";
import { TICK_MS, type AutonomyTrigger } from "./gate.ts";
import { voltageFresh } from "./snapshot.ts";

// 什麼事會讓鴨子想一輪（ADR-0036 §3.2）。影子模式與真的執行共用；只聽，不送任何東西。

/** link 的唯讀部分：型別上沒有 sendCommand。 */
export type AutonomyLink = Pick<DuckLink, "snapshot" | "onState" | "onEvent">;

const EVENT_TRIGGERS: Partial<Record<EventMessage["event"], AutonomyTrigger>> = {
  charging_started: "charging_started",
  charging_stopped: "charging_stopped",
  mission_done: "mission_done",
  mission_failed: "mission_failed",
};

/** 開始聽；回傳停止的函式。tick：要不要每小時檢查一次（只給影子模式）。 */
export function watchTriggers(link: AutonomyLink, fire: (trigger: AutonomyTrigger) => void, options: { tick: boolean }): () => void {
  // 電量：看鴨子自己的預警等級，每次變低只觸發一次；讀值新鮮而且回到 ok 才重置（沒讀過電壓時等級也是 ok）。
  let level = 0;
  const offState = link.onState((state: StateMessage): void => {
    const alert = state.battery?.alert_level;
    if (alert === "ok" && voltageFresh(state)) level = 0;
    const next = alert === "critical" ? 2 : alert === "warn" ? 1 : 0;
    if (next <= level) return;
    level = next;
    fire(next === 2 ? "battery_critical" : "battery_warn");
  });
  const offEvent = link.onEvent((event) => {
    const trigger = EVENT_TRIGGERS[event.event];
    if (trigger) fire(trigger);
  });
  const timer = options.tick ? setInterval(() => fire("tick"), TICK_MS) : null;
  timer?.unref?.();
  return () => {
    if (timer) clearInterval(timer);
    offState();
    offEvent();
  };
}
