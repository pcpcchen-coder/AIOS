// 雙目鏡頭感知管線（docs/11 §4）：瀏覽器／Electron 內執行，影像只在本機。
// 2560×720 併排影像 → 切左右 1280×720 → MediaPipe Pose（左右各一）＋手勢辨識（左）→ SenseProcessor → 事件。
// 不保存、不上傳任何影像；離開這個模組的只有 SenseEvent。使用者要求看鏡頭畫面時，管線自己把縮小的左眼畫面
// 與左右眼差異畫到呼叫端給的兩個畫布上；不交出 MediaStream、video 或原尺寸畫布，也不讀回像素。
// 唯一的例外是取樣出口 sampleFrame()：把目前左眼畫格做成 ImageBitmap，由呼叫端轉移給 worker——家人辨識的推論 worker
// （src/sense/identity-worker.ts）與 VOL-2 的亮度 worker（src/sense/light-worker.ts，每 30 秒一格，只回傳平均亮度）。
// 只有這兩個 worker 讀像素；這裡仍不讀回像素。

import type { CameraInstall, SenseEvent } from "../../shared/sense.ts";
import { SenseProcessor } from "./processor.ts";

const EYE_W = 1280;
const EYE_H = 720;
/** 約 12 fps：足夠判斷在場、手勢與指向，CPU 負擔較低。終端機頁面（Pi）由呼叫端傳 PAGE_PACE.terminal 的較長間隔。 */
const FRAME_INTERVAL_MS = 80;
/** 超過這麼久沒有新影像就回報降級。 */
const STALE_MS = 1000;
/**
 * 影像有尺寸但畫面不再前進（video.currentTime 不變：USB 鏡頭拔掉或卡住時最後一格會一直留著）超過這麼久就回報降級。
 * 比 STALE_MS 長：Pi 忙的時候解碼會慢一點，不要因為一兩格遲到就閃降級。
 */
export const FRAME_STALL_MS = 3000;
/** 偵測（MediaPipe）連續丟出例外這麼多次就回報降級；成功一次就歸零。 */
export const DETECT_FAILURE_LIMIT = 5;

/** 由 `npm run vision:setup` 放到前端 public 目錄（不進 git）。 */
export const VISION_ASSETS = {
  wasm: "/vision/wasm",
  pose: "/vision/models/pose_landmarker_full.task",
  gesture: "/vision/models/gesture_recognizer.task",
};

type Emit = (event: SenseEvent) => void;

/** 預覽畫布由 main.ts 建立與擁有；尺寸由畫布本身決定。 */
export interface PreviewTargets {
  live: HTMLCanvasElement;
  diff: HTMLCanvasElement;
}

interface Models {
  poseL: Landmarker;
  poseR: Landmarker;
  gesture: Recognizer;
}

interface Landmarker {
  detectForVideo(image: HTMLCanvasElement, ts: number): { landmarks: { x: number; y: number; visibility?: number }[][] };
  close(): void;
}
interface Recognizer {
  recognizeForVideo(image: HTMLCanvasElement, ts: number): { gestures: { categoryName: string; score: number }[][] };
  close(): void;
}

export class SensePipeline {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private poseL: Landmarker | null = null;
  private poseR: Landmarker | null = null;
  private gesture: Recognizer | null = null;
  private processor: SenseProcessor;
  private facingYawRatio: number | null = null;
  private readonly canvasL = document.createElement("canvas");
  private readonly canvasR = document.createElement("canvas");
  private lastFrameAt = 0;
  /** 這次開啟後是否已經畫過一格（之前的畫布是空白或上一次的舊畫面，不能拿去取樣）。 */
  private framesDrawn = false;
  private lastTs = 0;
  private degraded = false;
  /** 鏡頭軌道送出 ended（拔掉、被系統收回）：不會再有影像，維持降級到關掉重開。 */
  private trackEnded = false;
  /** 鏡頭軌道 mute（暫時沒有影像）；unmute 後畫面前進才恢復。 */
  private trackMuted = false;
  /** 上次看到的 video.currentTime 與它前進的時間。 */
  private lastVideoTime = -1;
  private lastProgressAt = 0;
  /** 偵測連續丟出例外的次數。 */
  private detectFailures = 0;
  private generation = 0;
  /** start／stop 依此判斷：重複呼叫不重複開鏡頭、不重複回報（syncCamera 在每次設定更新都會呼叫）。 */
  private phase: "off" | "starting" | "on" = "off";
  private preview: PreviewTargets | null = null;

