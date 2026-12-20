import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SenseEvent } from "../shared/sense.ts";

// 假的鏡頭、video、畫布與 MediaPipe（fixture，不是實機）：只驗證 start／stop 的狀態轉換與事件。

const closed: string[] = [];
let gateOn = false;
/** 設成 true 時 detectForVideo 丟例外（MediaPipe／GPU 失敗的 fixture）。 */
let detectThrows = false;
/** detectForVideo 回傳的關鍵點（正規化座標）；null 表示沒偵測到人。 */
let poseLandmarks: { x: number; y: number; visibility?: number }[] | null = null;
let releaseModels: (() => void) | null = null;

vi.mock("@mediapipe/tasks-vision", () => {
  const model = (name: string) => ({
    close: () => closed.push(name),
    detectForVideo: () => {
      if (detectThrows) throw new Error("detect failed (fixture)");
      return { landmarks: poseLandmarks ? [poseLandmarks] : [] };
    },
    recognizeForVideo: () => ({ gestures: [] }),
  });
  const gate = () => (gateOn ? new Promise<void>((r) => (releaseModels = r)) : Promise.resolve());
  return {
    FilesetResolver: { forVisionTasks: async () => ({}) },
    PoseLandmarker: { createFromOptions: async () => (await gate(), model("pose")) },
    GestureRecognizer: { createFromOptions: async () => model("gesture") },
  };
});

const stopped: string[] = [];
interface FakeVideo {
  play(): Promise<void>;
  srcObject: unknown;
  readyState: number;
  videoWidth: number;
  currentTime: number;
}
/** 假的鏡頭軌道：記下 ended／mute／unmute 的監聽，測試用 fire() 送事件。 */
interface FakeTrack {
  fire(type: string): void;
}
const tracks: FakeTrack[] = [];
const videos: FakeVideo[] = [];
/** 設成 true 時，下一個 video.play() 會等到 releasePlay() 才完成。 */
let playGateOn = false;
let releasePlay: (() => void) | null = null;

beforeEach(() => {
  closed.length = 0;
  stopped.length = 0;
  videos.length = 0;
  tracks.length = 0;
  detectThrows = false;
  poseLandmarks = null;
  gateOn = false;
  releaseModels = null;
  playGateOn = false;
  releasePlay = null;
  let opened = 0;
  const openStream = () => {
    const name = `track${++opened}`;
    const listeners = new Map<string, (() => void)[]>();
    const track = {
      stop: () => stopped.push(name),
      getSettings: () => ({ deviceId: "ccb" }),
      addEventListener: (type: string, fn: () => void) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]),
      fire: (type: string) => { for (const fn of listeners.get(type) ?? []) fn(); },
    };
    tracks.push(track);
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      if (tag !== "video") return { getContext: () => ({ drawImage() {} }) };
      const gated = playGateOn;
      playGateOn = false;
      const video: FakeVideo = {
        play: () => (gated ? new Promise<void>((r) => (releasePlay = r)) : Promise.resolve()),
        srcObject: null,
        readyState: 0,
        videoWidth: 0,
        currentTime: 0,
      };
      videos.push(video);
      return video;
    },
  });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => openStream(),
      enumerateDevices: async () => [{ kind: "videoinput", label: "CCB Camera", deviceId: "ccb" }],
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

async function make() {
  const { SensePipeline } = await import("../src/sense/pipeline.ts");
  const events: SenseEvent[] = [];
  const pipeline = new SensePipeline(
    { enabled: true, label: "CCB Camera", left_first: true, screen_width_mm: 398, screen_offset_mm: 140 },
    (e) => events.push(e),
  );
  const states = () => events.filter((e) => e.type === "sensor").map((e) => (e as { state: string }).state);
  return { pipeline, events, states };
}

describe("SensePipeline loop interval (RPI-ID)", () => {
  it("defaults to 80 ms; a terminal page passes its longer interval and the loop uses it", async () => {
    const { pipeline } = await make();
    expect(pipeline.frameIntervalMs).toBe(80);
    const { SensePipeline } = await import("../src/sense/pipeline.ts");
    const slow = new SensePipeline({ enabled: true, label: "CCB Camera", left_first: true, screen_width_mm: 398, screen_offset_mm: 140 }, () => {}, { frameIntervalMs: 160 });
    expect(slow.frameIntervalMs).toBe(160);
    const spy = vi.spyOn(globalThis, "setInterval");
    try {
      await slow.start();
      expect(spy.mock.calls.map((c) => c[1])).toContain(160);
      expect(spy.mock.calls.map((c) => c[1])).not.toContain(80);
    } finally {
      slow.stop();
      spy.mockRestore();
    }
  });
});

