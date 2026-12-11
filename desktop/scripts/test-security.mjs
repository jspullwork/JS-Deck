// Security checks for the phone connection:
//  - web pages (browsers send an Origin header) can't connect
//  - the 6-digit code can't be guessed over many connections (pairing locks)
//  - nobody can pair while pairing is closed (Electron: JS-Deck window not on screen)
//  - a wrong token never authenticates
//   npm run build && node scripts/test-security.mjs
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const { DeckApp } = require('../dist/core/app.js');

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? 'ok' : 'FAIL'} - ${label}${ok ? '' : ' ' + detail}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.warn = () => {}; // the lock logs on purpose

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsdeck-sec-'));
const app = new DeckApp({ dataDir, opener: async () => {}, dryRun: true });
app.config.update((c) => (c.port = 47897));
await app.start();
const URL = 'ws://127.0.0.1:47897';

/** Connects, says hello, returns helpers. */
async function phone(id, extra = {}) {
  const ws = new WebSocket(URL);
  const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  await new Promise((r, j) => {
    ws.on('open', r);
    ws.on('error', j);
  });
  ws.send(JSON.stringify({ type: 'hello', v: 1, deviceId: id, deviceName: id, platform: 'test', ...extra }));
  await sleep(80);
  return {
    ws,
    msgs,
    async pair(code) {
      const n = msgs.length;
      ws.send(JSON.stringify({ type: 'pair', code }));
      for (let i = 0; i < 40 && msgs.length === n; i++) await sleep(10);
      return msgs.slice(n).find((m) => m.type === 'pairFailed' || m.type === 'paired');
    },
  };
}
const wrong = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

// 1) a browser page
{
  const ws = new WebSocket(URL, { origin: 'https://evil.example' });
  const result = await new Promise((r) => {
    ws.on('open', () => r('open'));
    ws.on('unexpected-response', (_q, res) => r(`refused ${res.statusCode}`));
    ws.on('error', () => r('refused'));
  });
  check('a web page (Origin header) cannot connect', result.startsWith('refused'), result);
  ws.terminate();
}

// 2) a wrong token is never accepted
{
  const p = await phone('stranger', { token: 'made-up-token' });
  check('unknown device with a made-up token is not authenticated', p.msgs.find((m) => m.type === 'welcome')?.authed === false);
  p.ws.send(JSON.stringify({ type: 'press', pageId: 'home', index: 0 }));
  await sleep(80);
  check('  and its key presses are refused', p.msgs.some((m) => m.type === 'error' && m.code === 'unauthorized'));
  p.ws.close();
}

// 3) pairing closed (JS-Deck window not on screen)
{
  app.server.pairingOpen = false;
  const p = await phone('closed-1');
  const r = await p.pair(app.pairing.current().code);
  check('pairing closed: even the right code is refused', r?.type === 'pairFailed' && r.reason === 'closed', JSON.stringify(r));
  p.ws.close();
  app.server.pairingOpen = true;
}

// 4) guessing over many connections locks pairing
{
  const before = app.pairing.current().code;
  let last;
  let tries = 0;
  for (let conn = 0; conn < 4 && last?.reason !== 'locked'; conn++) {
    const p = await phone(`guesser-${conn}`);
    for (let i = 0; i < 4 && last?.reason !== 'locked'; i++) {
      last = await p.pair(wrong(app.pairing.current().code));
      tries++;
    }
    p.ws.close();
  }
  check(`wrong codes over several connections lock pairing (after ${tries})`, last?.reason === 'locked' && tries <= 10, JSON.stringify(last));
  check('  a new code is shown', app.pairing.current().code !== before);
  const p = await phone('legit-during-lock');
  const r = await p.pair(app.pairing.current().code);
  check('  while locked even the right code is refused', r?.reason === 'locked', JSON.stringify(r));
  p.ws.close();
  check('  lock lasts about a minute the first time', Math.abs(app.server.pairLockedUntil - Date.now() - 60_000) < 5_000);
  // the lock ends: a phone with the right code pairs again
  app.server.pairLockedUntil = Date.now() - 1;
  const q = await phone('legit-after-lock');
  const ok = await q.pair(app.pairing.current().code);
  check('after the lock the right code pairs', ok?.type === 'paired', JSON.stringify(ok));
  q.ws.close();
}

await app.stop();
fs.rmSync(dataDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : '\nSECURITY TESTS PASSED');
process.exit(failures ? 1 : 0);
