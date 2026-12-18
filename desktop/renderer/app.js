// Profile editor + pairing UI. Talks to the main process via window.jsdeck (see src/preload.ts).
'use strict';

const api = window.jsdeck;
const $ = (id) => document.getElementById(id);

let state = null; // last snapshot from main
let draft = null; // editable copy of the profile
let pageId = null;
let selected = null; // selected key index (the one whose fields the editor shows)
let multi = new Set(); // with Shift+click: every selected key index (2 or more), incl. `selected`
const isMulti = () => multi.size > 1;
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
  // Re-render only when the profile really changed elsewhere (e.g. an import). Our own save
  // echoes back unchanged, and re-rendering then would wipe what is being edited but not yet
  // saved (e.g. a long-press action that is switched on but has no key combo yet).
  if (!savePending && (!draft || JSON.stringify(s.profile) !== JSON.stringify(draft))) {
    draft = structuredClone(s.profile);
    resetHistory(); // a profile replaced from outside (first load, import) starts a new history
    if (!pageId || !draft.pages[pageId]) pageId = draft.homePageId;
    if (selected !== null && selected >= cellCount()) selected = null;
    renderAll();
  }
  renderSidebar();
}

/** Saves the draft shortly. `record: false` = an undo / redo itself (not a new history step). */
function scheduleSave({ record = true } = {}) {
  if (record) recordHistory();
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

// ---------------- undo / redo ----------------
//
// Every saved change of the profile is a history step: keys, pages, grid size, background.
// Snapshots share their strings with the draft (pictures are not copied), so many steps are
// cheap. Quick changes to the same field (typing a title, dragging a colour) are one step.

const HISTORY_LIMIT = 100;
const undoHistory = { undo: [], redo: [], current: null, lastTag: null, lastAt: 0 };
/** Set just before a change that may be merged with the previous one of the same kind. */
let changeTag = null;

function copyDeep(v) {
  if (Array.isArray(v)) return v.map(copyDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) o[k] = copyDeep(v[k]);
    return o;
  }
  return v;
}

function sameDeep(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameDeep(a[k], b[k]));
}

function resetHistory() {
  undoHistory.undo = [];
  undoHistory.redo = [];
  undoHistory.current = copyDeep(draft);
  undoHistory.lastTag = null;
  renderHistoryButtons();
}

function recordHistory() {
  const tag = changeTag;
  changeTag = null;
  if (!undoHistory.current || sameDeep(draft, undoHistory.current)) return;
  const merge = tag && tag === undoHistory.lastTag && Date.now() - undoHistory.lastAt < 1500 && undoHistory.undo.length;
  if (!merge) {
    undoHistory.undo.push(undoHistory.current);
    if (undoHistory.undo.length > HISTORY_LIMIT) undoHistory.undo.shift();
  }
  undoHistory.redo = [];
  undoHistory.current = copyDeep(draft);
  undoHistory.lastTag = tag;
  undoHistory.lastAt = Date.now();
  renderHistoryButtons();
}

function renderHistoryButtons() {
  $('undo').disabled = !undoHistory.undo.length;
  $('redo').disabled = !undoHistory.redo.length;
}

/** Puts a snapshot back and shows the page where it made a difference. */
function restoreSnapshot(snap, label) {
  const before = draft;
  draft = copyDeep(snap);
  undoHistory.current = snap;
  undoHistory.lastTag = null;
  if (!draft.pages[pageId]) pageId = draft.homePageId;
  // The change happened on another page: go there so it can be seen.
  if (sameDeep(before.pages[pageId], draft.pages[pageId])) {
    const changed = Object.keys(draft.pages).find((id) => !sameDeep(before.pages[id], draft.pages[id]));
    if (changed) pageId = changed;
  }
  if (selected !== null && selected >= cellCount()) selected = null;
  multi.clear();
  renderAll();
  renderHistoryButtons();
  scheduleSave({ record: false });
  $('save-status').textContent = label;
}

function undo() {
  if (!undoHistory.undo.length) return;
  undoHistory.redo.push(undoHistory.current);
  restoreSnapshot(undoHistory.undo.pop(), '되돌림');
}

function redo() {
  if (!undoHistory.redo.length) return;
  undoHistory.undo.push(undoHistory.current);
  restoreSnapshot(undoHistory.redo.pop(), '다시 실행함');
}

$('undo').onclick = undo;
$('redo').onclick = redo;

// ---------------- copy / paste keys ----------------

/** The copied key: { key } (key null = an empty slot was copied). */
let keyClipboard = null;

function copyKey() {
  if (selected === null || isMulti()) return;
  const k = draft.pages[pageId].keys[selected];
  keyClipboard = { key: k ? copyDeep(k) : null };
  $('save-status').textContent = k ? `"${k.title || '키'}" 복사됨 · 붙여넣을 칸을 고르고 Ctrl+V` : '빈 칸 복사됨';
}

/** Pastes into the selected key (or every key picked with Shift), replacing what is there. */
function pasteKey() {
  if (!keyClipboard || selected === null) return;
  const keys = draft.pages[pageId].keys;
  const targets = isMulti() ? [...multi] : [selected];
  for (const i of targets) {
    if (keyClipboard.key) keys[i] = copyDeep(keyClipboard.key);
    else delete keys[i];
  }
  renderGrid();
  renderEditor();
  scheduleSave();
  $('save-status').textContent = `${targets.length > 1 ? `${targets.length}개 키에 ` : ''}붙여넣음 · Ctrl+Z로 되돌리기`;
}

/** Typing somewhere (or text selected on the page): Ctrl+C / V / Z belong to that text. */
function textHasKeys() {
  const a = document.activeElement;
  const typing = a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'button'].includes(a.type)));
  return typing || !!window.getSelection()?.toString();
}

document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || recording || !draft) return;
  if (document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey && !textHasKeys()) undo();
  else if ((k === 'y' || (k === 'z' && e.shiftKey)) && !textHasKeys()) redo();
  else if (k === 'c' && !textHasKeys() && selected !== null) copyKey();
  else if (k === 'v' && !textHasKeys() && selected !== null) pasteKey();
  else return;
  e.preventDefault();
});

// Right-click a key: copy / paste / clear.
function closeKeyMenu() {
  $('key-menu').hidden = true;
}

