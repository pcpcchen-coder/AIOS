import type { AckMessage } from "../../shared/duck-link.ts";
import type { ToolResult, ToolResultReason, ToolResultStatus } from "../../shared/integrations.ts";
import type { ToolDefinition } from "../integrations/contracts.ts";
import type { CommandSpec, ReadbackContext, ReadbackVerdict } from "./exec.ts";
import type { LinkSnapshot } from "./link.ts";
import { DUCK_REJECT_TEXT, DUCK_TEXT } from "./text.ts";

// 請鴨子把畫面投影在地面上（NOUS_DUCK_SHOW=on 才有）。協定：Open_Duck_Mini nous_duck/protocol/README.md「把畫面投影在地面上」（ADR-0040）。
// - 只送給 hello 帶了 projector 的鴨子；種類、圖示、字數上限都看鴨子回報的。能不能投由鴨子的 ack 決定，state.projector 只用來說明。
// - show 的 ack 只代表開始做；show_result 的 ok:true 才是 confirmed，而且只代表畫面送出去了：光有沒有照到地上沒有人知道。
// - 標題與內文不進 log、錯誤訊息或工具結果；太長、畫不出來都請模型改寫，不自動截斷或刪字。
// - 第一版只有卡片與測試圖，沒有圖片。

export const SHOW_TOOL = "app.duck.show" as const;
export const SHOW_OFF_TOOL = "app.duck.show_off" as const;

export const SHOW_TTL_MS = 5_000;

export interface ShowTiming {
  /** 等 ack：鴨子正在關上一個畫面時會晚幾秒，超過 ttl 會回 expired，所以要比 ttl 長。 */
  ackMs: number;
  /** ack 之後最多等 show_result 多久。暖機可能更久，到了就先回 unconfirmed。 */
  maxWaitMs: number;
  /** 在鴨子說的 expect_s 之外多等多久。 */
  marginMs: number;
  /** show_off 的 ack 之後等它關好。 */
  offMs: number;
}
export const SHOW_TIMING: ShowTiming = { ackMs: 6_500, maxWaitMs: 48_000, marginMs: 5_000, offMs: 10_000 };
export const SHOW_TIMEOUT_MS = 60_000;
export const SHOW_OFF_TIMEOUT_MS = 20_000;
if (SHOW_TIMING.ackMs + SHOW_TIMING.maxWaitMs >= SHOW_TIMEOUT_MS || SHOW_TIMING.ackMs + SHOW_TIMING.offMs >= SHOW_OFF_TIMEOUT_MS) throw new Error("app.duck.show 的時限太短");

/** 這個工具做得到的種類（協定另有 image，第一版不提供）。 */
const KINDS = ["card", "test"] as const;

