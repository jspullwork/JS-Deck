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
const settings = await c.next('settings');
assert(settings.screenTimeoutMinutes === 5, 'phone settings (screen timeout 5 min) sent after pairing');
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

// Repeat while held: volume keys advertise their interval and don't wait for a long press.
const v7 = layout.keys.find((k) => k.index === 7);
assert(v7.repeatMs === 150 && !v7.hasLong, 'volume key repeats every 150 ms while held');

// Long press: key 2 (Undo) has a long action (Redo); layout advertises it.
assert(layout.keys.find((k) => k.index === 2)?.hasLong === true, 'layout marks keys with a long-press action');
c.send({ type: 'press', pageId: 'home', index: 2, long: true });
r = await c.next('keyResult');
assert(r.ok && r.index === 2, 'long press runs the long action');

// Toggle: key 5 (재생 ▶ / 일시정지 ⏸) flips state on every press and the layout is re-sent.
let k5 = layout.keys.find((k) => k.index === 5);
assert(k5.toggled === false && k5.icon === '▶️', 'toggle key starts in state 1');
c.send({ type: 'press', pageId: 'home', index: 5 });
r = await c.next('keyResult');
layout = await c.next('layout');
k5 = layout.keys.find((k) => k.index === 5);
assert(r.ok && k5.toggled === true && k5.icon === '⏸️' && k5.title === '일시정지', 'toggle press switches to state 2');
c.send({ type: 'press', pageId: 'home', index: 5 });
await c.next('keyResult');
layout = await c.next('layout');
assert(layout.keys.find((k) => k.index === 5).toggled === false, 'second press switches back');

// Speaker key (8) shows the real audio state (a fake device in dry-run); pressing mutes.
let spk = layout.keys.find((k) => k.index === 8);
assert(spk.icon !== '🔇' && /%$/.test(spk.title), `speaker key shows the volume (${spk.icon} ${spk.title})`);
c.send({ type: 'press', pageId: 'home', index: 8 });
await c.next('keyResult');
let su = await c.next('keys', 3000);
while (!su.keys.some((k) => k.index === 8)) su = await c.next('keys', 3000);
spk = su.keys.find((k) => k.index === 8);
assert(spk.icon === '🔇' && spk.color === '#8a2d2d', 'pressing the speaker key mutes, and the key turns red right away');
c.send({ type: 'press', pageId: 'home', index: 8 });
await c.next('keyResult');
su = await c.next('keys', 3000);
while (!su.keys.some((k) => k.index === 8)) su = await c.next('keys', 3000);
assert(su.keys.find((k) => k.index === 8).icon !== '🔇', 'pressing again unmutes');

// Pages: home is page 1 of 2; navigate moves between top-level pages.
assert(layout.pageIndex === 0 && layout.pageCount === 2, 'layout reports page position');
c.send({ type: 'navigate', dir: 'next' });
layout = await c.next('layout');
assert(layout.pageId === 'page2' && layout.pageIndex === 1 && layout.canGoBack === false, 'navigate next shows page 2');
c.send({ type: 'navigate', dir: 'next' });
layout = await c.next('layout');
assert(layout.pageId === 'home' && layout.pageIndex === 0, 'next on the last page wraps to page 1');
c.send({ type: 'navigate', dir: 'prev' });
layout = await c.next('layout');
assert(layout.pageId === 'page2' && layout.pageIndex === 1, 'prev on page 1 wraps to the last page');
// Live keys on page 2: clock / timer / stopwatch / CPU / memory.
const lk = (i) => layout.keys.find((k) => k.index === i);
assert(/^\d{2}:\d{2}$/.test(lk(2).icon), `clock shows HH:mm (${lk(2).icon})`);
assert(lk(3).icon === '05:00' && lk(3).progress === 1 && lk(3).hasLong === true, 'timer shows 05:00, full bar, long press = reset');
const sys = lk(5).meters;
assert(
  Array.isArray(sys) && sys.map((m) => m.label).join() === 'CPU,MEM,GPU' && sys[0].value >= 0 && sys[1].value > 0,
  `system key shows CPU/MEM/GPU in one key (${lk(5).title})`,
);
c.send({ type: 'press', pageId: 'page2', index: 4 }); // start stopwatch
await c.next('keyResult');
let upd = await c.next('keys', 4000);
while (!upd.keys.some((k) => k.index === 4 && k.icon !== '00:00:00')) upd = await c.next('keys', 4000);
const sw = upd.keys.find((k) => k.index === 4);
assert(/^\d{2}:\d{2}:\d{2}$/.test(sw.icon) && sw.stopwatch?.running === true && sw.stopwatch.elapsedMs > 0,
  `stopwatch sends mm:ss:cc and its running state for the phone (${sw.icon})`);
assert(upd.pageId === 'page2', 'live updates arrive as partial "keys" messages');
c.send({ type: 'press', pageId: 'page2', index: 4 }); // pause
await c.next('keyResult');
upd = await c.next('keys', 4000);
assert(upd.keys.find((k) => k.index === 4)?.title === '일시정지', 'stopwatch pauses');
c.send({ type: 'press', pageId: 'page2', index: 4, long: true }); // reset
await c.next('keyResult');
upd = await c.next('keys', 4000);
assert(upd.keys.find((k) => k.index === 4)?.icon === '00:00:00', 'long press resets the stopwatch');

c.send({ type: 'press', pageId: 'page2', index: 0 }); // "이전 페이지" key
layout = await c.next('layout');
assert(layout.pageId === 'home' && layout.pageIndex === 0, 'pagePrev key returns to page 1');
await c.next('keyResult');
c.send({ type: 'press', pageId: 'home', index: 4 }); // Media folder
layout = await c.next('layout');
assert(layout.pageId === 'media' && layout.pageIndex === undefined, 'folders are not numbered pages');
await c.next('keyResult');
c.send({ type: 'navigate', dir: 'next' });
layout = await c.next('layout');
assert(layout.pageId === 'page2', 'navigate from inside a folder moves relative to its root page');
c.send({ type: 'navigate', dir: 'prev' });
layout = await c.next('layout');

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
