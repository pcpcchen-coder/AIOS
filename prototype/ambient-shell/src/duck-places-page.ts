import { onLocaleChange, t } from "./i18n.ts";
// 地點叫法編輯頁：核心以 /duck-places 提供（NOUS_DUCK 打開時才有），只在使用者自己打開時出現。
// 鑰匙在網址 # 後面（每次啟動 Nous 都換），讀和存都要帶；沒有鑰匙時這一頁什麼資料都沒有。
// 叫法是家人的真實稱呼：只放在畫面與請求內容裡，不寫 console、不存在瀏覽器。
import "./style.css";
import { DUCK_PLACES_API, DUCK_PLACES_KEY_HEADER, MAX_PLACE_NAMES, type DuckPlacesPageView, type DuckPlacesSaveResult } from "../shared/duck-places.ts";
import { addRow, duckText, problemText, rowsOf, toSave, type PlaceRow } from "./duck-places-rows.ts";
import { button, h, languageSelector, raw, type Child } from "./views.ts";

const root = document.getElementById("places-root")!;
/** 外框只建一次：每次重建會重播 .surface 的淡入動畫，按一下按鈕整頁就閃一次。 */
const surface = h("section", { class: "surface" });
root.append(surface);
let view: DuckPlacesPageView | null = null;
let rows: PlaceRow[] = [];
let dirty = false;
let busy = false;
/** 沒有資料可以編輯時的說明（讀不到、沒有鑰匙）。 */
let blocked: (() => string) | null = null;
let notice: { good: boolean; lines: () => string[] } | null = null;

const say = (good: boolean, lines: () => string[]) => { notice = { good, lines }; };

