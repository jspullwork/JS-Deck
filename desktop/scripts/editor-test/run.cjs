// Editor tests in a real Electron window, driven with real mouse / keyboard input through the
// DevTools protocol: drag to swap keys, copy / paste / undo, default icons.
//   npm run build && npm run test:editor
// The editor runs against a stand-in for the main process (no server, no real PC actions).
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const DESKTOP = path.resolve(__dirname, '..', '..');
const { defaultProfile, validateProfile } = require(path.join(DESKTOP, 'dist', 'core', 'config.js'));

let failures = 0;
const fail = (msg) => {
  failures++;
  console.log('  ✗ ' + msg);
};
process.on('uncaughtException', (e) => {
  console.log('테스트 오류: ' + (e?.stack ?? e));
  app.exit(1);
});
process.on('unhandledRejection', (e) => {
  console.log('테스트 오류: ' + (e?.stack ?? e));
  app.exit(1);
});
setTimeout(() => {
  console.log('전체 시간 초과');
  app.exit(1);
}, 180_000).unref();

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let saved = null; // the profile as last saved by the editor
ipcMain.handle('state:get', () => ({
  profile: saved, port: 1, serverName: 'TEST', addresses: [], devices: [], sessions: [], platform: 'win32', settings: {},
  pairing: { qr: '', code: '000000', expiresAt: Date.now() + 1e6 },
}));
ipcMain.handle('profile:save', (_e, p) => {
  // Same check as the real app: the PC would refuse a profile that doesn't pass.
  try {
    validateProfile(p);
  } catch (e) {
    fail('저장된 프로필이 검사를 통과하지 못함: ' + e.message);
  }
  saved = p;
});

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1534, height: 988, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  const js = (code) => win.webContents.executeJavaScript(code);

  /** Fresh editor on `profile`. */
  async function open(profile) {
    saved = profile;
    await win.loadFile(path.join(DESKTOP, 'renderer', 'index.html'));
    await sleep(500);
    await dbg.sendCommand('Input.setInterceptDrags', { enabled: true });
  }
  const check = (label, actual, expected) => {
    if (JSON.stringify(actual) === JSON.stringify(expected)) console.log('  ✓ ' + label);
    else fail(`${label} (기대 ${JSON.stringify(expected)}, 실제 ${JSON.stringify(actual)})`);
  };
  const center = (sel) =>
    js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const keyCenter = (i) => center(`#grid .key:nth-child(${i + 1})`);
  const title = (i, page = 'home') => js(`draft.pages['${page}'].keys[${i}]?.title ?? '(빈칸)'`);
  const mouse = (type, p, extra = {}) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...extra });
  async function click(i, { shift = false, right = false } = {}) {
    const p = await keyCenter(i);
    const button = right ? 'right' : 'left';
    const modifiers = shift ? 8 : 0;
    await mouse('mouseMoved', p);
    await mouse('mousePressed', p, { button, clickCount: 1, modifiers });
    await mouse('mouseReleased', p, { button, clickCount: 1, modifiers });
    await sleep(100);
  }
  async function key(k, { ctrl = true, shift = false } = {}) {
    const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
    const base = { key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), modifiers };
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(100);
  }
  /** A real mouse drag from `from` to `to`; `files` adds files to the drag like Windows does for pictures. */
  async function drag(from, to, { files } = {}) {
    let data = null;
    const onMsg = (_e, method, params) => {
      if (method === 'Input.dragIntercepted') data = params.data;
    };
    dbg.on('message', onMsg);
    await mouse('mouseMoved', from);
    await mouse('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 });
    for (let s = 1; s <= 10 && !data; s++) {
      await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * s) / 10, y: from.y + ((to.y - from.y) * s) / 10 }, { button: 'left', buttons: 1 });
      await sleep(30);
    }
    dbg.removeListener('message', onMsg);
    if (data) {
      if (files) data = { ...data, files };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await dbg.sendCommand('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data });
    }
    await mouse('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 });
    await sleep(150);
    return !!data;
  }

  // ---------------------------------------------------------------- drag to swap
  console.log('드래그로 키 교체');
  {
    const p = defaultProfile();
    p.pages.home.keys[0].image = PNG; // a picture key, like a dropped app icon
    delete p.pages.home.keys[0].icon;
    await open(p);
    const order = () => js(`[0,1,2,3].map(i => draft.pages.home.keys[i]?.title ?? '(빈칸)')`);
    await drag(await center('#grid .key:nth-child(1) img'), await keyCenter(2));
    check('그림 위를 잡고 끌기', await order(), ['Undo', 'Paste', 'Copy', 'Browser']);
    await drag(await center('#grid .key:nth-child(2) .icon'), await keyCenter(3));
    check('아이콘 위를 잡고 끌기', await order(), ['Undo', 'Browser', 'Copy', 'Paste']);
    await drag(await center('#grid .key:nth-child(2) .title'), await keyCenter(0));
    check('제목 글자를 잡고 끌기', await order(), ['Browser', 'Undo', 'Copy', 'Paste']);
    const gap = await js(`(() => { const a = document.querySelectorAll('#grid .key')[2].getBoundingClientRect(); return { x: a.right + 5, y: a.top + a.height / 2 }; })()`);
    await drag(await keyCenter(0), gap);
    check('키 사이 틈에 놓으면 가장 가까운 키와 교체', await order(), ['Copy', 'Undo', 'Browser', 'Paste']);
    await drag(await keyCenter(2), await keyCenter(1), { files: [__filename] });
    check('파일이 함께 실린 드래그(Windows 그림 드래그)도 교체', await order(), ['Copy', 'Browser', 'Undo', 'Paste']);
    await drag(await keyCenter(11), await keyCenter(1));
    check('빈 칸을 키 위로 끌기', await order(), ['Copy', '(빈칸)', 'Undo', 'Paste']);
    const c = await keyCenter(12);
    const fileDrop = { items: [], files: [__filename], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await dbg.sendCommand('Input.dispatchDragEvent', { type, x: c.x, y: c.y, data: fileDrop });
    await sleep(200);
    check('탐색기에서 파일을 놓으면 그 칸에 등록', await js(`draft.pages.home.keys[12]?.action?.type`), 'open');
  }

  // ---------------------------------------------------------------- copy / paste / undo
  console.log('복사 · 붙여넣기 · 되돌리기');
  {
    await open(defaultProfile());
    const savedTitle = async (i) => {
      await sleep(450);
      return saved.pages.home.keys[i]?.title ?? '(빈칸)';
    };
    await click(0); await key('c');
    await click(3); await key('v');
    check('설정 있는 키에 붙여넣기', [await title(3), await js(`draft.pages.home.keys[3].action.type`)], ['Copy', 'hotkey']);
    check('PC에 저장됨', await savedTitle(3), 'Copy');
    await key('z');
    check('Ctrl+Z 되돌리기', await title(3), 'Browser');
    check('되돌린 상태가 저장됨', await savedTitle(3), 'Browser');
    await key('y');
    check('Ctrl+Y 다시 실행', await title(3), 'Copy');
    await key('z');
    await key('z', { shift: true });
    check('Ctrl+Shift+Z 다시 실행', await title(3), 'Copy');
    await key('z');
    await click(12); await key('v');
    check('빈 칸에 붙여넣기', await title(12), 'Copy');
    await click(10); await click(11, { shift: true }); await click(13, { shift: true });
    await key('v');
    check('Shift로 고른 3칸에 한 번에', [await title(10), await title(11), await title(13)], ['Copy', 'Copy', 'Copy']);
    await key('z');
    check('되돌리기 한 번에 3칸 모두', [await title(10), await title(11), await title(13), await title(12)], ['(빈칸)', '(빈칸)', '(빈칸)', 'Copy']);
    await click(1);
    await js(`$('f-title').focus()`);
    for (const ch of 'ABC') {
      await dbg.sendCommand('Input.insertText', { text: ch });
      await sleep(60);
    }
    await js(`document.activeElement.blur()`);
    await key('z');
    check('이어서 입력한 제목은 한 번에 되돌림', await title(1), 'Paste');
    await click(4); await key('c');
    await click(2); await js(`$('f-title').focus(); $('f-title').select()`);
    await key('c');
    await js(`document.activeElement.blur()`);
    await click(14); await key('v');
    check('글 입력 중 Ctrl+C는 키 복사가 아님', await title(14), 'Media');
    await click(14, { right: true });
    check('우클릭 메뉴', await js(`[...document.querySelectorAll('#key-menu button')].map(b => b.textContent.split('  ')[0])`), ['복사', '붙여넣기', '비우기']);
    await js(`[...document.querySelectorAll('#key-menu button')].find(b => b.textContent.startsWith('비우기')).click()`);
    await sleep(100);
    check('우클릭 → 비우기', await title(14), '(빈칸)');
    await key('z');
    check('비우기 되돌리기', await title(14), 'Media');
    await js(`showPage('page2')`);
    await key('z');
    check('되돌리면 바뀐 페이지로 이동', await js('pageId'), 'home');
    await js(`swapKeys(0, 1)`);
    await key('z');
    check('교체 되돌리기', [await title(0), await title(1)], ['Copy', 'Paste']);
  }

  // ---------------------------------------------------------------- default icons
  console.log('동작에 맞는 기본 아이콘');
  {
    const p = defaultProfile();
    p.pages.home.keys[13] = { title: '그림 키', image: PNG, color: '#262a33', action: { type: 'none' } };
    await open(p);
    const select = (i) => js(`selected = ${i}; multi.clear(); renderGrid(); renderEditor();`);
    const action = (v) => js(`$('f-action').value = '${v}'; $('f-action').dispatchEvent(new Event('change'));`);
    const field = (id, v) => js(`$('${id}').value = ${JSON.stringify(v)}; $('${id}').dispatchEvent(new Event('input', { bubbles: true }));`);
    const icon = (i = 12) => js(`draft.pages.home.keys[${i}]?.icon ?? ''`);
    await select(12);
    await action('hotkey'); await field('f-hotkey', 'ctrl+c');
    check('Ctrl+C', await icon(), '📋');
    await field('f-hotkey', 'ctrl+v');
    check('Ctrl+V로 바꾸면 따라 바뀜', await icon(), '📥');
    await field('f-hotkey', 'Win + Shift + S');
    check('Win+Shift+S', await icon(), '📸');
    for (const [combo, want] of [['numpadadd', '➕'], ['numpad7', '7️⃣'], ['ctrl+numpadsubtract', '➖'], ['num0', '0️⃣'], ['numpaddecimal', '•']]) {
      await field('f-hotkey', combo);
      check(`숫자패드 ${combo}`, await icon(), want);
    }
    await field('f-hotkey', 'ctrl+alt+k');
    check('모르는 조합', await icon(), '⌨️');
    await field('f-icon', '⭐'); await field('f-hotkey', 'ctrl+c');
    check('직접 넣은 아이콘은 그대로', await icon(), '⭐');
    await field('f-icon', '');
    check('아이콘을 비우면 비운 채로', await icon(), '');
    await action('media');
    check('미디어', await icon(), '⏯️');
    await field('f-media', 'mute');
    check('음소거', await icon(), '🔇');
    await action('open');
    for (const [target, want] of [['https://www.youtube.com', '🌐'], ['D:\\문서\\보고서.pdf', '📕'], ['C:\\Users\\Public\\', '📁'], ['ms-settings:sound', '⚙️'], ['"C:\\Program Files\\App\\app.exe" --start', '🚀']]) {
      await field('f-target', target);
      check(`열기 ${target}`, await icon(), want);
    }
    await action('text'); await field('f-text', '안녕');
    check('텍스트', await icon(), '💬');
    await action('multi');
    check('멀티 액션', await icon(), '🧩');
    await action('none');
    check('없음이면 자동 아이콘 제거', await icon(), '');
    await action('live:clock');
    check('실시간 키는 아이콘 없음', await icon(), '');
    await select(13);
    await action('hotkey'); await field('f-hotkey', 'ctrl+s');
    check('그림이 있는 키는 그대로', await js(`(draft.pages.home.keys[13].icon ?? '') + '|' + !!draft.pages.home.keys[13].image`), '|true');
    await select(9);
    await field('f-text', '다른 인사');
    check('직접 고른 아이콘(👋)은 그대로', await icon(9), '👋');
  }

  // ---------------------------------------------------------------- grid size
  console.log('행·열 바꾸기');
  {
    await open(defaultProfile());
    const all = () => js(`Array.from({ length: cellCount() }, (_, i) => draft.pages.home.keys[i]?.title ?? '')`);
    const original = await all(); // 3 x 5
    const setGrid = async (rows, cols) => {
      await js(`$('rows').value = ${rows}; $('cols').value = ${cols}; $('rows').dispatchEvent(new Event('change'));`);
      await sleep(100);
    };
    const at = (r, c) => js(`draft.pages.home.keys[${r} * pageSize().cols + ${c}]?.title ?? ''`);
    await setGrid(3, 4);
    check('열을 줄여도 키가 제 행·열에 그대로 (2행 1열)', await at(1, 0), original[5]);
    check('  3행 4열', await at(2, 3), original[13]);
    const expectHidden = ['0,4', '1,4', '2,4'].filter((pos) => {
      const [r, c] = pos.split(',').map(Number);
      return original[r * 5 + c] !== '';
    });
    check('  밖으로 나간 키는 숨겨 둠', await js(`Object.keys(draft.pages.home.hidden ?? {}).sort()`), expectHidden);
    await setGrid(2, 4);
    check('행도 줄이기', await at(1, 3), original[8]);
    await setGrid(3, 5);
    check('다시 3 x 5로 늘리면 15칸 모두 원래대로', await all(), original);
    check('  숨긴 키 목록 비워짐', await js(`draft.pages.home.hidden === undefined`), true);
    await setGrid(2, 3);
    await key('z');
    check('줄인 것을 되돌리기(Ctrl+Z)', [await js('pageSize().rows'), await js('pageSize().cols'), JSON.stringify(await all())], [3, 5, JSON.stringify(original)]);
    await setGrid(2, 2);
    await sleep(450);
    check('PC에 저장된 프로필에도 숨긴 키가 남음', Object.keys(saved.pages.home.hidden ?? {}).length > 0, true);
    // every page has its own grid
    await js(`showPage('page2')`);
    await sleep(100);
    const page2Before = await js(`JSON.stringify(pageSize('page2'))`);
    check('다른 페이지는 홈의 크기를 따라가지 않음', page2Before !== JSON.stringify({ rows: 2, cols: 2 }), true);
    await setGrid(2, 6);
    check('2페이지만 2 x 6', [await js(`JSON.stringify(pageSize('page2'))`), await js(`JSON.stringify(pageSize('home'))`)], [JSON.stringify({ rows: 2, cols: 6 }), JSON.stringify({ rows: 2, cols: 2 })]);
    check('  편집기 격자도 2 x 6', await js(`document.querySelectorAll('#grid .key').length`), 12);
    await js(`showPage('home')`);
    await sleep(100);
    check('  홈으로 돌아가면 홈 크기(2 x 2)', [await js(`$('rows').value`), await js(`$('cols').value`), await js(`document.querySelectorAll('#grid .key').length`)], ['2', '2', 4]);
  }

  console.log(failures ? `\n실패 ${failures}개` : '\n편집기 테스트 모두 통과');
  app.exit(failures ? 1 : 0);
});
