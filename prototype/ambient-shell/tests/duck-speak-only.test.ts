import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexAuth } from "../server/codex-auth.ts";
import { parseDuckSpeakOnly } from "../server/config.ts";
import { DuckSpeakOnly, SPEAK_ONLY_INSTRUCTIONS, SpeakOnlyRefused, type DuckSpeakOnlyOptions } from "../server/duck/speak-only.ts";
import { LiveRoute, type SpeakOnlyEvents, type SpeakOnlyLine } from "../server/live-route.ts";
import { RealtimeSessions } from "../server/realtime-routes.ts";
import { RouteStartError } from "../server/realtime-contracts.ts";
import { startNous, type NousHandle } from "../server/nous.ts";
import { DUCK_SPEAK_PATHS, DUCK_SPEAK_TOKEN, isReceiveOnlyOffer, type DuckSpeakAction } from "../shared/duck-speak-only.ts";
import { DuckSpeaker, HEARD_MS, HEARD_RMS, QUIET_MS, SPEAK_MAX_MS } from "../src/duck-speak-only.ts";
import { scriptedFetch, writeCredentials } from "./fixtures/fake-chatgpt.ts";
import { startFakeSideband, type FakeSideband } from "./fixtures/fake-sideband.ts";

// DUCK-12：只播不收。全部是 fixture：假的上游、假的 peer、假的頁面。真的瀏覽器連線在 scripts/verify-duck-speak-only-browser.mjs；
// 沒有真的語音模型、沒有上 Pi。這裡證明的是「我們不送聲音」，不是「上游接受只收的連線」。