describe("SensePipeline start/stop (fixture camera)", () => {
  it("repeated start while starting or running emits nothing; stop reports off once", async () => {
    const { pipeline, states } = await make();
    const first = pipeline.start();
    await pipeline.start(); // 啟動中再呼叫（每次 settings.updated 的 syncCamera）
    await first;
    expect(states()).toEqual(["starting", "ok"]);
    expect(pipeline.running).toBe(true);
    await pipeline.start();
    expect(states()).toEqual(["starting", "ok"]);
    pipeline.stop();
    pipeline.stop();
    expect(states()).toEqual(["starting", "ok", "off"]);
    expect(stopped).toEqual(["track1"]);
    expect(closed.sort()).toEqual(["gesture", "pose", "pose"]);
  });

  it("stop while models load reports off once and closes the models created afterwards", async () => {
    const { pipeline, states } = await make();
    gateOn = true;
    const starting = pipeline.start();
    await vi.waitFor(() => expect(releaseModels).not.toBeNull());
    pipeline.stop();
    expect(states()).toEqual(["starting", "off"]);
    gateOn = false;
    releaseModels!();
    await starting;
    expect(states()).toEqual(["starting", "off"]);
    expect(pipeline.running).toBe(false);
    expect(closed.sort()).toEqual(["gesture", "pose", "pose"]);
  });

  it("quick off/on while the first video is still starting: the stale start releases its own stream and keeps the new video", async () => {
    const { pipeline, states } = await make();
    playGateOn = true;
    const first = pipeline.start();
    await vi.waitFor(() => expect(releasePlay).not.toBeNull());
    pipeline.stop(); // 關掉：釋放 track1
    const second = pipeline.start(); // 馬上又打開：track2、第二個 video
    await second;
    expect(pipeline.running).toBe(true);
    releasePlay!(); // 第一輪的 play() 現在才完成
    await first;
    const internal = pipeline as unknown as { video: unknown; stream: unknown };
    expect(internal.video).toBe(videos[1]);
    expect(videos[0].srcObject).toBeNull();
    expect(states()).toEqual(["starting", "off", "starting", "ok"]);
    expect(stopped).toEqual(["track1", "track1"]); // 只停舊串流（重複 stop 對真實 track 無害），新串流仍在用
    expect(closed).toEqual([]); // 第一輪沒有載入模型
    pipeline.stop();
    expect(stopped).toContain("track2");
    expect(closed.sort()).toEqual(["gesture", "pose", "pose"]);
  });

  it("stop when never started emits nothing", async () => {
    const { pipeline, events } = await make();
    pipeline.stop();
    expect(events).toEqual([]);
  });
});

