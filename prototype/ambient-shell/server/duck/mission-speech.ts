import type { EventMessage } from "../../shared/duck-link.ts";
import type { Locale } from "../../shared/i18n.mjs";
import type { CallDirectory } from "../call-directory.ts";
import { DUCK_MISSION_SPEECH, DUCK_MISSION_SPEECH_EN } from "./text.ts";

// DUCK-9：語音出發任務（app.duck.go_to／return_home）結束時，核心照事件組一句固定的話（不經模型、不帶座標）。
// 使用者決定（2026-12-23）：
//   - 鴨子終端的通話還開著：送進那通通話，請語音模型轉告（「系統通知」那條路）。
//   - 通話已經結束：不主動開口、不另開通話（不再開一次鴨子的麥克風），只記在任務紀錄；問了（app.duck.mission_status）才說。
//   - 休息時段（23:00–06:00）跟白天一樣講：這裡刻意不看時間。
//   - 使用者自己對鴨子說「停」（cause: local_voice）取消：講一句「好，我停了」。
//   - Nous 自己的 app.duck.stop／cancel_mission 取消：工具結果已經讓模型說過，不再講一次。
// 任務紀錄只在記憶體裡（最近 MAX_RECORDS 筆，Nous 重啟就沒了），只放代碼與地點 ID，不放座標。

export const MAX_RECORDS = 10;

/** 任務紀錄的一筆（mission_status 的 data.voice_missions 照這個格式給模型）。 */
export interface VoiceMissionRecord {
  mission_id: string;
  kind: "go_to" | "return_home";
  place: string | null;
  result: "done" | "failed";
  /** mission_failed 的 event.reason（name 格式的代碼）；成功時為 null。 */
  reason: string | null;
  /** data.cause（例如 local_voice、cancel_mission）；沒有時為 null。 */
  cause: string | null;
  /** 結束的時間（ISO 8601）。 */
  ended_at: string;
  /** 核心組的那一句話（固定句）。 */
  sentence: string;
  /** 已經送進鴨子終端的通話，請模型轉告。 */
  spoken: boolean;
  /** 使用者已經從對話知道了：送進通話、工具結果已經說過，或模型用 mission_status 讀過。 */
  told: boolean;
}

interface Tracked {
  kind: "go_to" | "return_home";
  place: string | null;
  toldByTool: boolean;
}

export interface DuckMissionSpeechOptions {
  link: { onEvent(listener: (event: EventMessage) => void): () => void };
  calls: Pick<CallDirectory, "activeOnPage">;
  /** 鴨子終端頁面的 ID（config.duck.terminal）。 */
  terminal: string;
  /** 地點 ID → 複誦用的名稱（DuckPlacesFile.spokenName）；沒有設定時回 null。 */
  placeName?: (place: string) => string | null;
  log?: (line: string) => void;
  now?: () => number;
}

const NAV_KINDS = new Set(["go_to", "return_home"]);
const SILENT_CAUSES = new Set(["stop", "cancel_mission"]);

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, 64) : null);

export class DuckMissionSpeech {
  private readonly tracked = new Map<string, Tracked>();
  private readonly records: VoiceMissionRecord[] = [];
  private readonly now: () => number;
  private readonly unsubscribe: () => void;

  constructor(private readonly options: DuckMissionSpeechOptions) {
    this.now = options.now ?? Date.now;
    this.unsubscribe = options.link.onEvent((event) => this.onEvent(event));
  }

  dispose(): void {
    this.unsubscribe();
  }

  /**
   * 鴨子 Adapter 在 go_to／return_home 拿到 mission_id 之後呼叫。
   * toldByTool：工具結果本身已經是失敗（模型已經照工具結果說了），之後的事件不再講。
   * 事件比工具結果早到（例如讀回時已經結束）時，那筆已經記下但沒有講；這裡不補講，工具結果的訊息會請模型去查。
   */
  track(missionId: string, kind: "go_to" | "return_home", place: string | null, toldByTool = false): void {
    const done = this.records.find((r) => r.mission_id === missionId);
    if (done) {
      if (toldByTool) done.told = true;
      return;
    }
    this.tracked.set(missionId, { kind, place, toldByTool });
    while (this.tracked.size > MAX_RECORDS) this.tracked.delete(this.tracked.keys().next().value as string);
  }

