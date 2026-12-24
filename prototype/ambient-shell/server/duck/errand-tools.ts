import { randomUUID } from "node:crypto";
import { nextDateFor, parseClock, wallTime, wallToEpoch } from "../../shared/alarm-schedule.ts";
import type { DuckErrand } from "../../shared/duck-link.ts";
import { toolResult, type IntegrationToolId, type ToolResult, type ToolResultReason, type ToolResultStatus } from "../../shared/integrations.ts";
import type { ExecutionContext, ToolDefinition } from "../integrations/contracts.ts";
import { systemTimeZone } from "../local-date.ts";
import { DUCK_ERRAND_TEXT as TEXT } from "./errand-text.ts";
import { errandPhase, type DuckErrands, type ErrandReply } from "./errands.ts";
import type { DuckPlacesFile } from "./places.ts";

// ADR-0035：用說的看、設、取消叫人起床的預約。只有 NOUS_DUCK_ERRANDS=on 才註冊（鴨子 Adapter 帶 errands 時）。
// 設預約分兩步，因為 duckd 聽不到使用者有沒有說「對」：
//   errand_prepare 只算時間、給草稿，不送任何指令；
//   errand_create 要在鴨子終端的頁面真的念過一段話、念完回到聽之後才送（onPhase）。
// 念的內容對不對、使用者是不是真的說「對」，核心聽不到，靠模型照說明做。

export const ERRAND_TOOL = {
  list: "app.duck.errands",
  prepare: "app.duck.errand_prepare",
  create: "app.duck.errand_create",
  cancel: "app.duck.errand_cancel",
  off: "app.duck.errand_unattended_off",
} as const satisfies Record<string, IntegrationToolId>;

const ROUTES = ["api_key", "live"] as const;
const NEEDS = "鴨子要開機並連上 Nous。";
const PLACE = /^[a-z0-9_]{1,48}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const DRAFT_TTL_MS = 120_000;
/** 結果資料上限 4 KB：列最近的幾張，其他只說還有幾張。 */
export const MAX_LISTED = 12;

