#!/usr/bin/env node
// Screenshots of the realtime web search panel (candidates, reading with read-along, failed) and its settings stepper.
// SIMULATED: the search response is a page.route fixture and the realtime callbacks are invoked directly in the built page
// (a user transcript first: the panel opens only for a real user utterance);
// no microphone, voice model, Codex or OpenAI call is made. Build first: (cd prototype/ambient-shell && npx vite build).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'prototype/ambient-shell');
const outputIndex = process.argv.indexOf('--output');
const output = resolve(outputIndex < 0 ? join(root, 'docs/screenshots/web-search-picker') : process.argv[outputIndex + 1]);
await mkdir(output, { recursive: true });
const dist = join(app, 'dist');
const html = await readFile(join(dist, 'index.html'), 'utf8').catch(() => '');
const asset = html.match(/src="\/(assets\/[\w-]+\.js)"/)?.[1];
assert(asset, 'build the app first: (cd prototype/ambient-shell && npx vite build)');
const source = await readFile(join(dist, asset), 'utf8');
const { parseAst } = await import(pathToFileURL(join(app, 'node_modules/rolldown/dist/parse-ast-index.mjs')).href);

let callbacksName;
let tickArrow;
(function visit(node) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'VariableDeclarator' && node.init?.type === 'ObjectExpression'
    && node.init.properties.some(p => p.key?.name === 'onShowSearchResult')
    && node.init.properties.some(p => p.key?.name === 'onPhase')) callbacksName = node.id.name;
  if (node.type === 'CallExpression' && node.callee?.name === 'setInterval' && node.arguments[1]?.value === 200
    && node.arguments[0]?.type === 'ArrowFunctionExpression') tickArrow = node.arguments[0];
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') visit(value);
  }
})(parseAst(source));
assert(callbacksName && tickArrow, 'cannot locate the realtime callbacks and the 200 ms sensor tick in this build');
const before = source.slice(0, tickArrow.body.start).split('\n');

