import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DEFAULT_PORT, KeyAction, PairedDevice, Profile, pageGrid } from './protocol';

/** Top-level pages in order; always starts with the home page and only lists existing pages. */
export function pageOrderOf(p: Profile): string[] {
  const order = (p.pageOrder ?? []).filter((id, i, a) => p.pages[id] && a.indexOf(id) === i);
  if (!order.includes(p.homePageId)) order.unshift(p.homePageId);
  return order;
}

const ACTION_TYPES = new Set<KeyAction['type']>([
  'none', 'hotkey', 'text', 'open', 'media', 'page', 'back', 'pageNext', 'pagePrev', 'delay', 'multi',
]);

function validateAction(a: KeyAction | undefined, where: string): void {
  if (!a || !ACTION_TYPES.has(a.type)) throw new Error(`${where}: unknown action ${(a as any)?.type}`);
  if (a.type === 'multi') {
    if (!Array.isArray(a.steps)) throw new Error(`${where}: multi steps must be an array`);
    a.steps.forEach((s, i) => validateAction(s, `${where} step ${i + 1}`));
  }
}

export interface AppConfig {
  serverId: string;
  serverName: string;
  port: number;
  profile: Profile;
  devices: PairedDevice[];
  /** Start with the OS login (installed builds only). */
  openAtLogin: boolean;
  /**
   * Phone deck screen timeout, applied to every connected phone:
   * -1 = always on, 0 = follow the phone's own setting, N = go dark after N idle minutes.
   */
  phoneScreenTimeout: number;
}

export function defaultProfile(): Profile {
  return {
    id: 'default',
    name: 'Default',
    rows: 3,
    cols: 5,
    homePageId: 'home',
    pageOrder: ['home', 'page2'],
    pages: {
      home: {
        id: 'home',
        name: 'Home',
        keys: {
          '0': { title: 'Copy', icon: '📋', color: '#2d6cdf', action: { type: 'hotkey', keys: ['mod', 'c'] } },
          '1': { title: 'Paste', icon: '📥', color: '#2d6cdf', action: { type: 'hotkey', keys: ['mod', 'v'] } },
          '2': {
            title: 'Undo',
            icon: '↩️',
            color: '#555c66',
            action: { type: 'hotkey', keys: ['mod', 'z'] },
            // Hold for Redo: Ctrl+Y on Windows (Notepad etc. ignore Ctrl+Shift+Z), Cmd+Shift+Z on macOS.
            longAction: {
              type: 'hotkey',
              keys: process.platform === 'darwin' ? ['cmd', 'shift', 'z'] : ['ctrl', 'y'],
            },
          },
          '3': { title: 'Browser', icon: '🌐', color: '#1f8a5b', action: { type: 'open', target: 'https://www.google.com' } },
          '4': { title: 'Media', icon: '🎵', color: '#7a3fd1', action: { type: 'page', pageId: 'media' } },
          // Toggle example: the key shows ▶ / ⏸ alternately.
          '5': {
            title: '재생',
            icon: '▶️',
            color: '#333842',
            action: { type: 'media', command: 'playpause' },
            toggle: { title: '일시정지', icon: '⏸️', color: '#1f5a8a', action: { type: 'media', command: 'playpause' } },
          },
          // Hold to keep changing the volume.
          '6': { title: 'Vol -', icon: '🔉', color: '#333842', action: { type: 'media', command: 'voldown' }, repeat: { intervalMs: 150 } },
          '7': { title: 'Vol +', icon: '🔊', color: '#333842', action: { type: 'media', command: 'volup' }, repeat: { intervalMs: 150 } },
          // Shows the PC's real speaker state (stays right when muted elsewhere); press = mute.
          '8': { color: '#333842', live: { kind: 'speaker' }, action: { type: 'none' } },
          '9': { title: 'Hello', icon: '👋', color: '#c2571a', action: { type: 'text', text: '안녕하세요! Hello from JS-Deck' } },
          '14': { title: '다음 페이지', icon: '➡️', color: '#555c66', action: { type: 'pageNext' } },
        },
      },
      page2: {
        id: 'page2',
        name: '페이지 2',
        keys: {
          '0': { title: '이전 페이지', icon: '⬅️', color: '#555c66', action: { type: 'pagePrev' } },
          '1': { title: '계산기', icon: '🧮', color: '#1f8a5b', action: { type: 'open', target: process.platform === 'darwin' ? '/System/Applications/Calculator.app' : 'calc.exe' } },
          '2': { color: '#1d2b3a', live: { kind: 'clock' }, action: { type: 'none' } },
          '3': { title: '5분 타이머', color: '#2d3a1d', live: { kind: 'timer', seconds: 300 }, action: { type: 'none' } },
          '4': { color: '#3a2d1d', live: { kind: 'stopwatch' }, action: { type: 'none' } },
          '5': { color: '#1f2633', live: { kind: 'system' }, action: { type: 'open', target: 'taskmgr.exe' } },
          '6': { color: '#333842', live: { kind: 'mic' }, action: { type: 'none' } },
        },
      },
      media: {
        id: 'media',
        name: 'Media',
        keys: {
          '0': { title: 'Back', icon: '⬅️', color: '#555c66', action: { type: 'back' } },
          '1': { title: 'Prev', icon: '⏮️', color: '#7a3fd1', action: { type: 'media', command: 'prev' } },
          '2': { title: 'Play/Pause', icon: '⏯️', color: '#7a3fd1', action: { type: 'media', command: 'playpause' } },
          '3': { title: 'Next', icon: '⏭️', color: '#7a3fd1', action: { type: 'media', command: 'next' } },
          '4': { title: 'Stop', icon: '⏹️', color: '#7a3fd1', action: { type: 'media', command: 'stop' } },
        },
      },
    },
  };
}