export const SHOW_TEXT = {
  sent: "畫面送到投影機了。可以說「我把畫面送到投影機了」；光有沒有照到地上不知道，不要說已經照在地上。",
  pending: "鴨子收下了，但還沒回報畫面送出去了沒有，可能還在暖機。可以說還在準備，不要說已經投影；要知道結果，用 app.duck.status 看 projector 的 request_id 是不是這一次的。",
  off: "投影畫面關掉了。可以說「我把畫面關掉了」；投影機本身有沒有關電源不知道，不要說投影機關機了。",
  offPowerStuck: "畫面關了，但投影機電源沒關掉。照實這樣說，請使用者自己關投影機。",
  offPending: "鴨子收下了，但還沒回報畫面關掉了，沒有確認。",
  none: "鴨子沒有回報可以投影（功能沒有打開，或鴨子的程式太舊），沒有送出。照實說現在不能投影。",
  kindNotOffered: "鴨子現在不收這種畫面，沒有送出。",
  empty: "卡片沒有字，沒有送出。title 和 lines 至少要有一個。",
  testWithText: "測試圖不能帶字，沒有送出。要顯示字請用 card。",
  tooLong: "字太多，投影不了，畫面沒有變。照 data.limits 的上限縮短後再送一次；不要自己說已經投影。",
  unsupportedChar: "裡面有鴨子畫不出來的字（例如 emoji），畫面沒有變。改寫成一般文字後再送一次；要圖案請用 icon。",
  unknownIcon: "沒有這個圖示，畫面沒有變。只能用 data.icons 裡的名稱，或不要帶 icon。",
  badContent: "鴨子說內容不對，畫面沒有變。",
  disabled: "鴨子那邊沒有打開投影功能，沒有投影。照實說投影沒有啟用。",
  closed: "鴨子的程式正在結束，這次沒有投影。",
  rendererMissing: "鴨子沒有裝畫圖用的套件，投影不了。",
  fontMissing: "鴨子沒有可以用的中文字型，投影不了。",
  hdmiDisconnected: "鴨子沒有偵測到投影機（HDMI 沒有裝置），投影不了。請使用者看一下投影機的線和電源。",
  hdmiUnknown: "鴨子讀不到 HDMI 的狀態，不知道有沒有接投影機，這次沒有投影。",
  lowBattery: "鴨子的電池電壓偏低，現在不能投影。照實這樣說，不要說什麼時候會恢復。",
  screenUnavailable: "鴨子打不開畫面輸出，投影不了。",
  unknownCause: "投影不了，原因不明。照實這樣說，不要猜。",
  superseded: "這個畫面還沒顯示就被新的畫面取代了。",
  cancelled: "這個畫面還沒顯示就被取消了。",
  powerFailed: "投影機的電源打不開，沒有投影。",
  renderFailed: "鴨子畫不出這個畫面，沒有投影。",
  screenWriteFailed: "鴨子送出畫面時失敗，沒有投影。",
  resultTimeout: "鴨子太久沒把畫面準備好，沒有投影。",
} as const;
type Key = keyof typeof SHOW_TEXT;

export const SHOW_TEXT_EN: Record<Key, string> = {
  sent: "The picture was sent to the projector. You may say \"I sent the picture to the projector\"; whether light reached the floor is not known, so do not say it is on the floor.",
  pending: "The duck accepted, but has not reported yet whether the picture was sent; it may still be warming up. You may say it is still getting ready, not that it is projecting. To find out, use app.duck.status and see whether projector.request_id is this one.",
  off: "The projected picture is off. You may say \"I turned the picture off\"; whether the projector itself is powered down is not known, so do not say the projector is off.",
  offPowerStuck: "The picture is off, but the projector's power did not switch off. Say exactly that and ask the user to turn the projector off.",
  offPending: "The duck accepted, but has not reported that the picture is off; not confirmed.",
  none: "The duck does not report that it can project (the feature is off, or its software is too old); nothing was sent. Say plainly that projecting is not possible right now.",
  kindNotOffered: "The duck does not take this kind of picture right now; nothing was sent.",
  empty: "The card has no text; nothing was sent. At least one of title and lines is needed.",
  testWithText: "The test picture cannot carry text; nothing was sent. Use card to show text.",
  tooLong: "Too much text to project; the picture did not change. Shorten it to the limits in data.limits and send it again; do not say it is projected.",
  unsupportedChar: "It contains characters the duck cannot draw (emoji, for example); the picture did not change. Rewrite it in plain text and send it again; use icon for a symbol.",
  unknownIcon: "There is no such icon; the picture did not change. Use only names in data.icons, or leave icon out.",
  badContent: "The duck says the content is not right; the picture did not change.",
  disabled: "Projecting is not turned on at the duck; nothing was projected. Say plainly that it is not enabled.",
  closed: "The duck's software is shutting down; nothing was projected this time.",
  rendererMissing: "The duck does not have the drawing package installed, so it cannot project.",
  fontMissing: "The duck has no usable Chinese font, so it cannot project.",
  hdmiDisconnected: "The duck does not detect a projector (no device on HDMI), so it cannot project. Ask the user to check the projector's cable and power.",
  hdmiUnknown: "The duck cannot read the HDMI state, so it is not known whether a projector is connected; nothing was projected this time.",
  lowBattery: "The duck's battery voltage is low, so it cannot project right now. Say exactly that; do not say when it will recover.",
  screenUnavailable: "The duck cannot open its screen output, so it cannot project.",
  unknownCause: "Projecting is not possible, for an unknown reason. Say exactly that; do not guess.",
  superseded: "This picture was replaced by a newer one before it was shown.",
  cancelled: "This picture was cancelled before it was shown.",
  powerFailed: "The projector's power could not be switched on; nothing was projected.",
  renderFailed: "The duck could not draw this picture; nothing was projected.",
  screenWriteFailed: "The duck failed while sending the picture out; nothing was projected.",
  resultTimeout: "The duck took too long to get the picture ready; nothing was projected.",
};

