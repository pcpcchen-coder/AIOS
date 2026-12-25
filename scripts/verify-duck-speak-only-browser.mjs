#!/usr/bin/env node
// DUCK-12: the receive-only ("speak, never listen") path in a real headless Chromium with the real built page and the real core.
// SIMULATED upstream: chatgpt.com and the sideband are replaced in this process, and a second browser page plays the "model"
// (an oscillator over real WebRTC). No voice model, no account, no Pi. This proves what WE send, not that OpenAI accepts it.
// Control: the same page then opens a normal call, and the same counters must see the microphone.
// Build first: (cd prototype/ambient-shell && npx vite build). PLAYWRIGHT_MODULE may name a playwright install.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'prototype/ambient-shell');
const moduleName = process.env.PLAYWRIGHT_MODULE || 'playwright';
const playwright = await import(moduleName.startsWith('/') ? pathToFileURL(moduleName).href : moduleName);
const { chromium } = playwright.default ?? playwright;
const { tsImport } = await import(pathToFileURL(join(app, 'node_modules/tsx/dist/esm/api/index.mjs')));
const { startNous } = await tsImport(join(app, 'server/nous.ts'), import.meta.url);
const { MockDuck } = await tsImport(join(app, 'tests/fixtures/mock-duck.ts'), import.meta.url);
const { writeCredentials } = await tsImport(join(app, 'tests/fixtures/fake-chatgpt.ts'), import.meta.url);

