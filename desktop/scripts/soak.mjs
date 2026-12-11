// Soak test: a phone flips pages and presses keys for a while; watch memory and traffic.
//   node --expose-gc scripts/soak.mjs [seconds]
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const { DeckApp } = require('../dist/core/app.js');
const { defaultProfile } = require('../dist/core/config.js');
const seconds = Number(process.argv[2] ?? 60);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsdeck-soak-'));
const app = new DeckApp({ dataDir, opener: async () => {}, dryRun: true });
app.config.update((c) => {
  c.port = 47896;
  c.profile = defaultProfile();
  // give every home key a ~40 KB picture so page switches carry real weight
  for (const k of Object.values(c.profile.pages.home.keys)) {
    if (!k.live) k.image = 'data:image/png;base64,' + Buffer.alloc(30_000, Math.random() * 255).toString('base64');
  }
});
await app.start();

const mb = (n) => (n / 1024 / 1024).toFixed(1);
const mem = () => {
  global.gc?.();
  const m = process.memoryUsage();
  return { rss: m.rss, heap: m.heapUsed };
};

const ws = new WebSocket('ws://127.0.0.1:47896');
await new Promise((r) => ws.on('open', r));
let bytes = 0;
let messages = 0;
let layout = null;
let token = null;
ws.on('message', (d) => {
  bytes += d.length;
  messages++;
  const m = JSON.parse(d.toString());
  if (m.type === 'layout') layout = m;
  if (m.type === 'paired') token = m.token;
});
const send = (m) => ws.send(JSON.stringify(m));
send({ type: 'hello', v: 1, deviceId: 'soak', deviceName: 'soak', platform: 'test', caps: ['images'] });
await new Promise((r) => setTimeout(r, 100));
send({ type: 'pair', code: app.pairing.current().code });
await new Promise((r) => setTimeout(r, 1000));

const start = mem();
console.log(`start: rss ${mb(start.rss)} MB, heap ${mb(start.heap)} MB`);

// busy phase: flip pages twice a second and press a key in between
bytes = 0;
messages = 0;
const t0 = Date.now();
let flips = 0;
while (Date.now() - t0 < seconds * 1000) {
  send({ type: 'navigate', dir: 'next' });
  flips++;
  await new Promise((r) => setTimeout(r, 250));
  if (layout?.keys?.length) send({ type: 'press', pageId: layout.pageId, index: layout.keys[0].index });
  await new Promise((r) => setTimeout(r, 250));
  if ((Date.now() - t0) % 20_000 < 500) {
    const m = mem();
    console.log(`  t=${Math.round((Date.now() - t0) / 1000)}s rss ${mb(m.rss)} MB, heap ${mb(m.heap)} MB`);
  }
}
const busyKBps = bytes / 1024 / seconds;
console.log(`busy: ${flips} page flips, ${messages} msgs, ${(bytes / 1024).toFixed(0)} KB total = ${busyKBps.toFixed(1)} KB/s`);

// idle phase: sit on the page with live keys (clock, stopwatch, system usage) for 20 s
while (layout?.pageId !== 'page2') {
  send({ type: 'navigate', dir: 'next' });
  await new Promise((r) => setTimeout(r, 200));
}
bytes = 0;
messages = 0;
await new Promise((r) => setTimeout(r, 20_000));
console.log(`idle on live page: ${messages} msgs in 20 s, ${(bytes / 1024 / 20).toFixed(2)} KB/s`);

// churn phase: the phone drops off and reconnects (Wi-Fi loss, app to background, sleep)
// many times; nothing per connection may stay behind on the PC.
const churnStart = mem();
const CHURN = Number(process.env.SOAK_CHURN ?? 300);
for (let n = 0; n < CHURN; n++) {
  const c = new WebSocket('ws://127.0.0.1:47896');
  await new Promise((r, j) => { c.on('open', r); c.on('error', j); });
  const got = new Promise((r) => c.on('message', (d) => { if (JSON.parse(d.toString()).type === 'layout') r(); }));
  c.send(JSON.stringify({ type: 'hello', v: 1, deviceId: 'soak', deviceName: 'soak', platform: 'test', caps: ['images'], token }));
  await got;
  c.send(JSON.stringify({ type: 'navigate', dir: 'next' }));
  // half close politely, half vanish without a close frame (like a phone losing Wi-Fi)
  if (n % 2) c.close(); else c.terminate();
  await new Promise((r) => setTimeout(r, 20));
}
await new Promise((r) => setTimeout(r, 1500));
const churnEnd = mem();
console.log(`churn: ${CHURN} reconnects, sessions left ${app.server.sessionList().length}, heap ${(churnEnd.heap - churnStart.heap) / 1024 > 0 ? '+' : ''}${((churnEnd.heap - churnStart.heap) / 1024).toFixed(0)} KB`);

const end = mem();
console.log(`end: rss ${mb(end.rss)} MB, heap ${mb(end.heap)} MB (heap change ${(end.heap - start.heap) / 1024 > 0 ? '+' : ''}${((end.heap - start.heap) / 1024).toFixed(0)} KB)`);
ws.close();
const leftover = app.server.sessionList().length;
await app.stop();
fs.rmSync(dataDir, { recursive: true, force: true });
// Fail on what would grow over days: connections that stay behind, or the heap climbing.
const heapGrowthKB = (end.heap - start.heap) / 1024;
const problems = [];
if (leftover > 0) problems.push(`${leftover} connection(s) left behind`);
if (heapGrowthKB > 8 * 1024) problems.push(`heap grew ${heapGrowthKB.toFixed(0)} KB`);
console.log(problems.length ? `SOAK FAILED: ${problems.join(', ')}` : 'SOAK PASSED');
process.exit(problems.length ? 1 : 0);
