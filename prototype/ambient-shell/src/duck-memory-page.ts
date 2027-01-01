import { getLocale, onLocaleChange, t } from "./i18n.ts";
// 鴨子的記憶管理頁：核心以 /duck-memory 提供（只有鴨子有自己的記憶時才有，ADR-0005），只在使用者自己打開時出現。
// 鑰匙在網址 # 後面（每次啟動 Nous 都換），讀和改都要帶；沒有鑰匙時這一頁什麼資料都沒有。
// 記憶內容只放在畫面上：不寫 console、不存在瀏覽器。
import "./style.css";
import { DUCK_MEMORY_API, DUCK_MEMORY_KEY_HEADER, type DuckMemoryAction, type DuckMemoryActionResult, type DuckMemoryItem, type DuckMemoryPageView } from "../shared/duck-memory-page.ts";
import type { MemoryText } from "../shared/memory.ts";
import { button, h, languageSelector, raw, type Child } from "./views.ts";

const root = document.getElementById("memory-root")!;
const surface = h("section", { class: "surface" });
root.append(surface);
let view: DuckMemoryPageView | null = null;
let busy = false;
/** 拿不到資料時的說明（沒有鑰匙、連不到）。 */
let blocked: (() => string) | null = null;
let notice: { good: boolean; line: () => string } | null = null;

const say = (m: MemoryText) => t(m.message, ...m.values);
const day = (iso: string) => new Date(iso).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" });

async function call(method: "GET" | "POST", body?: DuckMemoryAction): Promise<{ status: number; data: unknown } | null> {
  try {
    const res = await fetch(DUCK_MEMORY_API, {
      method,
      headers: { [DUCK_MEMORY_KEY_HEADER]: location.hash.slice(1), ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: await res.json() };
  } catch {
    return null;
  }
}

const failText = (status: number | null): string => status === null
  ? t("連不到 Nous，請確認它開著。")
  : status === 403
    ? t("這個網址的鑰匙不對，或 Nous 重新啟動過。請重新打開最新的網址。")
    : t("Nous 回了錯誤（{0}）。", status);

async function load(): Promise<void> {
  busy = true;
  render();
  const res = await call("GET");
  busy = false;
  const status = res?.status ?? null;
  // 讀不到就不留舊清單：上面的內容可能已經忘記了。
  view = status === 200 ? (res!.data as DuckMemoryPageView) : null;
  blocked = status === 200 ? null : () => failText(status);
  render();
}

async function act(action: DuckMemoryAction): Promise<void> {
  if (busy) return;
  busy = true;
  notice = null;
  render();
  const res = await call("POST", action);
  busy = false;
  if (res?.status === 200) {
    const result = res.data as DuckMemoryActionResult;
    view = result.view;
    notice = { good: result.done, line: () => say(result.message) };
  } else {
    // 送出後斷線時不知道有沒有做到：不說成功也不說失敗，請使用者重讀。
    const status = res?.status ?? null;
    notice = { good: false, line: () => `${t("不確定有沒有改到，請按「重新讀取」看現在的清單。")}${failText(status)}` };
  }
  render();
}

function actionButton(label: string, action: () => DuckMemoryAction | null, variant = "btn--ghost"): HTMLButtonElement {
  const b = button(label, () => {
    const a = action();
    if (a) void act(a);
  }, variant);
  b.disabled = busy;
  return b;
}

function itemCard(item: DuckMemoryItem): HTMLElement {
  const forget = actionButton("忘記", () => window.confirm(t("要忘記「{0}」嗎？忘記後找不回來。", item.text)) ? { do: "forget", id: item.id, revision: item.revision } : null);
  forget.setAttribute("aria-label", t("忘記「{0}」", item.text));
  return h("li", { class: "history-item" },
    h("p", {}, raw(item.text)),
    h("p", { class: "muted small" }, t("{0} 記下", day(item.at)), item.expires && raw(t("，到 {0} 為止", day(item.expires)))),
    h("div", { class: "history-row" }, forget));
}

function content(): Child[] {
  const reload = button("重新讀取", () => { notice = null; void load(); }, "btn--ghost");
  reload.disabled = busy;
  const result = notice && h("p", { class: notice.good ? "" : "error-text", role: "status" }, raw(notice.line()));
  if (!view) {
    return blocked && !busy
      ? [h("p", { class: "error-text" }, raw(blocked())), reload]
      : [h("p", { class: "muted" }, t("正在讀取…")), h("p", { class: "muted small" }, t("如果跳出鑰匙圈的視窗，請自己確認後再允許。"))];
  }
  if (!view.ok) {
    return [h("p", { class: "error-text" }, raw(say(view.reason))), h("p", { class: "muted" }, t("解決之後按「重新讀取」，會再試一次。")), result, reload];
  }
  const v = view;
  return [
    h("p", { class: v.enabled ? "" : "notice" }, t(v.enabled ? "記憶開著。" : "記憶關著：鴨子不會記住新的事，也不會用到下面這些。")),
    h("div", { class: "history-form" },
      h("div", { class: "history-row" },
        actionButton(v.enabled ? "關閉記憶" : "打開記憶", () => ({ do: "enable", enabled: !v.enabled }), v.enabled ? "btn--ghost" : "btn--primary"),
        v.items.length > 0 && actionButton("全部忘記", () => window.confirm(t("要忘記全部 {0} 筆嗎？忘記後找不回來。", v.items.length)) ? { do: "forget_all", count: v.items.length } : null),
        reload),
      result),
    v.account === "none" && h("p", { class: "notice" }, t("還沒登入 ChatGPT 帳號，所以鴨子現在用不到記憶。")),
    v.account === "blocked" && h("div", { class: "notice" },
      h("p", {}, t("現在登入的 ChatGPT 帳號還沒允許用這份記憶，所以鴨子現在用不到。允許之後，用到的記憶會送到這個帳號。")),
      actionButton("允許這個帳號", () => ({ do: "allow" }), "btn--primary")),
    h("h3", {}, t("記住的事（{0}）", v.items.length)),
    v.items.length === 0 && h("p", { class: "muted" }, t("還沒有記住任何事。在鴨子旁邊說「記住」和要記的內容，等它念完再說「確認記住」。")),
    h("ul", { class: "history-list" }, ...v.items.map(itemCard)),
  ];
}

function render(): void {
  document.title = t("鴨子的記憶");
  surface.replaceChildren(...[
    h("header", { class: "surface-header" }, h("p", { class: "eyebrow" }, t("鴨子")), h("h2", {}, t("記憶")), languageSelector({ persist: false, hint: false })),
    h("p", {}, t("在鴨子旁邊記住的事都在這裡，全家共用，和 Nous App 的記憶是分開的。")),
    h("p", { class: "muted small" }, t("內容加密存在這台 Mac。和鴨子說話時，用到的記憶會送到 ChatGPT 方案的語音模型。")),
    h("p", { class: "muted small" }, t("鴨子的設定頁另外有記憶的開關；兩邊都開著，鴨子才會用記憶。")),
    ...content(),
  ].filter((c): c is HTMLElement => c instanceof HTMLElement));
}

onLocaleChange(render);
// 貼上新的網址（只有 # 後面不同）時瀏覽器不會重新載入。
window.addEventListener("hashchange", () => { notice = null; void load(); });
void load();