function openKeyMenu(e, i) {
  e.preventDefault();
  if (!multi.has(i)) {
    multi.clear();
    selected = i;
    renderGrid();
    renderEditor();
  }
  const menu = $('key-menu');
  const hasKey = !!draft.pages[pageId].keys[i];
  const item = (text, enabled, run) => {
    const b = el('button', { type: 'button', textContent: text, disabled: !enabled });
    b.onclick = () => {
      closeKeyMenu();
      run();
    };
    return b;
  };
  const n = isMulti() ? multi.size : 1;
  menu.replaceChildren(
    item('복사  Ctrl+C', !isMulti(), copyKey),
    item(n > 1 ? `${n}개 키에 붙여넣기  Ctrl+V` : '붙여넣기  Ctrl+V', !!keyClipboard, pasteKey),
    item(n > 1 ? `${n}개 키 비우기` : '비우기', hasKey || n > 1, clearSelectedKeys),
  );
  menu.hidden = false;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.min(e.clientX, window.innerWidth - w - 8)}px`;
  menu.style.top = `${Math.min(e.clientY, window.innerHeight - h - 8)}px`;
}

function clearSelectedKeys() {
  const keys = draft.pages[pageId].keys;
  for (const i of isMulti() ? multi : [selected]) delete keys[i];
  renderGrid();
  renderEditor();
  scheduleSave();
  $('save-status').textContent = '비움 · Ctrl+Z로 되돌리기';
}

document.addEventListener('pointerdown', (e) => {
  if (!$('key-menu').hidden && !$('key-menu').contains(e.target)) closeKeyMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeKeyMenu();
});
window.addEventListener('blur', closeKeyMenu);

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
  if (document.activeElement !== $('set-phone-timeout')) $('set-phone-timeout').value = String(state.settings?.phoneScreenTimeout ?? 5);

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
  const mmss = (ms) => {
    const sec = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };
  const locked = (state.pairing.lockedUntil ?? 0) - Date.now();
  $('pair-expiry').textContent =
    locked > 0
      ? `잘못된 코드가 여러 번 입력되어 ${mmss(locked)} 동안 페어링을 막았습니다`
      : `${mmss(state.pairing.expiresAt - Date.now())} 후 만료`;
}

$('rotate-code').onclick = () => api.rotatePairing();
$('set-autostart').onchange = (e) => api.setOpenAtLogin(e.target.checked);
$('set-phone-timeout').onchange = (e) => api.setPhoneScreenTimeout(Number(e.target.value));
$('server-name').addEventListener('change', async (e) => {
  try {
    await api.renameServer(e.target.value);
  } catch (err) {
    e.target.value = state.serverName;
  }
});

// ---------------- pages / grid ----------------

/** Phone background: the sidebar controls and the grid preview. */
function renderBackground() {
  const bg = draft.background;
  const dim = bg?.dim ?? 0.3;
  $('bg-thumb').style.backgroundImage = bg ? `url("${bg.image}")` : '';
  $('bg-clear').hidden = !bg;
  $('bg-dim').disabled = !bg;
  $('bg-dim').value = String(Math.round(dim * 100));
  $('bg-dim-value').textContent = bg ? `${Math.round(dim * 100)}%` : '';
  const grid = $('grid');
  grid.style.backgroundImage = bg ? `linear-gradient(rgba(0,0,0,${dim}), rgba(0,0,0,${dim})), url("${bg.image}")` : '';
  grid.style.backgroundSize = 'cover';
  grid.style.backgroundPosition = 'center';
}

function setBackground(image) {
  draft.background = { image, dim: draft.background?.dim ?? 0.3 };
  renderBackground();
  scheduleSave();
}

$('bg-pick').onclick = async () => {
  try {
    const image = await api.pickBackground();
    if (image) setBackground(image);
  } catch (e) {
    $('save-status').textContent = '배경 이미지 실패: ' + cleanErr(e);
  }
};
$('bg-paste').onclick = async () => {
  try {
    const image = await api.pasteBackground();
    if (image) setBackground(image);
    else $('save-status').textContent = '클립보드에 이미지가 없습니다. 이미지를 복사한 뒤 다시 눌러 주세요';
  } catch (e) {
    $('save-status').textContent = '배경 이미지 실패: ' + cleanErr(e);
  }
};
$('bg-clear').onclick = () => {
  delete draft.background;
  renderBackground();
  scheduleSave();
};
$('bg-dim').addEventListener('input', () => {
  if (!draft.background) return;
  changeTag = 'bg-dim';
  draft.background.dim = Number($('bg-dim').value) / 100;
  renderBackground();
  scheduleSave();
});

function renderAll() {
  renderBackground();
  renderToolbar();
  renderGrid();
  renderEditor();
}

/** Top-level pages in order (mirrors pageOrderOf on the server). Others are folders. */
function pageOrder() {
  const order = (draft.pageOrder ?? []).filter((id, i, a) => draft.pages[id] && a.indexOf(id) === i);
  if (!order.includes(draft.homePageId)) order.unshift(draft.homePageId);
  return order;
}

function renderToolbar() {
  const order = pageOrder();
  const pos = order.indexOf(pageId);
  $('page-picker-label').textContent = pos >= 0 ? `${pos + 1}. ${draft.pages[pageId].name}` : `📁 ${draft.pages[pageId].name}`;
  if (!$('page-menu').hidden) renderPageMenu();
  // Arrows wrap around, so they only switch off inside a folder or with a single page.
  $('page-left').disabled = $('page-right').disabled = pos < 0 || order.length < 2;
  $('page-delete').disabled = pageId === draft.homePageId;
  $('rows').value = pageSize().rows;
  $('cols').value = pageSize().cols;
}

/** Sample values for the editor preview of live keys (the phone shows the real ones). */
function livePreview(k) {
  const l = k.live;
  if (!l) return null;
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const date = `${now.getMonth() + 1}월 ${now.getDate()}일 (${days[now.getDay()]})`;
  const dur = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}` : `${p2(Math.floor(s / 60))}:${p2(s % 60)}`);
  switch (l.kind) {
    case 'clock':
      if (l.format === 'date') return { icon: String(now.getDate()), title: date };
      return { icon: `${p2(now.getHours())}:${p2(now.getMinutes())}${l.format === 'timeSeconds' ? ':' + p2(now.getSeconds()) : ''}`, title: k.title || date };
    case 'timer': return { icon: dur(l.seconds), title: k.title || '타이머', progress: 1 };
    case 'stopwatch': return { icon: '00:00:00', title: k.title || '스톱워치' };
    case 'system': return { icon: '', title: '', meters: [['CPU', 37], ['MEM', 52], ['GPU', 18]] };
    case 'speaker': return { icon: '🔊', title: '65%', progress: 0.65 };
    case 'mic': return { icon: '🎙️', title: k.title || '마이크 켜짐' };
    case 'cpu': return { icon: '37%', title: k.title || 'CPU', progress: 0.37 };
    case 'memory': return { icon: '52%', title: k.title || '메모리', progress: 0.52 };
    case 'gpu': return { icon: '18%', title: k.title || 'GPU', progress: 0.18 };
  }
  return null;
}

/** Rows of "LABEL ▓▓░ 37%" for the system usage key preview. */
function metersElement(meters) {
  const box = document.createElement('div');
  box.className = 'meters';
  for (const [label, value] of meters) {
    const row = document.createElement('div');
    row.className = 'meter';
    row.innerHTML = '<span class="m-label"></span><span class="m-bar"><span></span></span><span class="m-val"></span>';
    row.querySelector('.m-label').textContent = label;
    row.querySelector('.m-bar > span').style.width = `${value}%`;
    row.querySelector('.m-val').textContent = `${value}%`;
    box.append(row);
  }
  return box;
}

/**
 * Same rule as the phone's ··· mark: a long-press action is set, or the key has a built-in
 * long press (timer / stopwatch reset).
 */
function hasLongPress(k) {
  return !!k.longAction || ['timer', 'stopwatch'].includes(k.live?.kind);
}

function longBadge() {
  const b = document.createElement('span');
  b.className = 'long-badge';
  b.title = '길게 누르기 동작 있음';
  b.textContent = '•••';
  return b;
}

