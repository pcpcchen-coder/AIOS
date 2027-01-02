import { execFile } from "node:child_process";

// npm start 版的 macOS 系統通知：用系統內建的 osascript，不安裝東西。macOS App 有自己的做法（desktop/main.mjs），不用這個。
//
// - 標題與內文當成參數交給腳本，不拼進腳本，所以內容不會被當成 AppleScript 執行。
// - 參數在執行的那一瞬間，這台 Mac 上的其他程式看得到（ps）：只能放狀態與數值，不要放人名、地點或對話。
// - 回 true 只代表 osascript 沒有回錯誤。使用者沒允許通知、開著專注模式或螢幕鎖定時，可能還是看不到，這裡無從得知。

const SCRIPT = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"];
const TIMEOUT_MS = 5_000;

export type RunFile = (file: string, args: string[], options: { timeout: number }, done: (error: Error | null) => void) => void;

const run: RunFile = (file, args, options, done) => void execFile(file, args, options, (error) => done(error));

/** 不是 macOS 時回 undefined：呼叫端據此說「不能跳通知」，不假裝送出去了。 */
export function macNotifier(platform: NodeJS.Platform = process.platform, exec: RunFile = run): ((title: string, body: string) => Promise<boolean>) | undefined {
  if (platform !== "darwin") return undefined;
  return (title, body) =>
    new Promise((resolve) => {
      try {
        exec("/usr/bin/osascript", [...SCRIPT.flatMap((line) => ["-e", line]), title, body], { timeout: TIMEOUT_MS }, (error) => resolve(error === null));
      } catch {
        resolve(false);
      }
    });
}