/** ack 的 cause（state.projector.reason 也是這些值）。不認得的一律說原因不明。 */
const CAUSES: Record<string, { text: Key; reason?: ToolResultReason }> = {
  projector_disabled: { text: "disabled" },
  projector_closed: { text: "closed" },
  renderer_missing: { text: "rendererMissing" },
  font_missing: { text: "fontMissing" },
  hdmi_disconnected: { text: "hdmiDisconnected" },
  hdmi_unknown: { text: "hdmiUnknown" },
  low_battery: { text: "lowBattery" },
  screen_unavailable: { text: "screenUnavailable" },
  too_long: { text: "tooLong", reason: "invalid_arguments" },
  unsupported_char: { text: "unsupportedChar", reason: "invalid_arguments" },
  unknown_icon: { text: "unknownIcon", reason: "invalid_arguments" },
  bad_image: { text: "badContent", reason: "invalid_arguments" },
  bad_content: { text: "badContent", reason: "invalid_arguments" },
};

/** show_result 沒成功的原因。 */
const RESULTS: Record<string, Key> = {
  superseded: "superseded",
  cancelled: "cancelled",
  power_failed: "powerFailed",
  render_failed: "renderFailed",
  screen_unavailable: "screenUnavailable",
  screen_write_failed: "screenWriteFailed",
  hdmi_disconnected: "hdmiDisconnected",
  low_battery: "lowBattery",
  timeout: "resultTimeout",
};

const own = <T>(table: Record<string, T>, key: string | undefined): T | undefined => (key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined);

export function showToolDefinitions(terminal: string): readonly ToolDefinition[] {
  const common = { effect: "reversible_write", enabled: true, supportedRoutes: ["api_key", "live"], pages: [terminal] } as const;
  const needs = "鴨子要接好投影機並打開投影功能。";
  return [
    {
      ...common,
      id: SHOW_TOOL,
      description:
        "請鴨子用身上的投影機投一張大字卡片（kind: card）或測試圖（kind: test）。只在使用者開口要求把東西投影、顯示在地上時用。字要少而大：title 是標題，lines 是內文，用換行分行；兩個至少要有一個。不要用 emoji，要圖案用 icon。再送一次就直接換畫面。不能投照片、影片或網頁。暖機可能要幾十秒，先說一句「我準備一下畫面」再呼叫。只有 confirmed 才能說「我把畫面送到投影機了」；不能說已經照在地上了。",
      descriptionEn:
        "Ask the duck to project one large-text card (kind: card) or a test picture (kind: test) with its own projector. Use it only when the user asks to project something or show it on the floor. Keep the text short and large: title is the heading, lines is the body, one line per newline; at least one of them is needed. No emoji; use icon for a symbol. Sending again replaces the picture. It cannot project photos, videos or web pages. Warming up may take tens of seconds, so say \"let me get the picture ready\" before calling. Only when confirmed may you say \"I sent the picture to the projector\"; never say it is on the floor.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", description: "card 大字卡片、test 測試圖（不帶字）", enum: KINDS },
          title: { type: "string", description: "標題", maxLength: 400 },
          lines: { type: "string", description: "內文，用換行分行", maxLength: 4_000 },
          icon: { type: "string", description: "圖示名稱，只能用說明裡列出的", maxLength: 48 },
        },
        required: ["kind"],
        additionalProperties: false,
      },
      timeoutMs: SHOW_TIMEOUT_MS,
      catalog: { summary: "請鴨子把大字卡片投影出來。", examples: ["把今天的晚餐投影在地上", "投一張測試圖"], needs, domain: null, hidden: true },
    },
    {
      ...common,
      id: SHOW_OFF_TOOL,
      description: "關掉鴨子正在投影的畫面。使用者說「關掉投影」「不用投了」時用。只有 confirmed 才能說畫面關掉了；message 說投影機電源沒關掉時要照實說。",
      descriptionEn: "Turn off the picture the duck is projecting. Use it for \"turn off the projection\" or \"stop projecting\". Say the picture is off only when confirmed; if the message says the projector's power did not switch off, say so.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      timeoutMs: SHOW_OFF_TIMEOUT_MS,
      catalog: { summary: "關掉鴨子的投影畫面。", examples: ["關掉投影"], needs, domain: null, hidden: true },
    },
  ];
}

