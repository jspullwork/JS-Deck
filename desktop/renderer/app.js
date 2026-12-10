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
    el.ondragstart = (e) => e.dataTransfer.setData('text/plain', String(i));
    el.ondragover = (e) => {
      e.preventDefault();
      el.classList.add('dragover');
    };
    el.ondragleave = () => el.classList.remove('dragover');
    el.ondrop = (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData('text/plain'));
      if (Number.isInteger(from) && from !== i) swapKeys(from, i);
    };
    grid.append(el);
  }
}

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
  $('f-multi').value = a.type === 'multi' ? JSON.stringify(a.steps, null, 2) : '[]';
  $('f-multi-delay').value = a.type === 'multi' ? a.delayMs ?? 0 : 0;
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
    case 'multi': {
      let steps;
      try {
        steps = JSON.parse($('f-multi').value || '[]');
      } catch {
        throw new Error('JSON 형식이 올바르지 않습니다');
      }
      if (!Array.isArray(steps)) throw new Error('배열이어야 합니다');
      return { type, steps, delayMs: Number($('f-multi-delay').value) || 0 };
    }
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
  const p = await api.pickTarget();
  if (!p) return;
  $('f-target').value = p;
  if (!$('f-title').value) $('f-title').value = p.split(/[\\/]/).pop().replace(/\.(exe|app|lnk)$/i, '');
  commitFromForm();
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
let recording = false;
$('f-record').onclick = () => {
  recording = !recording;
  $('f-record').classList.toggle('recording', recording);
  $('f-record').textContent = recording ? '키를 누르세요…' : '녹화';
};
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
    $('f-hotkey').value = [...mods, main].join('+');
    recording = false;
    $('f-record').classList.remove('recording');
    $('f-record').textContent = '녹화';
    commitFromForm();
  },
  true,
);

new ResizeObserver(() => draft && renderGrid()).observe(document.querySelector('.deck-wrap'));

init();
