// Config safety: a bad key must not wipe every button and paired phone, and a failed write
// must leave everything as it was.
//   npm run build && node scripts/test-config.mjs
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
const { ConfigStore, defaultProfile } = require('../dist/core/config.js');

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? 'ok' : 'FAIL'} - ${label}${ok ? '' : ' ' + detail}`);
  if (!ok) failures++;
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jsdeck-config-'));
const origWarn = console.warn;
console.warn = () => {}; // the repairs log on purpose

// 1) one invalid key among good ones
{
  const dir = tmpDir();
  const profile = defaultProfile();
  profile.pages.home.keys['5'] = { title: 'bad', action: { type: 'hotkey', keys: ['a'] }, repeat: { intervalMs: 1 } };
  profile.pages.home.keys['6'] = { title: 'worse', action: { type: 'no-such-action' } };
  const devices = [{ deviceId: 'phone-1', name: 'My phone', platform: 'ios', tokenHash: 'x', pairedAt: '2026-01-01T00:00:00Z' }];
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ serverName: 'PC', profile, devices }));
  const store = new ConfigStore(dir);
  const cfg = store.get();
  check('paired phone kept', cfg.devices.length === 1 && cfg.devices[0].deviceId === 'phone-1');
  check('invalid keys removed', !cfg.profile.pages.home.keys['5'] && !cfg.profile.pages.home.keys['6']);
  check('other keys kept', cfg.profile.pages.home.keys['0']?.title === 'Copy');
  check('original kept as config.json.broken', fs.existsSync(path.join(dir, 'config.json.broken')));
  const reread = new ConfigStore(dir).get();
  check('repaired config written', !reread.profile.pages.home.keys['5'] && reread.devices.length === 1);
  fs.rmSync(dir, { recursive: true, force: true });
}

// 1b) a key outside the grid and a broken hidden key: only those go, hidden keys stay
{
  const dir = tmpDir();
  const profile = defaultProfile();
  profile.pages.home.keys['40'] = { title: 'outside', action: { type: 'none' } };
  profile.pages.home.hidden = {
    '3,6': { title: 'kept', action: { type: 'hotkey', keys: ['a'] } },
    '9,9': { title: 'bad position', action: { type: 'none' } },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ profile }));
  const cfg = new ConfigStore(dir).get();
  check('key outside the grid removed, nothing else', !cfg.profile.pages.home.keys['40'] && cfg.profile.pages.home.keys['0']?.title === 'Copy');
  check('  valid hidden key kept', cfg.profile.pages.home.hidden?.['3,6']?.title === 'kept');
  check('  hidden key with a bad position removed', !cfg.profile.pages.home.hidden?.['9,9']);
  fs.rmSync(dir, { recursive: true, force: true });
}

// 2) a profile that is broken as a whole: default buttons, but phones and name kept
{
  const dir = tmpDir();
  const devices = [{ deviceId: 'phone-2', name: 'P', platform: 'android', tokenHash: 'y', pairedAt: '2026-01-01T00:00:00Z' }];
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ serverName: 'MY-PC', profile: { pages: 'nope' }, devices }));
  const cfg = new ConfigStore(dir).get();
  check('broken profile -> default buttons', !!cfg.profile.pages.home);
  check('  phones kept', cfg.devices.length === 1 && cfg.devices[0].deviceId === 'phone-2');
  check('  PC name kept', cfg.serverName === 'MY-PC');
  fs.rmSync(dir, { recursive: true, force: true });
}

// 3) a write that fails changes nothing
{
  const dir = tmpDir();
  const store = new ConfigStore(dir);
  const before = JSON.stringify(store.get());
  let changes = 0;
  store.on('change', () => changes++);
  const file = path.join(dir, 'config.json');
  fs.rmSync(file);
  fs.mkdirSync(file); // the config path is now a folder: the rename must fail
  let threw = false;
  try {
    store.update((c) => {
      c.serverName = 'CHANGED';
    });
  } catch {
    threw = true;
  }
  check('failed write reports the error', threw);
  check('  memory unchanged', JSON.stringify(store.get()) === before);
  check('  no change event (phones not told about a change that was not saved)', changes === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.warn = origWarn;
console.log(failures ? `\n${failures} FAILED` : '\nCONFIG TESTS PASSED');
process.exit(failures ? 1 : 0);