type Snapshot = Pick<LinkSnapshot, "connected" | "connectedAt" | "hello" | "state" | "stateAt">;

/** 這次連線的鴨子回報的投影資料；沒有連線或沒有宣告是 null。斷線前的 state 不沿用。 */
function offered(s: Snapshot) {
  const hello = s.connected ? s.hello?.projector : undefined;
  if (!hello) return null;
  const state = s.stateAt !== null && s.connectedAt !== null && s.stateAt >= s.connectedAt ? s.state?.projector : undefined;
  return { hello, state, mock: hello.status === "mock" || state?.mock === true };
}

/** app.duck.status 的 projector。欄位是 null 代表這次連線還沒收到。 */
export function projectorView(s: Snapshot): Record<string, unknown> | null {
  const p = offered(s);
  if (!p) return null;
  const { state } = p;
  return {
    status: p.hello.status,
    ready: state?.ready ?? null,
    ...(state?.reason ? { reason: state.reason } : {}),
    on: state?.on ?? null,
    kind: state?.kind ?? null,
    request_id: state?.request_id ?? null,
    power: state?.power ?? "unknown",
    ...(state?.power_off_failed ? { power_off_failed: true } : {}),
    mock: p.mock,
  };
}

/** 工具說明後面接的一句：字數上限、能用的圖示、現在能不能投。 */
export function showNote(s: Snapshot, locale: "zh-TW" | "en"): string {
  const en = locale === "en";
  if (!s.connected) return en ? " The duck is not connected, so it is not known whether it can project: do not claim it can." : "鴨子現在沒有連線，不知道能不能投影：不要說可以。";
  const p = offered(s);
  if (!p) return en ? " The duck does not report that it can project right now: do not claim it can." : "鴨子現在沒有回報可以投影：不要說可以。";
  const { title_chars: title, lines, line_chars: line } = p.hello.card;
  const icons = p.hello.icons.slice(0, 40).join(en ? ", " : "、");
  const parts = en
    ? [` Limits: title up to ${title} characters; up to ${lines} lines of ${line} characters each.`, icons ? ` Icons: ${icons}.` : " No icons are available; leave icon out."]
    : [`上限：title ${title} 個字，lines 最多 ${lines} 行、每行 ${line} 個字。`, icons ? `icon 可以用：${icons}。` : "現在沒有圖示可以用，不要帶 icon。"];
  if (p.hello.status === "unsupported" || p.state?.ready === false) parts.push(en ? " The duck reports that it cannot project right now; you may still try once when asked." : "鴨子回報現在投不了；使用者要求時還是可以試一次。");
  if (p.mock) parts.push(en ? " This is a simulated projector, not a real one." : "這是模擬的投影機，不是真的。");
  return parts.join("");
}

