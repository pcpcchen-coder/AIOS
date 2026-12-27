import { readSse } from "./chatgpt-executor.ts";
import { CodexUnauthorized, NOUS_ORIGINATOR, type CodexAuth } from "./codex-auth.ts";

// chatgpt.com/backend-api/codex/responses 的用戶端，用和語音通話同一個 Codex 登入，
// 讓 ChatGPT 方案路徑上交辦的推論（LiveToolCaller）與上網查詢（WebSearch via codex）都算 Codex 額度。
//
// 請求約定（OpenClaw openai-chatgpt-responses*.ts、Codex common.rs:279-304、hosted_spec.rs、endpoint/models.rs）：
//  POST {base}/responses：model、instructions、input、store:false（後端不接受 true）、stream:true、
//    include:["reasoning.encrypted_content"]、tools（function，strict:false）、tool_choice:"auto"、
//    parallel_tool_calls:false（家電指令要一個一個來）
//  標頭：Authorization、chatgpt-account-id、originator: nous、User-Agent、OpenAI-Beta: responses=experimental、accept: text/event-stream
//  上網：{type:"web_search", external_web_access:true, user_location}
//  模型：GET {base}/models?client_version=<v> → {models:[{slug, visibility, priority}]}（不寫死模型）
//  用量上限：429 或 error.code usage_limit_reached｜usage_not_included｜rate_limit_exceeded（resets_at 是秒）

export const CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";

/** 和 REALTIME_TOOLS 宣告的一樣（扁平的 Responses function 形狀，不用 namespace）。 */
export interface FunctionToolSpec {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict?: false;
}
export type CodexToolSpec = FunctionToolSpec | { type: "web_search"; external_web_access: true; user_location?: Record<string, unknown> };

/** 模型這一輪輸出的項目，下一輪要原樣帶回（store:false，狀態由用戶端保存）。不透明、不寫 log。 */
export type ReplayItem = { readonly __replay: unique symbol };

/** jpeg_b64：附一張 JPEG（ADR-0004，只有 server/duck/see/ 使用）。 */
export type CodexInputItem = ReplayItem | { role: "user"; content: string; jpeg_b64?: string } | { type: "function_call_output"; call_id: string; output: string };

export interface CodexTurnRequest {
  instructions: string;
  input: readonly CodexInputItem[];
  tools: readonly CodexToolSpec[];
  signal?: AbortSignal;
  /** 量時間用：accepted 是上游開始回應，first_text 是第一個字；只有步驟，沒有內容。 */
  onStep?: (step: "accepted" | "first_text") => void;
  /** 內容正要送往上游時叫一次（還沒登入、查不到模型或先中止時不會叫）。 */
  onSend?: () => void;
}

export interface CodexCall {
  call_id: string;
  name: string;
  arguments: string;
}

export interface CodexTurn {
  text: string;
  calls: CodexCall[];
  citations: { title: string; url: string }[];
  model: string;
  replay: ReplayItem[];
  /** 後端回報的 token 數（response.completed 的 usage）；沒有回報就沒有這個欄位。 */
  usage?: { input_tokens: number; output_tokens: number };
  /** 方案額度已用的百分比（標頭 x-codex-primary-used-percent／secondary：通常是 5 小時與一週兩個窗）；沒有標頭就沒有。 */
  quota?: { primary_pct: number | null; secondary_pct: number | null };
}

export type CodexFailure =
  | { kind: "usage_limit"; plan: string | null; resets_in_min: number | null }
  | { kind: "auth"; reason: "not_logged_in" | "needs_reauth" | "no_account_id" }
  | { kind: "forbidden" }
  | { kind: "bad_request" }
  | { kind: "timeout" }
  | { kind: "aborted" }
  | { kind: "network" }
  | { kind: "upstream"; status: number | null };

export class CodexError extends Error {
  constructor(readonly failure: CodexFailure, message: string) {
    super(message);
  }
}

export interface CodexResponsesOptions {
  /** NOUS_LIVE_AGENT_MODEL；null 時查 /models（visibility 為 list、priority 最小者）。 */
  model: string | null;
  /** NOUS_CODEX_CLIENT_VERSION，/models 的 client_version。 */
  clientVersion: string;
  /** User-Agent 的版本（Nous 自己的版本）；未給時用 clientVersion。 */
  userAgentVersion?: string;
  /** 每一輪的時限：涵蓋查模型清單（第一次）＋連線＋串流。 */
  turnTimeoutMs: number;
  /** 共用的模型快取（交辦與上網查詢用同一份，/models 只查一次）。 */
  modelCache?: CodexModelCache;
  baseUrl?: string;
  fetch?: typeof fetch;
}

