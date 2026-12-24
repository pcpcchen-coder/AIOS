import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import type { AckMessage, DuckAction, DuckErrand, DuckErrandListData, DuckErrandUnattended } from "../../shared/duck-link.ts";
import schema from "../../shared/duck-link.v0.schema.json" with { type: "json" };
import type { DuckLinkHub } from "./link.ts";

// ADR-0035（Open_Duck_Mini）：叫人起床的委託單，Nous 端（NOUS_DUCK_ERRANDS=on 才建立；預設關）。
// 單子存在鴨子上，時間由 duckd 自己看；Nous 只能看、代替使用者建立、取消、關掉總開關、回報 Mac 收下通知。
// 沒有「執行」，也沒有打開總開關的指令。
//   - accepted 不等於已取消：看 ack.data.errand.state，還在 running 就等 errand_changed。
//   - ack 不會說自己回的是哪個指令，schema 沒檢查 ack.data，所以讀之前另外照 $defs 驗；不合就是「不知道」。
//   - 不認得的 state 是「不知道」，不是完成；清單上找不到的單子也是「不知道」。
// 地點 ID、單號不進 log。

const PENDING_STATES = new Set(["active", "preparing", "running"]);
const ENDED_STATES = new Set(["completed", "reminded", "failed", "missed", "voided", "cancelled"]);

export type ErrandPhase = "pending" | "ended" | "unknown";
export const errandPhase = (state: string): ErrandPhase => (PENDING_STATES.has(state) ? "pending" : ENDED_STATES.has(state) ? "ended" : "unknown");

export type ErrandReply<T> =
  | { kind: "ok"; data: T }
  | { kind: "not_connected" }
  /** 鴨子的 hello 沒有 errands：舊版或沒開，不送。 */
  | { kind: "unsupported" }
  /** 送出了，但沒有回覆、斷線、中止，或回覆的內容不合協定：不知道結果。 */
  | { kind: "unknown"; why: "no_ack" | "link_lost" | "aborted" | "bad_reply" }
  | { kind: "aborted" }
  | { kind: "rejected"; reason: string; cause: string | null; errandId: string | null };

export type ErrandChange =
  /** 整份清單剛讀到（連上時補齊，或有人查詢）。 */
  | { kind: "list"; list: DuckErrandListData }
  | { kind: "errand"; errand: DuckErrand }
  | { kind: "unattended"; unattended: DuckErrandUnattended };

export type ErrandLink = Pick<DuckLinkHub, "snapshot" | "sendCommand" | "onEvent" | "onLink" | "onHello" | "seq">;

export interface DuckErrandsOptions {
  link: ErrandLink;
  log?: (line: string) => void;
  ackTimeoutMs?: number;
  /** 連上時補清單失敗後，隔多久再試（最後一個值一直用下去）。 */
  retryMs?: readonly number[];
}

/** duckd 要先寫進檔案才回，比一般指令久；ttl 比等待時間短，不會說了不明鴨子才做。
 * 例外是取消與關總開關：過了 ttl duckd 也照做，之後的事件會更新狀態。 */
const ACK_TIMEOUT_MS = 4_000;
const RETRY_MS = [2_000, 10_000, 60_000] as const;

const ajv = new Ajv2020({ strict: false });
ajv.addSchema(schema);
const check = <T>(def: string): ((value: unknown) => value is T) => {
  const validate: ValidateFunction = ajv.compile({ $ref: `${schema.$id}#/$defs/${def}` });
  return (value: unknown): value is T => validate(value) === true;
};
const isErrand = check<DuckErrand>("errand");
const isUnattended = check<DuckErrandUnattended>("errand_unattended");
const isList = check<DuckErrandListData>("errand_list_data");

export class DuckErrands {
  private readonly known = new Map<string, { errand: DuckErrand; seq: number }>();
  private switchState: DuckErrandUnattended | null = null;
  private switchSeq = 0;
  private needSync = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private syncing = false;
  private readonly listeners = new Set<(change: ErrandChange) => void>();
  private readonly off: (() => void)[];
  /** 使用者叫停、鴨子還在路上的單子：結束的事件來了要說結果。 */
  private readonly stopping = new Set<string>();

