import type { DuckNoMemoryPort } from "../../server/memory/duck-no-memory.ts";
import { confirmLine, LiveMemoryBinding, type LiveCallPort, type RevokeWhy } from "../../server/memory/live.ts";
import type { MemoryContext } from "../../server/memory/service.ts";
import type { MemoryFactView } from "../../shared/memory.ts";
import type { LiveCoreEvent } from "../../shared/realtime-route.ts";
import { CLAUDE, manage, req, type Harness } from "./memory-service.ts";

// 鴨子終端記憶測試共用的假通話與步驟（duck-memory-honest、duck-memory-people）。全部是 fixture：FakeCall 只記下核心送出什麼。

export const DUCK = "duck";

export class FakeCall implements LiveCallPort {
  readonly closed: Promise<void>;
  private resolveClosed!: () => void;
  active = true;
  readonly injected: { channel: string; text: string }[] = [];
  readonly events: LiveCoreEvent[] = [];
  readonly revokes: { why: RevokeWhy; rebuild: boolean }[] = [];
  constructor() { this.closed = new Promise(r => (this.resolveClosed = r)); }
  inject(channel: "speakable" | "commentary", text: string): void { if (this.active) this.injected.push({ channel, text }); }
  emit(event: LiveCoreEvent): void { if (this.active) this.events.push(event); }
  async revokeMemory(why: RevokeWhy, rebuild: boolean): Promise<void> { this.revokes.push({ why, rebuild }); this.end(); }
  hold(_active: boolean): void {}
  end(): void { this.active = false; this.resolveClosed(); }
  spoken(): string[] { return this.injected.filter(x => x.channel === "speakable").map(x => x.text); }
  openCards(): string[] {
    const open = new Set<string>();
    for (const e of this.events) if (e.kind === "memory_card") { if (e.open) open.add(e.card); else open.delete(e.card); }
    return [...open];
  }
}

export const line = (sentence: string) => confirmLine(sentence);
export const refused = (tail: string) => line(`沒有記住：${tail}`);

export async function startCall(h: Harness, options: { page?: string; route?: "live" | "api_key"; screenless?: boolean; rebuild?: boolean } = {}) {
  const page = options.page ?? DUCK;
  const screenless = options.screenless ?? page === DUCK;
  const base = { lookToTalk: false, rebuild: options.rebuild ?? false, now: () => h.clock.now, page, ...(screenless ? { screenless: true } : {}) };
  const binding: LiveMemoryBinding = options.route === "api_key" ? h.service.openVoice("api_key", base) : h.service.openLive(base);
  const call = new FakeCall();
  let block: string | null = null;
  let active = false;
  await binding.connect(async (b, _s, memoryActive) => { block = b; active = memoryActive; binding.bind(call); return call; });
  binding.started();
  return { binding, call, block: block as string | null, active };
}
export async function say(b: LiveMemoryBinding | DuckNoMemoryPort, text: string, h: Harness) {
  b.onUserFinal(text, h.clock.now);
  if (b instanceof LiveMemoryBinding) await b.idle();
}
export const hear = (b: LiveMemoryBinding | DuckNoMemoryPort, text: string, h: Harness) => b.onAssistantFinal(text, h.clock.now);
export const advance = (h: Harness, ms: number) => { h.clock.now += ms; };

export async function facts(h: Harness, subject?: string | null): Promise<MemoryFactView[]> {
  const token = await manage(h);
  const list = await h.call({ op: "list", token, ...(subject !== undefined ? { subject } : {}) });
  return list.facts as MemoryFactView[];
}
/** Mac 主視窗打字的一輪：回傳這一輪帶給模型的記憶。 */
export async function typedContext(h: Harness, question: string): Promise<string[]> {
  const id = req();
  const t = await h.turn(question, id);
  const chat = t.chat as { text: string; memory_turn: string | null } | null;
  return h.service.withChat({ nonce: chat?.memory_turn, requestId: id, lastUser: chat?.text ?? "", target: CLAUDE }, async (c: MemoryContext) => c.facts.map(f => f.text));
}
/** 模型照念最後一句核心送出的句子（「」裡那一句）。 */
export function readLast(b: LiveMemoryBinding, call: FakeCall, h: Harness): void {
  const last = call.spoken().at(-1) ?? "";
  hear(b, last.match(/「(.*)」/)?.[1] ?? last, h);
}
export async function rememberOnDuck(h: Harness, sentence: string) {
  const live = await startCall(h);
  await say(live.binding, sentence, h);
  advance(h, 2500);
  readLast(live.binding, live.call, h);
  advance(h, 2000);
  await say(live.binding, "確認記住", h);
  return live;
}