function defaultConfig(): AppConfig {
  return {
    serverId: randomUUID(),
    serverName: os.hostname(),
    port: DEFAULT_PORT,
    profile: defaultProfile(),
    devices: [],
    openAtLogin: true,
    phoneScreenTimeout: 5,
  };
}

/** Validates a profile coming from the editor UI. Throws on invalid input. */
export function validateProfile(p: Profile): void {
  if (!p || typeof p !== 'object') throw new Error('profile must be an object');
  if (!Number.isInteger(p.rows) || p.rows < 1 || p.rows > 8) throw new Error('rows must be 1..8');
  if (!Number.isInteger(p.cols) || p.cols < 1 || p.cols > 8) throw new Error('cols must be 1..8');
  if (!p.pages || !p.pages[p.homePageId]) throw new Error('homePageId must reference an existing page');
  for (const [id, page] of Object.entries(p.pages)) {
    if (page.id !== id) throw new Error(`page id mismatch: ${id}`);
    for (const dim of ['rows', 'cols'] as const) {
      const v = page[dim];
      if (v !== undefined && (!Number.isInteger(v) || v < 1 || v > 8)) throw new Error(`page ${page.id}: ${dim} must be 1..8`);
    }
    const size = pageGrid(p, page);
    if (page.hidden !== undefined) {
      if (!page.hidden || typeof page.hidden !== 'object') throw new Error(`page ${page.id}: hidden must be an object`);
      for (const [pos, key] of Object.entries(page.hidden)) {
        const m = /^(\d),(\d)$/.exec(pos);
        if (!m || Number(m[1]) > 7 || Number(m[2]) > 7) throw new Error(`hidden key ${page.id}/${pos}: bad position`);
        validateAction(key?.action, `hidden key ${page.id}/${pos}`);
      }
    }
    for (const [idx, key] of Object.entries(page.keys)) {
      const n = Number(idx);
      const where = `key ${page.id}/${idx}`;
      // (message starts with "key <page>/<index>" so repairProfile can drop just this key)
      if (!Number.isInteger(n) || n < 0 || n >= size.rows * size.cols) throw new Error(`${where}: index out of range`);
      validateAction(key.action, where);
      if (key.longAction) validateAction(key.longAction, `${where} long press`);
      if (key.toggle) validateAction(key.toggle.action, `${where} toggle`);
      for (const img of [key.image, key.toggle?.image]) {
        if (img && img.length > 512 * 1024) throw new Error(`${where} image is too large (max 512KB)`);
      }
      if (key.repeat !== undefined) {
        const ms = key.repeat?.intervalMs;
        if (!Number.isInteger(ms) || ms < 50 || ms > 5000) throw new Error(`${where}: repeat interval must be 50..5000 ms`);
      }
      if (key.titlePosition && !['top', 'middle', 'bottom', 'hidden'].includes(key.titlePosition)) {
        throw new Error(`${where}: bad titlePosition`);
      }
      if (key.titleSize && !['small', 'medium', 'large'].includes(key.titleSize)) {
        throw new Error(`${where}: bad titleSize`);
      }
      if (key.live) {
        const kinds = ['clock', 'timer', 'stopwatch', 'system', 'speaker', 'mic', 'cpu', 'memory', 'gpu'];
        if (!kinds.includes(key.live.kind)) throw new Error(`${where}: unknown live kind ${key.live.kind}`);
        if (key.live.kind === 'timer') {
          const s = key.live.seconds;
          if (!Number.isInteger(s) || s < 1 || s > 24 * 3600) throw new Error(`${where}: timer must be 1s..24h`);
        }
      }
    }
  }
  if (p.background !== undefined) {
    const bg = p.background;
    if (!bg || typeof bg.image !== 'string' || !bg.image.startsWith('data:image/')) throw new Error('background must be an image');
    if (bg.image.length > 4 * 1024 * 1024) throw new Error('background image is too large (max 4MB)');
    if (bg.dim !== undefined && !(bg.dim >= 0 && bg.dim <= 0.9)) throw new Error('background dim must be 0..0.9');
  }
  if (p.pageOrder !== undefined) {
    if (!Array.isArray(p.pageOrder)) throw new Error('pageOrder must be an array');
    for (const id of p.pageOrder) if (!p.pages[id]) throw new Error(`pageOrder references missing page: ${id}`);
  }
}