const scratch = await mkdtemp(join(tmpdir(), 'aios-search-panel-'));
const { tsImport } = await import(pathToFileURL(join(app, 'node_modules/tsx/dist/esm/api/index.mjs')));
const { startNous } = await tsImport(join(app, 'server/nous.ts'), import.meta.url);
const core = await startNous({
  envFile: join(scratch, 'empty.env'), dataDir: join(scratch, 'data'), distDir: dist, fallbackPort: true,
  overrides: { PORT: '48981', NOUS_CONFIG_DIR: join(scratch, 'config'), NOUS_PROVIDER: 'mock', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', SMARTHOME_URL: '', SMARTHOME_TOKEN: '', NOUS_CAMERA: 'off', NOUS_WAKE: 'off', NOUS_REALTIME_MCP: '' },
  log: () => {},
});

const SIMULATED = {
  ok: true,
  answer: 'SIMULATED：台股今天收 23,456.78 點，漲 1.2%。',
  sources: [{ title: 'SIMULATED 財經 A', url: 'https://news.example.com/a' }],
  model: 'simulated',
  candidates: [
    { n: 1, title: 'SIMULATED 台股收盤', url: 'https://news.example.com/a', host: 'news.example.com', points: ['加權指數收 23,456.78 點', '成交量 4,321 億元', '外資買超 120 億元'], summarized: true, cited: true },
    { n: 2, title: 'SIMULATED 半導體領漲', url: 'https://example.org/b', host: 'example.org', points: ['台積電上漲 1.2%', '聯發科持平'], summarized: true, cited: true },
    { n: 3, title: 'SIMULATED 盤後分析', url: 'https://c.example.net/x', host: 'c.example.net', points: [], summarized: false, cited: true },
  ],
};

/**
 * Pixel sizes of the generated fixture images, one per tile plus the source thumbnail (last).
 * Real Commons results are 4:3, wide and portrait alike, so the grid screenshots have to show that mix.
 */
const SIMULATED_SIZES = [[800, 600], [1280, 540], [600, 900], [800, 600], [1000, 1000], [1600, 900], [800, 600]];

/** SIMULATED photo results (George 2026-12-20). The images are generated in this script, not real photos. */
const SIMULATED_PHOTOS = {
  ok: true,
  query: 'SIMULATED 黃金獵犬',
  photos: [1, 2, 3, 4, 5, 6].map(n => ({
    n,
    title: `SIMULATED 黃金獵犬照片 ${n}`,
    author: n === 4 ? null : `SIMULATED 攝影者 ${n}`,
    license: 'CC BY-SA 4.0',
    source: 'Wikimedia Commons',
    pageUrl: `https://commons.wikimedia.org/wiki/File:Simulated${n}.jpg`,
    imageId: `sim-${n}`,
    width: SIMULATED_SIZES[n - 1][0],
    height: SIMULATED_SIZES[n - 1][1],
  })),
};

const SIMULATED_PHOTOS_EN = {
  ...SIMULATED_PHOTOS,
  query: 'SIMULATED golden retriever',
  photos: SIMULATED_PHOTOS.photos.map(p => ({ ...p, title: `SIMULATED golden retriever ${p.n}`, author: p.n === 4 ? null : `SIMULATED photographer ${p.n}` })),
};

/** Flat-colour PNGs with large "SIMULATED n" text, drawn on a canvas in a throwaway page. Not photographs. */
async function simulatedPngs(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const encoded = await page.evaluate((sizes) => {
    const colours = ['#1f6feb', '#b36b00', '#0f7b6c', '#8250df', '#9e2b25', '#0b4f79', '#394150'];
    return colours.map((colour, i) => {
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = sizes[i];
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 86px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('SIMULATED', canvas.width / 2, canvas.height / 2 - 60);
      ctx.font = '700 150px sans-serif';
      ctx.fillText(i === colours.length - 1 ? 'SRC' : String(i + 1), canvas.width / 2, canvas.height / 2 + 80);
      return canvas.toDataURL('image/png').split(',')[1];
    });
  }, SIMULATED_SIZES);
  await context.close();
  return encoded.map(base64 => Buffer.from(base64, 'base64'));
}

const report = { fixture: 'SIMULATED search response (page.route) and directly invoked realtime callbacks in the real built page; isolated mock core; no microphone, voice model, web search, Wikimedia Commons call or real photo', shots: [], photoFit: [], errors: [] };
let browser;
try {
  const moduleName = process.env.PLAYWRIGHT_MODULE || 'playwright';
  const { chromium } = await import(moduleName.startsWith('/') ? pathToFileURL(moduleName).href : moduleName);
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const url = core.url;

  async function open(locale) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await context.addInitScript(({ locale }) => {
      try { localStorage.setItem('nous.locale', locale); } catch { /* 沒有 storage 時用預設語言 */ }
      window.addEventListener('DOMContentLoaded', () => {
        const label = document.createElement('p');
        label.id = 'simulated-badge';
        label.textContent = 'SIMULATED · fixture search results · no real search, voice or AI';
        label.style.cssText = 'position:fixed;top:12px;right:12px;margin:0;padding:8px 14px;border-radius:8px;background:#ffe68a;color:#111;font:600 20px sans-serif;z-index:10000;pointer-events:none';
        document.body.append(label);
      });
    }, { locale });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(String(error)));
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#simulated-badge'));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Debugger.enable');
    const condition = `(window.__searchTest?(()=>{const run=window.__searchTest;window.__searchTest=null;window.__searchDone=false;Promise.resolve(run(${callbacksName})).then(()=>{window.__searchDone=true},(e)=>{window.__searchError=String(e);window.__searchDone=true})})():0,false)`;
    await cdp.send('Debugger.setBreakpointByUrl', { url: `${url}/${asset}`, lineNumber: before.length - 1, columnNumber: before.at(-1).length, condition });
    async function call(fn, arg) {
      await page.evaluate(({ fn, arg }) => {
        const run = new Function('cb', 'arg', fn);
        window.__searchTest = (cb) => run(cb, arg);
      }, { fn, arg });
      await page.waitForFunction(() => window.__searchDone === true);
      assert.equal(await page.evaluate(() => window.__searchError ?? null), null);
      await page.waitForTimeout(400);
    }
    async function shot(name) {
      const path = join(output, name);
      await page.screenshot({ path, animations: 'disabled' });
      report.shots.push(name);
    }
    return { context, page, call, shot };
  }

  {
    const { context, page, call, shot } = await open('zh-TW');
    let failNext = false;
    await page.route('**/api/realtime/web-search', route => failNext
      ? route.fulfill({ status: 504, json: { error: '上網查詢逾時（30 秒）。（SIMULATED）' } })
      : route.fulfill({ json: SIMULATED }));
    // 沒有使用者那一句話（模型自己決定的查詢）：不打開查詢畫面。
    await call('return cb.onWebSearch(arg).then((out) => { if (!String(out.next).includes("畫面沒有顯示")) throw new Error(JSON.stringify(out)); })', 'SIMULATED · 今日台股');
    assert.equal(await page.locator('.surface--search').count(), 0, 'no panel without a user utterance');
    report.noUtterance = 'web_search results without a preceding user transcript: no panel, the model is told the screen is not showing them';
    await call('cb.onUserTranscript("SIMULATED 幫我查今天台股"); return cb.onWebSearch(arg)', 'SIMULATED · 今日台股');
    await page.locator('.surface--search-candidates').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.search-candidate[data-selectable]').count(), 3);
    await shot('search-candidates.zh-TW.png');

    // 整段逐字稿一次到（比聲音快）：亮起的那一點跟著播放時間（估計語速）往前走，不會一下子跳到最後。
    await call('cb.onUserTranscript("SIMULATED 第一個"); cb.onPhase("thinking"); const out = cb.onShowSearchResult(1); if (!out.ok) throw new Error(JSON.stringify(out)); cb.onPhase("speaking"); cb.onAssistantPartial("好，第一則。加權指數收兩萬三千四百五十六點。成交量");');
    assert.equal(await page.locator('.search-point[aria-current]').count(), 0, 'nothing lit at playback start');
    await page.locator('.search-point').nth(0).and(page.locator('[aria-current="true"]')).waitFor({ timeout: 10_000 });
    await page.locator('.search-point').nth(1).and(page.locator('[aria-current="true"]')).waitFor({ timeout: 10_000 });
    report.pacing = 'whole transcript delivered at playback start: point 1 lit, then point 2 after more speaking time (estimated pacing)';
    await shot('search-reading-point2.zh-TW.png');

    await call('cb.onPhase("listening"); cb.onUserTranscript("SIMULATED 第三個"); const out = cb.onShowSearchResult(3); if (!out.ok) throw new Error(JSON.stringify(out));');
    await page.locator('.search-unsummarized').waitFor({ state: 'visible' });
    await shot('search-reading-unsummarized.zh-TW.png');

    failNext = true;
    await call('cb.onUserTranscript("SIMULATED 再查一次"); return cb.onWebSearch(arg)', 'SIMULATED · 今日台股');
    await page.locator('.surface--search-failed').waitFor({ state: 'visible' });
    await shot('search-failed.zh-TW.png');

    await call('cb.onPhase("speaking"); cb.onPhase("listening");');
    const closeS = 8;
    await page.waitForTimeout(closeS * 1000 + 800);
    assert.equal(await page.locator('.surface--search').count(), 0, 'failed panel closes N seconds after speech ends');
    report.autoClose = `failed panel closed ${closeS} s after speaking → listening (real timer, default search_close_s)`;

    await page.evaluate(() => document.querySelector('#conversation-settings').click());
    const stepper = page.locator('.camera-settings', { hasText: '查詢結果收起秒數' });
    await stepper.waitFor({ state: 'visible' });
    await stepper.scrollIntoViewIfNeeded();
    await stepper.screenshot({ path: join(output, 'settings-search-close.zh-TW.png'), animations: 'disabled' });
    report.shots.push('settings-search-close.zh-TW.png');
    await context.close();
  }

  {
    const { context, page, call, shot } = await open('en');
    await page.route('**/api/realtime/web-search', route => route.fulfill({ json: {
      ...SIMULATED,
      answer: 'SIMULATED: the index closed at 23,456.78, up 1.2%.',
      candidates: [
        { ...SIMULATED.candidates[0], title: 'SIMULATED Market close', points: ['The index closed at 23,456.78', 'Turnover reached 432.1 billion', 'Foreign investors bought 12 billion'] },
        { ...SIMULATED.candidates[1], title: 'SIMULATED Chipmakers lead' },
      ],
    } }));
    await call('cb.onUserTranscript("SIMULATED search the market"); return cb.onWebSearch(arg)', 'SIMULATED · market today');
    await call('cb.onUserTranscript("SIMULATED the first one"); cb.onPhase("thinking"); const out = cb.onShowSearchResult(1); if (!out.ok) throw new Error(JSON.stringify(out)); cb.onPhase("speaking"); cb.onAssistantPartial("Sure. The index closed at twenty-three thousand. Turnover reached");');
    await page.locator('.search-point').nth(1).and(page.locator('[aria-current="true"]')).waitFor({ timeout: 10_000 });
    assert.equal(await page.locator('.surface--search').getAttribute('aria-label'), 'Search results');
    await shot('search-reading-point2.en.png');
    await context.close();
  }
  // 照片（George 2026-12-20）：方格、放大、載入失敗的方格、沒有照片，以及候選卡與重點旁的來源代表圖。
  {
    const pngs = await simulatedPngs(browser);
    const photoOutput = resolve(root, 'docs/screenshots/web-search-photos');
    await mkdir(photoOutput, { recursive: true });

    /** 每個語言的一組路由；failImage 指定哪一個代號要回 404（示範載入失敗）。 */
    async function routePhotos(page, { photos, failImage = null }) {
      let current = photos;
      await page.route('**/api/realtime/search-photos', route => route.fulfill({ json: current }));
      await page.route('**/api/realtime/page-image', route => route.fulfill({ json: { id: 'sim-src' } }));
      await page.route('**/api/realtime/image*', route => {
        const id = new URL(route.request().url()).searchParams.get('id');
        if (id === failImage) return route.fulfill({ status: 404, body: 'SIMULATED missing image' });
        const index = id === 'sim-src' ? pngs.length - 1 : Number(id?.replace('sim-', '')) - 1;
        const body = pngs[index];
        return body ? route.fulfill({ status: 200, contentType: 'image/png', body }) : route.fulfill({ status: 404, body: 'no such fixture' });
      });
      return { use: next => { current = next; } };
    }

    /**
     * Every loaded grid photo is shown whole: computed object-fit is contain and the img box stays inside its tile,
     * so a portrait or wide photo is letterboxed instead of cropped. Returns the measured boxes for the report.
     */
    async function assertGridPhotosWhole(page, locale) {
      await page.waitForFunction(
        () => [...document.querySelectorAll('.search-photo-frame')].every(f => f.classList.contains('is-failed') || f.querySelector('.search-photo-img').naturalWidth > 0),
        null,
        { timeout: 10_000 },
      );
      const tiles = await page.$$eval('.search-photo-frame', frames => frames.map(frame => {
        const img = frame.querySelector('.search-photo-img');
        const f = frame.getBoundingClientRect();
        const b = img.getBoundingClientRect();
        return {
          failed: frame.classList.contains('is-failed'),
          fit: getComputedStyle(img).objectFit,
          natural: [img.naturalWidth, img.naturalHeight],
          box: [b.width, b.height],
          tile: [Math.round(f.width), Math.round(f.height)],
          inside: b.left >= f.left - 1 && b.top >= f.top - 1 && b.right <= f.right + 1 && b.bottom <= f.bottom + 1,
        };
      }));
      const shown = tiles.filter(tile => !tile.failed);
      assert.ok(shown.length >= 5, `expected at least five loaded tiles: ${JSON.stringify(tiles)}`);
      for (const tile of shown) {
        assert.equal(tile.fit, 'contain', `grid photos must be letterboxed, not cropped: ${JSON.stringify(tile)}`);
        assert.ok(tile.natural[0] > 0 && tile.natural[1] > 0, 'the fixture image really decoded');
        assert.ok(tile.inside, `the img box leaves its tile: ${JSON.stringify(tile)}`);
      }
      const ratios = shown.map(tile => tile.natural[0] / tile.natural[1]);
      assert.ok(ratios.some(r => r < 0.95), 'one fixture photo is portrait, so the screenshots show the letterboxing');
      assert.ok(ratios.some(r => Math.abs(r - 4 / 3) < 0.02), 'one fixture photo is 4:3');
      return {
        locale,
        objectFit: 'contain',
        tiles: shown.map(tile => {
          const scale = Math.min(tile.box[0] / tile.natural[0], tile.box[1] / tile.natural[1]);
          return { natural: tile.natural, tile: tile.tile, visible: [Math.round(tile.natural[0] * scale), Math.round(tile.natural[1] * scale)] };
        }),
      };
    }

    for (const locale of ['zh-TW', 'en']) {
      const { context, page, call, shot } = await open(locale);
      const photos = locale === 'en' ? SIMULATED_PHOTOS_EN : SIMULATED_PHOTOS;
      const routes = await routePhotos(page, { photos, failImage: 'sim-2' });
      const name = (base) => join(photoOutput, `${base}.${locale}.png`);
      const capture = async (base) => {
        await page.screenshot({ path: name(base), animations: 'disabled' });
        report.shots.push(`web-search-photos/${base}.${locale}.png`);
      };

      if (locale === 'zh-TW') {
        await page.route('**/api/realtime/web-search', route => route.fulfill({ json: SIMULATED }));
        await call('cb.onUserTranscript("SIMULATED 幫我查今天台股"); return cb.onWebSearch(arg)', 'SIMULATED · 今日台股');
        await page.locator('.surface--search-candidates').waitFor({ state: 'visible' });
        // 代表圖是畫面顯示之後才抓的（POST page-image）：等它真的填進第一張卡。
        await page.locator('.search-thumb img').first().waitFor({ state: 'visible', timeout: 10_000 });
        await capture('search-candidates-thumbnails');

        await call('cb.onUserTranscript("SIMULATED 第一個"); const out = cb.onShowSearchResult(1); if (!out.ok) throw new Error(JSON.stringify(out));');
        await page.locator('.search-reading-image img').waitFor({ state: 'visible', timeout: 10_000 });
        await capture('search-reading-image');
      }

      await call('cb.onUserTranscript("SIMULATED photos"); return cb.onSearchPhotos(arg, "golden retriever")', photos.query);
      await page.locator('.surface--search-photos').waitFor({ state: 'visible' });
      await page.locator('.search-photo-img').nth(5).waitFor({ state: 'visible', timeout: 10_000 });
      // 第 2 張的代號回 404：那一格照實說「照片載入失敗」，其他五格照常。
      await page.locator('.search-photo-frame.is-failed').first().waitFor({ timeout: 10_000 });
      assert.equal(await page.locator('.search-photo-frame.is-failed').count(), 1);
      assert.equal(await page.locator('.search-photo[data-selectable]').count(), 6);
      report.photoFit.push({ shot: `photos-grid-one-failed-tile.${locale}.png`, ...await assertGridPhotosWhole(page, locale) });
      await capture('photos-grid-one-failed-tile');

      await call('cb.onUserTranscript("SIMULATED the third one"); const out = cb.onShowSearchResult(3); if (!out.ok) throw new Error(JSON.stringify(out));');
      await page.locator('.search-photo-large-img').waitFor({ state: 'visible', timeout: 10_000 });
      // The enlarged photo is shown whole too (fixture 3 is portrait, so a cropping rule would show here).
      // The img's layout box can stick out of a container that clips it, so compare the two boxes, not the box alone.
      const large = await page.$eval('.search-photo-large-img', img => {
        const box = img.getBoundingClientRect();
        const frame = img.closest('.search-photo-large').getBoundingClientRect();
        const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
        return {
          fit: getComputedStyle(img).objectFit,
          natural: [img.naturalWidth, img.naturalHeight],
          frame: [Math.round(frame.width), Math.round(frame.height)],
          visible: [Math.round(img.naturalWidth * scale), Math.round(img.naturalHeight * scale)],
          inside: box.left >= frame.left - 1 && box.top >= frame.top - 1 && box.right <= frame.right + 1 && box.bottom <= frame.bottom + 1,
        };
      });
      assert.equal(large.fit, 'contain', `the enlarged photo must not be cropped: ${JSON.stringify(large)}`);
      assert.ok(large.natural[0] > 0 && large.natural[1] > 0, 'the fixture image really decoded');
      assert.ok(large.inside, `the enlarged photo is clipped by its container: ${JSON.stringify(large)}`);
      report.photoFit.push({ shot: `photo-enlarged.${locale}.png`, enlarged: large });
      await capture('photo-enlarged');

      if (locale === 'zh-TW') {
        // 全部載入成功的方格（沒有 404 的代號）。
        await page.unroute('**/api/realtime/image*');
        await page.route('**/api/realtime/image*', route => {
          const id = new URL(route.request().url()).searchParams.get('id');
          const index = id === 'sim-src' ? pngs.length - 1 : Number(id?.replace('sim-', '')) - 1;
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngs[index] ?? pngs[0] });
        });
        await call('cb.onUserTranscript("SIMULATED 再找一次照片"); return cb.onSearchPhotos(arg, "golden retriever")', photos.query);
        await page.locator('.search-photo-img').nth(5).waitFor({ state: 'visible', timeout: 10_000 });
        assert.equal(await page.locator('.search-photo-frame.is-failed').count(), 0);
        report.photoFit.push({ shot: `photos-grid.${locale}.png`, ...await assertGridPhotosWhole(page, locale) });
        await capture('photos-grid');

        routes.use({ ok: true, query: 'SIMULATED 沒有這種照片', photos: [] });
        await call('cb.onUserTranscript("SIMULATED 找不存在的照片"); return cb.onSearchPhotos(arg, null).then((out) => { if (out.ok !== false) throw new Error(JSON.stringify(out)); })', 'SIMULATED 沒有這種照片');
        await page.locator('.surface--search-failed').waitFor({ state: 'visible' });
        assert.ok((await page.locator('.search-error').textContent()).includes('沒有找到照片'));
        await capture('photos-none');
      }
      await context.close();
    }
    report.photos = 'photo tiles and source images are flat-colour PNGs drawn by this script (SIMULATED 1..6 / SRC); no Wikimedia Commons request and no real photograph';
  }

  report.passed = report.errors.length === 0;
} finally {
  await browser?.close();
  await core.close();
  await rm(scratch, { recursive: true, force: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 1;
