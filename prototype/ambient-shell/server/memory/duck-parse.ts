import { keyOf, memoryPieces, parseMemoryText, topicOf, type ParsedSegment } from "./parse.ts";

// DUCK-MEM-2：在鴨子旁邊說話時多認得的記憶句型。只有鴨子終端那一份本次人物的語音用它（NOUS_MEMORY_ROUTES 列出 duck）；
// 打字、Mac 的通話與其他頁面照舊用 parseMemoryText，結果不變。
// 規則和 parse.ts 一樣：固定句型、不呼叫模型、語意不清楚不猜。票證核對也用同一個函式重新解析核心觀察到的原句，所以原句不改寫。
// 多認得的：
// 1. 句首叫鴨子：「鴨子，記住…」；
// 2. 「記起來，…」「把這件事記下來：…」「你要記得我…」「…，把這件事記起來」；
// 3. 說自己的家人是誰：「我兒子是阿哲」「my son is Bob」（parse.ts 會當成轉述而拒絕）；後面不像名字的照舊拒絕；
// 4. 「我是阿哲的爸爸」保留「我」（parse.ts 去掉開頭的「我」之後只剩「是阿哲的爸爸」）；
// 5. 「把這件事記起來」指使用者的上一句：live.ts 只在 30 秒內把兩句用換行接起來交給這裡。

const ADDRESS = /^(?:(?:嘿|欸|誒|喂|嗨|哈囉|hey)[，,、\s]*)?(?:鴨子|小鴨|nous)[，,、：:\s]*/i;
const ASK = "(?:請|麻煩)?(?:你)?(?:幫我|替我)?";
const VERB = "(?:記住|記起來|記下來|記下|記一下)";
const THIS = "(?:這件事情?|這個|這句話?|剛剛那句話?|剛[剛才][說講]的話?)";
const END = "(?:吧|喔|哦|啦|唷|好嗎|好不好)?";

const BARE_ZH = new RegExp(`^${ASK}(?:把)?${THIS}?${VERB}${THIS}?${END}$`);
const BARE_EN = /^(?:please\s+)?remember (?:that|this|it)$/i;
const PREFIXES = [
  new RegExp(`^${ASK}把${THIS}${VERB}[：:，,、\\s]+(.+)$`),
  new RegExp(`^${ASK}記起來(?:[：:，,、\\s]+|(?=我))(.+)$`),
  /^(?:你要|請你?|(?:你)?(?:幫我|替我))記得[：:，,、\s]*(我.+)$/,
];
const SUFFIXES = [
  new RegExp(`^(.+?)[，,、\\s]*${ASK}把${THIS}${VERB}${END}$`),
  new RegExp(`^(.+?)[，,、\\s]+${ASK}記起來${END}$`),
];

const KIN = "(?:兒子|女兒|小孩|孩子|老婆|老公|太太|先生|媽媽|爸爸|哥哥|姊姊|姐姐|弟弟|妹妹|奶奶|爺爺|外婆|外公|阿嬤|阿公|阿姨|叔叔|伯伯|舅舅|朋友|同事|鄰居)";
const KIN_IS = new RegExp(`^(我(?:的)?${KIN}(?:的名字)?(?:是|叫做?)\\s*([\\p{Script=Han}]{2,4}|[A-Z][A-Za-z'-]{0,30}))$`, "u");
const EN_KIN_IS = /^(?:that\s+)?(my (?:mom|mother|dad|father|wife|husband|son|daughter|friend|brother|sister)(?:'s name)? is [A-Z][A-Za-z'-]{0,30})$/;
/** 「我兒子是醫生」「我女兒是左撇子」：說的是別人的事，不是名字。分不出來的靠確認問句（會念出整句）。 */
const NOT_NAME = /(?:者|人|生|師|員|手|派|控|型|迷|撇子|過敏|的|嗎)$|^(?:很|不|最|沒|在|要|會|怕|愛|他|她|誰)/;

