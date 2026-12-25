import type { DuckSpeakReport } from "../shared/duck-speak-only.ts";

// DUCK-12：只播不收的頁面端。核心用 SSE 叫它開連線、開始播、停；它回報狀態。
// - 這個檔案沒有任何開麥克風或送出音軌的呼叫，依賴裡也沒有（tests/duck-speak-only.test.ts 靜態檢查）。連線只加一個 recvonly 的收音端。
// - 連上不等於出聲：播放元素要等核心說 play 才建立。鴨子的喇叭一次只有一個程式能開，要等鴨子把這一次讓給 Nous。
// - 出錯不念出原因（一般通話會用瀏覽器語音念，這裡叫人起床時不能這樣）。
// - 核心不見了也不會一直開著：超過 maxMs 自己停。

/** 遠端音量超過 HEARD_RMS 至少 HEARD_MS 才算有聲音；之後安靜 QUIET_MS 算播完（要比句子中間的停頓長）。 */
export const HEARD_RMS = 0.02;
export const HEARD_MS = 150;
export const QUIET_MS = 1_000;
export const SPEAK_MAX_MS = 50_000;

export interface DuckSpeakerDeps {
  createPeer(): RTCPeerConnection;
  /** 播放遠端聲音；回傳停止（停止後播放元素不再佔著來源）。 */
  playRemote(stream: MediaStream): () => void;
  /** 喇叭現在聽得到這個播放嗎（沒被靜音、音量不是 0、沒有暫停）。看不到系統音量與喇叭本身。 */
  audible(): boolean;
  watchLevel(stream: MediaStream, onLevel: (rms: number) => void): () => void;
  exchange(token: string, offerSdp: string): Promise<string>;
  report(token: string, state: DuckSpeakReport, reason?: string): Promise<void>;
  /** 現在不能出聲的原因（通話中、鈴響中、還沒同意過即時語音）；可以就回 null。 */
  blocked(): string | null;
  now?: () => number;
}

interface Run {
  token: string;
  peer: RTCPeerConnection;
  stream: MediaStream | null;
  stopAudio: (() => void) | null;
  stopLevel: (() => void) | null;
  timer: ReturnType<typeof setTimeout>;
  loudSince: number | null;
  quietSince: number | null;
  heard: boolean;
  ready: boolean;
}

export class DuckSpeaker {
  private run: Run | null = null;

  constructor(private readonly deps: DuckSpeakerDeps, private readonly maxMs = SPEAK_MAX_MS) {}

  get active(): boolean {
    return this.run !== null;
  }

  async open(token: string): Promise<void> {
    const blocked = this.run ? "busy" : this.deps.blocked();
    if (blocked) {
      this.send(token, "failed", blocked);
      this.send(token, "stopped");
      return;
    }
    let run: Run;
    try {
      const peer = this.deps.createPeer();
      run = this.run = { token, peer, stream: null, stopAudio: null, stopLevel: null, timer: setTimeout(() => this.fail(run, "page_timeout"), this.maxMs), loudSince: null, quietSince: null, heard: false, ready: false };
    } catch {
      this.send(token, "failed", "no_webrtc");
      this.send(token, "stopped");
      return;
    }
    const { peer } = run;
    try {
      peer.ontrack = (e) => {
        if (this.run === run) run.stream = e.streams[0] ?? new MediaStream([e.track]);
      };
      peer.onconnectionstatechange = () => {
        if (this.run !== run) return;
        if (peer.connectionState === "connected" && !run.ready) {
          run.ready = true;
          this.send(token, "ready");
        } else if (peer.connectionState === "failed" || peer.connectionState === "closed") this.fail(run, "connection_lost");
      };
      peer.addTransceiver("audio", { direction: "recvonly" });
      // 和一般通話一樣建立這條資料通道；事件由核心的 sideband 處理，這裡不讀。
      peer.createDataChannel("oai-events");
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (this.run !== run) return;
      const answer = await this.deps.exchange(token, offer.sdp ?? "");
      if (this.run !== run) return;
      await peer.setRemoteDescription({ type: "answer", sdp: answer });
    } catch {
      this.fail(run, "connect_failed");
    }
  }

  play(token: string): void {
    const run = this.run;
    if (!run || run.token !== token || run.stopAudio) return;
    if (!run.stream) return this.fail(run, "no_audio_track");
    run.stopAudio = this.deps.playRemote(run.stream);
    run.stopLevel = this.deps.watchLevel(run.stream, (rms) => this.level(run, rms));
    this.send(token, "playing");
  }

  /** 核心叫停，或這個頁面要開始一般通話（token 省略）。 */
  stop(token?: string): void {
    const run = this.run;
    if (!run || (token !== undefined && run.token !== token)) return;
    this.finish(run);
  }

  private level(run: Run, rms: number): void {
    if (this.run !== run) return;
    const now = (this.deps.now ?? Date.now)();
    if (rms >= HEARD_RMS) {
      // 量的是遠端串流，不是喇叭：有聲音卻被靜音（例如鬧鈴響）時不能說播完，馬上收掉。
      if (!this.deps.audible()) return this.fail(run, "muted");
      run.quietSince = null;
      run.loudSince ??= now;
      if (now - run.loudSince >= HEARD_MS) run.heard = true;
      return;
    }
    run.loudSince = null;
    if (!run.heard) return;
    run.quietSince ??= now;
    if (now - run.quietSince < QUIET_MS) return;
    this.send(run.token, "played");
    this.finish(run);
  }

  private fail(run: Run, reason: string): void {
    if (this.run !== run) return;
    this.send(run.token, "failed", reason);
    this.finish(run);
  }

  /** 先停播放再關連線，最後才回報 stopped。 */
  private finish(run: Run): void {
    this.run = null;
    clearTimeout(run.timer);
    run.stopLevel?.();
    run.stopAudio?.();
    run.peer.ontrack = null;
    run.peer.onconnectionstatechange = null;
    run.peer.close();
    this.send(run.token, "stopped");
  }

  /** 照順序送：played 要比 stopped 先到。送不到就算了，核心有自己的時限。 */
  private queue: Promise<void> = Promise.resolve();
  private send(token: string, state: DuckSpeakReport, reason?: string): void {
    this.queue = this.queue.then(() => this.deps.report(token, state, reason)).catch(() => undefined);
  }
}