function keyElement(k, index) {
  const el = document.createElement('div');
  el.className = 'key' + (k ? '' : ' empty');
  if (!k) return el;
  const lv = livePreview(k);
  el.style.color = k.textColor || '#ffffff'; // icon text, meters, bars and marks follow it (as on the phone)
  if (lv?.meters) {
    el.style.background = k.color || '#262a33';
    el.append(metersElement(lv.meters));
    if (hasLongPress(k)) el.append(longBadge());
    return el;
  }
  if (lv) k = { ...k, icon: lv.icon, title: lv.title, image: undefined, _progress: lv.progress };
  el.style.background = k.color || '#262a33';
  const pos = k.titlePosition ?? 'bottom';
  if (k.image) {
    const img = document.createElement('img');
    img.src = k.image;
    el.append(img);
    if (pos !== 'bottom') el.classList.add(`pos-${pos}-img`);
  }
  const icon = document.createElement('div');
  icon.className = 'icon';
  icon.textContent = k.icon || '';
  const title = document.createElement('div');
  title.className = 'title' + (k.image ? ' over-image' : '') + (pos === 'top' ? ' pos-top' : '');
  title.style.color = k.textColor || '#ffffff';
  title.style.fontSize = { small: '9px', large: '14px' }[k.titleSize] ?? '';
  title.textContent = pos === 'hidden' ? '' : k.title || '';
  el.append(icon, title);
  const badge = k.toggle ? '⇄' : KIND_BADGE[k.action?.type];
  if (badge) {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = badge;
    el.append(b);
  }
  if (k._progress !== undefined) {
    const bar = document.createElement('div');
    bar.className = 'live-bar';
    const fill = document.createElement('div');
    fill.style.width = `${Math.round(k._progress * 100)}%`;
    bar.append(fill);
    el.append(bar);
    icon.style.fontSize = 'calc(var(--key, 84px) * .26)'; // "12:34" must fit the key
  } else if (lv) {
    // "00:00:00" (stopwatch) is longer than a clock's "12:34".
    icon.style.fontSize = `calc(var(--key, 84px) * ${k.live?.kind === 'stopwatch' ? '.2' : '.26'})`;
  }
  if (k.repeat && !k.live) {
    const b = document.createElement('span');
    b.className = 'long-badge';
    b.title = '누르고 있으면 반복';
    b.textContent = '⟳';
    el.append(b);
  } else if (hasLongPress(k)) el.append(longBadge());
  return el;
}

/** Shift+click: add the key to the selection, or take it out again. */
function toggleInSelection(i) {
  if (!isMulti()) multi = new Set([selected]);
  if (multi.has(i)) {
    multi.delete(i);
    if (selected === i) selected = [...multi][0] ?? null;
  } else multi.add(i);
  if (multi.size <= 1) {
    selected = [...multi][0] ?? selected;
    multi.clear();
  }
}

function renderGrid() {
  const grid = $('grid');
  const { rows, cols } = pageSize();
  for (const i of multi) if (i >= rows * cols) multi.delete(i);
  if (multi.size === 1) multi.clear();
  // Fit keys to the available area: grid padding 2*18, gaps 12, wrap padding 2*24.
  const wrap = document.querySelector('.deck-wrap');
  const byW = (wrap.clientWidth - 48 - 36 - 12 * (cols - 1)) / cols;
  const byH = (wrap.clientHeight - 48 - 36 - 60 - 12 * (rows - 1)) / rows;
  const size = Math.max(48, Math.min(96, Math.floor(Math.min(byW, byH))));
  grid.style.setProperty('--key', `${size}px`);
  grid.style.gridTemplateColumns = `repeat(${cols}, var(--key))`;
  grid.replaceChildren();
  const page = draft.pages[pageId];
  for (let i = 0; i < rows * cols; i++) {
    const el = keyElement(page.keys[i], i);
    if (i === selected || multi.has(i)) el.classList.add('selected');
    el.onclick = (e) => {
      if ((e.shiftKey || e.ctrlKey) && selected !== null) toggleInSelection(i);
      else {
        multi.clear();
        selected = i;
      }
      renderGrid();
      renderEditor();
    };
    el.dataset.index = String(i);
    el.oncontextmenu = (e) => openKeyMenu(e, i);
    el.draggable = true;
    // The picture must not start the browser's own image drag: on Windows that drag also
    // carries the picture as a file, and the drop would be taken for a file from Explorer.
    el.querySelector('img')?.setAttribute('draggable', 'false');
    el.ondragstart = (e) => {
      e.dataTransfer.setData(KEY_DRAG, String(i));
      e.dataTransfer.effectAllowed = 'move';
      el.classList.add('dragging');
    };
    el.ondragend = () => el.classList.remove('dragging');
    el.ondragover = (e) => {
      e.preventDefault();
      el.classList.add('dragover');
    };
    // Moving over the icon / title inside the key also fires dragleave: only react on really leaving.
    el.ondragleave = (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove('dragover');
    };
    el.ondrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropOnKey(e, i);
    };
    grid.append(el);
  }
}

const KEY_DRAG = 'application/x-jsdeck-key';

/** What was dropped on key `i`: another key (swap), a file / app from Explorer, or a web link. */
function dropOnKey(e, i) {
  for (const k of document.querySelectorAll('#grid .key.dragover')) k.classList.remove('dragover');
  const dt = e.dataTransfer;
  // 1) another key: checked first, so nothing else the drag carries can get in the way
  if (dt.types.includes(KEY_DRAG)) {
    const raw = dt.getData(KEY_DRAG);
    const from = raw === '' ? NaN : Number(raw);
    if (Number.isInteger(from) && from !== i) swapKeys(from, i);
    return;
  }
  // 2) a file / app / shortcut from Explorer
  const file = dt.files?.[0];
  if (file) {
    dropFile(i, api.pathForFile(file));
    return;
  }
  // 3) a URL dragged from a browser
  const uri = (dt.getData('text/uri-list') || '').split('\n').find((l) => l && !l.startsWith('#'));
  if (uri && /^https?:\/\//i.test(uri.trim())) dropUrl(i, uri.trim());
}

/** The key nearest to a point: a drop in the gap between keys still lands on a key. */
function nearestKeyIndex(x, y) {
  let best = null;
  let bestD = Infinity;
  for (const k of document.querySelectorAll('#grid .key')) {
    const r = k.getBoundingClientRect();
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = Number(k.dataset.index);
    }
  }
  return best;
}

$('grid').addEventListener('dragover', (e) => e.preventDefault());
$('grid').addEventListener('drop', (e) => {
  // Only drops that missed every key (gaps, the grid's padding) arrive here.
  e.preventDefault();
  const i = nearestKeyIndex(e.clientX, e.clientY);
  if (i !== null) dropOnKey(e, i);
});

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
    k.iconAuto = true;
    k.icon = '';
  }
  if (!k.icon && !k.image) k.icon = defaultIconFor(k.action);
  keys[index] = k;
  if (onPage === pageId) {
    selected = index;
    multi.clear();
  }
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
  multi.clear();
  renderGrid();
  renderEditor();
  scheduleSave();
}

function showPage(id) {
  if (!draft.pages[id] || id === pageId) return;
  pageId = id;
  selected = null;
  multi.clear();
  renderAll();
}

function newPageId(name) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page';
  let id = base;
  for (let n = 2; draft.pages[id]; n++) id = `${base}-${n}`;
  return id;
}

/** Creates a folder (opened by a key, not part of the page order) with a Back key in slot 0. */
function addFolder(name) {
  const id = newPageId(name);
  draft.pages[id] = {
    id,
    name,
    ...pageSize(), // a new folder starts with the size of the page it was made from
    keys: { 0: { title: 'Back', icon: '⬅️', color: '#555c66', textColor: '#ffffff', action: { type: 'back' } } },
  };
  return id;
}

/** Creates a top-level page at the end of the page order. */
function addTopPage(name) {
  const id = newPageId(name);
  draft.pages[id] = { id, name, ...pageSize(), keys: {} }; // same size as the page on screen
  draft.pageOrder = [...pageOrder(), id];
  return id;
}

/** ◀ ▶ browse the pages in phone order (folders aren't part of that order). */
function stepPage(delta) {
  const order = pageOrder();
  const i = order.indexOf(pageId);
  if (i < 0 || order.length < 2) return;
  // Wrap around: past the last page comes the first, before the first comes the last.
  showPage(order[(i + delta + order.length) % order.length]);
}
$('page-left').onclick = () => stepPage(-1);
$('page-right').onclick = () => stepPage(1);

// ---------------- page menu: click to open, drag to reorder ----------------