/** pages 由 Adapter 換成鴨子終端的 ID（prepare、create 只給在鴨子旁邊說的通話；duckd 另有在場檢查）。 */
export function errandToolDefinitions(terminal: string): readonly ToolDefinition[] {
  return [
    {
      id: ERRAND_TOOL.list,
      description: "查鴨子上叫人起床的預約（幾點、去哪裡、狀態）與沒人在場時出發的總開關。取消之前先用這個拿 errand_id。這是鴨子走過去叫人，和 Nous 的鬧鐘（app.alarm）不同。",
      descriptionEn: "Read the duck's wake-up plans (when, where, state) and the switch for setting off with nobody present. Use it to get an errand_id before cancelling. The duck walks over to wake someone; this is not Nous's own alarm (app.alarm).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      effect: "read",
      enabled: true,
      timeoutMs: 6_000,
      supportedRoutes: ROUTES,
      catalog: { summary: "查鴨子叫人起床的預約。", examples: ["鴨子有哪些預約？"], needs: NEEDS, domain: null, hidden: true },
    },
    {
      id: ERRAND_TOOL.prepare,
      description: "設預約的第一步：使用者說幾點請鴨子去某處叫人起床時呼叫。這一步還沒有設定，只把時間算好；要把回傳的地點、日期、星期和時間念給使用者聽，等他明確說對，才能呼叫 app.duck.errand_create。使用者沒說清楚時間或地點就先問，不要猜。只說要鬧鐘、沒有說鴨子過去時，用 app.alarm。",
      descriptionEn: "Step one of a plan: call when the user asks the duck to go somewhere at a given time to wake someone. Nothing is set yet; this only works out the time. Read the returned place, date, weekday and time to the user and wait for a clear yes before app.duck.errand_create. If the time or place is unclear, ask, never guess. For a plain alarm without the duck going there, use app.alarm.",
      inputSchema: {
        type: "object",
        properties: {
          place: { type: "string", description: "地點 ID，和 app.duck.go_to 用的一樣", minLength: 1, maxLength: 48 },
          time: { type: "string", description: "當地時間，24 小時制 HH:MM，例如 07:00", minLength: 3, maxLength: 5 },
          date: { type: "string", description: "當地日期 YYYY-MM-DD；沒給就是下一次到這個時間", minLength: 10, maxLength: 10 },
        },
        required: ["place", "time"],
        additionalProperties: false,
      },
      effect: "read",
      enabled: true,
      timeoutMs: 2_000,
      supportedRoutes: ROUTES,
      pages: [terminal],
      catalog: { summary: "準備一張叫人起床的預約，念給你確認。", examples: ["明天七點去叫弟弟起床"], needs: NEEDS, domain: null, hidden: true },
    },
    {
      id: ERRAND_TOOL.create,
      description: "設預約的第二步：念過 app.duck.errand_prepare 的內容、使用者明確說對之後才呼叫。使用者沒有回答、說不對或改了時間地點時不要呼叫。confirmed 代表鴨子存好了，不代表時間到了一定會去。",
      descriptionEn: "Step two of a plan: call only after reading out what app.duck.errand_prepare returned and hearing a clear yes. Do not call it when the user has not answered, said no, or changed the time or place. Confirmed means the duck stored it, not that it will go.",
      inputSchema: { type: "object", properties: { draft_id: { type: "string", description: "app.duck.errand_prepare 回傳的 draft_id", minLength: 8, maxLength: 40 } }, required: ["draft_id"], additionalProperties: false },
      effect: "reversible_write",
      enabled: true,
      timeoutMs: 12_000,
      supportedRoutes: ROUTES,
      pages: [terminal],
      catalog: { summary: "你確認之後，把叫人起床的預約存到鴨子上。", examples: ["對"], needs: NEEDS, domain: null, hidden: true },
    },
    {
      id: ERRAND_TOOL.cancel,
      description: "取消一張預約。errand_id 只能用 app.duck.errands 查到的；使用者說的對到兩張以上時先問是哪一張。只有 confirmed 才說取消了；鴨子已經在路上時會是 unconfirmed，只能說「我叫它停了」。",
      descriptionEn: "Cancel one plan. Only use an errand_id from app.duck.errands; if what the user said matches more than one, ask which. Say it is cancelled only when confirmed; if the duck is already on its way the result is unconfirmed, so only say \"I told it to stop\".",
      inputSchema: { type: "object", properties: { errand_id: { type: "string", description: "app.duck.errands 回傳的 errand_id", minLength: 1, maxLength: 64 } }, required: ["errand_id"], additionalProperties: false },
      effect: "reversible_write",
      enabled: true,
      timeoutMs: 6_000,
      supportedRoutes: ROUTES,
      catalog: { summary: "取消鴨子叫人起床的預約。", examples: ["取消明天早上叫起床的預約"], needs: NEEDS, domain: null, hidden: true },
    },
    {
      id: ERRAND_TOOL.off,
      description: "關掉「沒人在場也能自己出發」的總開關。只能關，不能打開；使用者要打開時，說要到鴨子的設定頁。只要取消其中一張時用 app.duck.errand_cancel，不要用這個。",
      descriptionEn: "Turn off the switch that lets the duck set off with nobody present. It can only be turned off here; to turn it on, the user has to use the duck's settings page. To cancel a single plan use app.duck.errand_cancel instead.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      effect: "reversible_write",
      enabled: true,
      timeoutMs: 6_000,
      supportedRoutes: ROUTES,
      catalog: { summary: "關掉鴨子沒人在場時自己出發的總開關。", examples: ["鴨子不要自己出門"], needs: NEEDS, domain: null, hidden: true },
    },
  ];
}

interface Draft {
  id: string;
  place: string;
  due_at_ms: number;
  at: number;
  /** 草稿給出去之後，鴨子終端開始念了沒、念完回到聽了沒。 */
  heard: "no" | "speaking" | "done";
  /** 被鴨子明確拒絕過幾次：重送同一個 request_id 只會拿到原本的拒絕，所以每次換新的。 */
  refused: number;
}

export interface ErrandToolsOptions {
  errands: DuckErrands;
  places?: Pick<DuckPlacesFile, "spokenName" | "allows">;
  now?: () => number;
  timeZone?: () => string;
}

