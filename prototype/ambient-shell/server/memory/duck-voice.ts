import { translate, type Locale } from "../../shared/i18n.mjs";
import { MEMORY_CLAIM, type MemoryReceiptStatus } from "../../shared/memory.ts";
import type { LiveMemoryReason } from "../../shared/realtime-route.ts";
import { parseDuckMemoryText, refersToPrevious } from "./duck-parse.ts";
import { confirmLine, normalizeSpoken, type VoiceAction } from "./spoken.ts";

// DUCK-MEM-1：沒有畫面的鴨子終端（NOUS_DUCK_TERMINAL 那個頁面）上的記憶語音。NOUS_DUCK=on 時預設使用（NOUS_DUCK_MEMORY=off 關掉）；關掉時
// 這個檔案的東西一個都不會被呼叫，所有路徑和之前一個位元組都不差。
// 為什麼要有：鴨子是 Pi 上沒有螢幕的 Chromium，畫面上的確認卡與通知沒有人看得到（Open_Duck_Mini ADR-0011 §3.2：只有收到保存成功的
// 回條才說「記住了」，記不了要照實說，不假裝記住）。所以在這個頁面：
// - 記憶的結果（保存失敗、確認詞沒被採用、確認超時、卡片失效、另一張確認卡開著、拒絕的原因）一律念出照實的固定句，不叫人看畫面；
// - 這通沒有記憶規則（記憶沒開、沒有同意、路徑沒放行、另一通在用、根本沒有記憶層）時，聽到「記住…」念「沒有記住：〈原因〉」，
//   模型自己說「記住了」時念更正。句子都不含記憶內容、筆數或人物名，只說原因的種類。
// 記憶內容從來不經過這裡送到鴨子：這些句子由語音模型念出（聲音在鴨子的瀏覽器頁面播放），duck-link 上沒有任何文字欄位
// （tests/duck-memory-honest.test.ts 的 canary 檢查）。

/** 這一句（使用者的話）是不是要寫入記憶（記住、更正、忘記、全部忘記、把這件事記起來；會被拒絕或說不清楚的也算，才不會沒有回應）。只用核心的固定 parser，不碰記憶檔。 */
export function isMemoryWrite(text: string): boolean {
  return refersToPrevious(text) || parseDuckMemoryText(text).some((s) => s.op === "remember" || s.op === "correct" || s.op === "forget" || s.op === "forget_all" || s.op === "rejected" || s.op === "unclear");
}

/**
 * 鴨子的模型自稱記住了。共用的 MEMORY_CLAIM（打字聊天與主視窗也在用，不改）只認得「記住了」「我會記得」等；
 * 這裡多認得「記起來了」「我會記住」「幫你記下來」「我記住囉」這類口語。整句是條件或在問的不算（「要我幫你記下來嗎」）；
 * 否定只看同一個分句裡、自稱之前的字（「我沒辦法幫你記住」不算；「你不吃花生，我會記住」算）。
 */
