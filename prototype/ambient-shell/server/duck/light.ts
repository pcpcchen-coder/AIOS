import type { AckMessage, HelloMessage, StateMessage } from "../../shared/duck-link.ts";
import type { IntegrationToolId, ToolResultReason } from "../../shared/integrations.ts";
import type { ToolDefinition } from "../integrations/contracts.ts";
import type { ReadbackContext, ReadbackVerdict } from "./exec.ts";
import type { LinkSnapshot } from "./link.ts";

// 鴨子身上的燈（NOUS_DUCK_LIGHT=on 才有）。協定：Open_Duck_Mini nous_duck/protocol/README.md「鴨子燈」。
// - 有沒有燈只看鴨子這次連線的 hello.light；沒帶就不送。開或關只看 state.light，不沿用斷線前的值。
// - ack 的 applied.on 是鴨子寫完後讀回來的 GPIO 輸出，和要求相同才是 confirmed。鴨子沒有感測器知道燈真的亮了。
// - 只有開和關；沒有時段、時間長度或次數的限制。

export const LIGHT_TOOL = "app.duck.light" as const satisfies IntegrationToolId;
export const LIGHT_TTL_MS = 3_000;

export const LIGHT_TEXT = {
  on: "鴨子的燈打開了（讀回控制燈的輸出是開）。可以說「我把燈打開了」；鴨子看不到燈有沒有真的亮，不要說燈亮了。",
  off: "鴨子的燈關掉了（讀回控制燈的輸出是關）。可以說「我把燈關掉了」。",
  noReadback: "鴨子收下了，但沒有回報燈現在是開還是關，沒有確認。",
  none: "鴨子沒有回報身上有可以用的燈（還沒裝、沒有打開，或鴨子的程式太舊），沒有送出。照實說現在沒有燈可以用。",
  disabled: "鴨子那邊沒有打開燈的功能，燈沒有動。照實說燈沒有啟用。",
  closed: "鴨子的程式正在結束，這次沒有開關燈。",
  openFailed: "鴨子打不開控制燈的腳位，這次沒有動。照實說燈現在不能用。",
  uncertain: "鴨子試了，但沒有成功，不確定燈現在是開還是關。照實說不確定，請使用者看一下。",
} as const;

export const LIGHT_TEXT_EN: Record<keyof typeof LIGHT_TEXT, string> = {
  on: "The duck's lamp was switched on (its control output reads back as on). You may say \"I switched my lamp on\"; the duck cannot see whether it really gives light, so do not say it is lit.",
  off: "The duck's lamp was switched off (its control output reads back as off). You may say \"I switched my lamp off\".",
  noReadback: "The duck accepted, but did not report whether the lamp is now on or off; not confirmed.",
  none: "The duck does not report a usable lamp (not fitted, not turned on, or its software is too old); nothing was sent. Say plainly that there is no lamp to use right now.",
  disabled: "The lamp feature is not turned on at the duck; the lamp was not changed. Say plainly that the lamp is not enabled.",
  closed: "The duck's software is shutting down; the lamp was not switched this time.",
  openFailed: "The duck could not open the pin that controls the lamp; nothing changed this time. Say plainly that the lamp cannot be used right now.",
  uncertain: "The duck tried but did not succeed, and it is not certain whether the lamp is on or off. Say so plainly and ask the user to look.",
};

const NOTE = {
  offline: ["鴨子現在沒有連線，不知道身上有沒有燈：不要說自己有燈。", "The duck is not connected, so it is not known whether it has a lamp: do not claim to have one."],
  none: ["鴨子現在沒有回報身上有燈：不要說自己有燈。", "The duck does not report a lamp right now: do not claim to have one."],
  on: ["現在是開著。", "It is on now."],
  off: ["現在是關著。", "It is off now."],
  unknown: ["現在不知道是開還是關。", "Whether it is on is not known right now."],
  broken: ["鴨子回報燈現在不能用；使用者要求時還是可以試一次。", "The duck reports that the lamp cannot be used right now; you may still try once when asked."],
  mock: ["這是模擬的燈，不是真的。", "This is a simulated lamp, not a real one."],
} as const;