describe("SensePipeline stale camera (George 2026-12-20: frozen camera kept data-facing=yes)", () => {
  /** 開好鏡頭、讓影像正常一格，回傳控制時間與執行一格的函式（直接呼叫 tick，不等真的計時器）。 */
  async function running() {
    const made = await make();
    await made.pipeline.start();
    const { FRAME_STALL_MS, DETECT_FAILURE_LIMIT } = await import("../src/sense/pipeline.ts");
    const video = videos.at(-1)!;
    video.readyState = 4;
    video.videoWidth = 2560;
    let now = 10_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const tick = (advanceMs: number, frame: boolean) => {
      now += advanceMs;
      if (frame) video.currentTime += advanceMs / 1000;
      (made.pipeline as unknown as { tick(): void }).tick();
    };
    tick(100, true);
    return { ...made, video, tick, clock, FRAME_STALL_MS, DETECT_FAILURE_LIMIT };
  }
  const attention = (events: SenseEvent[]) => events.filter((e) => e.type === "attention").map((e) => (e as { facing: boolean }).facing);

  it("a frame that stops advancing for FRAME_STALL_MS reports degraded and clears facing; frames resuming recover", async () => {
    const t = await running();
    try {
      expect(t.states()).toEqual(["starting", "ok"]);
      // 畫面停住（currentTime 不變），readyState 與尺寸照舊：舊版只看這兩個，永遠不會降級。
      for (let ms = 0; ms <= t.FRAME_STALL_MS; ms += 160) t.tick(160, false);
      expect(t.states()).toEqual(["starting", "ok", "degraded"]);
      expect(attention(t.events)).toEqual([false]);
      expect(await t.pipeline.sampleFrame()).toBeNull();
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded", "ok"]);
    } finally {
      t.clock.mockRestore();
      t.pipeline.stop();
    }
  });

  it("a short hiccup below FRAME_STALL_MS does not flap", async () => {
    const t = await running();
    try {
      for (let ms = 0; ms < t.FRAME_STALL_MS - 500; ms += 160) t.tick(160, false);
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok"]);
    } finally {
      t.clock.mockRestore();
      t.pipeline.stop();
    }
  });

  it("track ended (camera unplugged) reports degraded at once and stays degraded", async () => {
    const t = await running();
    try {
      tracks.at(-1)!.fire("ended");
      expect(t.states()).toEqual(["starting", "ok", "degraded"]);
      expect(attention(t.events)).toEqual([false]);
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded"]);
    } finally {
      t.clock.mockRestore();
      t.pipeline.stop();
    }
  });

  it("track mute degrades; unmute plus new frames recover", async () => {
    const t = await running();
    try {
      tracks.at(-1)!.fire("mute");
      expect(t.states()).toEqual(["starting", "ok", "degraded"]);
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded"]);
      tracks.at(-1)!.fire("unmute");
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded", "ok"]);
    } finally {
      t.clock.mockRestore();
      t.pipeline.stop();
    }
  });

  it("DETECT_FAILURE_LIMIT consecutive detection throws degrade without throwing out of the loop; a success recovers", async () => {
    const t = await running();
    try {
      detectThrows = true;
      for (let i = 1; i < t.DETECT_FAILURE_LIMIT; i++) expect(() => t.tick(160, true)).not.toThrow();
      expect(t.states()).toEqual(["starting", "ok"]);
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded"]);
      expect(attention(t.events)).toEqual([false]);
      detectThrows = false;
      t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded", "ok"]);
    } finally {
      t.clock.mockRestore();
      t.pipeline.stop();
    }
  });

  it("a track event from an earlier (stopped) camera is ignored", async () => {
    const t = await running();
    const old = tracks.at(-1)!;
    t.clock.mockRestore();
    t.pipeline.stop();
    await t.pipeline.start();
    old.fire("ended");
    expect(t.states()).toEqual(["starting", "ok", "off", "starting", "ok"]);
    t.pipeline.stop();
  });

  it("degrade then recover while the person keeps facing: facing:true is emitted again (review: trackers were not reset)", async () => {
    const t = await running();
    try {
      // 正面朝鏡頭的人（fixture 關鍵點）：鼻子在雙耳中點，肩膀不可見，只靠鼻子判斷在場。
      const person = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0 }));
      person[0] = { x: 0.5, y: 0.4, visibility: 1 };
      person[7] = { x: 0.45, y: 0.4, visibility: 1 };
      person[8] = { x: 0.55, y: 0.4, visibility: 1 };
      poseLandmarks = person;
      for (let i = 0; i < 12; i++) t.tick(160, true);
      expect(attention(t.events)).toEqual([true]);
      tracks.at(-1)!.fire("mute");
      expect(attention(t.events)).toEqual([true, false]);
      tracks.at(-1)!.fire("unmute");
      for (let i = 0; i < 12; i++) t.tick(160, true);
      expect(t.states()).toEqual(["starting", "ok", "degraded", "ok"]);
      // 舊版：追蹤器仍記得 facing=true，恢復後不再發事件，停在 [true, false]。
      expect(attention(t.events)).toEqual([true, false, true]);
      expect(t.events.filter((e) => e.type === "presence").map((e) => (e as { present: boolean }).present)).toEqual([true, true]);
    } finally {
      t.clock.mockRestore();
      t.pipeline.stop();
    }
  });
});