const DUCK_CLAIM = /(?:記起來|記下來|記好|記牢|記在心裡)了|我(?:一定|都)?會(?:幫你|替你|好好|一直|永遠)*(?:記住|記著|記下|記牢|記起來|記好)|(?:幫|替)你(?:記住|記下|記起來|記好)|我(?:已經)?(?:記住|記下|記得)(?:囉|啦|嘍)|\bi(?:'ll| will) (?:keep|bear) (?:that|this|it) in mind/i;
const CONDITIONAL = /如果|要是|才|之後|以後再|[嗎呢?？]|\bif\b/i;
const NEGATED = /[沒不無別未]|\b(?:can't|cannot|won't|not)\b/i;
/** 客套話裡的「沒」「不」「別」不是在否定。 */
const POLITE = /沒問題|沒關係|不客氣|不用擔心|別擔心/g;
export function claimsMemory(text: string): boolean {
  if (MEMORY_CLAIM.test(text)) return true;
  return (text.match(/[^。.！!？?\n]+[？?]?/gu) ?? []).some((sentence) => !CONDITIONAL.test(sentence)
    && sentence.replace(POLITE, "").split(/[，,、；;：:]/).some((clause) => {
      const claim = DUCK_CLAIM.exec(clause);
      return !!claim && !NEGATED.test(clause.slice(0, claim.index));
    }));
}

/** 沒有記住的原因（只有種類，不含內容）。none：這個 Nous 根本沒有記憶層（瀏覽器版、npm start）。 */
export type DuckRefusal = "off" | "consent" | "route" | "busy" | "unavailable" | "none" | "privacy" | "setting" | "write";
/** 鴨子這段對話完全不能用記憶的原因：privacy 隱私模式；setting 設定頁關了「在鴨子旁邊使用記憶」。 */
export type DuckBlock = Extract<DuckRefusal, "privacy" | "setting">;

const TAIL: Record<DuckRefusal, string> = {
  off: "Nous 的記憶還沒打開，要在 Mac 的記憶管理打開。",
  consent: "現在登入的帳號還沒允許用記憶，要在 Mac 的記憶管理允許。",
  route: "這種通話現在不能用記憶。",
  busy: "另一通通話正在用記憶，等一下再說一次。",
  unavailable: "現在沒辦法保存，等一下再說一次。",
  none: "這個 Nous 沒有記憶功能。",
  privacy: "鴨子開了隱私限制，這段對話不能用記憶。",
  setting: "鴨子的設定頁把記憶關掉了；打開後，從下一次叫我開始可以用。",
  write: "鴨子的設定頁把『可以用說的記住』關掉了。",
};

/** 鴨子的通話現在能不能用記憶：open 可以；private 鴨子回報了不准用記憶的隱私模式；off 鴨子設定頁關了（hello.memory.use）。 */
export type DuckMemoryGate = "open" | "private" | "off";

/**
 * DUCK-MEM-2：依鴨子回報的隱私模式（duck-link state.privacy_mode，選填）判斷。
 * - 沒有連線、還沒收到 state、沒有這個欄位：照常用記憶（使用者 2026-12-24 決定拿掉「斷線時不用記憶」；鴨子只放在家裡，旁邊都是家人）。
 * - 收到過的最後一個 state 是 normal 照常；guest、night、full 與不認得的值都不准。斷線不會把鴨子已經回報的隱私模式放寬。
 * - 設定頁關了「在鴨子旁邊使用記憶」（hello.memory.use 是 false）也不准；沒有這個欄位當作開。斷線後沿用最後一次收到的 hello。
 */
export function duckMemoryGate(link: { state: unknown; hello?: { memory?: { use: boolean } } | null } | null | undefined): DuckMemoryGate {
  if (link?.state && typeof link.state === "object") {
    const mode = (link.state as { privacy_mode?: unknown }).privacy_mode;
    if (mode !== undefined && mode !== "normal") return "private";
  }
  return link?.hello?.memory?.use === false ? "off" : "open";
}

/** 鴨子設定頁的「可以用說的記住」（hello.memory.write）；沒有這個欄位當作開。 */
export function duckMemoryWrites(link: { hello?: { memory?: { write: boolean } } | null } | null | undefined): boolean {
  return link?.hello?.memory?.write !== false;
}

/** 原因種類 → 念給使用者的原因（中文原文；英文由 translate 換）。 */
export const refusalText = (why: DuckRefusal): string => TAIL[why];

/** 這通沒有記憶規則的原因 → 念給使用者的原因種類。 */
export function refusalOf(reason: LiveMemoryReason | null): DuckRefusal {
  switch (reason) {
    case "not_setup":
    case "disabled":
      return "off";
    case "no_consent":
      return "consent";
    case "no_account":
    case "route_off":
    case "route_disabled":
      return "route";
    case "busy":
      return "busy";
    default:
      return "unavailable";
  }
}

/** 沒有畫面的鴨子終端上念的固定句（中文是原文；英文在 server/messages.en.json）。 */
export const DUCK_SENTENCES = {
  refused: "沒有記住：{0}",
  claimFix: "更正：剛剛沒有記住。{0}",
  saveFailed: "沒有保存：這次沒有寫進記憶，等一下再說一次。",
  full: "沒有保存：記憶已經滿了，要先在 Mac 的記憶管理刪掉一些。",
  disabled: "沒有保存：Nous 的記憶功能關著。",
  notFound: "沒有改動：找不到那筆記憶，可能已經忘記了。",
  unchanged: "沒有改動：本來就是這樣記的。",
  minor: "沒有保存：未成年家人的記憶要由家長在 Mac 的記憶管理處理。",
  notAdopted: "這次沒有改動記憶：要等我問完，再說『{0}』。",
  gaveUp: "這次沒有改動記憶：確認了幾次都沒有成功，要的話請從頭再說一次。",
  known: "這件事我本來就記住了，不用再說一次。",
  noQuestion: "這次沒有改動記憶：現在沒有在等你確認的事，要的話請從頭再說一次。",
  timeout: "這次沒有改動記憶：確認的時間過了，要的話請從頭再說一次。",
  expired: "這次沒有改動記憶：剛剛的確認已經失效，可能換了人或太久了，請從頭再說一次。",
  approvalOpen: "現在有另一件事在等你確認；先回答那一件，再說一次要記的內容。",
  pick: "有好幾筆符合，用說的沒辦法選；請說得更明確一點，或到 Mac 的記憶管理操作。",
  inspect: "你們交代過的事有：{0}。",
  inspectMore: "你們交代過的事有：{0}。另外還有 {1} 件，想知道哪一件可以直接問我。",
  inspectNone: "這裡沒有查到你們交代過的事。",
  claim: "還沒有保存。要保存，請等我問完，再說『確認記住』。",
  nothing: "沒有記住：我不知道要記哪一件事，請把要記的內容再說一次。",
  unclear: "沒有記住：我不確定要記什麼，請用一句話直接說。",
  kinName: "沒有記住：要記家人的名字，請說『叫』，例如『我兒子叫』後面接名字。",
} as const;

/**
 * 保存結果 → 鴨子念的固定句（成功與取消照原本的句子，這裡只管其他結果）。rejected 是 store 寫入失敗與來源核對失敗共用的狀態
 * （service.ts 的 storeStatus），所以和其他失敗一樣念「這次沒有寫進記憶」。
 */
export function duckReceiptSentence(status: MemoryReceiptStatus): string {
  switch (status) {
    case "full": return DUCK_SENTENCES.full;
    case "disabled": return DUCK_SENTENCES.disabled;
    case "not_found": return DUCK_SENTENCES.notFound;
    case "unchanged": return DUCK_SENTENCES.unchanged;
    case "minor": return DUCK_SENTENCES.minor;
    default: return DUCK_SENTENCES.saveFailed;
  }
}

/**
 * MemoryService.voiceTurn 的通知（原本只在畫面上）→ 鴨子念的固定句。只收已知的句子；不認得的回 null（不念，避免念出畫面用語）。
 * 這些通知本身就不含記憶內容（固定句型）。
 */
const NOTICE_SPOKEN: Readonly<Record<string, string>> = {
  "記憶沒有開啟或目前不可用；這次沒有保存": "沒有記住：Nous 的記憶現在沒有打開，或暫時不能用。",
  "記憶功能已關閉，這次沒有保存；可以在選單列「記憶…」開啟": "沒有記住：Nous 的記憶功能關著，要在 Mac 的記憶管理打開。",
  "有多位同名人物：請在畫面上的「本次人物」選單選擇": "有好幾位同名的家人，用說的沒辦法分；這次沒有換人。",
  "語音確認卡太多了；請稍後再說，或在畫面上操作": "沒有記住：剛剛問太多次了，等一分鐘再說一次。",
  "未成年家人的記憶請由家長在選單列「記憶…」管理；這次沒有保存或改動": DUCK_SENTENCES.minor,
  "這像是轉述別人的事，沒有記在任何人名下；請本人自己說，或由家長在「記憶…」管理": "沒有記住：這像是轉述別人的事，要請本人自己說。",
  "鴨子的隱私限制：這段對話不使用記憶；這次沒有保存": "沒有記住：鴨子開了隱私限制，這段對話不能用記憶。",
  "鴨子的設定頁關了記憶；這次沒有保存": `沒有記住：${TAIL.setting}`,
  "鴨子的設定頁關了「可以用說的記住」；這次沒有保存": `沒有記住：${TAIL.write}`,
  "引文或別處的話不會自動記成你的偏好；要記住請直接說你自己的偏好": "沒有記住：引用別處的話不會記成你的偏好。",
  "假設的情況不會記住；要記住請直接說": "沒有記住：假設的情況不會記。",
  "玩笑話不會記住": "沒有記住：玩笑話不會記。",
  "這類資料（密碼、卡號、帳號、病歷、證件號碼等）不能存進記憶": "沒有記住：密碼、卡號、病歷、證件號碼這類資料不能記。",
  "全部忘記請從選單列「記憶…」的記憶管理操作；這次沒有刪除": "全部忘記要在 Mac 的記憶管理操作；這次沒有刪除。",
};

/** 「你記得我什麼？」一次最多念這麼多 UTF-8 位元組的內容（約 140 個中文字；整句放得進一段 append）。第一筆再長也會念。 */
export const INSPECT_READ_BYTES = 420;

/** 從第一筆起，一次念得完的記憶（整筆取捨，不截斷「不要」這類否定語意）。 */
export function inspectBatch<T extends { text: string }>(facts: readonly T[]): T[] {
  const out: T[] = [];
  let bytes = 0;
  for (const fact of facts) {
    bytes += Buffer.byteLength(fact.text) + 3;
    if (out.length > 0 && bytes > INSPECT_READ_BYTES) break;
    out.push(fact);
  }
  return out;
}

/** 念出來的一串內容：去掉句尾標點，內容裡的「」換成『』（照念的句子用「」包起來）。 */
export function inspectText(facts: readonly { text: string }[]): string {
  return facts.map((f) => f.text.replace(/[。.；;，,\s]+$/u, "").replace(/「/g, "『").replace(/」/g, "』")).join("；");
}

export function duckNoticeSentence(message: string): string | null {
  return NOTICE_SPOKEN[message] ?? null;
}

/** 確認詞（只給 notAdopted 的句子用）。 */
export function confirmPhrase(action: VoiceAction, locale: Locale): string {
  const zh = action === "remember" ? "確認記住" : action === "correct" ? "確認更正" : "確認忘記";
  return locale === "en" ? (action === "remember" ? "confirm remember" : action === "correct" ? "confirm change" : "confirm forget") : zh;
}

/** 同一種「沒有記住」最快多久念一次（使用者連說兩次「記住…」時不要連念兩遍）。 */
export const REFUSAL_MIN_GAP_MS = 8_000;
/** 模型自稱記住了之後，這段時間內只更正一次。 */
export const CLAIM_FIX_GAP_MS = 15_000;
/** 回音判斷看多久以內的句子。 */
const ECHO_MS = 10_000;

/**
 * 沒有記憶規則的鴨子通話：聽到「記住…」念原因、模型自稱記住了念更正。LiveMemoryBinding（被動時）與 DuckNoMemoryPort 共用。
 * 不碰記憶檔，不送任何事件給頁面（頁面沒有畫面）。
 */
export class DuckHonesty {
  private readonly spoken: { text: string; at: number }[] = [];
  private lastRefusal = Number.NEGATIVE_INFINITY;
  private lastFix = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: { locale?: Locale; now: () => number; inject: (line: string) => boolean }) {}

  private text(template: string, ...values: string[]): string {
    return translate(template, this.options.locale ?? "zh-TW", ...values);
  }

  /** 送一句要模型照念的固定句，記下來當回音與「念核心句子不算自稱」的判斷。 */
  say(sentence: string): void {
    if (this.options.inject(confirmLine(sentence))) this.note(sentence);
  }

  private note(text: string): void {
    this.spoken.push({ text: normalizeSpoken(text), at: this.options.now() });
    while (this.spoken.length > 20) this.spoken.shift();
  }

  private echo(norm: string, at: number): boolean {
    return this.spoken.some((x) => at - x.at <= ECHO_MS && x.text && (x.text === norm || (norm.length >= 3 && x.text.includes(norm)) || (x.text.length >= 4 && norm.includes(x.text))));
  }

  /** 使用者的 final 逐字稿。是記憶寫入就念「沒有記住：〈原因〉」。 */
  user(text: string, at: number, why: DuckRefusal): void {
    const norm = normalizeSpoken(text);
    if (!norm || this.echo(norm, at) || !isMemoryWrite(text)) return;
    this.refuse(at, why);
  }

  /** 念「沒有記住：〈原因〉」（同一種最快 REFUSAL_MIN_GAP_MS 念一次）。 */
  refuse(at: number, why: DuckRefusal): void {
    if (at - this.lastRefusal < REFUSAL_MIN_GAP_MS) return;
    this.lastRefusal = at;
    this.say(this.text(DUCK_SENTENCES.refused, this.text(TAIL[why])));
  }

  /** 助理的 final 逐字稿。自稱記住了（念核心句子不算）就念更正。 */
  assistant(text: string, at: number, why: DuckRefusal): void {
    const norm = normalizeSpoken(text);
    if (!norm) return;
    const readsCore = this.spoken.some((x) => at - x.at <= 30_000 && (norm.includes(x.text) || x.text.includes(norm)));
    this.note(text);
    if (readsCore || !claimsMemory(text) || at - this.lastFix < CLAIM_FIX_GAP_MS) return;
    this.lastFix = at;
    this.say(this.text(DUCK_SENTENCES.claimFix, this.text(TAIL[why])));
  }
}
