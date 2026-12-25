import type { DockPowerParams } from "../../shared/duck-link.ts";
import type { DockPlugSettings } from "./dock-plug.ts";

// 充電座插座讀不到時，在 Nous 的 log 寫一行原因。鴨子只收到「不知道」，不寫的話填錯設定時完全看不出哪裡錯。
// 只寫固定的句子、HTTP 狀態碼與秒數：不含中控網址、權杖、設備 ID，也不轉寫中控回的文字。

/** 連續幾次輪詢都是同一個原因才記：中控重開或單次逾時不記。 */
export const TROUBLE_AFTER_POLLS = 2;
/** 同一個原因最多多久記一次：讀值可能反覆過期又恢復。 */
export const TROUBLE_REPEAT_MS = 60 * 60_000;

export interface Trouble {
  key: string;
  text: string;
}

function httpTrouble(status: number): Trouble {
  const key = `http_${status}`;
  if (status === 401) return { key, text: "中控不接受權杖（HTTP 401），檢查 SMARTHOME_TOKEN" };
  if (status === 403) return { key, text: "這把權杖沒有讀這顆插座的權限（HTTP 403），檢查 SMARTHOME_TOKEN" };
  if (status === 404) return { key, text: "中控找不到這顆插座（HTTP 404），檢查 duck/dock-plug.json 的 device_id（要用中控自己的設備 ID），以及 SMARTHOME_URL 是不是中控" };
  return { key, text: `中控回了錯誤（HTTP ${status}）` };
}

/** 這次輪詢有沒有要記的問題；讀得到，或只是還在湊第二筆讀值時是 null。httpStatus 是中控回的錯誤碼，沒有就 null。 */
export function troubleOf(report: DockPowerParams, httpStatus: number | null, validS: DockPlugSettings["validS"]): Trouble | null {
  if (report.state !== "unknown") return null;
  switch (report.why) {
    case "hub_unreachable":
      return { key: "hub_unreachable", text: "連不上中控，檢查 SMARTHOME_URL，以及中控有沒有在跑" };
    case "hub_error":
      return httpStatus !== null ? httpTrouble(httpStatus) : { key: "hub_error", text: "看不懂中控的回應，檢查 SMARTHOME_URL 是不是中控" };
    case "plug_offline":
      return { key: "plug_offline", text: "中控說這顆插座離線" };
    case "no_metering":
      return { key: "no_metering", text: "這顆插座沒有回報功率" };
    case "stale": {
      const limit = report.source ? validS[report.source] : Math.min(validS.lan, validS.cloud);
      return { key: "stale", text: `讀值太舊（${Math.round(report.reading_age_s ?? 0)} 秒前，只採用 ${limit} 秒內的），檢查中控對這顆插座的背景更新間隔` };
    }
    case "no_reading":
      // 有讀值時間：剛啟動，還在等第二筆，是正常的。
      return typeof report.reading_age_s === "number" ? null : { key: "no_reading", text: "中控還沒有這顆插座的讀值" };
    default:
      return null; // not_configured 啟動時已經記過；between_thresholds 是讀得到、只是還不能判斷。
  }
}

/** 每次輪詢呼叫一次；同一個原因不重複記，記過問題之後恢復時補一行。 */
export function troubleLog(log: (line: string) => void, now: () => number): (trouble: Trouble | null) => void {
  let key: string | null = null;
  let polls = 0;
  let open = false;
  const loggedAt = new Map<string, number>();
  return (trouble) => {
    if (!trouble) {
      if (open) log("充電座插座：又讀得到了");
      key = null;
      open = false;
      return;
    }
    polls = trouble.key === key ? polls + 1 : 1;
    key = trouble.key;
    if (polls !== TROUBLE_AFTER_POLLS) return;
    const at = now();
    if (at - (loggedAt.get(key) ?? -Infinity) < TROUBLE_REPEAT_MS) return;
    loggedAt.set(key, at);
    open = true;
    log(`充電座插座：讀不到，${trouble.text}`);
  };
}