function closePageMenu() {
  $('page-menu').hidden = true;
  $('page-picker-btn').classList.remove('open');
}

function renderPageMenu() {
  const menu = $('page-menu');
  const order = pageOrder();
  const folders = Object.values(draft.pages).filter((p) => !order.includes(p.id));
  menu.replaceChildren();
  menu.append(el('div', { className: 'pm-head', textContent: '페이지 · 끌어서 순서 변경' }));
  order.forEach((id, i) => {
    const item = el('div', { className: 'pm-item' + (id === pageId ? ' current' : ''), draggable: true }, [
      el('span', { className: 'pm-grip', textContent: '⋮⋮' }),
      el('span', { className: 'pm-num', textContent: String(i + 1) }),
      el('span', { className: 'pm-name', textContent: draft.pages[id].name }),
      ...(id === draft.homePageId ? [el('span', { className: 'pm-tag', textContent: '홈' })] : []),
    ]);
    item.onclick = () => {
      closePageMenu();
      showPage(id);
    };
    item.ondragstart = (e) => {
      e.dataTransfer.setData('application/x-jsdeck-page', id);
      e.dataTransfer.effectAllowed = 'move';
      item.classList.add('dragging');
    };
    item.ondragend = () => item.classList.remove('dragging');
    item.ondragover = (e) => {
      if (!e.dataTransfer.types.includes('application/x-jsdeck-page')) return;
      e.preventDefault();
      e.stopPropagation();
      const after = e.offsetY > item.offsetHeight / 2;
      item.classList.toggle('drop-before', !after);
      item.classList.toggle('drop-after', after);
    };
    item.ondragleave = () => item.classList.remove('drop-before', 'drop-after');
    item.ondrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const after = item.classList.contains('drop-after');
      item.classList.remove('drop-before', 'drop-after');
      const moved = e.dataTransfer.getData('application/x-jsdeck-page');
      if (!moved || moved === id) return;
      reorderPage(moved, id, after);
    };
    menu.append(item);
  });
  if (folders.length) {
    menu.append(el('div', { className: 'pm-head', textContent: '폴더 · 키로 여는 화면' }));
    for (const p of folders) {
      const item = el('div', { className: 'pm-item folder' + (p.id === pageId ? ' current' : '') }, [
        el('span', { className: 'pm-grip', textContent: '📁' }),
        el('span', { className: 'pm-name', textContent: p.name }),
      ]);
      item.onclick = () => {
        closePageMenu();
        showPage(p.id);
      };
      menu.append(item);
    }
  }
}

/** Moves page `moved` before (or after) page `target` in the phone's page order. */
function reorderPage(moved, target, after) {
  const next = pageOrder().filter((x) => x !== moved);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, moved);
  draft.pageOrder = next;
  renderToolbar();
  renderPageMenu();
  scheduleSave();
}

$('page-picker-btn').onclick = (e) => {
  e.stopPropagation();
  const menu = $('page-menu');
  if (menu.hidden) {
    renderPageMenu();
    menu.hidden = false;
    $('page-picker-btn').classList.add('open');
  } else closePageMenu();
};
$('page-menu').addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', closePageMenu);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePageMenu();
});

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
  const name = await ask('새 페이지 이름 (폰에서 ‹ › 로 넘겨 봅니다)', `페이지 ${pageOrder().length + 1}`);
  if (!name) return;
  pageId = addTopPage(name);
  selected = null;
  multi.clear();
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
  if (draft.pageOrder) draft.pageOrder = draft.pageOrder.filter((id) => id !== pageId);
  // Folder keys pointing at the deleted page become empty actions.
  const unlink = (a) => (a?.type === 'page' && a.pageId === pageId ? { type: 'none' } : a);
  for (const p of Object.values(draft.pages)) {
    for (const k of [...Object.values(p.keys), ...Object.values(p.hidden ?? {})]) {
      k.action = unlink(k.action);
      if (k.longAction) k.longAction = unlink(k.longAction);
      if (k.toggle) k.toggle.action = unlink(k.toggle.action);
    }
  }
  pageId = draft.homePageId;
  selected = null;
  multi.clear();
  renderAll();
  scheduleSave();
};

/**
 * Rows / columns changed. Keys keep their row and column (not their running number, which
 * would shift every key after the first row when the column count changes). Keys that no
 * longer fit are kept in page.hidden and come back in the same place when the grid grows.
 */
function onGridSize() {
  const rows = Math.min(8, Math.max(1, Number($('rows').value) || 1));
  const cols = Math.min(8, Math.max(1, Number($('cols').value) || 1));
  const old = pageSize();
  if (rows === old.rows && cols === old.cols) return;
  const oldCols = old.cols;
  // Only the page on screen changes: every page / folder has its own grid.
  for (const p of [draft.pages[pageId]]) {
    const byPos = {}; // "row,col" -> key
    for (const [i, k] of Object.entries(p.keys)) byPos[`${Math.floor(Number(i) / oldCols)},${Number(i) % oldCols}`] = k;
    for (const [pos, k] of Object.entries(p.hidden ?? {})) {
      if (!byPos[pos]) byPos[pos] = k; // a key placed there since wins
    }
    const keys = {};
    const hidden = {};
    for (const [pos, k] of Object.entries(byPos)) {
      const [r, c] = pos.split(',').map(Number);
      if (r < rows && c < cols) keys[r * cols + c] = k;
      else hidden[pos] = k;
    }
    p.keys = keys;
    if (Object.keys(hidden).length) p.hidden = hidden;
    else delete p.hidden;
  }
  if (selected !== null) {
    const r = Math.floor(selected / oldCols);
    const c = selected % oldCols;
    selected = r < rows && c < cols ? r * cols + c : null;
  }
  multi.clear();
  draft.pages[pageId].rows = rows;
  draft.pages[pageId].cols = cols;
  renderAll();
  scheduleSave();
}

/** The grid of a page (default: the one on screen): its own size, or the profile's. */
function pageSize(id = pageId) {
  const p = draft.pages[id];
  return { rows: p?.rows ?? draft.rows, cols: p?.cols ?? draft.cols };
}

const cellCount = (id = pageId) => pageSize(id).rows * pageSize(id).cols;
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
  ColorPicker.close();
  if (selected === null) return;
  const k = currentKey() ?? DEFAULT_KEY();
  const row = Math.floor(selected / pageSize().cols) + 1;
  const col = (selected % pageSize().cols) + 1;
  form.classList.toggle('multi', isMulti());
  $('editor-title').textContent = isMulti() ? `${multi.size}개 키 선택됨` : `키 (${row}행 ${col}열)`;
  $('f-title').value = k.title ?? '';
  $('f-icon').value = k.icon ?? '';
  bgColor.set(k.color ?? '#262a33');
  showColorTransparent();
  fgColor.set(k.textColor ?? '#ffffff');
  $('f-title-pos').value = k.titlePosition ?? 'bottom';
  $('f-title-size').value = k.titleSize ?? 'medium';
  // Older single meters (cpu / memory / gpu) are edited as the combined system key.
  const liveKind = k.live?.kind;
  const liveAction = liveKind ? 'live:' + (['cpu', 'memory', 'gpu'].includes(liveKind) ? 'system' : liveKind) : null;
  setVisualMode(k.image ? 'image' : 'icon');
  $('f-live-clock-format').value = k.live?.kind === 'clock' ? k.live.format ?? 'time' : 'time';
  const secs = k.live?.kind === 'timer' ? k.live.seconds : 300;
  $('f-live-min').value = Math.floor(secs / 60);
  $('f-live-sec').value = secs % 60;
  showLiveFields();
  $('f-image-clear').hidden = !k.image;
  $('icon-palette').hidden = true;
  // Long press / toggle are edited as drafts so typing doesn't rebuild the fields.
  longDraft = k.longAction ? structuredClone(k.longAction) : null;
  repeatDraft = k.repeat?.intervalMs ?? null;
  toggleDraft = k.toggle ? structuredClone(k.toggle) : null;
  renderExtras();
  const a = k.action ?? { type: 'none' };
  $('f-action').value = liveAction ?? a.type;
  $('f-hotkey').value = a.type === 'hotkey' ? a.keys.join('+') : '';
  $('f-text').value = a.type === 'text' ? a.text : '';
  $('f-text-method').value = a.type === 'text' ? a.method ?? 'paste' : 'paste';
  $('f-target').value = a.type === 'open' ? a.target : '';
  $('f-open-focus').checked = !(a.type === 'open' && a.alwaysNew);
  $('f-media').value = a.type === 'media' ? a.command : 'playpause';
  multiSteps = a.type === 'multi' ? normalizeSteps(a) : [];
  renderSteps();
  const pageSel = $('f-page');
  const order = pageOrder();
  pageSel.replaceChildren(
    ...Object.values(draft.pages)
      .filter((p) => p.id !== pageId && !order.includes(p.id))
      .map((p) => {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.name;
        return o;
      }),
  );
  if (a.type === 'page') pageSel.value = a.pageId;
  showActionFields(liveAction ?? a.type);
  showLiveFields(); // after the action select is set: live actions hide the icon/image choice
  $('f-error').textContent = '';
  renderPreview();
}