interface Deadline {
  signal: AbortSignal;
  outer: AbortSignal | undefined;
  timedOut(): boolean;
  clear(): void;
}

/** 查到的模型（第一次成功後在這個行程內沿用；失敗不快取）。 */
export interface CodexModelCache {
  model: Promise<string> | null;
}

const USAGE_CODES = /usage_limit_reached|usage_not_included|rate_limit_exceeded/i;

export class CodexResponses {
  private readonly cache: CodexModelCache;
  private readonly fetch: typeof fetch;
  private readonly base: string;

  constructor(private readonly auth: CodexAuth, private readonly options: CodexResponsesOptions) {
    this.fetch = options.fetch ?? fetch;
    this.base = (options.baseUrl ?? CODEX_BASE_URL).replace(/\/+$/, "");
    this.cache = options.modelCache ?? { model: null };
  }

  get available(): boolean {
    return this.auth.readiness().ready;
  }

  /**
   * 第一次成功後在這個行程內沿用（快取可以和其他 CodexResponses 共用）；失敗不快取。
   * 查詢本身用發起者這一輪的時限（不帶任何呼叫者的中止，免得一個呼叫者中止害到等同一份查詢的其他人）；
   * 每個呼叫者各自只等到自己這一輪的時限（turn()）。
   */
  resolveModel(): Promise<string> {
    if (this.options.model) return Promise.resolve(this.options.model);
    const cache = this.cache;
    const lookup = (cache.model ??= this.lookupModel().catch((err: unknown) => {
      if (cache.model === lookup) cache.model = null;
      throw err;
    }));
    return lookup;
  }

  private async lookupModel(): Promise<string> {
    const url = `${this.base}/models?client_version=${encodeURIComponent(this.options.clientVersion)}`;
    const deadline = this.deadline();
    let res: Response;
    try {
      res = await this.send(url, { method: "GET" }, deadline, "取得 Codex 模型清單");
    } finally {
      deadline.clear();
    }
    const body = (await res.json().catch(() => ({}))) as { models?: { slug?: unknown; visibility?: unknown; priority?: unknown }[] };
    const listed = (body.models ?? [])
      .filter((m) => typeof m.slug === "string" && m.slug && m.visibility === "list")
      .sort((a, b) => (typeof a.priority === "number" ? a.priority : 1e9) - (typeof b.priority === "number" ? b.priority : 1e9));
    const slug = listed[0]?.slug as string | undefined;
    if (!slug) throw new CodexError({ kind: "bad_request" }, "Codex 模型清單是空的；請在 .env 設定 NOUS_LIVE_AGENT_MODEL。");
    return slug;
  }

  /** 一輪串流 Responses。錯誤訊息不含權杖、帳號 ID 或 JWT。 */
  async turn(request: CodexTurnRequest): Promise<CodexTurn> {
    // 時限涵蓋整輪：查模型清單（第一次）＋連線＋串流。DELEGATION_BUDGET_MS 與上網查詢的等待時間因此不必另外加上查詢時間。
    const deadline = this.deadline(request.signal);
    try {
      const model = await withinDeadline(this.resolveModel(), deadline, this.options.turnTimeoutMs);
      return await this.runTurn(model, request, deadline);
    } finally {
      deadline.clear();
    }
  }

  private async runTurn(model: string, request: CodexTurnRequest, deadline: Deadline): Promise<CodexTurn> {
    const body = {
      model,
      instructions: request.instructions,
      input: request.input.map(toWire),
      tools: request.tools,
      tool_choice: "auto",
      parallel_tool_calls: false,
      store: false,
      stream: true,
      include: ["reasoning.encrypted_content"],
    };
    try {
      return await this.stream(model, body, deadline, request.onStep, request.onSend);
    } catch (err) {
      if (err instanceof CodexError) throw err;
      if (request.signal?.aborted) throw new CodexError({ kind: "aborted" }, "Codex 推論已中止。");
      if (deadline.timedOut()) throw new CodexError({ kind: "timeout" }, `Codex 推論逾時（${this.options.turnTimeoutMs / 1000} 秒）。`);
      throw new CodexError({ kind: "network" }, "Codex 串流中斷（網路）。");
    }
  }