/** 字數：原文有幾個 Unicode code point（兩端共用範例 tests/fixtures/duck-link/show-text.json）。 */
export const codePoints = (text: string): number => [...text].length;

/** 工具的 lines（換行分隔的字串）→ 協定的字串陣列。只去掉結尾的換行，其他原樣保留。 */
export function splitLines(text: string): string[] {
  const body = text.replace(/[\r\n]+$/, "");
  return body ? body.split(/\r\n|\r|\n/) : [];
}

export interface ShowReply {
  status: ToolResultStatus;
  message: string;
  reason?: ToolResultReason;
  data?: Record<string, unknown>;
}

export interface ShowDeps {
  snapshot: () => LinkSnapshot;
  run: (spec: Omit<CommandSpec, "signal" | "requestId">) => Promise<ToolResult>;
  wrap: (reply: ShowReply) => ToolResult;
  timing: ShowTiming;
}

const refusal = (text: Key, reason: ToolResultReason, data: Record<string, unknown> = {}): ShowReply => ({ status: "refused", message: SHOW_TEXT[text], reason, data: { sent: false, ...data } });

/** 模型的參數 → 指令參數；鴨子回報的上限先在這裡看一次。data 只帶上限與可用名稱，不帶內容。 */
function plan(args: Record<string, unknown>, hello: NonNullable<ReturnType<typeof offered>>["hello"]): { params: Record<string, unknown> } | { reply: ShowReply } {
  const no = (text: Key, data?: Record<string, unknown>) => ({ reply: refusal(text, "invalid_arguments", data) });
  const kind = String(args.kind);
  if (!hello.kinds.includes(kind)) return { reply: refusal("kindNotOffered", "unavailable") };
  const title = typeof args.title === "string" ? args.title : "";
  const lines = splitLines(typeof args.lines === "string" ? args.lines : "");
  const icon = typeof args.icon === "string" ? args.icon : "";
  if (kind === "test") return title || lines.length || icon ? no("testWithText") : { params: { kind } };
  if (![title, ...lines].some((text) => text.trim())) return no("empty");
  const limits = hello.card;
  const over = [
    ...(codePoints(title) > limits.title_chars ? ["title"] : []),
    ...(lines.length > limits.lines ? ["line_count"] : []),
    ...(lines.some((line) => codePoints(line) > limits.line_chars) ? ["line_length"] : []),
  ];
  if (over.length) return no("tooLong", { over, limits });
  if (icon && !hello.icons.includes(icon)) return no("unknownIcon", { icons: hello.icons.slice(0, 40) });
  return { params: { kind, ...(title ? { title } : {}), ...(lines.length ? { lines } : {}), ...(icon ? { icon } : {}) } };
}

/** 鴨子拒絕：只帶代碼，不轉交 detail。 */
function rejected(ack: AckMessage, hello: NonNullable<ReturnType<typeof offered>>["hello"] | undefined): ShowReply {
  const reason = ack.reason ?? "internal";
  const data = { duck_reason: reason, ...(ack.cause ? { cause: ack.cause } : {}) };
  const known = own(CAUSES, ack.cause);
  if (known) {
    const help = known.text === "tooLong" && hello ? { limits: hello.card } : known.text === "unknownIcon" && hello ? { icons: hello.icons.slice(0, 40) } : {};
    return { status: "refused", message: SHOW_TEXT[known.text], reason: known.reason ?? "unavailable", data: { ...data, ...help } };
  }
  if (reason === "expired") return { status: "refused", message: `${DUCK_TEXT.rejectedPrefix}${DUCK_REJECT_TEXT.expired}`, reason: "timeout", data };
  return { status: "refused", message: SHOW_TEXT.unknownCause, reason: "unavailable", data };
}