const scratch = await mkdtemp(join(tmpdir(), 'aios-speak-only-'));
writeCredentials(join(scratch, 'config'));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
let core;
let duck;
let failed = false;
try {
  // The "model": answers the offer and plays a tone when told.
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
    window.say = (ms) => { gain.gain.value = 0.4; setTimeout(() => (gain.gain.value = 0), ms); };
    window.received = async () => [...(await peer.getStats()).values()].filter((s) => s.type === 'inbound-rtp' && s.kind === 'audio').reduce((n, s) => n + s.packetsReceived, 0);
  });

  const offers = [];
  const appended = [];
  let mute = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (!/^https:/.test(url)) return realFetch(input, init);
    if (!url.startsWith('https://chatgpt.com/backend-api/codex/realtime/calls')) return new Response('{}', { status: 500 });
    const body = JSON.parse(init.body);
    offers.push(body);
    return new Response(await model.evaluate((sdp) => window.answer(sdp), body.sdp), { status: 201, headers: { Location: `/v1/realtime/calls/rtc_${offers.length}` } });
  };
  globalThis.WebSocket = class extends EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      assert(url.startsWith('wss://api.openai.com/v1/live/'));
      setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }, 20);
      setTimeout(() => this.push({ type: 'session.started', session: {} }), 60);
    }
    push(event) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) })); }
    send(text) {
      const event = JSON.parse(text);
      appended.push(event);
      const sentence = event.type === 'session.context.append' ? /「(.+)」/.exec(event.content[0].text)?.[1] : null;
      if (!sentence || mute) return;
      void model.evaluate(() => window.say(700));
      setTimeout(() => this.push({ type: 'turn.done', turn: { id: 't', role: 'assistant', transcript: sentence } }), 300);
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  };

  const logs = [];
  core = await startNous({
    envFile: null, dataDir: join(scratch, 'data'), distDir: join(app, 'dist'), fallbackPort: true,
    overrides: { PORT: '48991', NOUS_CONFIG_DIR: join(scratch, 'config'), NOUS_PROVIDER: 'mock', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', SMARTHOME_URL: '', SMARTHOME_TOKEN: '', NOUS_CAMERA: 'off', NOUS_WAKE: 'off', NOUS_REALTIME_MCP: '', NOUS_DUCK: 'on', NOUS_DUCK_SPEAK_ONLY: 'trial' },
    log: (line) => logs.push(line),
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  await context.addInitScript(() => {
    window.seen = { mic: 0, addTrack: 0, peers: [], speech: 0, audio: [] };
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => { if (c?.audio) window.seen.mic++; return gum(c); };
    const add = RTCPeerConnection.prototype.addTrack;
    RTCPeerConnection.prototype.addTrack = function (...a) { window.seen.addTrack++; return add.apply(this, a); };
    const Peer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer { constructor(...a) { super(...a); window.seen.peers.push(this); } };
    const RealAudio = window.Audio;
    window.Audio = class extends RealAudio { constructor(...a) { super(...a); window.seen.audio.push(this); } };
    speechSynthesis.speak = () => { window.seen.speech++; };
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${core.port}/?terminal=duck`);
  await page.waitForFunction(() => document.readyState === 'complete');
  const trial = () => realFetch(`http://127.0.0.1:${core.port}/api/duck/speak/trial`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());

  // The page has not agreed to realtime voice yet: it must say so instead of speaking.
  await new Promise((r) => setTimeout(r, 1500));
  const noConsent = await trial();
  assert.deepEqual([noConsent.status, noConsent.reason], ['not_spoken', 'no_consent'], JSON.stringify(noConsent));
  assert.equal(offers.length, 0);

  const consentKey = 'nous.voice.realtime-consent.v1';
  await page.evaluate((key) => localStorage.setItem(key, 'yes'), consentKey);
  await page.reload();
  await new Promise((r) => setTimeout(r, 1500));
  const outbound = () => page.evaluate(async () => {
    let packets = 0;
    for (const p of window.seen.peers) for (const s of (await p.getStats()).values()) if (s.type === 'outbound-rtp' && s.kind === 'audio') packets += s.packetsSent;
    return packets;
  });

  const running = trial();
  await page.waitForFunction(() => window.seen.audio.some((a) => a.srcObject && !a.paused), null, { timeout: 15_000 });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await outbound(), 0, 'no outbound audio while speaking');
  assert.equal(await model.evaluate(() => window.received()), 0, 'the model side received no audio packets');
  const done = await running;
  assert.equal(done.status, 'done', JSON.stringify({ done, logs: logs.slice(-5) }));
  assert.equal(done.words, 'match');
  assert.equal(done.page_stopped, true);
  const after = await page.evaluate(() => ({ mic: seen.mic, addTrack: seen.addTrack, speech: seen.speech, peers: seen.peers.map((p) => p.connectionState), audio: seen.audio.map((a) => [a.paused, a.srcObject === null]) }));
  assert.deepEqual(after, { mic: 0, addTrack: 0, speech: 0, peers: ['closed'], audio: [[true, true]] });
  const offer = offers[0];
  assert.match(offer.sdp, /a=recvonly/);
  assert.doesNotMatch(offer.sdp, /a=(sendrecv|sendonly|ssrc|msid:)/);
  assert.equal(appended.filter((e) => e.type === 'session.context.append').length, 1);
  assert.equal(appended.at(-1).type, 'session.close');

  // Straight away again: the cooldown refuses it without calling upstream.
  const cooling = await trial();
  assert.deepEqual([cooling.status, cooling.reason, offers.length], ['not_spoken', 'cooldown', 1]);
  const cooled = () => new Promise((r) => setTimeout(r, 10_500));

  // Muted while the model is speaking (what a ringing alarm does to the same element): never "done".
  await cooled();
  const mutedRun = trial();
  await page.waitForFunction(() => window.seen.audio.some((a) => a.srcObject && !a.paused), null, { timeout: 15_000 });
  await page.evaluate(() => { seen.audio.at(-1).muted = true; });
  const muted = await mutedRun;
  assert.deepEqual([muted.status, muted.reason, muted.page_stopped], ['unknown', 'muted', true], JSON.stringify(muted));
  await cooled();

  // The model never speaks: unknown, and the page still lets go.
  mute = true;
  const silent = await trial();
  assert.deepEqual([silent.status, silent.reason, silent.page_stopped], ['unknown', 'speak_timeout', true], JSON.stringify(silent));
  assert.equal(await page.evaluate(() => seen.mic + seen.addTrack), 0);
  mute = false;

  // The user wakes the duck while it is speaking: the speak-only line lets go, the normal call starts. This is also the control:
  // the same counters now see the microphone, addTrack and outbound audio.
  duck = new MockDuck({ url: `ws://127.0.0.1:${core.port}/duck-link` });
  await duck.connect();
  await page.waitForTimeout(500);
  await cooled();
  mute = true;
  const interrupted = trial();
  await page.waitForFunction(() => window.seen.audio.some((a) => a.srcObject && !a.paused), null, { timeout: 15_000 });
  duck.emitEvent("wake_word", { data: { keyword_id: "hey_duck" } });
  const yielded = await interrupted;
  assert.deepEqual([yielded.status, yielded.page_stopped], ['unknown', true], JSON.stringify(yielded));
  await page.waitForFunction(() => window.seen.mic > 0 && window.seen.addTrack > 0, null, { timeout: 10_000 });
  await page.waitForTimeout(2_000);
  const control = await outbound();
  assert(control > 0, 'control: a normal call does send audio');
  assert.match(offers.at(-1).sdp, /a=sendrecv/);
  assert.deepEqual([(await trial()).reason], ['busy']);

  console.log(JSON.stringify({ ok: true, simulated_upstream: true, ready_ms: done.ready_ms, after, muted, yielded, control_packets: control }, null, 2));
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