// ---------------- colours (with opacity) ----------------

const bgColor = ColorPicker.field($('f-color'), {
  fallback: '#262a33',
  onChange: (v) => {
    showColorTransparent();
    changeStyle('color', v);
  },
});
const fgColor = ColorPicker.field($('f-textcolor'), { fallback: '#ffffff', onChange: (v) => changeStyle('textColor', v) });

/** The "투명" chip is on while the background opacity is 0 %. */
function showColorTransparent() {
  $('f-color-clear').classList.toggle('active', ColorPicker.parse(bgColor.value).a === 0);
}

// One click: opacity 0 % (the colour is kept, so turning it off brings it back), again: 100 %.
$('f-color-clear').onclick = () => {
  const c = ColorPicker.parse(bgColor.value);
  bgColor.set(ColorPicker.format({ ...c, a: c.a === 0 ? 1 : 0 }));
  showColorTransparent();
  changeStyle('color', bgColor.value);
};

// ---------------- several keys at once (Shift+click) ----------------

/** Writes one look-only field into a key; defaults are not stored. */
function setStyleField(k, field, value) {
  const dflt = { titlePosition: 'bottom', titleSize: 'medium' }[field];
  if (value === dflt) delete k[field];
  else k[field] = value;
}

/**
 * A look-only field changed. With one key this is the normal save; with several selected
 * only this field is copied to all of them (their other settings stay as they are).
 */
function changeStyle(field, value) {
  changeTag = `${pageId}/${isMulti() ? [...multi].join(',') : selected}/${field}`;
  if (!isMulti()) return commitFromForm();
  const keys = draft.pages[pageId].keys;
  for (const i of multi) {
    if (!keys[i]) keys[i] = DEFAULT_KEY();
    setStyleField(keys[i], field, value);
  }
  renderGrid();
  renderPreview();
  scheduleSave();
}

function renderPreview() {
  const old = $('key-preview');
  const k = currentKey() ?? DEFAULT_KEY();
  const el = keyElement(k, selected);
  el.id = 'key-preview';
  el.classList.add('preview');
  old.replaceWith(el);
  $('editor-sub').textContent = isMulti()
    ? '모양(제목 위치 · 글자 크기 · 색)을 한꺼번에 바꿉니다. 바꾼 항목만 선택한 모든 키에 적용됩니다.'
    : summarizeKey(k);
}

// ---------------- display mode: icon | image | live ----------------

let visualMode = 'icon';

/** Shows the controls for one way of drawing the key. Only that one applies when saved. */
function setVisualMode(mode) {
  visualMode = mode;
  for (const b of $('f-visual').querySelectorAll('button')) b.classList.toggle('active', b.dataset.mode === mode);
  for (const el of form.querySelectorAll('[data-visual]')) el.hidden = el.dataset.visual !== mode;
  showLiveFields();
}

$('f-visual').addEventListener('click', (e) => {
  const mode = e.target.closest('button')?.dataset.mode;
  if (!mode || mode === visualMode) return;
  setVisualMode(mode);
  if (mode === 'image' && !currentKey()?.image) {
    // Nothing to show yet: go straight to picking a picture.
    $('f-image').click();
    return;
  }
  commitFromForm();
});

// ---------------- one-line summary under the key position ----------------

const ACTION_LABELS = {
  none: '동작 없음', hotkey: '단축키', text: '텍스트 입력', open: '열기', media: '미디어', multi: '멀티 액션',
  page: '폴더 열기', back: '뒤로', pageNext: '다음 페이지', pagePrev: '이전 페이지', delay: '대기',
};
const LIVE_LABELS = { clock: '시계', timer: '타이머', stopwatch: '스톱워치', system: '시스템 사용량', speaker: '스피커 음소거', mic: '마이크 음소거', cpu: 'CPU', memory: '메모리', gpu: 'GPU' };

function describeAction(a) {
  if (!a) return ACTION_LABELS.none;
  switch (a.type) {
    case 'hotkey': return a.keys.length ? a.keys.join('+') : '단축키 (미입력)';
    case 'text': return `텍스트 "${a.text.length > 12 ? a.text.slice(0, 12) + '…' : a.text}"`;
    case 'open': return `열기 ${a.target.split(/[\\/]/).pop() || a.target}`;
    case 'media': return MEDIA_LABELS[a.command] ?? a.command;
    case 'multi': return `멀티 액션 ${a.steps.length}단계`;
    case 'page': return `폴더 "${draft.pages[a.pageId]?.name ?? a.pageId}"`;
    case 'delay': return `${a.ms}ms 대기`;
  }
  return ACTION_LABELS[a.type] ?? a.type;
}

function summarizeKey(k) {
  const parts = [];
  if (k.live) {
    const label = LIVE_LABELS[k.live.kind] ?? k.live.kind;
    parts.push(
      ['timer', 'stopwatch'].includes(k.live.kind)
        ? label + ' (누르면 시작/정지, 길게 누르면 초기화)'
        : ['speaker', 'mic'].includes(k.live.kind)
          ? label + ' (누르면 켜기/끄기)'
          : '실시간 ' + label,
    );
    if (k.action && k.action.type !== 'none') parts.push(describeAction(k.action));
  } else {
    parts.push(describeAction(k.action));
  }
  if (k.repeat) parts.push(`누르고 있으면 ${k.repeat.intervalMs / 1000}초마다 반복`);
  if (k.longAction && !k.repeat) parts.push(`길게: ${describeAction(k.longAction)}`);
  if (k.toggle) parts.push(`토글 → ${describeAction(k.toggle.action)}`);
  return parts.join(' · ');
}

function showActionFields(type) {
  for (const el of form.querySelectorAll('[data-for]')) el.hidden = el.dataset.for !== type;
}

