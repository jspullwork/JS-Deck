// End-to-end protocol test. Start the server first:
//   JSDECK_DRY_RUN=1 JSDECK_DATA_DIR=.jsdeck-test npm run headless
// then: node scripts/test-client.mjs <pairing-code> [port]
import WebSocket from 'ws';

const code = process.argv[2];
const port = Number(process.argv[3] ?? 47800);
if (!code) {
  console.error('usage: node scripts/test-client.mjs <pairing-code> [port]');
  process.exit(2);
}

function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    const w = waiters.findIndex((x) => x.type === m.type);
    if (w >= 0) waiters.splice(w, 1)[0].resolve(m);
    else inbox.push(m);
  });
  const next = (type, timeout = 3000) => {
    const i = inbox.findIndex((m) => m.type === type);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      waiters.push({ type, resolve });
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeout);
    });
  };
  const send = (m) => ws.send(JSON.stringify(m));
  const open = new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
  const closed = new Promise((r) => ws.once('close', (c) => r(c)));
  return { ws, next, send, open, closed };
}

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT: ' + msg);
  console.log('  ok -', msg);
}

const hello = (token) => ({ type: 'hello', v: 1, deviceId: 'test-device-1', deviceName: 'Test Phone', platform: 'test', token });

// 1) Unpaired: unauthorized press is rejected, wrong code fails, right code pairs.
let c = connect();
await c.open;
c.send(hello());
let welcome = await c.next('welcome');
assert(welcome.authed === false, 'new device is not authed');
c.send({ type: 'press', pageId: 'home', index: 0 });
assert((await c.next('error')).code === 'unauthorized', 'press before pairing is rejected');
c.send({ type: 'pair', code: code === '000000' ? '111111' : '000000' });
assert((await c.next('pairFailed')).reason === 'badCode', 'wrong code is rejected');
c.send({ type: 'pair', code });
const { token } = await c.next('paired');
assert(typeof token === 'string' && token.length > 20, 'pairing returns token');
let layout = await c.next('layout');
assert(layout.pageId === 'home' && layout.rows === 3 && layout.cols === 5, 'home layout received');
assert(layout.keys.some((k) => k.kind === 'page'), 'layout carries key kinds');
c.ws.close();
await c.closed;

// 2) Reconnect with the token, press keys, navigate.
c = connect();
await c.open;
c.send(hello(token));
welcome = await c.next('welcome');
assert(welcome.authed === true, 'token authenticates on reconnect');
layout = await c.next('layout');

c.send({ type: 'press', pageId: 'home', index: 0 });
let r = await c.next('keyResult');
assert(r.ok === true && r.index === 0, 'hotkey key press succeeds');

c.send({ type: 'press', pageId: 'home', index: 9 });
r = await c.next('keyResult');
assert(r.ok === true, 'text key press succeeds');

c.send({ type: 'press', pageId: 'home', index: 4 });
layout = await c.next('layout');
assert(layout.pageId === 'media' && layout.canGoBack === true, 'folder key navigates to media page');
await c.next('keyResult');

c.send({ type: 'press', pageId: 'home', index: 0 });
layout = await c.next('layout');
assert(layout.pageId === 'media', 'stale press is ignored and current layout re-sent');

c.send({ type: 'press', pageId: 'media', index: 0 });
layout = await c.next('layout');
assert(layout.pageId === 'home' && layout.canGoBack === false, 'back key returns home');
await c.next('keyResult');

c.send({ type: 'ping', t: 42 });
assert((await c.next('pong')).t === 42, 'ping/pong works');

// 3) A second connection for the same device replaces the first.
const c2 = connect();
await c2.open;
c2.send(hello(token));
assert((await c2.next('welcome')).authed, 'second connection authed');
const closeCode = await c.closed;
assert(closeCode === 4005, 'older connection closed as replaced');

// 4) Bad token is not authed.
const c3 = connect();
await c3.open;
c3.send(hello('not-the-token'));
assert((await c3.next('welcome')).authed === false, 'bad token is not authed');

c2.ws.close();
c3.ws.close();

const info = await fetch(`http://127.0.0.1:${port}/info`).then((r) => r.json());
assert(info.app === 'jsdeck' && info.v === 1, '/info endpoint responds');

console.log('\nALL TESTS PASSED');
process.exit(0);