async function showReadback(c: ReadbackContext, timing: ShowTiming): Promise<ReadbackVerdict | "link_lost" | "aborted"> {
  const expected = c.ack.applied?.expect_s;
  const wait = typeof expected === "number" && Number.isFinite(expected) && expected >= 0 ? Math.min(timing.maxWaitMs, expected * 1_000 + timing.marginMs) : timing.maxWaitMs;
  const id = { request_id: c.requestId };
  const got = await c.link.waitFor((o) => o.kind === "event" && o.event.event === "show_result" && o.event.request_id === c.requestId, { sinceSeq: c.sentSeq, timeoutMs: wait, ...(c.signal ? { signal: c.signal } : {}) });
  if (got === "link_lost" || got === "aborted") return got;
  if (got === "timeout" || got.kind !== "event") return { status: "unconfirmed", message: SHOW_TEXT.pending, data: id };
  const { data, reason } = got.event;
  const mock = data?.mock === true ? { mock: true } : {};
  if (data?.ok === true) return { status: "confirmed", message: SHOW_TEXT.sent, data: { ...id, ...mock, light_on_floor: "unknown" } };
  return { status: "failed", message: SHOW_TEXT[own(RESULTS, reason) ?? "unknownCause"], data: { ...id, ...mock, show_reason: reason ?? "unknown" } };
}

async function offReadback(c: ReadbackContext, timing: ShowTiming): Promise<ReadbackVerdict | "link_lost" | "aborted"> {
  const done = (stuck: boolean): ReadbackVerdict => ({ status: "confirmed", message: stuck ? SHOW_TEXT.offPowerStuck : SHOW_TEXT.off, ...(stuck ? { data: { power_off_failed: true } } : {}) });
  // 本來就關著：電源之前有沒有關成，看最新的 state。
  if (c.ack.applied?.on === false) return done(c.link.snapshot().state?.projector?.power_off_failed === true);
  const got = await c.link.waitFor((o) => (o.kind === "event" ? o.event.event === "show_ended" : o.state.projector?.on === false), { sinceSeq: c.ackSeq, timeoutMs: timing.offMs, ...(c.signal ? { signal: c.signal } : {}) });
  if (got === "link_lost" || got === "aborted") return got;
  if (got === "timeout") return { status: "unconfirmed", message: SHOW_TEXT.offPending };
  return done(got.kind === "event" ? got.event.data?.power_off_failed === true : got.state.projector?.power_off_failed === true);
}

/** 執行 app.duck.show 或 app.duck.show_off。投影機是模擬的就一路標示，即使鴨子的其他部分是真的。 */
export async function runShow(tool: typeof SHOW_TOOL | typeof SHOW_OFF_TOOL, args: Record<string, unknown>, deps: ShowDeps): Promise<ToolResult> {
  const before = deps.snapshot();
  const p = offered(before);
  const simulated = p?.mock === true;
  const mark = (result: ToolResult): ToolResult => {
    const data = result.data as Record<string, unknown> | undefined;
    if (!(simulated || data?.mock === true || offered(deps.snapshot())?.mock) || result.message.startsWith(DUCK_TEXT.mockPrefix)) return result;
    return { ...result, message: `${DUCK_TEXT.mockPrefix}${result.message}`, data: { ...data, mock: true } };
  };
  // 沒連線時交給 runDuckCommand 說「沒有連線」。
  if (before.connected && !p) return deps.wrap(refusal("none", "unavailable", { duck_reason: "unsupported" }));
  const common = {
    ttlMs: SHOW_TTL_MS,
    ackTimeoutMs: deps.timing.ackMs,
    skipCapabilityCheck: true,
    onRejected: (ack: AckMessage, snap: LinkSnapshot) => deps.wrap(rejected(ack, offered(snap)?.hello)),
  };
  if (tool === SHOW_OFF_TOOL) return mark(await deps.run({ ...common, action: "show_off", readback: (c) => offReadback(c, deps.timing) }));
  const planned = p ? plan(args, p.hello) : { params: { kind: "test" } };
  if ("reply" in planned) return mark(deps.wrap(planned.reply));
  return mark(await deps.run({ ...common, action: "show", params: planned.params, readback: (c) => showReadback(c, deps.timing) }));
}