/** Reads the action fields back into a KeyAction. Throws with a user-facing message. */
function readAction(type) {
  switch (type) {
    case 'none':
    case 'back':
    case 'pageNext':
    case 'pagePrev':
      return { type };
    case 'hotkey': {
      const keys = $('f-hotkey').value.split('+').map((s) => s.trim()).filter(Boolean);
      if (!keys.length) throw new Error('키 조합을 입력하세요');
      return { type, keys };
    }
    case 'text':
      return { type, text: $('f-text').value, method: $('f-text-method').value };
    case 'open': {
      const target = $('f-target').value.trim();
      return $('f-open-focus').checked ? { type, target } : { type, target, alwaysNew: true };
    }
    case 'media':
      return { type, command: $('f-media').value };
    case 'page':
      if (!$('f-page').value) throw new Error('열 폴더가 없습니다. "+ 새 폴더 만들기"를 누르세요');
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
  k.color = bgColor.value;
  k.textColor = fgColor.value;
  // Store display options only when they differ from the defaults.
  setStyleField(k, 'titlePosition', $('f-title-pos').value);
  setStyleField(k, 'titleSize', $('f-title-size').value);
  const live = readLive();
  if (live) k.live = live;
  else delete k.live;
  // "아이콘" mode: a picture would hide the emoji, so drop it.
  if (visualMode === 'icon') delete k.image;
  try {
    const chosen = $('f-action').value;
    const before = k.action;
    k.action = chosen.startsWith('live:') ? { type: 'none' } : readAction(chosen);
    applyDefaultIcon(k, before);
    if (repeatDraft !== null) {
      k.repeat = { intervalMs: repeatDraft };
      delete k.longAction;
    } else {
      delete k.repeat;
      if (longDraft) {
        validateStep(longDraft, '길게 누르기');
        k.longAction = structuredClone(longDraft);
      } else delete k.longAction;
    }
    if (toggleDraft) {
      validateStep(toggleDraft.action, '토글 두 번째 상태');
      const t = structuredClone(toggleDraft);
      for (const f of ['title', 'icon', 'color']) if (!t[f]) delete t[f];
      k.toggle = t;
    } else delete k.toggle;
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
  changeTag = `${pageId}/${selected}/${e.target.id || 'field'}`;
  if (isMulti()) {
    // Only the look can change while several keys are selected.
    if (e.target.id === 'f-title-pos') changeStyle('titlePosition', e.target.value);
    else if (e.target.id === 'f-title-size') changeStyle('titleSize', e.target.value);
    return;
  }
  commitFromForm();
});
$('f-action').onchange = (e) => {
  showActionFields(e.target.value);
  // Auto-fill a sensible title for empty keys (the icon follows the action, see applyDefaultIcon).
  if (e.target.value === 'back' && !$('f-title').value) $('f-title').value = 'Back';
  commitFromForm();
};

// ---------------- default icon from the action ----------------
//
// A key with neither a picture nor an icon of its own gets an emoji that fits what it does.
// It follows the action while it is still that automatic one (Ctrl+C 📋 -> Ctrl+V 📥);
// an icon typed or picked by the user, or a picture, is never replaced.

const HOTKEY_ICONS = {
  'mod+c': '📋', 'mod+v': '📥', 'mod+x': '✂️', 'mod+z': '↩️', 'mod+y': '↪️', 'mod+shift+z': '↪️',
  'mod+s': '💾', 'mod+shift+s': '💾', 'mod+f': '🔍', 'mod+h': '🔍', 'mod+p': '🖨️', 'mod+a': '☑️',
  'mod+n': '📄', 'mod+o': '📂', 'mod+w': '✖️', 'mod+t': '➕', 'mod+shift+t': '↩️', 'mod+r': '🔄', 'f5': '🔄',
  'mod+b': '🅱️', 'mod+=': '🔎', 'mod+-': '🔍', 'mod+tab': '🔀', 'alt+tab': '🔀', 'alt+f4': '❌',
  'win+d': '🖥️', 'win+e': '📁', 'win+l': '🔒', 'win+v': '📋', 'win+i': '⚙️', 'win+tab': '🗂️',
  'win+shift+s': '📸', 'printscreen': '📸', 'win+alt+r': '⏺️', 'win+g': '🎮', 'win+alt+k': '🎙️',
  'mod+shift+esc': '📊', 'mod+alt+delete': '🛡️', 'delete': '🗑️', 'esc': '⛔', 'enter': '⏎',
  'f11': '⛶', 'win+up': '⬆️', 'win+down': '⬇️', 'win+left': '⬅️', 'win+right': '➡️',
  'mod+shift+m': '🎙️', 'mod+shift+o': '📷', 'mod+shift+e': '🖥️', // Teams: mute, camera, share
};

const OPEN_EXT_ICONS = {
  exe: '🚀', lnk: '🚀', bat: '⚙️', cmd: '⚙️', ps1: '⚙️', msc: '⚙️', url: '🌐',
  txt: '📄', md: '📄', log: '📄', json: '📄', ini: '📄', pdf: '📕', doc: '📝', docx: '📝', hwp: '📝', hwpx: '📝',
  xls: '📊', xlsx: '📊', csv: '📊', ppt: '📽️', pptx: '📽️',
  png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', bmp: '🖼️', webp: '🖼️', svg: '🖼️',
  mp3: '🎵', wav: '🎵', flac: '🎵', m4a: '🎵', ogg: '🎵', mp4: '🎬', mkv: '🎬', avi: '🎬', mov: '🎬',
  zip: '🗜️', '7z': '🗜️', rar: '🗜️',
};

const MEDIA_ICONS = { playpause: '⏯️', next: '⏭️', prev: '⏮️', stop: '⏹️', volup: '🔊', voldown: '🔉', mute: '🔇' };

/** "Ctrl + Shift + S" / "control+shift+s" -> "mod+shift+s" (modifiers in a fixed order). */
/** Number pad keys -> their icon (keycaps for digits, maths signs for the symbols). */
const NUMPAD_ICONS = {
  numpad0: '0️⃣', numpad1: '1️⃣', numpad2: '2️⃣', numpad3: '3️⃣', numpad4: '4️⃣',
  numpad5: '5️⃣', numpad6: '6️⃣', numpad7: '7️⃣', numpad8: '8️⃣', numpad9: '9️⃣',
  numpadadd: '➕', numpadsubtract: '➖', numpadmultiply: '✖️', numpaddivide: '➗', numpaddecimal: '•',
  numpadenter: '⏎',
};

function normalizeCombo(keys) {
  const alias = {
    ctrl: 'mod', control: 'mod', cmd: 'mod', command: 'mod', meta: 'win', super: 'win', option: 'alt', escape: 'esc', del: 'delete', return: 'enter',
    numadd: 'numpadadd', numpadplus: 'numpadadd', numplus: 'numpadadd',
    numsubtract: 'numpadsubtract', numpadminus: 'numpadsubtract', numminus: 'numpadsubtract',
    nummultiply: 'numpadmultiply', numdivide: 'numpaddivide', numdecimal: 'numpaddecimal', numenter: 'numpadenter',
  };
  const order = ['mod', 'win', 'alt', 'shift'];
  const parts = keys
    .map((x) => x.trim().toLowerCase())
    .map((x) => alias[x] ?? x)
    .map((x) => x.replace(/^num([0-9])$/, 'numpad$1'));
  const mods = order.filter((m) => parts.includes(m));
  const rest = parts.filter((p) => !order.includes(p));
  return [...mods, ...rest].join('+');
}

function openIcon(target) {
  const t = String(target ?? '').trim();
  if (/^https?:/i.test(t)) return '🌐';
  if (/^mailto:/i.test(t)) return '✉️';
  if (/^ms-settings:/i.test(t)) return '⚙️';
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[a-z]:[\\/]/i.test(t)) return '🔗'; // other app links (steam://, …)
  const file = t.replace(/^"([^"]+)".*$/, '$1').split(/\s+--?/)[0];
  if (/[\\/]$/.test(file)) return '📁';
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  if (!ext) return t ? '📁' : '';
  return OPEN_EXT_ICONS[ext] ?? '📂';
}