  private async stream(model: string, body: Record<string, unknown>, deadline: Deadline, onStep?: CodexTurnRequest["onStep"], onSend?: () => void): Promise<CodexTurn> {
    const res = await this.send(
      `${this.base}/responses`,
      { method: "POST", headers: { "OpenAI-Beta": "responses=experimental", accept: "text/event-stream", "Content-Type": "application/json" }, body: JSON.stringify(body) },
      deadline,
      "Codex 推論",
      onSend,
    );
    if (!res.body) throw new CodexError({ kind: "upstream", status: res.status }, "Codex 推論沒有回應內容。");
    onStep?.("accepted");
    let text = "";
    let served = model;
    const calls: CodexCall[] = [];
    const replay: Record<string, unknown>[] = [];
    const citations = new Map<string, { title: string; url: string }>();
    let messageText = "";
    for await (const event of readSse(res.body)) {
      const type = event.type;
      if (type === "response.output_text.delta" && typeof event.delta === "string") {
        if (!text && event.delta) onStep?.("first_text");
        text += event.delta;
      } else if (type === "response.output_item.done") {
        const item = event.item as Record<string, unknown> | undefined;
        if (!item) continue;
        replay.push(item);
        if (item.type === "function_call" && typeof item.name === "string") {
          calls.push({ call_id: String(item.call_id ?? item.id ?? ""), name: item.name, arguments: typeof item.arguments === "string" ? item.arguments : "{}" });
        } else if (item.type === "message") {
          for (const part of (item.content as { type?: string; text?: string; annotations?: { type?: string; url?: string; title?: string }[] }[] | undefined) ?? []) {
            if (part.type !== "output_text") continue;
            if (typeof part.text === "string") messageText += part.text;
            for (const a of part.annotations ?? []) {
              if (a.type === "url_citation" && a.url && !citations.has(a.url)) citations.set(a.url, { title: a.title?.trim() || hostOf(a.url), url: a.url });
            }
          }
        }
      } else if (type === "response.created" || type === "response.in_progress") {
        const m = (event.response as { model?: unknown } | undefined)?.model;
        if (typeof m === "string") served = m;
      } else if (type === "response.completed") {
        const m = (event.response as { model?: unknown } | undefined)?.model;
        const usage = usageOf(event.response);
        const quota = quotaOf(res.headers);
        return {
          text: (text || messageText).trim(),
          calls,
          citations: [...citations.values()].slice(0, 5),
          model: typeof m === "string" ? m : served,
          replay: replay as unknown as ReplayItem[],
          ...(usage ? { usage } : {}),
          ...(quota ? { quota } : {}),
        };
      } else if (type === "response.failed" || type === "error") {
        const err = ((event.response as { error?: unknown } | undefined)?.error ?? event.error ?? event) as { code?: unknown; message?: unknown; resets_at?: unknown; plan_type?: unknown };
        throw this.failure(typeof err.code === "string" ? err.code : null, null, err);
      }
    }
    throw new CodexError({ kind: "upstream", status: null }, "Codex 串流中斷：沒有收到 response.completed。");
  }

