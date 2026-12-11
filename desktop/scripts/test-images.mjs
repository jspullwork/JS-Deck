// Picture caching test: pictures are sent once per phone and referenced by id afterwards.
//   node scripts/test-images.mjs
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const { DeckApp } = require('../dist/core/app.js');

const assert = (c, m) => {
  if (!c) throw new Error('ASSERT: ' + m);
  console.log('  ok -', m);
};

// A fake 40KB picture per key, different on each page.
const pic = (seed) => 'data:image/png;base64,' + Buffer.alloc(30_000, seed).toString('base64');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsdeck-img-'));
const app = new DeckApp({ dataDir, opener: async () => {}, dryRun: true });
app.config.update((c) => {
  c.port = 47895;
  c.profile = {
    id: 'p', name: 'p', rows: 2, cols: 2, homePageId: 'a', pageOrder: ['a', 'b'],
    pages: {
      a: { id: 'a', name: 'A', keys: { 0: { image: pic(1), action: { type: 'none' } }, 1: { image: pic(2), action: { type: 'none' } } } },
      b: { id: 'b', name: 'B', keys: { 0: { image: pic(3), action: { type: 'none' } }, 1: { image: pic(1), action: { type: 'none' } } } },
    },
    background: { image: 'data:image/jpeg;base64,' + Buffer.alloc(60_000, 9).toString('base64'), dim: 0.4 },
  };
});
await app.start();

function client(caps) {
  const ws = new WebSocket('ws://127.0.0.1:47895');
  const log = [];
  ws.on('message', (d) => log.push({ m: JSON.parse(d.toString()), bytes: d.length }));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  return new Promise((res) => ws.on('open', () => res({ ws, log, wait, send: (m) => ws.send(JSON.stringify(m)), caps })));
}

// pair a device that understands picture ids
let c = await client(['images']);
c.send({ type: 'hello', v: 1, deviceId: 'img-test', deviceName: 't', platform: 'test', caps: c.caps });
await c.wait(100);
c.send({ type: 'pair', code: app.pairing.current().code });
await c.wait(600); // layout + background prefetch

const types = c.log.map((x) => x.m.type);
const firstImages = types.indexOf('images');
const firstLayout = types.indexOf('layout');
assert(firstImages >= 0 && firstImages < firstLayout, `pictures for the first page arrive before its layout (${types.join(',')})`);
const layoutA = c.log[firstLayout];
assert(layoutA.m.keys.every((k) => k.imageId && !k.image), 'layout carries picture ids, not pictures');
assert(layoutA.bytes < 2000, `page A layout is small (${layoutA.bytes} bytes instead of ~80KB)`);
const allIds = new Set(c.log.filter((x) => x.m.type === 'images').flatMap((x) => Object.keys(x.m.images)));
assert(allIds.size === 4, `every distinct picture (3 keys + background) is sent exactly once (${allIds.size} of 4)`);
assert(layoutA.m.background?.imageId && !layoutA.m.background.image && layoutA.m.background.dim === 0.4, 'layout carries the background by id with its dim');

// flip to page B: nothing new to send
const before = c.log.length;
c.send({ type: 'navigate', dir: 'next' });
await c.wait(300);
const after = c.log.slice(before);
assert(after.every((x) => x.m.type !== 'images'), 'switching pages sends no pictures');
const layoutB = after.find((x) => x.m.type === 'layout');
assert(layoutB.m.pageId === 'b' && layoutB.bytes < 2000, `page B layout is small too (${layoutB.bytes} bytes)`);
assert(layoutB.m.keys[1].imageId === layoutA.m.keys[0].imageId, 'the same picture on two pages shares one id');
c.ws.close();

// an older phone (no caps) still gets pictures inline
c = await client(undefined);
c.send({ type: 'hello', v: 1, deviceId: 'old-phone', deviceName: 'old', platform: 'test' });
await c.wait(100);
c.send({ type: 'pair', code: app.pairing.current().code });
await c.wait(400);
const oldLayout = c.log.find((x) => x.m.type === 'layout');
assert(oldLayout.m.keys.every((k) => k.image && !k.imageId) && !c.log.some((x) => x.m.type === 'images'), 'older phones get pictures inline as before');
assert(oldLayout.m.background?.image?.startsWith('data:image/jpeg'), 'older phones get the background inline');
c.ws.close();

await app.stop();
fs.rmSync(dataDir, { recursive: true, force: true });
console.log('\nIMAGE CACHE TESTS PASSED');
process.exit(0);