/** The emoji that fits an action, or '' when there is none (nothing to do, live keys). */
function defaultIconFor(a) {
  switch (a?.type) {
    case 'hotkey': {
      if (!a.keys?.length) return '⌨️';
      const combo = normalizeCombo(a.keys);
      // A number pad key (also with modifiers, e.g. ctrl+numpadadd) shows that key.
      const main = combo.split('+').pop();
      return HOTKEY_ICONS[combo] ?? NUMPAD_ICONS[main] ?? '⌨️';
    }
    case 'text': return '💬';
    case 'open': return openIcon(a.target) || '🚀';
    case 'media': return MEDIA_ICONS[a.command] ?? '🎵';
    case 'multi': return '🧩';
    case 'page': return '📁';
    case 'back': return '⬅️';
    case 'pageNext': return '➡️';
    case 'pagePrev': return '⬅️';
  }
  return '';
}

/**
 * After the action of `k` changed from `before`: give it the matching icon when it has no
 * picture and its icon is empty or still the automatic one of the old action.
 */
function applyDefaultIcon(k, before) {
  if (k.image || k.live || sameDeep(before, k.action)) return;
  const auto = !k.icon || k.icon === defaultIconFor(before);
  if (!auto) return;
  k.icon = defaultIconFor(k.action);
  if (!k.icon) delete k.icon;
  $('f-icon').value = k.icon ?? '';
}

$('f-image').onclick = async () => {
  try {
    const dataUrl = await api.pickImage();
    if (!dataUrl) return;
    const picked = ensureKey();
    picked.image = dataUrl;
    delete picked.iconAuto; // the user's own picture: never replace it automatically
    $('f-image-clear').hidden = false;
    renderGrid();
    renderPreview();
    scheduleSave();
  } catch (e) {
    $('f-error').textContent = cleanErr(e);
  }
};
$('f-image-clear').onclick = () => {
  const cleared = ensureKey();
  delete cleared.image;
  delete cleared.iconAuto;
  $('f-image-clear').hidden = true;
  renderGrid();
  renderPreview();
  scheduleSave();
};
$('f-refresh-icon').onclick = async () => {
  const target = $('f-target').value.trim();
  if (!target || /^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    $('f-error').textContent = '파일이나 프로그램 경로일 때만 아이콘을 가져올 수 있습니다';
    return;
  }
  try {
    const info = await api.describeFile(target);
    if (!info.image) {
      $('f-error').textContent = '이 파일에서는 아이콘을 읽지 못했습니다';
      return;
    }
    const k = ensureKey();
    k.image = info.image;
    k.iconAuto = true;
    k.icon = '';
    $('f-icon').value = '';
    setVisualMode('image');
    $('f-image-clear').hidden = false;
    $('f-error').textContent = '';
    renderGrid();
    renderPreview();
    scheduleSave();
  } catch (e) {
    $('f-error').textContent = cleanErr(e);
  }
};

/**
 * A path typed (or pasted) into the target field gets its icon and name automatically once the
 * field is left / Enter is pressed — unless the key shows a picture the user chose themselves.
 */