  /** 只拿安裝設定：核心執行期間不變，所以保存一份是正確的；使用者設定不進管線。 */
  constructor(
    private readonly settings: CameraInstall,
    private readonly emit: Emit,
    private readonly options: { frameIntervalMs?: number } = {},
  ) {
    this.processor = this.newProcessor();
    for (const c of [this.canvasL, this.canvasR]) {
      c.width = EYE_W;
      c.height = EYE_H;
    }
  }

  /** 感知迴圈的間隔（毫秒）。 */
  get frameIntervalMs(): number {
    return this.options.frameIntervalMs ?? FRAME_INTERVAL_MS;
  }

  get running(): boolean {
    return this.phase === "on";
  }

  /** 已在啟動中或運作中時直接返回，不發任何事件。 */
  async start(): Promise<void> {
    if (this.phase !== "off") return;
    this.phase = "starting";
    const generation = ++this.generation;
    this.emit({ type: "sensor", state: "starting", detail: "鏡頭啟動中" });
    try {
      const stream = await openStereoCamera(this.settings.label);
      if (generation !== this.generation) {
        stopStream(stream);
        return;
      }
      this.stream = stream;
      this.watchTracks(stream, generation);
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (generation !== this.generation) {
        // 播放期間被關掉（可能已經又開了新的一輪）：stop() 已釋放這個串流；不要蓋掉新一輪的 stream／video。
        stopStream(stream);
        video.srcObject = null;
        return;
      }
      this.video = video;
      const models = await this.loadModels();
      if (generation !== this.generation) {
        // 載入期間被關掉：stop() 已釋放鏡頭，這裡關掉剛建立的模型，避免留在 GPU 上。
        closeModels(models);
        return;
      }
      ({ poseL: this.poseL, poseR: this.poseR, gesture: this.gesture } = models);
      this.processor = this.newProcessor();
      this.timer = setInterval(() => this.tick(), this.frameIntervalMs);
      this.lastFrameAt = performance.now();
      this.lastProgressAt = this.lastFrameAt;
      this.lastVideoTime = -1;
      this.detectFailures = 0;
      this.framesDrawn = false;
      this.phase = "on";
      this.emit({ type: "sensor", state: "ok", detail: "鏡頭運作中（影像只在本機處理）" });
    } catch (err) {
      if (generation !== this.generation) return; // 已被 stop()，它已回報 off
      this.release();
      this.emit({ type: "sensor", state: "error", detail: describeError(err) });
    }
  }

  /** 釋放鏡頭；只有真的從啟動中／運作中關掉時才回報 off，並清除在場、面向與指向狀態。 */
  stop(): void {
    if (this.phase === "off") return;
    this.release();
    this.emit({ type: "sensor", state: "off", detail: "鏡頭已關閉" });
    this.emit({ type: "presence", present: false, distance_m: null });
    this.emit({ type: "attention", facing: false });
    this.emit({ type: "pointing", zone: null });
  }

  /**
   * 家人辨識取樣（ADR-0001 §2.1）：鏡頭運作中且畫面正常時，回傳目前左眼畫格的 ImageBitmap，否則 null。
   * 呼叫端必須把它轉移給 worker 或 close()；這裡不保留參考。
   */
  async sampleFrame(): Promise<ImageBitmap | null> {
    if (this.phase !== "on" || this.degraded || !this.framesDrawn) return null;
    return createImageBitmap(this.canvasL);
  }

  /** 開或關鏡頭畫面（null）。只影響畫，不影響偵測；換掉或關掉時清空舊畫布，不留下凍結的最後一格。 */
  /** 面向判斷的寬鬆度（人臉辨識校正值）；重新建立 processor 時沿用。 */
  setFacingYawRatio(ratio: number): void {
    this.facingYawRatio = ratio;
    this.processor.facingYawRatio = ratio;
  }

  setPreview(targets: PreviewTargets | null): void {
    if (this.preview && this.preview !== targets) clearPreview(this.preview);
    this.preview = targets;
  }

  /** 新的 processor（追蹤器全部歸零），沿用面向寬鬆度的校正值。 */
  private newProcessor(): SenseProcessor {
    const processor = new SenseProcessor({ width_mm: this.settings.screen_width_mm, offset_mm: this.settings.screen_offset_mm });
    if (this.facingYawRatio !== null) processor.facingYawRatio = this.facingYawRatio;
    return processor;
  }