const OFFER = ["v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:0", "a=recvonly", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:1", ""].join("\r\n");
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("isReceiveOnlyOffer", () => {
  it("accepts one audio section that is explicitly recvonly, plus the data channel", () => expect(isReceiveOnlyOffer(OFFER)).toBe(true));
  it.each([
    ["sendrecv", OFFER.replace("a=recvonly", "a=sendrecv")],
    ["sendonly", OFFER.replace("a=recvonly", "a=sendonly")],
    ["no direction (SDP default is sendrecv)", OFFER.replace("a=recvonly\r\n", "")],
    ["direction only at session level", OFFER.replace("a=recvonly\r\n", "").replace("t=0 0", "t=0 0\r\na=recvonly")],
    ["announces its own source", OFFER.replace("a=recvonly", "a=recvonly\r\na=ssrc:1 cname:x")],
    ["announces its own track", OFFER.replace("a=recvonly", "a=recvonly\r\na=msid:s t")],
    ["a second audio section", `${OFFER}m=audio 9 X 0\r\na=recvonly\r\n`],
    ["video", `${OFFER}m=video 9 X 0\r\na=recvonly\r\n`],
    ["no audio", "v=0\r\nm=application 9 X y\r\n"],
    ["not SDP", "hello a=recvonly"],
    ["a hidden direction with spaces and capitals", OFFER.replace("a=mid:0", " A=SendRecv ")],
    ["an indented source", OFFER.replace("a=mid:0", "\ta=ssrc:1 cname:x")],
    ["recvonly that is not written exactly", OFFER.replace("a=recvonly", " a=recvonly")],
    ["a direction behind a lone CR", OFFER.replace("a=mid:0", "a=mid:0\ra=sendrecv")],
    ["LF line ends", OFFER.replaceAll("\r\n", "\n")],
    ["a Unicode line separator", OFFER.replace("a=mid:0", "a=mid:0\u2028a=sendrecv")],
    ["a media line in capitals", `${OFFER}M=video 9 X 0\r\n`],
    ["simulcast", OFFER.replace("a=mid:0", "a=simulcast:send 1")],
  ])("refuses: %s", (_name, sdp) => expect(isReceiveOnlyOffer(sdp)).toBe(false));
});

class FakePeer {
  connectionState = "new";
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  readonly calls: string[] = [];
  addTransceiver(kind: string, init: { direction: string }) { this.calls.push(`addTransceiver:${kind}:${init.direction}`); }
  addTrack() { this.calls.push("addTrack"); }
  createDataChannel(name: string) { this.calls.push(`channel:${name}`); return {}; }
  async createOffer() { return { type: "offer", sdp: OFFER }; }
  async setLocalDescription() {}
  async setRemoteDescription() {
    this.ontrack?.({ streams: [{ id: "remote" }], track: {} });
    this.state("connected");
  }
  state(s: string) { this.connectionState = s; this.onconnectionstatechange?.(); }
  close() { this.calls.push("close"); }
}

describe("DuckSpeaker（頁面）", () => {
  function make(over: { blocked?: string | null; exchange?: () => Promise<string> } = {}) {
    const peer = new FakePeer();
    const log: string[] = [];
    let level: ((rms: number) => void) | null = null;
    let now = 0;
    let audible = true;
    const speaker = new DuckSpeaker({
      audible: () => audible,
      createPeer: () => peer as unknown as RTCPeerConnection,
      playRemote: () => (log.push("play"), () => void log.push("silence")),
      watchLevel: (_s, on) => ((level = on), () => void (level = null)),
      exchange: over.exchange ?? (async () => "v=0 answer"),
      report: async (_t, state, reason) => void log.push(reason ? `${state}:${reason}` : state),
      blocked: () => over.blocked ?? null,
      now: () => now,
    });
    return { peer, log, speaker, level: (rms: number, after: number) => ((now += after), level?.(rms)), watching: () => level !== null, mute: (on: boolean) => void (audible = !on) };
  }

  it("never reports played when the sound was muted while it was speaking", async () => {
    for (const midway of [false, true]) {
      const t = make();
      await t.speaker.open("t1");
      t.speaker.play("t1");
      if (midway) t.level(HEARD_RMS, 10);
      t.mute(true);
      t.level(HEARD_RMS, HEARD_MS);
      t.level(0, QUIET_MS);
      await tick();
      expect(t.log.slice(-2)).toEqual(["failed:muted", "stopped"]);
      expect(t.log).not.toContain("played");
    }
  });

  it("muting only while nothing is being said loses nothing", async () => {
    const t = make();
    await t.speaker.open("t1");
    t.speaker.play("t1");
    t.mute(true);
    t.level(0, 100);
    t.mute(false);
    t.level(HEARD_RMS, 0);
    t.level(HEARD_RMS, HEARD_MS);
    t.level(0, 0);
    t.level(0, QUIET_MS);
    await tick();
    expect(t.log.slice(-2)).toEqual(["played", "stopped"]);
  });

  it("asks for a receive-only connection, plays only when told, then releases playback and the connection", async () => {
    const t = make();
    await t.speaker.open("t1");
    await tick();
    expect(t.peer.calls).toEqual(["addTransceiver:audio:recvonly", "channel:oai-events"]);
    expect(t.log).toEqual(["ready"]);
    t.speaker.play("other");
    expect(t.log).toEqual(["ready"]);
    t.speaker.play("t1");
    await tick();
    // 開頭安靜不算播完；短雜音不算有聲音；句中停頓不算結束。
    t.level(0, 5_000);
    t.level(HEARD_RMS, 0);
    t.level(0, HEARD_MS - 1);
    t.level(0, QUIET_MS);
    expect(t.speaker.active).toBe(true);
    t.level(HEARD_RMS, 0);
    t.level(HEARD_RMS, HEARD_MS);
    t.level(0, 50);
    t.level(0, QUIET_MS - 1);
    t.level(HEARD_RMS, 1);
    t.level(0, 50);
    expect(t.speaker.active).toBe(true);
    t.level(0, QUIET_MS);
    await tick();
    expect(t.log).toEqual(["ready", "play", "playing", "silence", "played", "stopped"]);
    expect(t.peer.calls.at(-1)).toBe("close");
    expect(t.speaker.active).toBe(false);
    expect(t.watching()).toBe(false);
  });

  it("stops without ever opening playback when the core says stop first", async () => {
    const t = make();
    await t.speaker.open("t1");
    t.speaker.stop("other");
    expect(t.speaker.active).toBe(true);
    t.speaker.stop("t1");
    t.speaker.play("t1");
    await tick();
    expect(t.log).toEqual(["ready", "stopped"]);
  });

  it("stops when a normal call is about to start, and drops an answer that arrives after that", async () => {
    let answer!: (sdp: string) => void;
    const t = make({ exchange: () => new Promise((r) => (answer = r)) });
    const opening = t.speaker.open("t1");
    await tick();
    t.speaker.stop();
    answer("v=0 late");
    await opening;
    await tick();
    expect(t.log).toEqual(["stopped"]);
  });

  it("reports why it cannot speak and creates no connection", async () => {
    const t = make({ blocked: "busy" });
    await t.speaker.open("t1");
    await tick();
    expect(t.log).toEqual(["failed:busy", "stopped"]);
    expect(t.peer.calls).toEqual([]);
  });

  it("a second open does not disturb the first; failures say stopped too", async () => {
    const t = make();
    await t.speaker.open("t1");
    await t.speaker.open("t2");
    await tick();
    expect(t.log).toEqual(["ready", "failed:busy", "stopped"]);
    t.speaker.play("t1");
    await tick();
    t.peer.state("failed");
    await tick();
    expect(t.log.slice(3)).toEqual(["play", "playing", "silence", "failed:connection_lost", "stopped"]);
  });

  it("lets go by itself when the core never says stop", async () => {
    vi.useFakeTimers();
    try {
      const t = make();
      await t.speaker.open("t1");
      t.speaker.play("t1");
      await vi.advanceTimersByTimeAsync(SPEAK_MAX_MS);
      expect(t.speaker.active).toBe(false);
      expect(t.log.slice(-2)).toEqual(["failed:page_timeout", "stopped"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("static: the page module has no way to open a microphone, send a track or read errors aloud", () => {
    const code = readFileSync(join(import.meta.dirname, "../src/duck-speak-only.ts"), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    expect(code).not.toMatch(/getUserMedia|getMicrophone|openInput|mediaDevices|addTrack|replaceTrack|sendrecv|sendonly|speechSynthesis|captureStream/);
    expect(code.match(/^import .*$/gm)).toEqual(['import type { DuckSpeakReport } from "../shared/duck-speak-only.ts";']);
    const main = readFileSync(join(import.meta.dirname, "../src/main.ts"), "utf8");
    const wiring = main.slice(main.indexOf("const duckSpeaker = new DuckSpeaker({"));
    expect(wiring.slice(0, wiring.indexOf("\n});"))).not.toMatch(/[mM]icrophone|openInput|getUserMedia|addTrack/);
  });
});

describe("DuckSpeakOnly（核心）", () => {
  function make(over: Partial<DuckSpeakOnlyOptions> = {}) {
    const sent: DuckSpeakAction[] = [];
    const said: string[] = [];
    const logs: string[] = [];
    let token = "";
    let events!: SpeakOnlyEvents;
    let closed = 0;
    let signal!: AbortSignal;
    const line: SpeakOnlyLine = { answerSdp: "v=0 a", say: (t) => (said.push(t), true), close: () => void closed++ };
    const speaker = new DuckSpeakOnly({
      terminal: "duck",
      request: (action, t) => ((token = t), sent.push(action), 1),
      readiness: () => ({ ready: true }),
      connect: async (_sdp, _i, e, s) => ((events = e), (signal = s), line),
      busy: () => false,
      log: (l) => logs.push(l),
      ms: { connect: 200, open: 100, speak: 200, stop: 30, words: 10 },
      ...over,
    });
    const up = async () => {
      await speaker.call(token, "duck", OFFER);
      events.started();
      speaker.report(token, "duck", "ready");
      await tick();
    };
    return { speaker, sent, said, logs, up, token: () => token, events: () => events, closed: () => closed, signal: () => signal, page: (s: Parameters<DuckSpeakOnly["report"]>[2], r?: string) => speaker.report(token, "duck", s, r) };
  }

  it("asks the duck before playback opens, sends the sentence only after it opens, then hangs up", async () => {
    const t = make();
    let answer!: (ok: boolean) => void;
    const result = t.speaker.speak("起床了", { grant: () => new Promise((r) => (answer = r)) });
    expect(t.token()).toMatch(DUCK_SPEAK_TOKEN);
    await t.up();
    expect(t.sent).toEqual(["open"]);
    answer(true);
    await tick();
    expect(t.sent).toEqual(["open", "play"]);
    expect(t.said).toEqual([]);
    t.page("playing");
    await tick();
    expect(t.said).toEqual(["請念出「起床了」"]);
    t.events().said("起床了！");
    t.page("played");
    t.page("stopped");
    expect(await result).toMatchObject({ status: "done", reason: null, words: "match", page_stopped: true });
    expect(t.closed()).toBeGreaterThan(0);
    expect(t.sent).toEqual(["open", "play"]);
    expect(t.logs.join()).not.toContain("起床了");
  });

  it("not granted: no playback, no sentence, hangs up", async () => {
    const t = make();
    const result = t.speaker.speak("起床了", { grant: async () => false });
    await t.up();
    t.page("stopped");
    expect(await result).toMatchObject({ status: "not_spoken", reason: "not_granted" });
    expect(t.sent).toEqual(["open", "stop"]);
    expect(t.said).toEqual([]);
    expect(t.closed()).toBeGreaterThan(0);
  });

  it("once the sentence is sent, silence, a lost line or a page that stops is unknown, never not_spoken", async () => {
    for (const [act, reason] of [[() => undefined, "speak_timeout"], [(t: ReturnType<typeof make>) => t.events().ended("connection_lost"), "connection_lost"], [(t: ReturnType<typeof make>) => t.page("stopped"), "page_stopped"]] as const) {
      const t = make();
      const result = t.speaker.speak("起床了");
      await t.up();
      t.page("playing");
      await tick();
      expect(t.said).toHaveLength(1);
      act(t);
      expect(await result).toMatchObject({ status: "unknown", reason, page_stopped: reason === "page_stopped" });
    }
  });

  it("reports different words, and says unknown when there is no transcript", async () => {
    for (const [text, words] of [["早安，起床了", "mismatch"], [null, "unknown"]] as const) {
      const t = make();
      const result = t.speaker.speak("起床了");
      await t.up();
      t.page("playing");
      await tick();
      if (text) t.events().said(text);
      t.page("played");
      t.page("stopped");
      expect(await result).toMatchObject({ status: "done", words });
    }
  });

  it("refuses an offer that would send audio and never calls upstream", async () => {
    const connect = vi.fn();
    const t = make({ connect });
    const result = t.speaker.speak("起床了");
    await expect(t.speaker.call(t.token(), "duck", OFFER.replace("recvonly", "sendrecv"))).rejects.toThrow(SpeakOnlyRefused);
    expect(await result).toMatchObject({ status: "not_spoken", reason: "offer_would_send" });
    expect(connect).not.toHaveBeenCalled();
  });

  it("a token works once, only for the duck page and only while it is current", async () => {
    const t = make();
    const result = t.speaker.speak("起床了");
    await expect(t.speaker.call(t.token(), "main", OFFER)).rejects.toThrow(SpeakOnlyRefused);
    await expect(t.speaker.call(`ds_${"0".repeat(32)}`, "duck", OFFER)).rejects.toThrow(SpeakOnlyRefused);
    expect(t.speaker.report(t.token(), "main", "failed")).toBe(false);
    await t.up();
    await expect(t.speaker.call(t.token(), "duck", OFFER)).rejects.toThrow(SpeakOnlyRefused);
    t.speaker.yield();
    await result;
    expect(t.page("ready")).toBe(false);
  });

  it("does not start without exactly one page, without a login, during a call or twice", async () => {
    expect(await make({ request: () => 0 }).speaker.speak("x")).toMatchObject({ status: "not_spoken", reason: "no_page" });
    expect(await make({ request: () => 2 }).speaker.speak("x")).toMatchObject({ status: "not_spoken", reason: "many_pages" });
    expect(await make({ busy: () => true }).speaker.speak("x")).toMatchObject({ status: "not_spoken", reason: "busy" });
    expect(await make({ readiness: () => ({ ready: false, reason: "not_logged_in", message: "" }) }).speaker.speak("x")).toMatchObject({ reason: "not_logged_in" });
    const t = make();
    const first = t.speaker.speak("x");
    expect(await t.speaker.speak("y")).toMatchObject({ status: "not_spoken", reason: "busy" });
    t.speaker.yield();
    expect(await first).toMatchObject({ status: "not_spoken", reason: "call_started" });
  });

  it("a normal call starting while upstream is still answering cancels it and closes the late line", async () => {
    let give!: (l: SpeakOnlyLine) => void;
    let closed = 0;
    let signal!: AbortSignal;
    const t = make({ connect: (_s, _i, _e, s) => ((signal = s), new Promise((r) => (give = r))) });
    const result = t.speaker.speak("起床了");
    const call = t.speaker.call(t.token(), "duck", OFFER);
    t.speaker.yield();
    expect(await result).toMatchObject({ status: "not_spoken", reason: "call_started" });
    expect(signal.aborted).toBe(true);
    give({ answerSdp: "v=0", say: () => true, close: () => void closed++ });
    await expect(call).rejects.toThrow(SpeakOnlyRefused);
    expect(closed).toBe(1);
  });

  it("a /call that arrives while the core is wrapping up never reaches upstream and is not counted", async () => {
    const connect = vi.fn(async (): Promise<SpeakOnlyLine> => ({ answerSdp: "v=0", say: () => true, close: () => {} }));
    const t = make({ connect, now: () => 0 });
    const result = t.speaker.speak("起床了");
    t.speaker.yield();
    await tick();
    expect(t.speaker.active).toBe(true); // 還在等頁面說停了
    await expect(t.speaker.call(t.token(), "duck", OFFER)).rejects.toThrow(SpeakOnlyRefused);
    expect(await result).toMatchObject({ status: "not_spoken", reason: "call_started" });
    expect(connect).not.toHaveBeenCalled();
    const next = t.speaker.speak("起床了");
    expect(t.speaker.active).toBe(true); // 沒算進次數，所以沒有冷卻
    t.speaker.yield();
    await next;
  });

  it("waits for the duck's answer only so long, and ignores a late yes", async () => {
    const t = make({ ms: { connect: 200, open: 100, speak: 200, stop: 10, words: 10, grant: 20 } });
    let answer!: (ok: boolean) => void;
    const result = t.speaker.speak("起床了", { grant: () => new Promise((r) => (answer = r)) });
    await t.up();
    expect(await result).toMatchObject({ status: "not_spoken", reason: "grant_timeout" });
    answer(true);
    await tick();
    expect(t.said).toEqual([]);
    expect(t.sent).toEqual(["open", "stop"]);
  });

  it("does not ask when it is not connected within the duck's reply time, or when asking throws", async () => {
    const grant = vi.fn(async () => true);
    expect(await make({ ms: { connect: 60_000, stop: 10 } }).speaker.speak("起床了", { grant, replyWithinMs: 20 })).toMatchObject({ status: "not_spoken", reason: "connect_timeout" });
    expect(grant).not.toHaveBeenCalled();
    const t = make();
    const result = t.speaker.speak("起床了", { grant: () => { throw new Error("x"); } });
    await t.up();
    expect(await result).toMatchObject({ status: "not_spoken", reason: "not_granted" });
  });

  it("a send that breaks half way is unknown; one that sent nothing is not_spoken", async () => {
    for (const [say, status] of [[() => { throw new Error("socket"); }, "unknown"], [() => false, "not_spoken"]] as const) {
      const t = make({ connect: async (_s, _i, e) => (queueMicrotask(e.started), { answerSdp: "v=0", say, close: () => {} }) });
      const result = t.speaker.speak("起床了");
      await t.speaker.call(t.token(), "duck", OFFER);
      t.page("ready");
      await tick();
      t.page("playing");
      expect(await result).toMatchObject({ status });
    }
  });

  it("has a cooldown and hourly and daily limits that count only real connections", async () => {
    let now = 0;
    const t = make({ now: () => now, limits: { cooldownMs: 10, perHour: 2, perDay: 3 }, ms: { stop: 1 } });
    const once = async () => {
      const result = t.speaker.speak("起床了");
      const reached = t.speaker.active;
      if (reached) {
        await t.speaker.call(t.token(), "duck", OFFER);
        t.speaker.yield();
      }
      return { reached, reason: (await result).reason };
    };
    expect((await once()).reached).toBe(true);
    expect(await once()).toEqual({ reached: false, reason: "cooldown" });
    now += 10;
    expect((await once()).reached).toBe(true);
    now += 10;
    expect(await once()).toEqual({ reached: false, reason: "hour_limit" });
    now += 3_600_000;
    expect((await once()).reached).toBe(true);
    now += 3_600_000;
    expect(await once()).toEqual({ reached: false, reason: "day_limit" });
    now += 24 * 3_600_000;
    expect((await once()).reached).toBe(true);
    // 沒有頁面、沒有連到上游的不算次數。
    const none = make({ request: () => 0, limits: { cooldownMs: 1_000_000 } });
    expect((await none.speaker.speak("x")).reason).toBe("no_page");
    expect((await none.speaker.speak("x")).reason).toBe("no_page");
  });

  it("a page that never comes back ends as not_spoken", async () => {
    expect(await make().speaker.speak("起床了")).toMatchObject({ status: "not_spoken", reason: "connect_timeout", page_stopped: false });
  });
});

describe("LiveRoute.openSpeakOnly（假的上游）", () => {
  let sideband: FakeSideband;
  let dir: string;
  beforeEach(async () => {
    sideband = await startFakeSideband();
    dir = mkdtempSync(join(tmpdir(), "nous-speak-"));
  });
  afterEach(async () => {
    await sideband.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("sends only the fixed instructions, uses no memory, caller, greeting or call directory, and ignores delegations", async () => {
    writeCredentials(dir);
    const { fetch, calls } = scriptedFetch(() => new Response("v=0 answer", { status: 201, headers: { Location: "/v1/realtime/calls/rtc_s" } }));
    const never = vi.fn(() => { throw new Error("must not be used"); });
    const route = new LiveRoute({
      auth: new CodexAuth({ dir, onChange: () => {}, fetch }), voice: () => "cove", model: { display: "m", send: null },
      caller: never, instructions: never, greeting: never, memory: never, followUp: never, calls: { add: never } as never,
      capabilities: () => ({ webSearch: true, home: true }), clientVersion: "0", fetch, urls: { call: "https://chatgpt.fixture/calls", sideband: (id) => sideband.url(id) },
    });
    const got: string[] = [];
    const line = await route.openSpeakOnly(OFFER, SPEAK_ONLY_INSTRUCTIONS, { started: () => got.push("started"), said: (t) => got.push(t), ended: (r) => got.push(`ended:${r}`) }, new AbortController().signal);
    expect(JSON.parse(calls[0]!.body)).toEqual({ sdp: OFFER, session: { instructions: SPEAK_ONLY_INSTRUCTIONS, audio: { output: { voice: "cove" } }, delegation: { type: "client" } } });
    const conn = await sideband.next();
    conn.send({ type: "session.started", session: {} });
    conn.send({ type: "delegation.created", item: { type: "delegation", target: "client", id: "d1", content: [{ type: "input_text", text: "開燈" }] } });
    conn.send({ type: "output_transcript.added", item: { id: "i", text: "起" } });
    conn.send({ type: "turn.done", turn: { id: "i", role: "assistant", transcript: "起床了" } });
    await vi.waitFor(() => expect(got).toEqual(["started", "起床了"]));
    expect(line.say("請念出「起床了」")).toBe(true);
    await conn.waitFor((e) => e.type === "session.context.append");
    line.close();
    await conn.waitFor((e) => e.type === "session.close");
    expect(conn.received.map((e) => e.type)).toEqual(["session.context.append", "session.close"]);
    expect(line.say("晚了")).toBe(false);
    await conn.waitClosed();
    expect(got).toEqual(["started", "起床了"]);
    expect(never).not.toHaveBeenCalled();
  });

  it("tells the core when upstream hangs up", async () => {
    writeCredentials(dir);
    const { fetch } = scriptedFetch(() => new Response("v=0 answer", { status: 201, headers: { Location: "/v1/realtime/calls/rtc_s" } }));
    const route = new LiveRoute({ auth: new CodexAuth({ dir, onChange: () => {}, fetch }), voice: () => "cove", model: { display: "m", send: null }, caller: () => null as never, instructions: () => "", capabilities: () => ({ webSearch: false, home: false }), clientVersion: "0", fetch, urls: { call: "https://chatgpt.fixture/calls", sideband: (id) => sideband.url(id) } });
    const ended = vi.fn();
    await route.openSpeakOnly(OFFER, "", { started: () => {}, said: () => {}, ended }, new AbortController().signal);
    (await sideband.next()).drop();
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
    expect(ended).toHaveBeenCalledWith("connection_lost");
  });
});

describe("RealtimeSessions：有通話或馬上會有", () => {
  const route = (id: "live" | "api_key", connect: () => Promise<never>) => ({ id, readiness: () => ({ ready: true }), describe: () => ({ model: "m" }), baseInfo: () => ({}), connect }) as never;
  function make(connect: () => Promise<never> = () => new Promise<never>(() => {})) {
    let now = 0;
    const onClaim = vi.fn();
    const sessions = new RealtimeSessions({ routes: { live: route("live", connect), api_key: route("api_key", connect) }, preference: () => "auto", tasks: () => [], send: () => true, onClaim, now: () => now });
    return { sessions, onClaim, later: (ms: number) => void (now += ms) };
  }

  it("counts a start from the moment it is accepted and while it is connecting, which view().active does not show", async () => {
    const t = make();
    expect(t.sessions.occupied).toBe(false);
    const d = t.sessions.start("sse_a", "user");
    if (!d.ok) throw new Error("start");
    expect(t.onClaim).toHaveBeenCalledTimes(1);
    expect([t.sessions.occupied, t.sessions.view().active]).toEqual([true, null]);
    void t.sessions.call("v=0", d.session_id, d.owner).catch(() => undefined);
    await tick();
    expect([t.sessions.occupied, t.sessions.view().active]).toEqual([true, null]);
  });

  it("a start the page abandons stops counting when it expires; a fallback claims again", async () => {
    const t = make();
    t.sessions.start("sse_a", "user");
    t.later(60_001);
    expect(t.sessions.occupied).toBe(false);
    const f = make(() => Promise.reject(new RouteStartError("network", 502, "fixture", true)));
    const d = f.sessions.start("sse_a", "user");
    if (!d.ok) throw new Error("start");
    await expect(f.sessions.call("v=0", d.session_id, d.owner)).rejects.toThrow();
    expect(f.onClaim).toHaveBeenCalledTimes(2);
    expect(f.sessions.occupied).toBe(true);
  });
});

describe("NOUS_DUCK_SPEAK_ONLY", () => {
  let core: NousHandle | null = null;
  let root = "";
  afterEach(async () => {
    await core?.close();
    core = null;
    if (root) rmSync(root, { recursive: true, force: true });
  });
  const start = async (env: Record<string, string>) => {
    root = mkdtempSync(join(tmpdir(), "nous-speak-core-"));
    core = await startNous({ envFile: null, dataDir: join(root, "data"), distDir: null as never, fallbackPort: true, overrides: { NOUS_CONFIG_DIR: join(root, "config"), NOUS_PROVIDER: "mock", PORT: "0", NOUS_CAMERA: "off", OPENAI_API_KEY: "", NOUS_WAKE: "off", ...env }, log: () => {} });
    return (path: string, body: unknown = {}) => fetch(`http://127.0.0.1:${core!.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Nous-Terminal": "duck" }, body: JSON.stringify(body) });
  };

  it("is off by default, takes only off or trial", () => {
    expect(parseDuckSpeakOnly(undefined)).toBe("off");
    expect(parseDuckSpeakOnly(" Trial ")).toBe("trial");
    expect(() => parseDuckSpeakOnly("on")).toThrow();
  });

  it("off, or NOUS_DUCK off: none of the routes exist", async () => {
    for (const env of [{ NOUS_DUCK: "on" } as Record<string, string>, { NOUS_DUCK: "off", NOUS_DUCK_SPEAK_ONLY: "trial" }]) {
      const post = await start(env);
      for (const path of Object.values(DUCK_SPEAK_PATHS)) expect((await post(path)).status, path).toBe(404);
      await core!.close();
      core = null;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("trial: refuses without a login or page and rejects unknown tokens and states", async () => {
    const post = await start({ NOUS_DUCK: "on", NOUS_DUCK_SPEAK_ONLY: "trial" });
    const res = await post(DUCK_SPEAK_PATHS.trial);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "not_spoken", reason: "not_logged_in" });
    expect((await post(DUCK_SPEAK_PATHS.call, { token: `ds_${"0".repeat(32)}`, sdp: OFFER })).status).toBe(409);
    expect((await post(DUCK_SPEAK_PATHS.report, { token: "x", state: "loud" })).status).toBe(400);
    expect(await (await post(DUCK_SPEAK_PATHS.report, { token: "x", state: "ready" })).json()).toEqual({ ok: true, accepted: false });
  });
});
