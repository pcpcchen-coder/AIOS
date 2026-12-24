// DUCK-12：只播不收（Open_Duck_Mini ADR-0036 §3.4 作法 A）：核心請鴨子終端的頁面開一條「只收聲音、不送聲音」的連線，念一句固定的話就掛斷。
// 核心與頁面共用的常數與檢查。這條路不用麥克風：頁面的模組沒有開麥克風的依賴，核心也只接受 recvonly 的 offer。

/** 核心為每一次發的一次性權杖；頁面換 SDP 與回報時帶回來。 */
export const DUCK_SPEAK_TOKEN = /^ds_[0-9a-f]{32}$/;

export const DUCK_SPEAK_PATHS = { call: "/api/duck/speak/call", report: "/api/duck/speak/report", trial: "/api/duck/speak/trial" } as const;

/** 核心 → 頁面：open 開連線（還不出聲）、play 開始播放、stop 停播並關掉連線。 */
export type DuckSpeakAction = "open" | "play" | "stop";

/**
 * 頁面 → 核心：ready 連上了（還沒開喇叭）、playing 播放元素開了、played 聽到聲音而且停了、stopped 播放停了、連線也關了、
 * failed 這次不成（之後一定還有 stopped）。
 */
export const DUCK_SPEAK_REPORTS = ["ready", "playing", "played", "stopped", "failed"] as const;
export type DuckSpeakReport = (typeof DUCK_SPEAK_REPORTS)[number];

export const isDuckSpeakReport = (value: unknown): value is DuckSpeakReport => typeof value === "string" && (DUCK_SPEAK_REPORTS as readonly string[]).includes(value);

/** 失敗代碼：小寫英數與底線，不放內容。 */
export const DUCK_SPEAK_REASON = /^[a-z0-9_]{1,48}$/;

/** 試播用的句子：沒有人名。 */
export const DUCK_SPEAK_TRIAL_SENTENCE = "起床了";

/**
 * offer 是不是「只收」：剛好一段 m=audio、明寫 a=recvonly、沒有任何送出方向，也沒有宣告自己的音源（ssrc、msid）。
 * 沒寫方向的段落在 SDP 裡等於 sendrecv，所以一定要明寫。其他段落只准資料通道。
 */
export function isReceiveOnlyOffer(sdp: string): boolean {
  if (!sdp.startsWith("v=0")) return false;
  const lines = sdp.split(/\r\n|\r|\n/);
  if (lines.some((l) => /^a=(sendrecv|sendonly)\s*$/.test(l) || /^a=(ssrc|ssrc-group|msid):/.test(l))) return false;
  const media: { kind: string; lines: string[] }[] = [];
  for (const line of lines) {
    if (line.startsWith("m=")) media.push({ kind: line.slice(2).split(" ")[0]!, lines: [] });
    else media.at(-1)?.lines.push(line.trim());
  }
  const audio = media.filter((m) => m.kind === "audio");
  return audio.length === 1 && media.every((m) => m.kind === "audio" || m.kind === "application") && audio[0]!.lines.includes("a=recvonly");
}
