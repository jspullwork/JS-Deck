// Profile editor + pairing UI. Talks to the main process via window.jsdeck (see src/preload.ts).
'use strict';

const api = window.jsdeck;
const $ = (id) => document.getElementById(id);

let state = null; // last snapshot from main
let draft = null; // editable copy of the profile
let pageId = null;
let selected = null; // selected key index
let saveTimer = null;
let savePending = false;

const DEFAULT_KEY = () => ({ title: '', icon: '', color: '#262a33', textColor: '#ffffff', action: { type: 'none' } });
const KIND_BADGE = { page: '📁', back: '↩', multi: '⛓' };

// ---------------- state sync ----------------

async function init() {
  applyState(await api.getState());
  api.onState(applyState);
  setInterval(renderExpiry, 1000);
}

function applyState(s) {
  state = s;
  if (!savePending) {
    draft = structuredClone(s.profile);
    if (!pageId || !draft.pages[pageId]) pageId = draft.homePageId;
    if (selected !== null && selected >= draft.rows * draft.cols) selected = null;
    renderAll();
  }
  renderSidebar();
}

function scheduleSave() {
  savePending = true;
  $('save-status').textContent = '저장 중…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await api.saveProfile(draft);
      $('save-status').textContent = '저장됨';
    } catch (e) {
      $('save-status').textContent = '저장 실패: ' + cleanErr(e);
    } finally {
      savePending = false;
    }
  }, 300);
}

const cleanErr = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------------- sidebar ----------------

function renderSidebar() {
  $('server-status').textContent = `실행 중 · 포트 ${state.port}`;
  $('qr').src = state.pairing.qr;
  $('pair-code').textContent = state.pairing.code.replace(/(\d{3})(\d{3})/, '$1 $2');
  if (document.activeElement !== $('server-name')) $('server-name').value = state.serverName;
  $('addresses').textContent = state.addresses.length ? state.addresses.map((a) => `${a}:${state.port}`).join('\n') : '네트워크 없음';
  renderExpiry();

  $('set-autostart').checked = !!state.settings?.openAtLogin;
  $('set-autostart-label').textContent =
    state.platform === 'win32' ? 'Windows 시작 시 자동 실행' : state.platform === 'darwin' ? '로그인 시 자동 실행' : '시작 시 자동 실행';
  $('set-autostart-note').hidden = !!state.settings?.openAtLoginAvailable;

  const list = $('devices');
  list.replaceChildren();
  if (state.devices.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '아직 등록된 기기가 없습니다';
    list.append(li);
  }
  const online = new Set(state.sessions.map((s) => s.deviceId));
  for (const d of state.devices) {
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = 'dot' + (online.has(d.deviceId) ? ' on' : '');
    dot.title = online.has(d.deviceId) ? '연결됨' : '오프라인';
    const name = document.createElement('div');
    name.className = 'grow';
    name.innerHTML = `<div></div><div class="muted small"></div>`;
    name.children[0].textContent = d.name;
    name.children[1].textContent = `${d.platform || '?'} · ${online.has(d.deviceId) ? '연결됨' : '오프라인'}`;
    const rm = document.createElement('button');
    rm.className = 'link danger';
    rm.textContent = '제거';
    rm.onclick = () => api.revokeDevice(d.deviceId);
    li.append(dot, name, rm);
    list.append(li);
  }
}