type Reply = { status: ToolResultStatus; text: string; reason?: ToolResultReason; data?: Record<string, unknown> };

export class ErrandTools {
  private draft: Draft | null = null;
  private readonly now: () => number;
  private readonly timeZone: () => string;

  constructor(private readonly options: ErrandToolsOptions) {
    this.now = options.now ?? Date.now;
    this.timeZone = options.timeZone ?? systemTimeZone;
  }

  /** 鴨子終端頁面回報的語音狀態：開始念→念完（回到聽）才算念過。 */
  onPhase(phase: string): void {
    const d = this.draft;
    if (!d) return;
    if (phase === "speaking" && d.heard === "no") d.heard = "speaking";
    else if (phase === "listening" && d.heard === "speaking") d.heard = "done";
  }

  /** 鴨子終端開始新的一通：草稿作廢，要重新念。 */
  dropDraft(): void {
    this.draft = null;
  }

  async execute(toolId: IntegrationToolId, args: Record<string, unknown>, ctx: Pick<ExecutionContext, "signal">): Promise<ToolResult | null> {
    const reply = await this.reply(toolId, args, ctx.signal);
    return reply && toolResult(reply.status, reply.text, { ...(reply.reason ? { reason: reply.reason } : {}), ...(reply.data ? { data: reply.data } : {}) });
  }

  private reply(toolId: IntegrationToolId, args: Record<string, unknown>, signal: AbortSignal): Promise<Reply> | Reply | null {
    switch (toolId) {
      case ERRAND_TOOL.list:
        return this.list(signal);
      case ERRAND_TOOL.prepare:
        return this.prepare(args);
      case ERRAND_TOOL.create:
        return this.create(String(args.draft_id), signal);
      case ERRAND_TOOL.cancel:
        return this.cancel(String(args.errand_id), signal);
      case ERRAND_TOOL.off:
        return this.off(signal);
      default:
        return null;
    }
  }

  private when(due: number): { date: string; weekday: string; time: string; day: "today" | "tomorrow" | "later" | "past" } {
    const tz = this.timeZone();
    const w = wallTime(due, tz);
    const now = this.now();
    const today = wallTime(now, tz).date;
    // 明天＝今天中午加 24 小時的日期（夏令時間那天也不會算錯）。
    const tomorrow = wallTime(wallToEpoch(today, 12, 0, tz) + 86_400_000, tz).date;
    return { date: w.date, weekday: "日一二三四五六"[w.weekday]!, time: `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`, day: due < now ? "past" : w.date === today ? "today" : w.date === tomorrow ? "tomorrow" : "later" };
  }

  private describe(e: DuckErrand): Record<string, unknown> {
    const name = this.options.places?.spokenName(e.place) ?? null;
    return { errand_id: e.errand_id, place: e.place, ...(name ? { place_name: name } : {}), ...this.when(e.due_at_ms), state: errandPhase(e.state) === "unknown" ? "unknown" : e.state, ...(e.reason ? { reason: e.reason } : {}) };
  }

  private async list(signal: AbortSignal): Promise<Reply> {
    const r = await this.options.errands.list(signal);
    if (r.kind !== "ok") return this.failed(r, "list");
    const pending = r.data.errands.filter((e) => errandPhase(e.state) !== "ended").sort((a, b) => a.due_at_ms - b.due_at_ms);
    const ended = r.data.errands.filter((e) => errandPhase(e.state) === "ended").sort((a, b) => b.due_at_ms - a.due_at_ms);
    const shown = pending.slice(0, MAX_LISTED);
    const enabled = r.data.unattended.enabled;
    return {
      status: "confirmed",
      text: enabled ? TEXT.listed : TEXT.listedOff,
      data: { unattended_enabled: enabled, pending: shown.map((e) => this.describe(e)), ...(pending.length > shown.length ? { more_pending: pending.length - shown.length } : {}), recent_ended: ended.slice(0, 3).map((e) => this.describe(e)) },
    };
  }