  constructor(private readonly options: DuckErrandsOptions) {
    const { link } = options;
    this.off = [
      link.onLink((change) => {
        this.clearRetry();
        this.needSync = change.up;
      }),
      // 連上後的第一則 hello，以及之後重送的（鴨子後來才打開預約功能）。
      link.onHello(() => {
        if (this.needSync && this.supported()) void this.sync();
      }),
      link.onEvent((event) => {
        // 事件的 data 已經由 schema 驗過。
        if (event.event === "errand_changed") this.put(event.data as unknown as DuckErrand, link.seq);
        else if (event.event === "errand_unattended_changed") {
          this.switchState = event.data as unknown as DuckErrandUnattended;
          this.switchSeq = link.seq;
          this.emit({ kind: "unattended", unattended: this.switchState });
        }
      }),
    ];
  }

  dispose(): void {
    this.clearRetry();
    for (const f of this.off) f();
    this.listeners.clear();
  }

  onChange(listener: (change: ErrandChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connected(): boolean {
    return this.options.link.snapshot().connected;
  }

  supported(): boolean {
    const s = this.options.link.snapshot();
    return s.connected && s.hello?.errands !== undefined;
  }

  get(id: string): DuckErrand | null {
    return this.known.get(id)?.errand ?? null;
  }

  /** 最後知道的總開關；null 是不知道。 */
  unattended(): DuckErrandUnattended | null {
    return this.switchState;
  }

  running(): DuckErrand[] {
    return [...this.known.values()].map((k) => k.errand).filter((e) => e.state === "running" || e.state === "preparing");
  }

  /** 叫停之後還在路上的單子；結束的事件來了取走一次（reporter 用它決定要不要說結果）。 */
  markStopping(id: string): void {
    this.stopping.add(id);
  }

  takeStopping(id: string): boolean {
    return this.stopping.delete(id);
  }

  async list(signal?: AbortSignal): Promise<ErrandReply<DuckErrandListData>> {
    const r = await this.send("errand_list", undefined, isList, signal);
    if (r.kind !== "ok") return r;
    // 事件比清單晚到的那幾張以事件為準。
    for (const errand of r.data.errands) if ((this.known.get(errand.errand_id)?.seq ?? 0) <= r.ackSeq) this.known.set(errand.errand_id, { errand, seq: r.ackSeq });
    // 清單上沒有的：不知道結果，不留在手上當成還有效。
    const listed = new Set(r.data.errands.map((e) => e.errand_id));
    for (const [id, k] of [...this.known]) if (!listed.has(id) && k.seq <= r.ackSeq) this.known.delete(id);
    if (this.switchSeq <= r.ackSeq) this.switchState = r.data.unattended;
    const list: DuckErrandListData = { errands: [...this.known.values()].map((k) => k.errand), unattended: this.switchState ?? r.data.unattended };
    this.emit({ kind: "list", list });
    return { kind: "ok", data: list };
  }

  /** requestId 由呼叫端固定：沒收到回覆而重送時，鴨子回原本那一則，不會變成兩張。 */
  create(params: { place: string; due_at_ms: number }, requestId: string, signal?: AbortSignal): Promise<ErrandReply<DuckErrand>> {
    return this.errandCommand("errand_create", { kind: "wake", ...params }, signal, requestId);
  }

  cancel(errandId: string, signal?: AbortSignal): Promise<ErrandReply<DuckErrand>> {
    return this.errandCommand("errand_cancel", { errand_id: errandId }, signal);
  }

  async unattendedOff(signal?: AbortSignal): Promise<ErrandReply<DuckErrandUnattended>> {
    const r = await this.send("errand_unattended_off", undefined, (v): v is { unattended: DuckErrandUnattended } => isUnattended((v as { unattended?: unknown } | null)?.unattended), signal);
    if (r.kind !== "ok") return r;
    if (this.switchSeq <= r.ackSeq) {
      this.switchState = r.data.unattended;
      this.switchSeq = r.ackSeq;
    }
    return { kind: "ok", data: r.data.unattended };
  }

  /** Mac 收下通知了（不代表跳出來或有人看到）。gone＝那張已經不在或結束，不用再送。 */
  async notice(errandId: string): Promise<"accepted" | "gone" | "retry"> {
    const r = await this.send("errand_notice", { errand_id: errandId }, (_v): _v is unknown => true);
    if (r.kind === "ok") return "accepted";
    return r.kind === "rejected" && (r.cause === "errand_unknown" || r.cause === "errand_closed") ? "gone" : "retry";
  }

  private async errandCommand(action: DuckAction, params: Record<string, unknown>, signal?: AbortSignal, requestId?: string): Promise<ErrandReply<DuckErrand>> {
    const r = await this.send(action, params, (v): v is { errand: DuckErrand } => isErrand((v as { errand?: unknown } | null)?.errand), signal, requestId);
    if (r.kind !== "ok") return r;
    this.put(r.data.errand, r.ackSeq);
    return { kind: "ok", data: r.data.errand };
  }

  private async send<T>(action: DuckAction, params: Record<string, unknown> | undefined, valid: (v: unknown) => v is T, signal?: AbortSignal, requestId?: string): Promise<Exclude<ErrandReply<T>, { kind: "ok" }> | { kind: "ok"; data: T; ackSeq: number }> {
    if (!this.connected()) return { kind: "not_connected" };
    if (!this.supported()) return { kind: "unsupported" };
    const ackTimeoutMs = this.options.ackTimeoutMs ?? ACK_TIMEOUT_MS;
    const out = await this.options.link.sendCommand(action, params, { ttlMs: Math.max(100, Math.round(ackTimeoutMs * 0.75)), ackTimeoutMs, ...(signal ? { signal } : {}), ...(requestId ? { requestId } : {}) });
    switch (out.kind) {
      case "not_sent":
        if (out.why === "aborted") return { kind: "aborted" };
        return out.why === "invalid" ? { kind: "rejected", reason: "invalid", cause: null, errandId: null } : { kind: "not_connected" };
      case "ack":
        break;
      default:
        return { kind: "unknown", why: out.kind };
    }
    const ack: AckMessage = out.ack;
    if (ack.status === "rejected") {
      const id = (ack.data as { errand_id?: unknown } | undefined)?.errand_id;
      return { kind: "rejected", reason: ack.reason ?? "internal", cause: ack.cause ?? null, errandId: typeof id === "string" ? id : null };
    }
    if (!valid(ack.data)) {
      this.options.log?.(`${action} 的回覆內容不合協定，當成不知道結果`);
      return { kind: "unknown", why: "bad_reply" };
    }
    return { kind: "ok", data: ack.data, ackSeq: out.ackSeq };
  }

  private put(errand: DuckErrand, seq: number): void {
    if ((this.known.get(errand.errand_id)?.seq ?? 0) > seq) return;
    this.known.set(errand.errand_id, { errand, seq });
    this.emit({ kind: "errand", errand });
  }

  private emit(change: ErrandChange): void {
    for (const l of this.listeners) l(change);
  }

  private async sync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    const r = await this.list().finally(() => (this.syncing = false));
    if (r.kind === "ok") {
      this.needSync = false;
      this.attempts = 0;
      return;
    }
    if (!this.needSync || !this.supported()) return;
    if (this.attempts === 0) this.options.log?.("讀不到鴨子的預約清單，稍後再試");
    const waits = this.options.retryMs ?? RETRY_MS;
    this.clearRetry();
    this.retry = setTimeout(() => void this.sync(), waits[Math.min(this.attempts++, waits.length - 1)]);
    this.retry.unref?.();
  }

  private clearRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }
}
