import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { IMAGE_MAX_BYTES, IMAGE_REGISTRY_MAX, IMAGE_REGISTRY_TTL_MS, ImageProxy, ImageProxyError } from "../server/image-proxy.ts";

// 外部圖片的本機代理（George 2026-12-20）。上游是本機起的 FIXTURE HTTP 伺服器，不連任何外部網站。

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

interface Route {
  status?: number;
  type?: string | null;
  body?: Buffer | string;
  location?: string;
  length?: string;
}

let server: Server | null = null;

async function start(routes: Record<string, Route>): Promise<string> {
  const hits: string[] = [];
  server = createServer((req, res) => {
    hits.push(req.url ?? "");
    const route = routes[req.url ?? ""];
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    const headers: Record<string, string> = {};
    if (route.type !== null) headers["Content-Type"] = route.type ?? "image/png";
    if (route.location) headers.Location = route.location;
    if (route.length) headers["Content-Length"] = route.length;
    res.writeHead(route.status ?? 200, headers);
    res.end(route.body ?? PNG);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe("FIXTURE: 代號登記（LRU 與過期）", () => {
  it("只認核心自己發出去的代號：未知、格式不對或過期一律 404", async () => {
    let now = 1_000;
    const proxy = new ImageProxy({ now: () => now, fetch: (async () => new Response(PNG, { headers: { "Content-Type": "image/png" } })) as unknown as typeof fetch });
    const id = proxy.registerImage("https://cdn.example.com/a.png");
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    await expect(proxy.image(id)).resolves.toMatchObject({ contentType: "image/png" });
    await expect(proxy.image("nope")).rejects.toMatchObject({ status: 404 });
    await expect(proxy.image("f".repeat(32))).rejects.toMatchObject({ status: 404 });
    now += IMAGE_REGISTRY_TTL_MS + 1;
    await expect(proxy.image(id)).rejects.toMatchObject({ status: 404 });
  });

  it("超過上限時丟掉最舊的代號", async () => {
    const proxy = new ImageProxy({ fetch: (async () => new Response(PNG, { headers: { "Content-Type": "image/png" } })) as unknown as typeof fetch });
    const first = proxy.registerImage("https://cdn.example.com/0.png");
    for (let i = 1; i <= IMAGE_REGISTRY_MAX; i++) proxy.registerImage(`https://cdn.example.com/${i}.png`);
    expect(proxy.counts.images).toBe(IMAGE_REGISTRY_MAX);
    await expect(proxy.image(first)).rejects.toMatchObject({ status: 404 });
  });

  it("最近用過的代號不會被丟掉（真的 LRU，不是只看登記順序）", async () => {
    const proxy = new ImageProxy({ fetch: (async () => new Response(PNG, { headers: { "Content-Type": "image/png" } })) as unknown as typeof fetch });
    const first = proxy.registerImage("https://cdn.example.com/0.png");
    const second = proxy.registerImage("https://cdn.example.com/1.png");
    await expect(proxy.image(first)).resolves.toMatchObject({ contentType: "image/png" });
    for (let i = 2; i <= IMAGE_REGISTRY_MAX; i++) proxy.registerImage(`https://cdn.example.com/${i}.png`);
    expect(proxy.counts.images).toBe(IMAGE_REGISTRY_MAX);
    await expect(proxy.image(first)).resolves.toMatchObject({ contentType: "image/png" });
    await expect(proxy.image(second)).rejects.toMatchObject({ status: 404 });
  });

  it("讀過不會延長過期時間（30 分鐘從登記那一刻算）", async () => {
    let now = 1_000;
    const proxy = new ImageProxy({ now: () => now, fetch: (async () => new Response(PNG, { headers: { "Content-Type": "image/png" } })) as unknown as typeof fetch });
    const id = proxy.registerImage("https://cdn.example.com/a.png");
    now += IMAGE_REGISTRY_TTL_MS - 1;
    await expect(proxy.image(id)).resolves.toMatchObject({ contentType: "image/png" });
    now += 2;
    await expect(proxy.image(id)).rejects.toMatchObject({ status: 404 });
  });

  it("同一個網址重複登記回同一個代號（不佔掉上限的位子）", () => {
    const proxy = new ImageProxy();
    const id = proxy.registerImage("https://cdn.example.com/same.png");
    expect(proxy.registerImage("https://cdn.example.com/same.png")).toBe(id);
    expect(proxy.registerImage("https://cdn.example.com/other.png")).not.toBe(id);
    expect(proxy.counts.images).toBe(2);
  });

  it("來源頁只有登記過的才算（忽略 # 與結尾斜線）", () => {
    const proxy = new ImageProxy();
    proxy.registerPage("https://news.example.com/a/");
    expect(proxy.hasPage("https://news.example.com/a")).toBe(true);
    expect(proxy.hasPage("https://news.example.com/a#top")).toBe(true);
    expect(proxy.hasPage("https://news.example.com/b")).toBe(false);
  });
});

describe("FIXTURE: 取圖的限制（本機 HTTP 伺服器）", () => {
  it("原樣交回上游的 content type", async () => {
    const base = await start({ "/a.jpg": { type: "image/jpeg" } });
    const proxy = new ImageProxy();
    const image = await proxy.image(proxy.registerImage(`${base}/a.jpg`));
    expect(image.contentType).toBe("image/jpeg");
    expect(image.body.equals(PNG)).toBe(true);
  });

  it("不是圖片、SVG 都拒絕", async () => {
    const base = await start({
      "/page.html": { type: "text/html", body: "<html></html>" },
      "/vector.svg": { type: "image/svg+xml", body: "<svg/>" },
      "/none": { type: null, body: "x" },
    });
    const proxy = new ImageProxy();
    for (const path of ["/page.html", "/vector.svg", "/none"]) {
      await expect(proxy.image(proxy.registerImage(base + path))).rejects.toMatchObject({ status: 502 });
    }
  });

  it("超過 8 MB 就中止（宣告的長度與真的讀到的都算）", async () => {
    const big = Buffer.alloc(IMAGE_MAX_BYTES + 1024, 1);
    const base = await start({
      "/declared.png": { type: "image/png", body: PNG, length: String(IMAGE_MAX_BYTES + 1) },
      "/streamed.png": { type: "image/png", body: big },
    });
    const proxy = new ImageProxy();
    await expect(proxy.image(proxy.registerImage(`${base}/declared.png`))).rejects.toMatchObject({ status: 502, message: "圖片太大" });
    await expect(proxy.image(proxy.registerImage(`${base}/streamed.png`))).rejects.toMatchObject({ status: 502, message: "圖片太大" });
  });

  it("最多跟 3 次轉址", async () => {
    const base = await start({
      "/r1": { status: 302, location: "/r2" },
      "/r2": { status: 302, location: "/r3" },
      "/r3": { status: 302, location: "/final.png" },
      "/final.png": { type: "image/png" },
      "/loop": { status: 302, location: "/loop" },
    });
    const proxy = new ImageProxy();
    await expect(proxy.image(proxy.registerImage(`${base}/r1`))).resolves.toMatchObject({ contentType: "image/png" });
    await expect(proxy.image(proxy.registerImage(`${base}/loop`))).rejects.toMatchObject({ status: 502, message: "圖片來源轉址太多次" });
  });

  it("上游錯誤與連不上都照實回報", async () => {
    const base = await start({ "/missing": { status: 500, type: "image/png" } });
    const proxy = new ImageProxy();
    await expect(proxy.image(proxy.registerImage(`${base}/missing`))).rejects.toMatchObject({ status: 502 });
    const dead = new ImageProxy({ fetch: (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch });
    await expect(dead.image(dead.registerImage("https://cdn.example.com/x.png"))).rejects.toBeInstanceOf(ImageProxyError);
  });
});

describe("FIXTURE: 來源頁的代表圖", () => {
  it("沒有登記過的網址一律 404（代理不能當成任意網路請求的跳板）", async () => {
    const proxy = new ImageProxy({ fetch: (async () => { throw new Error("不應該抓"); }) as unknown as typeof fetch });
    await expect(proxy.pageImage("https://evil.example.com/")).rejects.toMatchObject({ status: 404 });
  });

  it("登記過的網址：抓到 og:image 就登記成代號，之後代理抓得到那張圖", async () => {
    const base = await start({
      "/story": { type: "text/html", body: '<head><meta property="og:image" content="/hero.png"></head>' },
      "/hero.png": { type: "image/png" },
    });
    const proxy = new ImageProxy();
    proxy.registerPage(`${base}/story`);
    const id = await proxy.pageImage(`${base}/story`);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    await expect(proxy.image(id!)).resolves.toMatchObject({ contentType: "image/png" });
  });

  it("沒有代表圖、不是 HTML 或抓不到時回 null（代表圖只是裝飾，不顯示錯誤）", async () => {
    const base = await start({
      "/plain": { type: "text/html", body: "<html><head><title>x</title></head></html>" },
      "/json": { type: "application/json", body: "{}" },
      "/boom": { status: 500, type: "text/html", body: "oops" },
    });
    const proxy = new ImageProxy();
    for (const path of ["/plain", "/json", "/boom"]) {
      proxy.registerPage(base + path);
      await expect(proxy.pageImage(base + path)).resolves.toBeNull();
    }
  });
});