  private prepare(args: Record<string, unknown>): Reply {
    const refuse = (text: string): Reply => ({ status: "refused", text, reason: "invalid_arguments", data: { sent: false } });
    this.draft = null;
    const { errands, places } = this.options;
    if (!errands.connected()) return { status: "failed", text: TEXT.notConnected, reason: "unavailable" };
    if (!errands.supported()) return { status: "refused", text: TEXT.unsupported, reason: "unavailable" };
    const place = String(args.place);
    if (!PLACE.test(place) || (places && !places.allows(place))) return refuse(TEXT.badPlace);
    const clock = parseClock(args.time);
    if (!clock || (args.date !== undefined && !DATE.test(String(args.date)))) return refuse(TEXT.badTime);
    const tz = this.timeZone();
    const now = this.now();
    const date = args.date === undefined ? nextDateFor(clock.hour, clock.minute, now, tz) : String(args.date);
    const due = wallToEpoch(date, clock.hour, clock.minute, tz);
    // 2 月 30 日這種日期會被算成別天。
    if (!Number.isFinite(due) || wallTime(due, tz).date !== date) return refuse(TEXT.badTime);
    if (due <= now) return refuse(TEXT.past);
    this.draft = { id: `draft_${randomUUID().replaceAll("-", "").slice(0, 16)}`, place, due_at_ms: due, at: now, heard: "no", refused: 0 };
    const name = places?.spokenName(place) ?? null;
    return { status: "confirmed", text: TEXT.prepared, data: { draft_id: this.draft.id, stored: false, place, ...(name ? { place_name: name } : {}), ...this.when(due) } };
  }

  private async create(draftId: string, signal: AbortSignal): Promise<Reply> {
    const draft = this.draft;
    if (!draft || draft.id !== draftId || this.now() - draft.at > DRAFT_TTL_MS) return { status: "refused", text: TEXT.noDraft, reason: "invalid_arguments", data: { sent: false } };
    if (draft.heard !== "done") return { status: "refused", text: TEXT.notReadBack, reason: "invalid_arguments", data: { sent: false } };
    const { errands } = this.options;
    const r = await errands.create({ place: draft.place, due_at_ms: draft.due_at_ms }, `req_${draft.id}_${draft.refused}`, signal);
    if (r.kind === "rejected") draft.refused += 1;
    const mine = (e: DuckErrand | null | undefined): e is DuckErrand => !!e && e.place === draft.place && e.due_at_ms === draft.due_at_ms && errandPhase(e.state) === "pending";
    // 鴨子說存好了、說已經有了，或沒有回覆：都用清單讀回，看到了才算數。
    const id = r.kind === "ok" ? r.data.errand_id : r.kind === "rejected" && r.cause === "errand_duplicate" ? r.errandId : null;
    if (r.kind === "ok" || r.kind === "unknown" || id) {
      const seen = signal.aborted ? null : await errands.list(signal);
      const found = seen?.kind === "ok" ? seen.data.errands.find((e) => mine(e) && (id === null || e.errand_id === id)) : undefined;
      if (found && seen?.kind === "ok") {
        if (this.draft === draft) this.draft = null;
        const text = r.kind === "rejected" ? TEXT.duplicate : seen.data.unattended.enabled ? TEXT.created : TEXT.createdOff;
        return { status: "confirmed", text, data: { errand: this.describe(found), unattended_enabled: seen.data.unattended.enabled } };
      }
      if (r.kind === "ok") {
        if (this.draft === draft) this.draft = null;
        return { status: "unconfirmed", text: TEXT.createdUnread, data: { errand: this.describe(r.data) } };
      }
    }
    return this.failed(r as Exclude<ErrandReply<unknown>, { kind: "ok" }>, "create");
  }

