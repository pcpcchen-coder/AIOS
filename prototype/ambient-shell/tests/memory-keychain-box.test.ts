import { describe, expect, it } from "vitest";
import { KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, KeychainSecretBox, type SecurityRunner } from "../server/memory/keychain-box.ts";

// ADR-0005：鴨子記憶的金鑰放 macOS 鑰匙圈。這裡的鑰匙圈是假的（fixture），不碰真的登入鑰匙圈。

/** 假的 security：記憶體裡的一個項目，照真的結束碼（找不到 44、已存在 45）。 */
function fakeSecurity(state: { item?: string; fail?: number | null } = {}) {
  const calls: { args: readonly string[]; stdin?: string }[] = [];
  const run: SecurityRunner = async (args, stdin) => {
    calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
    if (state.fail !== undefined) return { code: state.fail, stdout: "" };
    if (args[0] === "find-generic-password") return state.item === undefined ? { code: 44, stdout: "" } : { code: 0, stdout: `${state.item}\n` };
    const match = /^add-generic-password -s "(.+)" -a "(.+)" -w ([a-f0-9]{64})\n$/.exec(stdin ?? "");
    if (!match || match[1] !== KEYCHAIN_SERVICE || match[2] !== KEYCHAIN_ACCOUNT) return { code: 2, stdout: "" };
    if (state.item !== undefined) return { code: 45, stdout: "" };
    state.item = match[3]!;
    return { code: 0, stdout: "" };
  };
  return { run, calls, state };
}
const box = (run: SecurityRunner, storeExists = false) => new KeychainSecretBox({ run, platform: "darwin", storeExists: () => storeExists });

describe("KeychainSecretBox", () => {
  it("creates one key on first use, passes it only through stdin, and a second process reads the same one", async () => {
    const fake = fakeSecurity();
    const first = box(fake.run);
    await first.load();
    const sealed = first.seal("資料金鑰 fixture");
    expect(sealed.includes(Buffer.from("fixture"))).toBe(false);
    expect(JSON.stringify(fake.calls.map((c) => c.args))).not.toContain(fake.state.item);
    const second = box(fake.run, true);
    await second.load();
    expect(second.open(sealed)).toBe("資料金鑰 fixture");
    expect(fake.calls.filter((c) => c.args[0] === "-i")).toHaveLength(1);
  });

  it("an existing memory file without a key: refuses, and never creates a new key", async () => {
    const fake = fakeSecurity();
    await expect(box(fake.run, true).load()).rejects.toMatchObject({ code: "key_unavailable" });
    expect(fake.state.item).toBeUndefined();
    expect(fake.calls.every((c) => c.args[0] === "find-generic-password")).toBe(true);
  });

  it("locked, denied or timed out is not 'missing': no new key is created, and a later try works once it is allowed", async () => {
    for (const fail of [36, 51, 128, null]) {
      const fake = fakeSecurity({ fail });
      const b = box(fake.run);
      await expect(b.load()).rejects.toMatchObject({ code: "key_unavailable" });
      expect(fake.calls).toHaveLength(1);
      expect(() => b.seal("x")).toThrow("memory_key_unavailable");
      delete fake.state.fail;
      await b.load();
      expect(b.open(b.seal("x"))).toBe("x");
    }
  });

  it("an item that is not our format is refused and left alone", async () => {
    const fake = fakeSecurity({ item: "someone-else" });
    await expect(box(fake.run).load()).rejects.toMatchObject({ code: "key_unavailable" });
    expect(fake.state.item).toBe("someone-else");
  });

  it("another key or a changed byte cannot open it", async () => {
    const a = box(fakeSecurity().run), b = box(fakeSecurity().run);
    await Promise.all([a.load(), b.load()]);
    const sealed = a.seal("x");
    expect(() => b.open(sealed)).toThrow();
    sealed[sealed.length - 1]! ^= 1;
    expect(() => a.open(sealed)).toThrow();
    expect(() => a.open(Buffer.alloc(4))).toThrow("memory_key_unavailable");
  });

  it("concurrent loads ask once; other systems are not available", async () => {
    const fake = fakeSecurity();
    const b = box(fake.run);
    await Promise.all([b.load(), b.load(), b.load()]);
    expect(fake.calls).toHaveLength(3);
    const linux = new KeychainSecretBox({ run: fake.run, platform: "linux", storeExists: () => false });
    expect(linux.available()).toBe(false);
    await expect(linux.load()).rejects.toMatchObject({ code: "key_unavailable" });
  });
});