export function lightToolDefinition(): ToolDefinition {
  return {
    id: LIGHT_TOOL,
    description: "開關鴨子自己身上的燈（on：true 開、false 關），只有開和關，不能調亮度。使用者說「把你的燈打開」「鴨子關燈」時用。家裡的燈是家電，不用這個。只有 confirmed 才能說開好或關好了；其他結果照 message 說原因。",
    descriptionEn: "Switch the lamp on the duck's own body (on: true for on, false for off). On and off only, no brightness. Use it for \"turn your light on\" or \"duck, light off\". Lights in the house are home devices; do not use this for them. Only a confirmed result means it was switched; otherwise give the reason in the message.",
    inputSchema: { type: "object", properties: { on: { type: "boolean", description: "true 開燈，false 關燈" } }, required: ["on"], additionalProperties: false },
    effect: "reversible_write",
    enabled: true,
    timeoutMs: 4_000,
    supportedRoutes: ["api_key", "live"],
    catalog: { summary: "開關鴨子身上的燈。", examples: ["鴨子，把你的燈打開", "鴨子關燈"], needs: "鴨子要裝好燈並打開這個功能。", domain: null },
  };
}

export interface LightView {
  status: NonNullable<HelloMessage["light"]>["status"];
  /** 最新 state 的回報；這次連線還沒收到或鴨子讀不到是 null。 */
  on: boolean | null;
  mock: boolean;
}

/** 這次連線的鴨子有沒有燈；沒有連線或沒有宣告是 null。 */
export function lightView(s: Pick<LinkSnapshot, "connected" | "connectedAt" | "hello" | "state" | "stateAt">): LightView | null {
  const light = s.connected ? s.hello?.light : undefined;
  if (!light) return null;
  const state: StateMessage["light"] = s.stateAt !== null && s.connectedAt !== null && s.stateAt >= s.connectedAt ? s.state?.light : undefined;
  return { status: light.status, on: state?.on ?? null, mock: light.status === "mock" || state?.mock === true };
}

/** 工具說明後面接的一句：現在有沒有燈、開著還是關著；沒有連線時說不知道。 */
export function lightNote(s: Parameters<typeof lightView>[0], locale: "zh-TW" | "en"): string {
  const v = lightView(s);
  const keys: (keyof typeof NOTE)[] = !s.connected ? ["offline"] : !v ? ["none"] : [v.status === "unsupported" ? "broken" : v.on === null ? "unknown" : v.on ? "on" : "off", ...(v.mock ? (["mock"] as const) : [])];
  return keys.map((k) => (locale === "en" ? ` ${NOTE[k][1]}` : NOTE[k][0])).join("");
}

export async function lightReadback(c: ReadbackContext, on: boolean): Promise<ReadbackVerdict> {
  const read = c.ack.applied?.on;
  if (read === on) return { status: "confirmed", message: on ? LIGHT_TEXT.on : LIGHT_TEXT.off };
  return typeof read === "boolean" ? { status: "failed", message: LIGHT_TEXT.uncertain } : { status: "unconfirmed", message: LIGHT_TEXT.noReadback };
}

const REJECTED: Record<string, { status: "refused" | "failed"; reason: ToolResultReason; message: string }> = {
  light_disabled: { status: "refused", reason: "unavailable", message: LIGHT_TEXT.disabled },
  light_closed: { status: "refused", reason: "unavailable", message: LIGHT_TEXT.closed },
  light_open_failed: { status: "refused", reason: "unavailable", message: LIGHT_TEXT.openFailed },
  // 這兩種可能已經動了：不能用 refused（＝沒有執行）。
  light_write_failed: { status: "failed", reason: "adapter_error", message: LIGHT_TEXT.uncertain },
  light_readback_mismatch: { status: "failed", reason: "adapter_error", message: LIGHT_TEXT.uncertain },
};

/** 鴨子拒絕的原因。不認得的 hardware_fault 也當成不確定；其他不認得的回 null（走一般的拒絕說法）。 */
export function lightRejected(ack: AckMessage) {
  if (ack.cause !== undefined && Object.hasOwn(REJECTED, ack.cause)) return REJECTED[ack.cause]!;
  return ack.reason === "hardware_fault" ? REJECTED.light_write_failed! : null;
}