/** JSON-file backed config. Emits 'change' after every save. */
/**
 * Drops the keys (and broken pages) that fail validation instead of throwing the whole config
 * away, so one bad key can't cost the user every button and paired phone. Returns true when
 * something had to be removed. Throws only when the profile can't be saved at all.
 */
export function repairProfile(cfg: AppConfig): boolean {
  let removed = false;
  let defaulted = false;
  for (let guard = 0; guard < 1000; guard++) {
    try {
      validateProfile(cfg.profile);
      return removed;
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      const h = /^hidden key ([^/\s]+)\/(\d,\d)/.exec(msg);
      const hiddenPage = h && cfg.profile?.pages?.[h[1]];
      if (hiddenPage?.hidden?.[h![2]]) {
        console.warn(`[config] removed invalid hidden key ${h![1]}/${h![2]}:`, msg);
        delete hiddenPage.hidden[h![2]];
        removed = true;
        continue;
      }
      const m = /^key ([^/\s]+)\/(\d+)/.exec(msg);
      const page = m && cfg.profile?.pages?.[m[1]];
      if (!m || !page || !page.keys?.[m[2]]) {
        // Not one key's fault: start from the default buttons but keep phones and settings.
        if (defaulted) throw e;
        defaulted = true;
        console.warn('[config] profile unusable, using the default buttons:', e?.message ?? e);
        cfg.profile = defaultProfile();
        removed = true;
        continue;
      }
      console.warn(`[config] removed invalid key ${m[1]}/${m[2]}:`, e?.message ?? e);
      delete page.keys[m[2]];
      removed = true;
    }
  }
  throw new Error('profile could not be repaired');
}

export class ConfigStore extends EventEmitter {
  private data: AppConfig;
  private readonly file: string;

  constructor(dataDir: string) {
    super();
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'config.json');
    this.data = this.load();
  }

  private load(): AppConfig {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<AppConfig>;
      const merged = { ...defaultConfig(), ...raw } as AppConfig;
      if (repairProfile(merged)) {
        // Some keys did not pass the checks: keep a copy of the original, use the rest.
        try {
          fs.copyFileSync(this.file, this.file + '.broken');
        } catch {
          /* ignore */
        }
        this.write(merged);
      }
      return merged;
    } catch (e: any) {
      if (e?.code !== 'ENOENT') {
        console.warn(`[config] could not read ${this.file}, using defaults:`, e?.message ?? e);
        try {
          fs.copyFileSync(this.file, this.file + '.broken');
        } catch {
          /* ignore */
        }
      }
      const cfg = defaultConfig();
      this.write(cfg);
      return cfg;
    }
  }

  private write(cfg: AppConfig): void {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    // Antivirus / search indexer / backup tools sometimes hold the file for a moment.
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, this.file);
        return;
      } catch (e: any) {
        if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
        const until = Date.now() + 50 * (attempt + 1);
        while (Date.now() < until) {
          /* short wait, then try again */
        }
      }
    }
  }

  get(): AppConfig {
    return this.data;
  }

  update(mutator: (cfg: AppConfig) => void): void {
    const next: AppConfig = structuredClone(this.data);
    mutator(next);
    validateProfile(next.profile);
    // Write first: if that fails nothing changes (memory, phones and disk stay the same).
    this.write(next);
    this.data = next;
    this.emit('change', next);
  }
}
