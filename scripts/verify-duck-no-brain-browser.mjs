#!/usr/bin/env node
// DUCK-13: the duck's own terminal page has no screen, so it must not draw; everything else on that page must still work.
// Real built page + real core in headless Chromium on this machine. SIMULATED: the voice upstream (chatgpt.com and the sideband are
// replaced in this process; a second page plays the "model" over real WebRTC), the microphone (Chromium's fake device) and the duck
// (MockDuck). No voice model, no account, no Pi: the CPU numbers here say nothing about the Pi.
// Build first: (cd prototype/ambient-shell && npx vite build). PLAYWRIGHT_MODULE may name a playwright install.
// --dist DIR --baseline: run the same functional checks on a build from before this change, where the duck page DOES draw.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'prototype/ambient-shell');
const baseline = process.argv.includes('--baseline');
const at = process.argv.indexOf('--dist');
const distDir = at < 0 ? join(app, 'dist') : resolve(process.argv[at + 1]);
const moduleName = process.env.PLAYWRIGHT_MODULE || 'playwright';
const playwright = await import(moduleName.startsWith('/') ? pathToFileURL(moduleName).href : moduleName);
const { chromium } = playwright.default ?? playwright;
const { tsImport } = await import(pathToFileURL(join(app, 'node_modules/tsx/dist/esm/api/index.mjs')));
const { startNous } = await tsImport(join(app, 'server/nous.ts'), import.meta.url);
const { MockDuck } = await tsImport(join(app, 'tests/fixtures/mock-duck.ts'), import.meta.url);
const { writeCredentials } = await tsImport(join(app, 'tests/fixtures/fake-chatgpt.ts'), import.meta.url);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 15_000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`);
    await wait(50);
  }
}

const scratch = await mkdtemp(join(tmpdir(), 'aios-duck-no-brain-'));
writeCredentials(join(scratch, 'config'));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
let core;
let duck;
let failed = false;
try {
  const model = await browser.newPage();
  await model.goto('about:blank');
  await model.evaluate(() => {
    const ctx = new AudioContext();
    window.answer = async (sdp) => {
      window.peer?.close();
      const peer = (window.peer = new RTCPeerConnection());
      const gain = (window.gain = ctx.createGain());
      gain.gain.value = 0;
      const osc = ctx.createOscillator();
      const out = ctx.createMediaStreamDestination();
      osc.connect(gain).connect(out);
      osc.start();
      await peer.setRemoteDescription({ type: 'offer', sdp });
      for (const track of out.stream.getAudioTracks()) peer.addTrack(track, out.stream);
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== 'complete') await new Promise((r) => { peer.onicegatheringstatechange = () => peer.iceGatheringState === 'complete' && r(); });
      return peer.localDescription.sdp;
    };
    window.volume = (v) => { gain.gain.value = v; };
    window.received = async () => [...(await peer.getStats()).values()].filter((s) => s.type === 'inbound-rtp' && s.kind === 'audio').reduce((n, s) => n + s.packetsReceived, 0);
  });

  let calls = 0;
  let upstream = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (!/^https:/.test(url)) return realFetch(input, init);
    if (!url.startsWith('https://chatgpt.com/backend-api/codex/realtime/calls')) return new Response('{}', { status: 500 });
    calls++;
    return new Response(await model.evaluate((sdp) => window.answer(sdp), JSON.parse(init.body).sdp), { status: 201, headers: { Location: `/v1/realtime/calls/rtc_${calls}` } });
  };
  globalThis.WebSocket = class extends EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      assert(url.startsWith('wss://api.openai.com/v1/live/'));
      upstream = this;
      setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }, 20);
      setTimeout(() => this.push({ type: 'session.started', session: {} }), 60);
    }
    push(event) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) })); }
    send() {}
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  };

  const logs = [];
  const boot = (port) => startNous({
    envFile: null, dataDir: join(scratch, 'data'), distDir, fallbackPort: port === undefined,
    overrides: { PORT: String(port ?? 48993), NOUS_CONFIG_DIR: join(scratch, 'config'), NOUS_PROVIDER: 'mock', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', SMARTHOME_URL: '', SMARTHOME_TOKEN: '', NOUS_CAMERA: 'off', NOUS_WAKE: 'off', NOUS_REALTIME_MCP: '', NOUS_DUCK: 'on' },
    log: (line) => logs.push(line),
  });
  core = await boot();
  const port = core.port;

  const open = async (query) => {
    const context = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1024, height: 600 } });
    await context.addInitScript(() => {
      localStorage.setItem('nous.voice.realtime-consent.v1', 'yes');
      window.drawn = { raf: 0, contexts: 0, ops: 0 };
      const Peer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Peer { constructor(...a) { super(...a); window.pagePeer = this; } };
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => { window.drawn.raf++; return raf(f); };
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (...a) { window.drawn.contexts++; return get.apply(this, a); };
      for (const name of ['clearRect', 'fill', 'stroke', 'fillRect', 'drawImage']) {
        const real = CanvasRenderingContext2D.prototype[name];
        CanvasRenderingContext2D.prototype[name] = function (...a) { window.drawn.ops++; return real.apply(this, a); };
      }
    });
    const page = await context.newPage();
    const posts = [];
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('request', (r) => { if (r.method() === 'POST') posts.push({ at: Date.now(), path: new URL(r.url()).pathname, body: r.postDataJSON?.() ?? null }); });
    await page.goto(`http://127.0.0.1:${port}/${query}`);
    await wait(2_000);
    return { context, page, posts, errors };
  };
  /** What the page did to the screen during ms, and its main-thread time (this machine only). */
  const drawing = async (page, ms = 3_000) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const task = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
    const [before, t0] = [await page.evaluate(() => ({ ...window.drawn })), await task()];
    await wait(ms);
    const [after, t1] = [await page.evaluate(() => ({ ...window.drawn })), await task()];
    const now = await page.evaluate(() => ({ canvas: getComputedStyle(document.getElementById('brain')).display, animations: document.getAnimations().length, corners: document.querySelectorAll('#clock-corner, #home-corner').length }));
    return { raf: after.raf - before.raf, ops: after.ops - before.ops, contexts_total: after.contexts, raf_total: after.raf, ...now, main_thread_pct: Math.round(((t1 - t0) * 1e6) / ms) / 10 };
  };
  const still = (d) => assert.deepEqual([d.raf, d.ops, d.contexts_total, d.raf_total, d.canvas, d.animations, d.corners], [0, 0, 0, 0, 'none', 0, 0], JSON.stringify(d));
  const moving = (d) => assert(d.raf > 20 && d.ops > 20 && d.canvas !== 'none', JSON.stringify(d));
  const report = { ok: true, baseline, simulated_upstream: true, idle: {} };

  // The other pages keep drawing (also the control: these counters do see a page that draws).
  // Clock and home corners are switched on for terminals first, so their absence on the duck page means something.
  const on = await realFetch(`http://127.0.0.1:${port}/api/settings/clock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"terminal":true}' });
  assert.equal(on.status, 200);
  await Promise.all([['main', ''], ['rpi4', '?terminal=rpi4'], ['other', '?terminal=kitchen']].map(async ([name, query]) => {
    const other = await open(query);
    report.idle[name] = await drawing(other.page);
    moving(report.idle[name]);
    if (name !== 'main') assert.equal(report.idle[name].corners, 2, `${name}: both corners`);
    assert.deepEqual(other.errors, []);
    await other.context.close();
  }));

  const { page, posts, errors } = await open('?terminal=duck');
  const check = baseline ? moving : still;
  report.idle.duck = await drawing(page, 5_000);
  check(report.idle.duck);

  const since = (from, path) => posts.filter((p) => p.at >= from && p.path === path);
  const phases = (from) => since(from, '/api/realtime/phase').filter((p) => p.body?.phase && p.body.rms === undefined && p.body.emotion === undefined).map((p) => p.body.phase);
  const connectDuck = async () => {
    duck = new MockDuck({ url: `ws://127.0.0.1:${port}/duck-link` });
    await duck.connect();
    await wait(500);
  };
  const wake = async () => {
    const from = Date.now();
    duck.emitEvent('wake_word', { data: { keyword_id: 'hey_duck' } });
    await until('listening after the wake word', () => phases(from).includes('listening'));
    return from;
  };
  await connectDuck();

  // 1. Wake → connected → the microphone is sent.
  let from = await wake();
  const heard = await model.evaluate(() => window.received());
  await wait(1_000);
  report.mic_packets_per_s = (await model.evaluate(() => window.received())) - heard;
  assert(report.mic_packets_per_s > 10, 'microphone audio is sent');

  // 2. A reply: speaking phase, level (the head moves with it), emotion.
  upstream.push({ type: 'input_transcript.added', item: { id: 'u1', text: '今天' } });
  upstream.push({ type: 'turn.done', turn: { id: 'u1', role: 'user', transcript: '今天天氣好嗎' } });
  upstream.push({ type: 'output_transcript.added', item: { id: 'a1', text: '太棒了，今天天氣真好，好開心！' } });
  await model.evaluate(() => window.volume(0.4));
  await until('speaking', () => phases(from).includes('speaking'));
  await wait(700);
  await model.evaluate(() => window.volume(0.1));
  await wait(700);
  report.in_call = await drawing(page, 2_000);
  check(report.in_call);
  await model.evaluate(() => window.volume(0));
  upstream.push({ type: 'turn.done', turn: { id: 'a1', role: 'assistant', transcript: '太棒了，今天天氣真好，好開心！' } });
  await until('back to listening', () => phases(from).at(-1) === 'listening');
  const levels = since(from, '/api/realtime/phase').filter((p) => p.body?.rms !== undefined).map((p) => p.body.rms);
  const emotions = since(from, '/api/realtime/phase').filter((p) => p.body?.emotion !== undefined).map((p) => p.body.emotion);
  report.phases = phases(from);
  report.levels = levels.length;
  report.emotions = emotions;
  assert(levels.length >= 2 && new Set(levels).size >= 2, `speech levels follow the voice: ${levels}`);
  assert(emotions.length >= 1, 'a speech emotion was reported');

  // 3. The user says goodbye: the page hangs up by itself.
  upstream.push({ type: 'turn.done', turn: { id: 'u2', role: 'user', transcript: '再見' } });
  await until('goodbye ends the call', () => model.evaluate(() => ['closed', 'disconnected', 'failed'].includes(window.peer.connectionState)), 30_000);

  // 4. Wake and say nothing: it ends after the configured 10 s.
  await wait(1_000);
  from = await wake();
  // The page closing its own peer is the moment it hung up; the far side only notices seconds later.
  await until('no voice ends the call', async () => (await page.evaluate(() => window.pagePeer.connectionState)) === 'closed', 30_000);
  const stopped = Date.now();
  const listened = since(from, '/api/realtime/phase').find((p) => p.body?.phase === 'listening').at;
  report.silence_s = Math.round((stopped - listened) / 100) / 10;
  assert(report.silence_s > 9 && report.silence_s < 13, `silence countdown: ${report.silence_s}`);

  // 5. Heartbeat, then the core restarts: the page reconnects by itself and still wakes, and still does not draw.
  const beats = posts.filter((p) => p.path === '/api/terminal/heartbeat').map((p) => p.at);
  assert(beats.length >= 3, 'heartbeats');
  duck.disconnect();
  await core.close();
  await wait(1_000);
  core = await boot(port);
  const restarted = Date.now();
  await until('heartbeat after the core restart', () => since(restarted, '/api/terminal/heartbeat').length > 0, 30_000);
  await connectDuck();
  from = await until('wake after the core restart', () => wake().catch(() => 0), 40_000);
  report.after_restart = await drawing(page, 2_000);
  check(report.after_restart);
  report.heartbeats = beats.length;
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(report, null, 2));
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  duck?.disconnect();
  await core?.close();
  await browser.close();
  await rm(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