async function call(method: "GET" | "POST", body?: unknown): Promise<{ status: number; data: unknown } | null> {
  try {
    const res = await fetch(DUCK_PLACES_API, {
      method,
      headers: { [DUCK_PLACES_KEY_HEADER]: location.hash.slice(1), ...(body ? { "Content-Type": "application/json" } : {}) },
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
  if (res?.status !== 200) {
    const status = res?.status ?? null;
    // 已經有內容時留著，不把使用者打的字清掉。
    if (view) say(false, () => [failText(status)]);
    else blocked = () => failText(status);
    return render();
  }
  view = res.data as DuckPlacesPageView;
  blocked = view.file === "unreadable"
    ? () => t("設定檔 duck-places.json 看不懂，所以先不讓你編輯，免得蓋掉裡面的內容。請先修好或移走那個檔，再按「重新讀取」。")
    : null;
  rows = rowsOf(view);
  dirty = false;
  render();
}

async function save(): Promise<void> {
  if (!view || busy) return;
  const places = toSave(rows);
  const skipped = rows.filter((r) => r.from !== "duck" && !places.some((p) => p.id === r.id)).map((r) => r.id);
  busy = true;
  render();
  const res = await call("POST", { revision: view.revision, places });
  busy = false;
  const result = res && [200, 409, 422].includes(res.status) ? (res.data as DuckPlacesSaveResult) : null;
  if (!result) {
    const status = res?.status ?? null;
    say(false, () => [t("沒有存。"), failText(status)]);
  } else if (result.ok) {
    say(true, () => [t("已存好 {0} 個地點，下一次和鴨子說話就會用。", places.length), ...(skipped.length ? [t("沒有叫法、所以沒有存的地點：{0}", skipped.join(t("、")))] : [])]);
    return load();
  } else if (result.why === "invalid") {
    say(false, () => [t("沒有存，請先改這些："), ...result.problems.map(problemText)]);
  } else if (result.why === "changed") {
    say(false, () => [t("沒有存：這頁打開之後，設定檔被別的地方改過。請先記下你改的內容，再按「重新讀取」。")]);
  } else {
    say(false, () => [t("沒有存：設定檔現在看不懂，沒有蓋掉它。")]);
  }
  render();
}

const edited = () => { dirty = true; };

function nameInput(row: PlaceRow, index: number): HTMLElement {
  const input = h("input", { class: "history-input", type: "text", autocomplete: "off", spellcheck: "false" });
  input.setAttribute("aria-label", t("{0} 的第 {1} 個叫法", row.id, index + 1));
  input.value = row.names[index] ?? "";
  input.addEventListener("input", () => {
    row.names[index] = input.value;
    edited();
  });
  return h("div", { class: "history-row" }, input,
    index === 0 ? h("span", { class: "muted small" }, t("鴨子出發前會念這個")) : button("移除", () => {
      row.names.splice(index, 1);
      edited();
      render();
    }, "btn--ghost"));
}

function placeCard(row: PlaceRow): HTMLElement {
  if (!row.names.length) row.names.push("");
  const note = row.onDuck === false
    ? t("鴨子的地圖上沒有這個地點，說了也去不了。")
    : row.onDuck === null
      ? t("還沒和鴨子的地圖核對過。")
      : null;
  return h("li", { class: "history-item", "data-place": row.id },
    h("h3", {}, raw(row.id)),
    note && h("p", { class: "muted small" }, note),
    h("div", { class: "history-form" }, ...row.names.map((_, i) => nameInput(row, i))),
    h("div", { class: "history-row" },
      row.names.length < MAX_PLACE_NAMES && button("加一個叫法", () => {
        row.names.push("");
        edited();
        render();
        const inputs = root.querySelectorAll<HTMLInputElement>(`[data-place="${CSS.escape(row.id)}"] input`);
        inputs[inputs.length - 1]?.focus();
      }, "btn--ghost"),
      row.from !== "duck" && button("移除這個地點", () => {
        rows = rows.filter((r) => r !== row);
        edited();
        render();
      }, "btn--ghost")));
}

function addPlace(v: DuckPlacesPageView): HTMLElement {
  const input = h("input", { class: "history-input", type: "text", autocomplete: "off", spellcheck: "false", placeholder: "例如 living_room" });
  input.setAttribute("aria-label", t("地點 ID"));
  const add = () => {
    const result = addRow(rows, v, input.value);
    if ("error" in result) say(false, () => [result.error]);
    else {
      rows.push(result.row);
      notice = null;
      edited();
    }
    render();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) add(); });
  return h("div", { class: "history-form" },
    h("p", { class: "muted small" }, t("自己加一個地點：ID 要和鴨子地圖上的一模一樣，不然說了也去不了。")),
    h("div", { class: "history-row" }, input, button("加入", add)));
}

function content(): Child[] {
  if (blocked) return [h("p", { class: "error-text" }, blocked()), button("重新讀取", () => void load())];
  if (!view) return [h("p", { class: "muted" }, t("正在讀取…"))];
  const v = view;
  const reload = button("重新讀取", () => {
    if (!dirty || window.confirm(t("還沒存的修改會不見，要重新讀取嗎？"))) {
      notice = null;
      void load();
    }
  }, "btn--ghost");
  const saveButton = button("存檔", () => void save(), "btn--primary");
  saveButton.disabled = reload.disabled = busy;
  return [
    h("p", { class: v.duck.status === "ok" ? "muted" : "notice" }, duckText(v)),
    v.file === "missing" && h("p", { class: "muted" }, t("這台 Mac 還沒有存過任何叫法。")),
    v.problems.length > 0 && h("div", { class: "notice" }, h("p", {}, t("現在的設定檔有這些問題，有問題的叫法或地點沒有在用：")), ...v.problems.map((p) => h("p", {}, raw(problemText(p))))),
    h("ul", { class: "history-list" }, ...rows.map(placeCard)),
    addPlace(v),
    notice && h("div", { class: notice.good ? "" : "notice", role: "status" }, ...notice.lines().map((line) => h("p", { class: notice!.good ? "" : "error-text" }, raw(line)))),
    h("div", { class: "history-row" }, saveButton, reload),
  ];
}

function render(): void {
  document.title = t("鴨子的地點叫法");
  surface.replaceChildren(...[
    h("header", { class: "surface-header" }, h("p", { class: "eyebrow" }, t("鴨子")), h("h2", {}, t("地點叫法")), languageSelector({ persist: false, hint: false })),
    h("p", {}, t("填上你們家平常怎麼叫每個地方，說「去客廳」時鴨子才知道是哪裡。")),
    h("p", { class: "muted small" }, t("叫法只存在這台 Mac，不會傳給鴨子。和鴨子說話時，叫法會跟著說明送到雲端的語音模型，它才聽得懂。"), t("如果開了家人記憶，和鴨子說話時用到的記憶（包括人的稱呼）也會送到同一個模型。")),
    ...content(),
  ].filter((c): c is HTMLElement => c instanceof HTMLElement));
}

onLocaleChange(render);
window.addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });
// 貼上新的網址（只有 # 後面不同）時瀏覽器不會重新載入。
window.addEventListener("hashchange", () => { if (!dirty) void load(); });
void load();