$('f-target').addEventListener('change', async () => {
  const target = $('f-target').value.trim();
  if (!target || /^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return; // URLs have no file icon
  const onPage = pageId;
  const index = selected;
  const k = draft.pages[onPage]?.keys[index];
  if (!k || (k.image && !k.iconAuto)) return;
  let info;
  try {
    info = await api.describeFile(target);
  } catch {
    return; // not an existing file (yet): leave the key as it is
  }
  if (draft.pages[onPage]?.keys[index] !== k || $('f-target').value.trim() !== target) return; // moved on
  if (info.image) {
    k.image = info.image;
    k.iconAuto = true;
    k.icon = '';
  }
  if (!k.title) k.title = info.title;
  if (selected === index && pageId === onPage) renderEditor();
  renderGrid();
  scheduleSave();
});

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
  const id = addFolder(name);
  const k = ensureKey();
  k.action = { type: 'page', pageId: id };
  if (!k.title) k.title = name;
  if (!k.icon) k.icon = '📁';
  renderAll();
  scheduleSave();
};
$('f-clear').onclick = clearSelectedKeys;
$('f-test').onclick = async () => {
  try {
    if ($('f-action').value.startsWith('live:')) {
      $('f-error').textContent = '실시간 표시는 폰 화면에서 확인하세요';
      return;
    }
    const action = readAction($('f-action').value);
    if (['page', 'back', 'pageNext', 'pagePrev'].includes(action.type)) {
      $('f-error').textContent = '페이지 이동은 폰에서만 테스트할 수 있습니다';
      return;
    }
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
  NumpadAdd: 'numpadadd', NumpadSubtract: 'numpadsubtract', NumpadMultiply: 'numpadmultiply',
  NumpadDivide: 'numpaddivide', NumpadDecimal: 'numpaddecimal', NumpadEnter: 'numpadenter',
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
    case 'back':
    case 'pageNext':
    case 'pagePrev':
      return { type };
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

/** `where` is a step number (multi action) or a label such as "길게 누르기". */
function validateStep(s, where) {
  const w = typeof where === 'number' ? `${where}번 단계` : where;
  if (s.type === 'hotkey' && !s.keys.length) throw new Error(`${w}: 키 조합을 입력하세요`);
  if (s.type === 'open' && !s.target) throw new Error(`${w}: 열 대상을 입력하세요`);
  if (s.type === 'delay' && !(s.ms >= 0 && s.ms <= 60000)) throw new Error(`${w}: 대기 시간은 0~60000ms`);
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
    case 'none':
    case 'back':
    case 'pageNext':
    case 'pagePrev':
      return el('span');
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

// ---------------- live keys ----------------

const LIVE_NOTES = {
  clock: '현재 시각을 1초마다 갱신합니다.',
  timer: '누르면 시작/일시정지, 길게 누르면 초기화. 끝나면 빨갛게 깜빡이고, 한 번 누르면 멈춥니다.',
  stopwatch: '누르면 시작/일시정지, 길게 누르면 0으로 돌아갑니다.',
  system: 'CPU · 메모리 · GPU 사용량을 1초마다 보여줍니다. GPU는 처음 몇 초 동안 "--"로 표시됩니다.',
  speaker: 'PC의 실제 스피커 상태(볼륨 · 음소거)를 보여주고, 누르면 음소거를 켜고 끕니다. 키보드나 Windows에서 바꿔도 바로 반영됩니다.',
  mic: 'PC의 실제 마이크 음소거 상태를 보여주고, 누르면 켜고 끕니다. 회의 프로그램 밖에서 바꿔도 바로 반영됩니다.',
};

function liveKindChosen() {
  const v = $('f-action').value;
  return v.startsWith('live:') ? v.slice(5) : '';
}

/** Live actions draw the key themselves: hide icon/image choice, show the matching note. */
function showLiveFields() {
  const kind = liveKindChosen();
  $('f-live-note').hidden = !kind;
  $('f-live-note').textContent = LIVE_NOTES[kind] ?? '';
  $('f-visual-box').hidden = !!kind;
  $('f-visual-live-note').hidden = !kind;
}

function readLive() {
  const kind = liveKindChosen();
  if (!kind) return null;
  if (kind === 'clock') {
    const format = $('f-live-clock-format').value;
    return format === 'time' ? { kind } : { kind, format };
  }
  if (kind === 'timer') {
    const min = Math.max(0, Math.min(1440, Number($('f-live-min').value) || 0));
    const sec = Math.max(0, Math.min(59, Number($('f-live-sec').value) || 0));
    return { kind, seconds: Math.max(1, min * 60 + sec) };
  }
  return { kind };
}

$('f-action').addEventListener('change', showLiveFields);

// ---------------- long press & toggle ----------------

let longDraft = null; // KeyAction | null
let repeatDraft = null; // interval in ms | null (repeat while held)
let toggleDraft = null; // { action, title?, icon?, color? } | null

/** Simple actions the long-press / toggle editors offer (no nested multi actions). */
const EXTRA_TYPES = {
  hotkey: '단축키', text: '텍스트 입력', open: '열기 (앱 / 파일 / URL)', media: '미디어 / 볼륨',
  back: '뒤로', pageNext: '다음 페이지', pagePrev: '이전 페이지', none: '없음',
};

/** A type <select> plus that type's fields, editing `getAction()` in place. */
function actionEditor(select, fieldsBox, getAction, setAction) {
  const a = getAction();
  const types = { ...EXTRA_TYPES };
  if (!types[a.type]) types[a.type] = `${a.type} (단순 편집 불가)`;
  select.replaceChildren(...Object.entries(types).map(([v, t]) => el('option', { value: v, textContent: t })));
  select.value = a.type;
  select.onchange = () => {
    setAction(newStep(select.value));
    fieldsBox.replaceChildren(stepFields(getAction(), commitFromForm));
    commitFromForm();
  };
  fieldsBox.replaceChildren(stepFields(a, commitFromForm));
}

function renderExtras() {
  const longOn = !!longDraft || repeatDraft !== null;
  $('f-long-on').checked = longOn;
  $('f-long').hidden = !longOn;
  $('f-long-mode').value = repeatDraft !== null ? 'repeat' : 'action';
  $('f-long-action').hidden = repeatDraft !== null;
  $('f-long-repeat').hidden = repeatDraft === null;
  if (repeatDraft !== null) $('f-repeat-interval').value = String(repeatDraft / 1000);
  if (longDraft) {
    actionEditor($('f-long-type'), $('f-long-fields'), () => longDraft, (a) => (longDraft = a));
  }
  $('f-toggle-on').checked = !!toggleDraft;
  $('f-toggle').hidden = !toggleDraft;
  if (toggleDraft) {
    $('f-t-title').value = toggleDraft.title ?? '';
    $('f-t-icon').value = toggleDraft.icon ?? '';
    $('f-t-color').value = toggleDraft.color || bgColor.value.slice(0, 7);
    actionEditor($('f-t-type'), $('f-t-fields'), () => toggleDraft.action, (a) => (toggleDraft.action = a));
  }
}

$('f-long-mode').onchange = (e) => {
  if (e.target.value === 'repeat') {
    repeatDraft = repeatDraft ?? 200;
    longDraft = null;
  } else {
    repeatDraft = null;
    longDraft = longDraft ?? newStep('hotkey');
  }
  renderExtras();
  commitFromForm();
};
$('f-repeat-interval').addEventListener('input', () => {
  const sec = Number($('f-repeat-interval').value);
  if (!(sec > 0)) return;
  repeatDraft = Math.min(5000, Math.max(50, Math.round((sec * 1000) / 50) * 50));
});
$('f-long-on').onchange = (e) => {
  repeatDraft = null;
  longDraft = e.target.checked ? newStep('hotkey') : null;
  renderExtras();
  if (!longDraft) commitFromForm(); // a new empty hotkey isn't valid yet; commit once it's filled in
};
$('f-toggle-on').onchange = (e) => {
  if (e.target.checked) {
    // Most toggles send the same thing both times (e.g. a mute shortcut): start from a copy.
    let first;
    try {
      first = readAction($('f-action').value);
    } catch {
      first = { type: 'none' };
    }
    const simple = EXTRA_TYPES[first.type] ? first : { type: 'none' };
    toggleDraft = { action: structuredClone(simple), title: '', icon: '', color: '' };
  } else toggleDraft = null;
  renderExtras();
  commitFromForm();
};
for (const [id, field] of [['f-t-title', 'title'], ['f-t-icon', 'icon'], ['f-t-color', 'color']]) {
  $(id).addEventListener('input', () => {
    if (toggleDraft) toggleDraft[field] = $(id).value;
  });
}

// ---------------- icon palette ----------------

const ICON_SETS = {
  '미디어': '▶️ ⏸️ ⏯️ ⏹️ ⏺️ ⏭️ ⏮️ 🔊 🔉 🔈 🔇 🎵 🎶 🎧 🎤 🎙️ 📻 🎚️',
  '방송·회의': '🔴 🟢 📹 🎥 📷 📸 💬 🗨️ 📞 ☎️ 👥 🙋 ✋ 👍 👏 🎬 📺 🖥️',
  '작업': '📋 📥 📤 ✂️ 📝 ✏️ 🔍 💾 🗂️ 📁 📂 🗑️ ↩️ ↪️ 🔄 ✅ ❌ ⚠️',
  '앱·시스템': '🌐 💻 ⌨️ 🖱️ 🧮 📅 ⏰ ⏱️ 🔒 🔓 ⚙️ 🛠️ 🔋 💡 🌙 ☀️ 🔔 🔕',
  '이동': '⬅️ ➡️ ⬆️ ⬇️ 🏠 🔙 🔜 ⏫ ⏬ 🔀 🔁 📌',
  '숫자·기호': '0️⃣ 1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣ 8️⃣ 9️⃣ ➕ ➖ ✖️ ➗ • 🟰',
  '기타': '⭐ ❤️ 🔥 🚀 🎮 🎯 🎉 😀 😂 🤔 👋 ☕ 🍕 💰 📈 🐛',
};

function renderPalette() {
  const box = $('icon-palette');
  box.replaceChildren();
  for (const [cat, list] of Object.entries(ICON_SETS)) {
    box.append(el('div', { className: 'cat', textContent: cat }));
    for (const icon of list.split(' ')) {
      const b = el('button', { type: 'button', textContent: icon, title: icon });
      b.onclick = () => {
        $('f-icon').value = icon;
        const k = ensureKey();
        delete k.image; // an emoji replaces a picture
        $('f-image-clear').hidden = true;
        commitFromForm();
      };
      box.append(b);
    }
  }
}
$('f-icon-pick').onclick = () => {
  const box = $('icon-palette');
  if (box.hidden && !box.childElementCount) renderPalette();
  box.hidden = !box.hidden;
};

// ---------------- profile import / export ----------------

$('profile-export').onclick = async () => {
  try {
    const file = await api.exportProfile();
    if (file) $('save-status').textContent = `내보냄: ${file.split(/[\\/]/).pop()}`;
  } catch (e) {
    $('save-status').textContent = '내보내기 실패: ' + cleanErr(e);
  }
};
$('profile-import').onclick = async () => {
  const ok = await confirmDialog(
    '가져온 버튼 구성이 지금 구성을 덮어씁니다. 계속할까요?\n(필요하면 먼저 "내보내기"로 백업하세요)',
  );
  if (!ok) return;
  try {
    const name = await api.importProfile();
    if (!name) return;
    pageId = null;
    selected = null;
    multi.clear();
    $('save-status').textContent = `가져옴: ${name}`;
    // The import replaced the profile on the PC; take it as-is instead of our stale draft.
    applyState(await api.getState());
  } catch (e) {
    $('save-status').textContent = '가져오기 실패: ' + cleanErr(e);
  }
};

function confirmDialog(message) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `<form method="dialog"><p style="white-space:pre-line;margin:0 0 12px"></p><div class="row gap"><span class="spacer"></span><button value="cancel">취소</button><button value="ok">계속</button></div></form>`;
    dlg.querySelector('p').textContent = message;
    dlg.style.cssText = 'background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:10px;max-width:420px';
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    dlg.showModal();
  });
}

new ResizeObserver(() => draft && renderGrid()).observe(document.querySelector('.deck-wrap'));

init();