  /** 呼叫端的中止＋這一輪的時限（用 setTimeout，測試的假時鐘控制得到）。 */
  private deadline(signal?: AbortSignal): Deadline {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.options.turnTimeoutMs);
    return {
      signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
      outer: signal,
      timedOut: () => timeout.signal.aborted,
      clear: () => clearTimeout(timer),
    };
  }

  /** 帶憑證送出；401 交給 withAuth 更新一次。逾時與中止分開回報。 */
  private async send(url: string, init: RequestInit, deadline: Deadline, stage: string, onSend?: () => void): Promise<Response> {
    // 401 更新登入後會再送一次，仍然只算一次。
    let announced = false;
    const combined = deadline.signal;
    const signal = deadline.outer;
    try {
      return await this.auth.withAuth(async (auth) => {
        let res: Response;
        if (!announced && !combined.aborted) {
          announced = true;
          onSend?.();
        }
        try {
          res = await this.fetch(url, {
            ...init,
            headers: { ...(init.headers as Record<string, string> | undefined), ...auth.headers(), originator: NOUS_ORIGINATOR, "User-Agent": `nous/${this.options.userAgentVersion ?? this.options.clientVersion}` },
            signal: combined,
          });
        } catch {
          if (signal?.aborted) throw new CodexError({ kind: "aborted" }, `${stage}已中止。`);
          if (deadline.timedOut()) throw new CodexError({ kind: "timeout" }, `${stage}逾時（${this.options.turnTimeoutMs / 1000} 秒）。`);
          throw new CodexError({ kind: "network" }, `${stage}失敗：無法連線到 chatgpt.com（網路中斷或被阻擋）。`);
        }
        if (res.status === 401) {
          await res.text().catch(() => "");
          throw new CodexUnauthorized();
        }
        if (!res.ok) {
          const raw = await res.text().catch(() => "");
          let err: { code?: unknown; message?: unknown; resets_at?: unknown; plan_type?: unknown } = {};
          try {
            err = ((JSON.parse(raw) as { error?: typeof err }).error ?? {}) as typeof err;
          } catch {
            // 非 JSON
          }
          throw this.failure(typeof err.code === "string" ? err.code : null, res.status, err, stage);
        }
        return res;
      });
    } catch (err) {
      if (err instanceof CodexError || err instanceof CodexUnauthorized) throw err;
      const reason = (err as { reason?: unknown }).reason;
      if (reason === "not_logged_in" || reason === "needs_reauth" || reason === "no_account_id") throw new CodexError({ kind: "auth", reason }, (err as Error).message);
      if (reason === "network") throw new CodexError({ kind: "network" }, (err as Error).message);
      throw new CodexError({ kind: "upstream", status: null }, (err as Error).message);
    }
  }

  private failure(code: string | null, status: number | null, err: { message?: unknown; resets_at?: unknown; plan_type?: unknown }, stage = "Codex 推論"): CodexError {
    if (status === 429 || (code && USAGE_CODES.test(code))) {
      const resets = typeof err.resets_at === "number" ? Math.max(0, Math.round((err.resets_at * 1000 - Date.now()) / 60_000)) : null;
      const plan = typeof err.plan_type === "string" ? err.plan_type : null;
      return new CodexError({ kind: "usage_limit", plan, resets_in_min: resets }, `ChatGPT 方案額度已用完${resets !== null ? `，約 ${resets} 分鐘後重置` : ""}`);
    }
    const message = redact(typeof err.message === "string" ? err.message : "");
    if (status === 403) return new CodexError({ kind: "forbidden" }, `${stage}被拒絕（403）${message ? `：${message}` : ""}`);
    if (status === 400) return new CodexError({ kind: "bad_request" }, `${stage}失敗（400）${message ? `：${message}` : ""}`);
    return new CodexError({ kind: "upstream", status }, `${stage}失敗${status ? `（HTTP ${status}）` : ""}${message ? `：${message}` : ""}`);
  }
}

/** 等一份共用的查詢，但只等到這一輪的時限或呼叫者中止為止。 */
function withinDeadline<T>(work: Promise<T>, deadline: Deadline, turnTimeoutMs: number): Promise<T> {
  const stop = () => (deadline.outer?.aborted ? new CodexError({ kind: "aborted" }, "Codex 推論已中止。") : new CodexError({ kind: "timeout" }, `取得 Codex 模型清單逾時（這一輪 ${turnTimeoutMs / 1000} 秒）。`));
  if (deadline.signal.aborted) return Promise.reject(stop());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(stop());
    deadline.signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        deadline.signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        deadline.signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function toWire(item: CodexInputItem): Record<string, unknown> {
  const value = item as unknown as Record<string, unknown>;
  if (value.role === "user" && typeof value.content === "string") {
    const image = typeof value.jpeg_b64 === "string" ? [{ type: "input_image", image_url: `data:image/jpeg;base64,${value.jpeg_b64}` }] : [];
    return { type: "message", role: "user", content: [{ type: "input_text", text: value.content }, ...image] };
  }
  return value;
}

// 欄位與標頭名稱照 openai/codex 的 codex-rs/codex-api（sse/responses.rs、rate_limits.rs，2026-12-24 查）。
function usageOf(response: unknown): CodexTurn["usage"] | null {
  const u = (response as { usage?: { input_tokens?: unknown; output_tokens?: unknown } } | undefined)?.usage;
  return typeof u?.input_tokens === "number" && typeof u.output_tokens === "number" ? { input_tokens: u.input_tokens, output_tokens: u.output_tokens } : null;
}

function quotaOf(headers: Headers): CodexTurn["quota"] | null {
  const pct = (name: string): number | null => {
    const raw = headers.get(name);
    const n = raw === null || !raw.trim() ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const primary_pct = pct("x-codex-primary-used-percent");
  const secondary_pct = pct("x-codex-secondary-used-percent");
  return primary_pct === null && secondary_pct === null ? null : { primary_pct, secondary_pct };
}

/** 去掉看起來像權杖的字串（JWT、Bearer、sk-…）；最多 300 字。 */
export function redact(text: string): string {
  return text
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\bsk-[\w-]{8,}/g, "[redacted]")
    .slice(0, 300);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