function clean(text: string): string {
  return text.replace(/[\s，,、。.!！~～…]+$/u, "").trim();
}

/** 整句只有「把這件事記起來」這類說法，沒有內容。 */
export function refersToPrevious(text: string): boolean {
  const t = clean(clean(text).replace(ADDRESS, ""));
  return BARE_ZH.test(t) || BARE_EN.test(t);
}

/** 使用者的上一句＋「把這件事記起來」：兩句都是核心觀察到的原話，用換行接起來（回條的摘錄也是這兩句）。 */
export function withPrevious(previous: string, command: string): string {
  return `${previous.replace(/\s*\n\s*/g, " ")}\n${command}`;
}

const NOTHING: ParsedSegment = { op: "unclear", part: 0, reason: "empty", value: "" };

function remember(raw: string): ParsedSegment[] {
  const value = clean(raw);
  const segs = parseMemoryText(`記住，${value}`);
  const only = segs.length === 1 ? segs[0]! : null;
  if (only?.op === "rejected" && only.reason === "third_party") {
    const zh = KIN_IS.exec(value);
    const stored = zh && !NOT_NAME.test(zh[2]!) ? zh[1]! : EN_KIN_IS.exec(value)?.[1];
    if (stored) return [note(stored)];
  }
  if (only?.op === "remember" && /^是/.test(only.value) && /^我是/.test(value)) {
    const stored = `我${only.value}`;
    const topic = topicOf(stored);
    return [{ ...only, value: stored, topic, key: keyOf(stored, topic) }];
  }
  return segs;
}

function note(value: string): ParsedSegment {
  const topic = topicOf(value);
  return { op: "remember", part: 0, value, topic, key: keyOf(value, topic), kind: "note", expires: "none" };
}

/** 一段：先試鴨子多認得的句型，其餘交給 parseMemoryText。 */
function piece(raw: string): ParsedSegment[] {
  const stripped = raw.replace(ADDRESS, "");
  const text = stripped ? stripped : raw;
  if (refersToPrevious(text)) return [NOTHING];
  if (/[?？]$|嗎$/.test(text)) return parseMemoryText(text);
  for (const pattern of [...PREFIXES, ...SUFFIXES]) {
    const m = pattern.exec(text);
    if (m) return remember(m[1]!);
  }
  const segs = parseMemoryText(text);
  if (segs.length !== 1) return segs;
  // 直接帶內容的「記住，…」：取出內容再判斷第 3、4 種（parse.ts 拒絕或改了意思的才重做）。
  const seg = segs[0]!;
  const redo = (seg.op === "rejected" && seg.reason === "third_party") || (seg.op === "remember" && /^是/.test(seg.value));
  if (!redo) return segs;
  const body = new RegExp(`^${ASK}${VERB}[：:，,、\\s]*(.+)$`).exec(text)?.[1]
    ?? new RegExp(`^(.+?)[，,、\\s]*${ASK}${VERB}${END}$`).exec(text)?.[1]
    ?? /^(?:please\s+)?remember[:,]?\s+(.+)$/i.exec(text)?.[1];
  if (!body) return segs;
  const again = remember(body);
  return again.length === 1 && again[0]!.op === "remember" ? again : segs;
}

export function parseDuckMemoryText(input: string): ParsedSegment[] {
  if (typeof input !== "string") return [];
  const pieces = memoryPieces(input);
  if (!pieces.length || input.trim().length > 2000) return parseMemoryText(input);
  const out: ParsedSegment[] = [];
  pieces.forEach((raw, i) => {
    // 「把這件事記起來」記的是前一段話；前一段本身是記憶指令、「我是 X」或沒有前一段時，沒有「這件事」可以記。
    const before = i > 0 && out.at(-1)?.op === "chat" ? pieces[i - 1]!.replace(ADDRESS, "") : "";
    const segs = refersToPrevious(raw) && before ? remember(before) : piece(raw);
    for (const seg of segs) out.push({ ...seg, part: out.length } as ParsedSegment);
  });
  return out;
}