  /** 最近的任務紀錄（新的在前）。 */
  recent(): VoiceMissionRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  /** 模型用 mission_status 讀過任務紀錄：都算已經告訴使用者了。 */
  markTold(): void {
    for (const r of this.records) r.told = true;
  }

  private onEvent(event: EventMessage): void {
    if (event.event !== "mission_done" && event.event !== "mission_failed") return;
    const missionId = event.mission_id;
    if (!missionId || this.records.some((r) => r.mission_id === missionId)) return;
    const data = event.data ?? {};
    const tracked = this.tracked.get(missionId);
    const kind = tracked?.kind ?? (NAV_KINDS.has(String(data.kind)) ? (data.kind as "go_to" | "return_home") : null);
    if (!kind) return;
    this.tracked.delete(missionId);
    const place = tracked?.place ?? str(data.place);
    const ok = event.event === "mission_done";
    const reason = ok ? null : (str(event.reason) ?? "unknown");
    const cause = str(data.cause);
    const entry = this.options.calls.activeOnPage(this.options.terminal);
    const locale: Locale = entry?.locale ?? "zh-TW";
    const sentence = this.sentence(kind, place, ok, reason, cause, data, locale);
    const record: VoiceMissionRecord = { mission_id: missionId, kind, place, result: ok ? "done" : "failed", reason, cause, ended_at: new Date(this.now()).toISOString(), sentence, spoken: false, told: false };
    this.records.unshift(record);
    if (this.records.length > MAX_RECORDS) this.records.length = MAX_RECORDS;

    if (tracked?.toldByTool || (reason === "cancelled" && cause !== null && SILENT_CAUSES.has(cause))) {
      // 模型已經照工具結果說過了（Nous 自己叫停、或工具結果就是失敗）。
      record.told = true;
      return;
    }
    // 只有本次追蹤到的任務才主動講；事件比工具結果早到的那種只記下，工具結果會請模型去查。
    if (!tracked) return void this.options.log?.(`鴨子：語音任務 ${missionId} 結束（${record.result}），已記在任務紀錄`);
    if (!entry) return void this.options.log?.(`鴨子：語音任務 ${missionId} 結束（${record.result}），鴨子終端沒有進行中的通話，只記在任務紀錄`);
    entry.call.inject("speakable", locale === "en" ? `(Duck mission) ${sentence}` : `（鴨子任務）${sentence}`);
    record.spoken = true;
    record.told = true;
    this.options.log?.(`鴨子：語音任務 ${missionId} 結束（${record.result}），已請鴨子終端的通話轉告`);
  }

  private sentence(kind: "go_to" | "return_home", place: string | null, ok: boolean, reason: string | null, cause: string | null, data: Record<string, unknown>, locale: Locale): string {
    const text = locale === "en" ? DUCK_MISSION_SPEECH_EN : DUCK_MISSION_SPEECH;
    const name = kind === "go_to" && place ? this.options.placeName?.(place) ?? null : null;
    const fill = (s: string) => (name ? s.replace("{0}", name) : s);
    if (ok) {
      if (kind === "return_home") return data.docked === true ? text.docked : text.returnedUnconfirmed;
      return name ? fill(text.arrivedAt) : text.arrived;
    }
    const why = reason === "cancelled" ? (cause ?? "") : (reason ?? "");
    if (reason === "cancelled" && cause === "local_voice") return text.userStopped;
    if (why === "voice_not_listening") return text.voiceNotListening;
    // 都是還沒出發就結束：announce_timeout＝複誦 10 秒內沒播完、不出發；nav_start_failed＝導航開不起來（A 線 duckd voice_mission.py）。
    if (why === "mission_not_started" || why === "conversation_ended" || why === "announce_timeout" || why === "nav_start_failed") return text.notStarted;
    if (reason === "cancelled") return text.cancelledOther;
    if (reason === "dock_failed") return text.dockFailed;
    // C 線 #324：出座時往前開滿時間上限還沒開出去（data.detail: undock_timeout），車停著、沒有規畫路線。
    if (reason === "undock_failed") return text.undockFailed;
    if (reason === "blocked") return text.blocked;
    if (reason === "lost") return text.lost;
    if (reason === "timeout") return text.timeout;
    return name ? fill(text.failedAt) : text.failed;
  }
}
