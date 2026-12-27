import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEmail } from "../integrations/gog/runner.ts";
import type { SmtpLogin } from "./see/smtp.ts";

// ADR-0004 §7：照片副本寄信用的地址與密碼，只在這台 Mac 上。
// - 地址：<configDir>/duck/photo-mail.json，內容 { "address": "you@example.com" }。寄件人與收件人都是它。
// - 密碼：Google 的應用程式密碼，由使用者自己放進 macOS 鑰匙圈。這裡只在寄信時讀，不快取、不寫檔、不進 log。

export const PHOTO_MAIL_FILE = join("duck", "photo-mail.json");
export const KEYCHAIN_SERVICE = "nous-duck-photo-mail";

/** 沒有檔案、格式不對或不是 email 都回 null。 */
export function photoMailAddress(configDir: string): string | null {
  const file = join(configDir, PHOTO_MAIL_FILE);
  if (!existsSync(file)) return null;
  try {
    const address = (JSON.parse(readFileSync(file, "utf8")) as { address?: unknown } | null)?.address;
    return typeof address === "string" && isEmail(address) ? address : null;
  } catch {
    return null;
  }
}

export type KeychainRead = (address: string) => Promise<string | null>;

const readKeychain: KeychainRead = (address) =>
  new Promise((resolve) => {
    execFile("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", address, "-w"], { timeout: 5_000 }, (error, stdout) => resolve(error ? null : stdout));
  });

export async function photoMailLogin(configDir: string, read: KeychainRead = readKeychain): Promise<SmtpLogin | null> {
  const address = photoMailAddress(configDir);
  if (!address) return null;
  // Google 顯示的密碼中間有空格，貼上時常一起帶進來。
  const password = (await read(address))?.replace(/\s+/g, "");
  return password ? { address, password } : null;
}