  /** 釋放鏡頭、模型與預覽，不發事件。 */
  private release(): void {
    this.phase = "off";
    this.generation++;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.stream) stopStream(this.stream);
    this.stream = null;
    if (this.video) this.video.srcObject = null;
    this.video = null;
    this.poseL?.close();
    this.poseR?.close();
    this.gesture?.close();
    this.poseL = this.poseR = null;
    this.gesture = null;
    this.degraded = false;
    this.trackEnded = false;
    this.trackMuted = false;
    this.detectFailures = 0;
    this.setPreview(null);
  }

  /** 鏡頭軌道的 ended／mute／unmute：只看事件與旗標，不讀影像。舊一輪的軌道事件不理。 */
  private watchTracks(stream: MediaStream, generation: number): void {
    for (const track of stream.getVideoTracks()) {
      track.addEventListener?.("ended", () => {
        if (generation !== this.generation) return;
        this.trackEnded = true;
        if (this.phase === "on") this.setDegraded(true, "鏡頭訊號中斷（可能被拔除）");
      });
      track.addEventListener?.("mute", () => {
        if (generation !== this.generation) return;
        this.trackMuted = true;
        if (this.phase === "on") this.setDegraded(true, "鏡頭暫時沒有影像");
      });
      track.addEventListener?.("unmute", () => {
        if (generation === this.generation) this.trackMuted = false;
      });
    }
  }

  private async loadModels(): Promise<Models> {
    const vision = await import("@mediapipe/tasks-vision");
    const fileset = await vision.FilesetResolver.forVisionTasks(VISION_ASSETS.wasm);
    const poseOptions = {
      baseOptions: { modelAssetPath: VISION_ASSETS.pose, delegate: "GPU" as const },
      runningMode: "VIDEO" as const,
      numPoses: 1,
    };
    const created: Partial<Models> = {};
    try {
      created.poseL = (await vision.PoseLandmarker.createFromOptions(fileset, poseOptions)) as unknown as Landmarker;
      created.poseR = (await vision.PoseLandmarker.createFromOptions(fileset, poseOptions)) as unknown as Landmarker;
      created.gesture = (await vision.GestureRecognizer.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: VISION_ASSETS.gesture, delegate: "GPU" },
        runningMode: "VIDEO",
        numHands: 2,
      })) as unknown as Recognizer;
      return created as Models;
    } catch (err) {
      closeModels(created);
      throw new Error(`視覺模型載入失敗（請先執行 npm run vision:setup）：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private tick(): void {
    const video = this.video;
    if (!video || !this.poseL || !this.poseR || !this.gesture) return;
    const now = performance.now();
    if (this.trackEnded || this.trackMuted) {
      this.setDegraded(true, this.trackEnded ? "鏡頭訊號中斷（可能被拔除）" : "鏡頭暫時沒有影像");
      return;
    }
    if (video.readyState < 2 || video.videoWidth < EYE_W * 2) {
      if (now - this.lastFrameAt > STALE_MS) this.setDegraded(true, "鏡頭沒有輸出 2560×720 併排影像");
      return;
    }
    this.lastFrameAt = now;
    // 畫面有沒有前進：只看播放時間，不讀像素。凍住的最後一格不能一直被當成「有人看著」。
    if (video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      this.lastProgressAt = now;
    } else if (now - this.lastProgressAt > FRAME_STALL_MS) {
      this.setDegraded(true, "鏡頭畫面停住了");
      return;
    }
    let events: SenseEvent[];
    try {
      events = this.detect(video, now);
    } catch {
      // MediaPipe（GPU）偶爾丟例外：連續 DETECT_FAILURE_LIMIT 次才算降級，不讓計時器每一格都把例外丟到外面。
      if (++this.detectFailures >= DETECT_FAILURE_LIMIT) this.setDegraded(true, "鏡頭影像分析失敗");
      return;
    }
    this.detectFailures = 0;
    this.setDegraded(false, "");
    for (const event of events) this.emit(event);
  }

  /** 切左右眼、畫預覽、偵測並交給 processor，回傳要送出的事件。丟出的例外由 tick 計數。 */
  private detect(video: HTMLVideoElement, now: number): SenseEvent[] {
    if (!this.poseL || !this.poseR || !this.gesture) return [];

    // 切左右眼；左右順序依設定（ADR-0005 待驗證哪一半是左眼）。
    const [first, second] = this.settings.left_first ? [this.canvasL, this.canvasR] : [this.canvasR, this.canvasL];
    first.getContext("2d")!.drawImage(video, 0, 0, EYE_W, EYE_H, 0, 0, EYE_W, EYE_H);
    second.getContext("2d")!.drawImage(video, EYE_W, 0, EYE_W, EYE_H, 0, 0, EYE_W, EYE_H);
    this.framesDrawn = true;
    if (this.preview) drawPreview(this.canvasL, this.canvasR, this.preview);

    const ts = Math.max(Math.round(now), this.lastTs + 1);
    this.lastTs = ts;
    const toPixels = (r: { landmarks: { x: number; y: number; visibility?: number }[][] }) =>
      r.landmarks[0]?.map((p) => ({ x: p.x * EYE_W, y: p.y * EYE_H, visibility: p.visibility })) ?? null;
    const left = toPixels(this.poseL.detectForVideo(this.canvasL, ts));
    const right = left ? toPixels(this.poseR.detectForVideo(this.canvasR, ts)) : null;
    const gestures = left ? this.gesture.recognizeForVideo(this.canvasL, ts).gestures : [];
    const palm = gestures
      .flat()
      .filter((g) => g.categoryName === "Open_Palm")
      .reduce<number | null>((best, g) => (best === null || g.score > best ? g.score : best), null);

    return this.processor.process({ t: now, left, right, openPalm: palm });
  }

  private setDegraded(value: boolean, detail: string): void {
    if (value === this.degraded) return;
    this.degraded = value;
    this.emit(value ? { type: "sensor", state: "degraded", detail } : { type: "sensor", state: "ok", detail: "鏡頭運作中（影像只在本機處理）" });
    if (value) {
      // 降級時對外已清掉面向（控制器也清掉在場）；追蹤器必須一起歸零，否則恢復後人還看著時
      // 追蹤器仍以為「已面向」，不會再發 facing:true，看著說話會一直失效直到轉開再轉回來。
      this.processor = this.newProcessor();
      this.emit({ type: "attention", facing: false });
      this.emit({ type: "pointing", zone: null });
    }
  }
}

/**
 * 縮小的 drawImage，都在畫布上完成，不讀回像素：
 *   live：左眼；diff：先畫左眼，再以 "difference" 疊上右眼 → |左 − 右|。
 * 近處物體在左右眼位置不同，會出現雙邊；遠處背景接近黑色。這不是深度圖。
 */
export function drawPreview(left: HTMLCanvasElement, right: HTMLCanvasElement, t: PreviewTargets): void {
  t.live.getContext("2d")!.drawImage(left, 0, 0, t.live.width, t.live.height);
  const diff = t.diff.getContext("2d")!;
  diff.globalCompositeOperation = "copy";
  diff.drawImage(left, 0, 0, t.diff.width, t.diff.height);
  diff.globalCompositeOperation = "difference";
  diff.drawImage(right, 0, 0, t.diff.width, t.diff.height);
  diff.globalCompositeOperation = "source-over";
}

function clearPreview(t: PreviewTargets): void {
  for (const c of [t.live, t.diff]) c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
}

function closeModels(models: Partial<Models>): void {
  models.poseL?.close();
  models.poseR?.close();
  models.gesture?.close();
}

/** 依名稱找雙目鏡頭；找不到時不改用其他鏡頭（避免誤開筆電的前鏡頭）。 */
async function openStereoCamera(label: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("這個環境不支援鏡頭存取");
  const constraints = (deviceId?: string): MediaStreamConstraints => ({
    audio: false,
    video: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), width: { ideal: EYE_W * 2 }, height: { ideal: EYE_H } },
  });
  // 先取得權限，裝置名稱才會出現在清單中。
  const probe = await navigator.mediaDevices.getUserMedia(constraints());
  const devices = await navigator.mediaDevices.enumerateDevices();
  const target = devices.find((d) => d.kind === "videoinput" && d.label.toLowerCase().includes(label.toLowerCase()));
  const current = probe.getVideoTracks()[0]?.getSettings().deviceId;
  if (target && target.deviceId === current) return probe;
  stopStream(probe);
  if (!target) throw new Error(`找不到名稱含「${label}」的鏡頭（NOUS_CAMERA_LABEL）`);
  return navigator.mediaDevices.getUserMedia(constraints(target.deviceId));
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function describeError(err: unknown): string {
  if (err instanceof DOMException && err.name === "NotAllowedError") return "鏡頭權限被拒絕";
  if (err instanceof DOMException && err.name === "NotReadableError") return "鏡頭被其他程式占用";
  return err instanceof Error ? err.message : String(err);
}