function renderExpiry() {
  if (!state) return;
  const sec = Math.max(0, Math.round((state.pairing.expiresAt - Date.now()) / 1000));
  $('pair-expiry').textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} 후 만료`;
}

$('rotate-code').onclick = () => api.rotatePairing();
$('set-autostart').onchange = (e) => api.setOpenAtLogin(e.target.checked);
$('server-name').addEventListener('change', async (e) => {
  try {
    await api.renameServer(e.target.value);
  } catch (err) {
    e.target.value = state.serverName;
  }
});

// ---------------- pages / grid ----------------

function renderAll() {
  renderToolbar();
  renderGrid();
  renderEditor();
}

function renderToolbar() {
  const sel = $('page-select');
  sel.replaceChildren(
    ...Object.values(draft.pages).map((p) => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.id === draft.homePageId ? `${p.name} (홈)` : p.name;
      return o;
    }),
  );
  sel.value = pageId;
  $('page-delete').disabled = pageId === draft.homePageId;
  $('rows').value = draft.rows;
  $('cols').value = draft.cols;
}

function keyElement(k, index) {
  const el = document.createElement('div');
  el.className = 'key' + (k ? '' : ' empty');
  if (!k) return el;
  el.style.background = k.color || '#262a33';
  if (k.image) {
    const img = document.createElement('img');
    img.src = k.image;
    el.append(img);
  }
  const icon = document.createElement('div');
  icon.className = 'icon';
  icon.textContent = k.icon || '';
  const title = document.createElement('div');
  title.className = 'title' + (k.image ? ' over-image' : '');
  title.style.color = k.textColor || '#ffffff';
  title.textContent = k.title || '';
  el.append(icon, title);
  const badge = KIND_BADGE[k.action?.type];
  if (badge) {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = badge;
    el.append(b);
  }
  return el;
}

function renderGrid() {
  const grid = $('grid');
  // Fit keys to the available area: grid padding 2*18, gaps 12, wrap padding 2*24.
  const wrap = document.querySelector('.deck-wrap');
  const byW = (wrap.clientWidth - 48 - 36 - 12 * (draft.cols - 1)) / draft.cols;
  const byH = (wrap.clientHeight - 48 - 36 - 60 - 12 * (draft.rows - 1)) / draft.rows;
  const size = Math.max(48, Math.min(96, Math.floor(Math.min(byW, byH))));
  grid.style.setProperty('--key', `${size}px`);
  grid.style.gridTemplateColumns = `repeat(${draft.cols}, var(--key))`;
  grid.replaceChildren();
  const page = draft.pages[pageId];
  for (let i = 0; i < draft.rows * draft.cols; i++) {
    const el = keyElement(page.keys[i], i);
    if (i === selected) el.classList.add('selected');
    el.onclick = () => {
      selected = i;
      renderGrid();
      renderEditor();
    };
    el.draggable = true;
    el.ondragstart = (e) => e.dataTransfer.setData('application/x-jsdeck-key', String(i));
    el.ondragover = (e) => {
      e.preventDefault();
      el.classList.add('dragover');
    };
    el.ondragleave = () => el.classList.remove('dragover');
    el.ondrop = (e) => {
      e.preventDefault();
      el.classList.remove('dragover');
      // 1) a file / app / shortcut from Explorer or Finder
      const file = e.dataTransfer.files?.[0];
      if (file) {
        dropFile(i, api.pathForFile(file));
        return;
      }
      // 2) a URL dragged from a browser
      const uri = (e.dataTransfer.getData('text/uri-list') || '').split('\n').find((l) => l && !l.startsWith('#'));
      if (uri && /^https?:\/\//i.test(uri.trim())) {
        dropUrl(i, uri.trim());
        return;
      }
      // 3) another key: swap positions
      const from = Number(e.dataTransfer.getData('application/x-jsdeck-key'));
      if (Number.isInteger(from) && from !== i) swapKeys(from, i);
    };
    grid.append(el);
  }
}

/**
 * Applies { target, title, image? } to key `index` as an "open" action.
 * `onPage` is the page the user dropped on (icon extraction is async; they may have switched pages).
 */
function applyOpenKey(index, info, onPage = pageId) {
  const page = draft.pages[onPage];
  if (!page) return;
  const keys = page.keys;
  const k = keys[index] ?? DEFAULT_KEY();
  k.action = { type: 'open', target: info.target };
  k.title = info.title;
  if (info.image) {
    k.image = info.image;
    k.icon = '';
  }
  if (!k.icon && !k.image && /^https?:/i.test(info.target)) k.icon = '🌐';
  keys[index] = k;
  if (onPage === pageId) selected = index;
  renderGrid();
  renderEditor();
  scheduleSave();
}

async function dropFile(index, filePath) {
  if (!filePath) return;
  const onPage = pageId;
  try {
    applyOpenKey(index, await api.describeFile(filePath), onPage);
  } catch (e) {
    $('save-status').textContent = '등록 실패: ' + cleanErr(e);
  }
}

async function dropUrl(index, url) {
  const onPage = pageId;
  const info = await api.describeUrl(url);
  applyOpenKey(index, { ...info, image: undefined }, onPage);
}

// Dropping a file outside a key must not navigate the window to that file.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

function swapKeys(a, b) {
  const keys = draft.pages[pageId].keys;
  const ka = keys[a];
  const kb = keys[b];
  delete keys[a];
  delete keys[b];
  if (ka) keys[b] = ka;
  if (kb) keys[a] = kb;
  if (selected === a) selected = b;
  else if (selected === b) selected = a;
  renderGrid();
  renderEditor();
  scheduleSave();
}

$('page-select').onchange = (e) => {
  pageId = e.target.value;
  selected = null;
  renderAll();
};

function newPageId(name) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page';
  let id = base;
  for (let n = 2; draft.pages[id]; n++) id = `${base}-${n}`;
  return id;
}

/** Creates a folder page with a Back key in slot 0. */
function addPage(name) {
  const id = newPageId(name);
  draft.pages[id] = {
    id,
    name,
    keys: { 0: { title: 'Back', icon: '⬅️', color: '#555c66', textColor: '#ffffff', action: { type: 'back' } } },
  };
  return id;
}

// window.prompt() is not available in Electron, so use a tiny inline dialog.
function ask(message, initial = '') {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `<form method="dialog"><label></label><input /><div class="row gap" style="margin-top:10px"><span class="spacer"></span><button value="cancel">취소</button><button value="ok">확인</button></div></form>`;
    dlg.querySelector('label').textContent = message;
    const input = dlg.querySelector('input');
    input.value = initial;
    dlg.style.cssText = 'background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:10px;min-width:320px';
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok' ? input.value.trim() : null);
      dlg.remove();
    });
    dlg.showModal();
    input.select();
  });
}

$('page-add').onclick = async () => {
  const name = await ask('새 페이지 이름', '새 페이지');
  if (!name) return;
  pageId = addPage(name);
  selected = null;
  renderAll();
  scheduleSave();
};

$('page-rename').onclick = async () => {
  const name = await ask('페이지 이름', draft.pages[pageId].name);
  if (!name) return;
  draft.pages[pageId].name = name;
  renderToolbar();
  scheduleSave();
};

$('page-delete').onclick = () => {
  if (pageId === draft.homePageId) return;
  delete draft.pages[pageId];
  // Folder keys pointing at the deleted page become empty actions.
  for (const p of Object.values(draft.pages)) {
    for (const k of Object.values(p.keys)) {
      if (k.action.type === 'page' && k.action.pageId === pageId) k.action = { type: 'none' };
    }
  }
  pageId = draft.homePageId;
  selected = null;
  renderAll();
  scheduleSave();
};

function onGridSize() {
  const rows = Math.min(8, Math.max(1, Number($('rows').value) || 1));
  const cols = Math.min(8, Math.max(1, Number($('cols').value) || 1));
  const total = rows * cols;
  const overflow = Object.values(draft.pages).some((p) => Object.keys(p.keys).some((i) => Number(i) >= total));
  for (const p of Object.values(draft.pages)) {
    for (const i of Object.keys(p.keys)) if (Number(i) >= total) delete p.keys[i];
  }
  draft.rows = rows;
  draft.cols = cols;
  if (selected !== null && selected >= total) selected = null;
  renderAll();
  scheduleSave();
  if (overflow) $('save-status').textContent = '격자를 줄여 범위를 벗어난 키가 삭제되었습니다';
}
$('rows').onchange = onGridSize;
$('cols').onchange = onGridSize;

// ---------------- key editor ----------------

const form = $('editor-form');

function currentKey() {
  return selected === null ? null : draft.pages[pageId].keys[selected] ?? null;
}

function ensureKey() {
  const keys = draft.pages[pageId].keys;
  if (!keys[selected]) keys[selected] = DEFAULT_KEY();
  return keys[selected];
}

function renderEditor() {
  $('editor-empty').hidden = selected !== null;
  form.hidden = selected === null;
  if (selected === null) return;
  const k = currentKey() ?? DEFAULT_KEY();
  const row = Math.floor(selected / draft.cols) + 1;
  const col = (selected % draft.cols) + 1;
  $('editor-title').textContent = `키 (${row}행 ${col}열)`;
  $('f-title').value = k.title ?? '';
  $('f-icon').value = k.icon ?? '';
  $('f-color').value = k.color ?? '#262a33';
  $('f-textcolor').value = k.textColor ?? '#ffffff';
  $('f-image-clear').hidden = !k.image;
  const a = k.action ?? { type: 'none' };
  $('f-action').value = a.type;
  $('f-hotkey').value = a.type === 'hotkey' ? a.keys.join('+') : '';
  $('f-text').value = a.type === 'text' ? a.text : '';
  $('f-text-method').value = a.type === 'text' ? a.method ?? 'paste' : 'paste';
  $('f-target').value = a.type === 'open' ? a.target : '';
  $('f-media').value = a.type === 'media' ? a.command : 'playpause';
  multiSteps = a.type === 'multi' ? normalizeSteps(a) : [];
  renderSteps();
  const pageSel = $('f-page');
  pageSel.replaceChildren(
    ...Object.values(draft.pages)
      .filter((p) => p.id !== pageId)
      .map((p) => {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.name;
        return o;
      }),
  );
  if (a.type === 'page') pageSel.value = a.pageId;
  showActionFields(a.type);
  $('f-error').textContent = '';
  renderPreview();
}

function renderPreview() {
  const old = $('key-preview');
  const el = keyElement(currentKey() ?? DEFAULT_KEY(), selected);
  el.id = 'key-preview';
  el.classList.add('preview');
  old.replaceWith(el);
}

function showActionFields(type) {
  for (const el of form.querySelectorAll('[data-for]')) el.hidden = el.dataset.for !== type;
}

/** Reads the action fields back into a KeyAction. Throws with a user-facing message. */
function readAction(type) {
  switch (type) {
    case 'none':
    case 'back':
      return { type };
    case 'hotkey': {
      const keys = $('f-hotkey').value.split('+').map((s) => s.trim()).filter(Boolean);
      if (!keys.length) throw new Error('키 조합을 입력하세요');
      return { type, keys };
    }
    case 'text':
      return { type, text: $('f-text').value, method: $('f-text-method').value };
    case 'open':
      return { type, target: $('f-target').value.trim() };
    case 'media':
      return { type, command: $('f-media').value };
    case 'page':
      if (!$('f-page').value) throw new Error('이동할 페이지가 없습니다. 새 폴더 페이지를 만드세요');
      return { type, pageId: $('f-page').value };
    case 'multi':
      multiSteps.forEach((s, i) => validateStep(s, i + 1));
      return { type, steps: structuredClone(multiSteps) };
  }
  return { type: 'none' };
}

function commitFromForm() {
  if (selected === null) return;
  const k = ensureKey();
  k.title = $('f-title').value;
  k.icon = $('f-icon').value;
  k.color = $('f-color').value;
  k.textColor = $('f-textcolor').value;
  try {
    k.action = readAction($('f-action').value);
    $('f-error').textContent = '';
  } catch (e) {
    $('f-error').textContent = e.message;
    return;
  }
  renderGrid();
  renderPreview();
  scheduleSave();
}

form.addEventListener('input', (e) => {
  if (e.target.id === 'f-action') return;
  commitFromForm();
});
$('f-action').onchange = (e) => {
  showActionFields(e.target.value);
  // Auto-fill a sensible title/icon for empty keys.
  if (e.target.value === 'back' && !$('f-title').value) {
    $('f-title').value = 'Back';
    $('f-icon').value = '⬅️';
  }
  commitFromForm();
};

$('f-image').onclick = async () => {
  try {
    const dataUrl = await api.pickImage();
    if (!dataUrl) return;
    ensureKey().image = dataUrl;
    $('f-image-clear').hidden = false;
    renderGrid();
    renderPreview();
    scheduleSave();
  } catch (e) {
    $('f-error').textContent = cleanErr(e);
  }
};
$('f-image-clear').onclick = () => {
  delete ensureKey().image;
  $('f-image-clear').hidden = true;
  renderGrid();
  renderPreview();
  scheduleSave();
};
$('f-browse').onclick = async () => {
  try {
    const info = await api.pickTarget();
    if (info) applyOpenKey(selected, info);
  } catch (e) {
    $('f-error').textContent = cleanErr(e);
  }
};
$('f-page-new').onclick = async () => {
  const name = await ask('새 폴더 페이지 이름', $('f-title').value || '폴더');
  if (!name) return;
  const id = addPage(name);
  const k = ensureKey();
  k.action = { type: 'page', pageId: id };
  if (!k.title) k.title = name;
  if (!k.icon) k.icon = '📁';
  renderAll();
  scheduleSave();
};
$('f-clear').onclick = () => {
  delete draft.pages[pageId].keys[selected];
  renderGrid();
  renderEditor();
  scheduleSave();
};
$('f-test').onclick = async () => {
  try {
    const action = readAction($('f-action').value);
    if (action.type === 'page' || action.type === 'back') {
      $('f-error').textContent = '페이지 이동은 폰에서만 테스트할 수 있습니다';
      return;
    }
    // Give the user a moment to focus the target window.
    $('f-error').textContent = '2초 후 실행합니다…';
    await new Promise((r) => setTimeout(r, 2000));
    await api.testAction(action);
    $('f-error').textContent = '';
  } catch (e) {
    $('f-error').textContent = cleanErr(e);
  }
};

// ---------------- hotkey recorder ----------------

const CODE_NAMES = {
  Space: 'space', Enter: 'enter', Escape: 'esc', Tab: 'tab', Backspace: 'backspace', Delete: 'delete',
  Insert: 'insert', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';',
  Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', PrintScreen: 'printscreen',
};
/** Active recording: { input, button }. The combo is written to input and an 'input' event fired. */
let recording = null;
function stopRecording() {
  if (!recording) return;
  recording.button.classList.remove('recording');
  recording.button.textContent = '녹화';
  recording = null;
}
function toggleRecording(input, button) {
  const same = recording && recording.button === button;
  stopRecording();
  if (same) return;
  recording = { input, button };
  button.classList.add('recording');
  button.textContent = '키를 누르세요…';
}
$('f-record').onclick = () => toggleRecording($('f-hotkey'), $('f-record'));
window.addEventListener(
  'keydown',
  (e) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return; // wait for the main key
    let main = CODE_NAMES[e.code];
    if (!main && /^Key[A-Z]$/.test(e.code)) main = e.code.slice(3).toLowerCase();
    if (!main && /^Digit\d$/.test(e.code)) main = e.code.slice(5);
    if (!main && /^F\d{1,2}$/.test(e.code)) main = e.code.toLowerCase();
    if (!main && /^Numpad\d$/.test(e.code)) main = 'NumPad' + e.code.slice(6);
    if (!main) return;
    const mods = [];
    if (e.ctrlKey) mods.push('ctrl');
    if (e.metaKey) mods.push(state.platform === 'darwin' ? 'cmd' : 'win');
    if (e.altKey) mods.push('alt');
    if (e.shiftKey) mods.push('shift');
    const { input } = recording;
    input.value = [...mods, main].join('+');
    stopRecording();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  },
  true,
);

// ---------------- multi-action step editor ----------------

let multiSteps = [];

const STEP_LABELS = { hotkey: '단축키', text: '텍스트 입력', open: '열기', media: '미디어', delay: '대기' };
const MEDIA_LABELS = {
  playpause: '재생 / 일시정지', next: '다음 트랙', prev: '이전 트랙', stop: '정지',
  volup: '볼륨 +', voldown: '볼륨 -', mute: '음소거',
};

function newStep(type) {
  switch (type) {
    case 'hotkey': return { type, keys: [] };
    case 'text': return { type, text: '', method: 'paste' };
    case 'open': return { type, target: '' };
    case 'media': return { type, command: 'playpause' };
    case 'delay': return { type, ms: 500 };
  }
  return { type: 'none' };
}

/** Converts a stored multi action to an editable list (legacy delayMs becomes explicit delay steps). */
function normalizeSteps(a) {
  const steps = structuredClone(a.steps ?? []);
  if (!a.delayMs) return steps;
  const out = [];
  steps.forEach((s, i) => {
    if (i > 0) out.push({ type: 'delay', ms: a.delayMs });
    out.push(s);
  });
  return out;
}

function validateStep(s, n) {
  if (s.type === 'hotkey' && !s.keys.length) throw new Error(`${n}번 단계: 키 조합을 입력하세요`);
  if (s.type === 'open' && !s.target) throw new Error(`${n}번 단계: 열 대상을 입력하세요`);
  if (s.type === 'delay' && !(s.ms >= 0 && s.ms <= 60000)) throw new Error(`${n}번 단계: 대기 시간은 0~60000ms`);
}

function el(tag, props = {}, children = []) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}

/** Builds the field editor for one step; `changed()` commits without re-rendering (keeps focus). */
function stepFields(s, changed) {
  switch (s.type) {
    case 'hotkey': {
      const input = el('input', { className: 'mono grow', placeholder: 'mod+shift+s', value: s.keys.join('+') });
      input.oninput = () => {
        s.keys = input.value.split('+').map((x) => x.trim()).filter(Boolean);
        changed();
      };
      const rec = el('button', { type: 'button', textContent: '녹화' });
      rec.onclick = () => toggleRecording(input, rec);
      return el('div', { className: 'row gap' }, [input, rec]);
    }
    case 'text': {
      const ta = el('textarea', { rows: 2, value: s.text });
      ta.oninput = () => {
        s.text = ta.value;
        changed();
      };
      const method = el('select', {}, [
        el('option', { value: 'paste', textContent: '클립보드 붙여넣기 (모든 언어)' }),
        el('option', { value: 'type', textContent: '키 입력 (영문만)' }),
      ]);
      method.value = s.method ?? 'paste';
      method.oninput = () => {
        s.method = method.value;
        changed();
      };
      return el('div', {}, [ta, method]);
    }
    case 'open': {
      const input = el('input', { className: 'grow', placeholder: 'https://… 또는 파일/앱 경로', value: s.target });
      input.oninput = () => {
        s.target = input.value.trim();
        changed();
      };
      const browse = el('button', { type: 'button', textContent: '찾기…' });
      browse.onclick = async () => {
        const info = await api.pickTarget();
        if (!info) return;
        s.target = info.target;
        input.value = info.target;
        changed();
      };
      return el('div', { className: 'row gap' }, [input, browse]);
    }
    case 'media': {
      const sel = el('select', { className: 'grow' }, Object.entries(MEDIA_LABELS).map(([v, t]) => el('option', { value: v, textContent: t })));
      sel.value = s.command;
      sel.oninput = () => {
        s.command = sel.value;
        changed();
      };
      return sel;
    }
    case 'delay': {
      const input = el('input', { type: 'number', min: 0, max: 60000, step: 100, value: s.ms, style: 'width:100px' });
      input.oninput = () => {
        s.ms = Number(input.value) || 0;
        changed();
      };
      return el('div', { className: 'row gap' }, [input, el('span', { className: 'muted small', textContent: 'ms 기다림' })]);
    }
  }
  return el('span', { className: 'muted small', textContent: `지원하지 않는 단계: ${s.type}` });
}

function renderSteps() {
  const list = $('multi-steps');
  list.replaceChildren();
  multiSteps.forEach((s, i) => {
    const btn = (text, title, onclick, disabled = false) => {
      const b = el('button', { type: 'button', textContent: text, title, disabled });
      b.onclick = onclick;
      return b;
    };
    const move = (d) => () => {
      const [x] = multiSteps.splice(i, 1);
      multiSteps.splice(i + d, 0, x);
      renderSteps();
      commitFromForm();
    };
    const head = el('div', { className: 'step-head' }, [
      el('span', { className: 'kind', textContent: STEP_LABELS[s.type] ?? s.type }),
      btn('↑', '위로', move(-1), i === 0),
      btn('↓', '아래로', move(1), i === multiSteps.length - 1),
      btn('✕', '삭제', () => {
        multiSteps.splice(i, 1);
        renderSteps();
        commitFromForm();
      }),
    ]);
    list.append(el('li', { className: 'step' + (s.type === 'delay' ? ' delay' : '') }, [head, stepFields(s, commitFromForm)]));
  });
}

$('multi-add').onclick = () => {
  multiSteps.push(newStep($('multi-add-type').value));
  renderSteps();
  commitFromForm();
};

new ResizeObserver(() => draft && renderGrid()).observe(document.querySelector('.deck-wrap'));

init();