  private async cancel(errandId: string, signal: AbortSignal): Promise<Reply> {
    const { errands } = this.options;
    if (errands.connected() && errands.supported() && !errands.get(errandId)) return { status: "refused", text: TEXT.unknownId, reason: "invalid_arguments", data: { sent: false } };
    const r = await errands.cancel(errandId, signal);
    if (r.kind !== "ok") {
      if (r.kind === "unknown") this.expectStop([errandId]);
      return this.failed(r, "cancel");
    }
    // 結束的事件可能比這裡先處理完：以最後知道的為準。
    const errand = errands.get(errandId) ?? r.data;
    const data = { errand: this.describe(errand) };
    const phase = errandPhase(errand.state);
    if (phase === "pending") {
      this.expectStop([errandId]);
      return { status: "unconfirmed", text: TEXT.stopping, data };
    }
    if (errand.state === "cancelled") return { status: "confirmed", text: TEXT.cancelled, data };
    return phase === "ended" ? { status: "failed", text: TEXT.alreadyEnded, reason: "unavailable", data } : { status: "unknown", text: TEXT.cancelUnclear, reason: "unavailable", data };
  }

  private async off(signal: AbortSignal): Promise<Reply> {
    const { errands } = this.options;
    const moving = errands.running().map((e) => e.errand_id);
    const r = await errands.unattendedOff(signal);
    if ((r.kind === "ok" && !r.data.enabled) || r.kind === "unknown" || (r.kind === "rejected" && r.cause === "store_write_failed")) this.expectStop(moving);
    if (r.kind !== "ok") return this.failed(r, "off");
    if (r.data.enabled) return { status: "failed", text: TEXT.offFailed, reason: "adapter_error", data: { unattended_enabled: true } };
    return { status: "confirmed", text: moving.length ? TEXT.offRunning : TEXT.off, data: { unattended_enabled: false } };
  }

  /** 叫停之後還沒看到結束的：結束的事件來了，通話還開著就說結果。 */
  private expectStop(ids: readonly string[]): void {
    const { errands } = this.options;
    for (const id of ids) if (errandPhase(errands.get(id)?.state ?? "") === "pending") errands.markStopping(id);
  }

  /** 說法照協定 README「拒絕的原因」（Open_Duck_Mini #395）。 */
  private failed(r: Exclude<ErrandReply<unknown>, { kind: "ok" }>, what: "list" | "create" | "cancel" | "off"): Reply {
    switch (r.kind) {
      case "not_connected":
        return { status: "failed", text: TEXT.notConnected, reason: "unavailable" };
      case "unsupported":
        return { status: "refused", text: TEXT.unsupported, reason: "unavailable" };
      case "aborted":
        return { status: "refused", text: TEXT.aborted, reason: "aborted", data: { sent: false } };
      case "unknown":
        return { status: "unknown", text: what === "list" ? TEXT.readUnknown : TEXT.unknown, reason: r.why === "no_ack" ? "timeout" : r.why === "aborted" ? "aborted" : "unavailable" };
    }
    const data = { duck_reason: r.reason, ...(r.cause ? { cause: r.cause } : {}) };
    if (r.cause === "store_write_failed") {
      if (what === "cancel") return { status: "unconfirmed", text: TEXT.cancelNotSaved, data };
      if (what === "off") return { status: "unconfirmed", text: TEXT.offNotSaved, data };
      if (what === "create") return { status: "failed", text: TEXT.notCreated, reason: "unavailable", data };
    }
    const text = (r.cause && BY_CAUSE[r.cause]) || BY_REASON[r.reason] || TEXT.rejected;
    return { status: "refused", text, reason: r.reason === "out_of_range" || r.reason === "invalid" || r.reason === "unknown_name" ? "invalid_arguments" : "unavailable", data };
  }
}

const BY_CAUSE: Record<string, string> = {
  errand_duplicate: TEXT.duplicate,
  errand_full: TEXT.errandFull,
  errand_clock_unsynced: TEXT.clockUnsynced,
  errand_too_far: TEXT.tooFar,
  errand_past: TEXT.past,
  room_not_allowed: TEXT.roomNotAllowed,
  errand_unknown: TEXT.errandUnknown,
  errand_closed: TEXT.errandClosed,
  store_unreadable: TEXT.storeUnreadable,
  map_unreadable: TEXT.mapUnreadable,
  places_loading: TEXT.placesLoading,
  places_off: TEXT.placesOff,
  errands_off: TEXT.placesOff,
};
const BY_REASON: Record<string, string> = { not_present: TEXT.notPresent, unknown_name: TEXT.placeUnknown, unsupported: TEXT.unsupported, expired: TEXT.expired };
