// DUCK-13：鴨子身上的終端頁面沒有螢幕（headless Chromium，用 CPU 畫），所以那一頁不建立、也不啟動電子腦的繪製。
// 這一頁是不是鴨子終端，要等核心的設定（settings.duck.terminal）到了才知道：
// - Mac 主視窗、一般瀏覽器與 rpi4 終端：和以前一樣，載入時立刻建立並開始畫。
// - 其他終端頁面：先不畫，設定到了才決定。是鴨子就一直不建立，不是就照常建立，並補上之前收到的狀態。
// 只管畫面：收音、播放、通話階段、音量、情緒、心跳都不經過這裡。
import type { Brain } from "./brain.ts";

export type DrawnBrain = Pick<Brain,
  | "start" | "stop" | "setRenderBudget" | "setRendererPreference" | "rendererStatus" | "frameStats" | "setDistanceScale"
  | "setProximityZoom" | "setState" | "pulse" | "cuePing" | "hitTest" | "setMemoriesCorner" | "memoriesCorner" | "onRendererChange">;

/** 載入時就能決定要畫的頁面；其他終端頁面等設定。 */
export function drawsAtLoad(terminal: string | null): boolean {
  return terminal === null || terminal === "rpi4";
}

export interface BrainGateOptions {
  create(): DrawnBrain;
  /** 要不要畫有了決定（藏起畫布、停掉裝飾動畫）。 */
  decided?(drawing: boolean): void;
}

export class BrainGate implements DrawnBrain {
  private brain: DrawnBrain | null = null;
  private drawing: boolean | null = null;
  private rendererChange: DrawnBrain["onRendererChange"] = null;
  /** 還沒建立時收到的設定：每種只留最後一個，建立後補上。光脈衝與波紋是一閃而過的，不補。 */
  private readonly latest = new Map<string, (brain: DrawnBrain) => void>();
  private gpu = false;

  constructor(private readonly options: BrainGateOptions) {}

  setDrawing(on: boolean): void {
    if (this.drawing === on) return;
    if (!on) this.brain?.stop();
    else {
      const brain = (this.brain ??= this.options.create());
      // 補設定時先不通知：載入途中（main.ts 還沒跑完）不能呼叫到用到 shell 的回呼，和以前「先設定、後掛回呼」的順序相同。
      brain.onRendererChange = null;
      for (const apply of this.latest.values()) apply(brain);
      brain.onRendererChange = this.rendererChange;
      brain.start();
    }
    // 最後才記：建立失敗（丟例外）時仍算沒在畫，之後的 pulse／hitTest 才不會用到沒有的電子腦。
    this.drawing = on;
    this.options.decided?.(on);
  }

  /** 建立過、而且正在畫（測試與診斷用）。 */
  get active(): boolean {
    return this.drawing === true;
  }

  get onRendererChange(): DrawnBrain["onRendererChange"] {
    return this.rendererChange;
  }

  set onRendererChange(listener: DrawnBrain["onRendererChange"]) {
    this.rendererChange = listener;
    if (this.brain && this.drawing) this.brain.onRendererChange = listener;
  }

  start(): void { this.setDrawing(true); }
  stop(): void { this.setDrawing(false); }

  private keep(name: string, apply: (brain: DrawnBrain) => void): void {
    this.latest.set(name, apply);
    if (this.brain && this.drawing) apply(this.brain);
  }

  setRenderBudget(budget: Parameters<DrawnBrain["setRenderBudget"]>[0]): void { this.keep("budget", (b) => b.setRenderBudget(budget)); }
  setDistanceScale(scale: number): void { this.keep("distance", (b) => b.setDistanceScale(scale)); }
  setProximityZoom(factor: number): void { this.keep("zoom", (b) => b.setProximityZoom(factor)); }
  setState(state: Parameters<DrawnBrain["setState"]>[0]): void { this.keep("state", (b) => b.setState(state)); }
  setMemoriesCorner(on: boolean): void { this.keep("corner", (b) => b.setMemoriesCorner(on)); }
  setRendererPreference(gpu: boolean): ReturnType<DrawnBrain["rendererStatus"]> {
    this.gpu = gpu;
    this.keep("renderer", (b) => void b.setRendererPreference(gpu));
    return this.rendererStatus();
  }

  rendererStatus(): ReturnType<DrawnBrain["rendererStatus"]> {
    return this.brain?.rendererStatus() ?? { requested: this.gpu ? "webgl" : "canvas", active: "canvas", fallback: null, detail: null };
  }

  /** 沒在畫就沒有實測值（設定頁顯示「—」）。 */
  frameStats(): ReturnType<DrawnBrain["frameStats"]> { return this.active ? this.brain!.frameStats() : null; }
  pulse(...args: Parameters<DrawnBrain["pulse"]>): void { if (this.active) this.brain!.pulse(...args); }
  cuePing(): void { if (this.active) this.brain!.cuePing(); }
  hitTest(x: number, y: number): boolean { return this.active && this.brain!.hitTest(x, y); }
  memoriesCorner(): { x: number; y: number } { return this.brain?.memoriesCorner() ?? { x: 0, y: 0 }; }
}
