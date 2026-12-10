import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DEFAULT_PORT, PairedDevice, Profile } from './protocol';

export interface AppConfig {
  serverId: string;
  serverName: string;
  port: number;
  profile: Profile;
  devices: PairedDevice[];
  /** Start with the OS login (installed builds only). */
  openAtLogin: boolean;
}

export function defaultProfile(): Profile {
  return {
    id: 'default',
    name: 'Default',
    rows: 3,
    cols: 5,
    homePageId: 'home',
    pages: {
      home: {
        id: 'home',
        name: 'Home',
        keys: {
          '0': { title: 'Copy', icon: '📋', color: '#2d6cdf', action: { type: 'hotkey', keys: ['mod', 'c'] } },
          '1': { title: 'Paste', icon: '📥', color: '#2d6cdf', action: { type: 'hotkey', keys: ['mod', 'v'] } },
          '2': { title: 'Undo', icon: '↩️', color: '#555c66', action: { type: 'hotkey', keys: ['mod', 'z'] } },
          '3': { title: 'Browser', icon: '🌐', color: '#1f8a5b', action: { type: 'open', target: 'https://www.google.com' } },
          '4': { title: 'Media', icon: '🎵', color: '#7a3fd1', action: { type: 'page', pageId: 'media' } },
          '5': { title: 'Play/Pause', icon: '⏯️', color: '#333842', action: { type: 'media', command: 'playpause' } },
          '6': { title: 'Vol -', icon: '🔉', color: '#333842', action: { type: 'media', command: 'voldown' } },
          '7': { title: 'Vol +', icon: '🔊', color: '#333842', action: { type: 'media', command: 'volup' } },
          '8': { title: 'Mute', icon: '🔇', color: '#333842', action: { type: 'media', command: 'mute' } },
          '9': { title: 'Hello', icon: '👋', color: '#c2571a', action: { type: 'text', text: '안녕하세요! Hello from JS-Deck' } },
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
    for (const [idx, key] of Object.entries(page.keys)) {
      const n = Number(idx);
      if (!Number.isInteger(n) || n < 0 || n >= p.rows * p.cols) {
        throw new Error(`key index out of range: ${page.id}/${idx}`);
      }
      if (!key.action || typeof key.action.type !== 'string') throw new Error(`key ${page.id}/${idx} has no action`);
      if (key.image && key.image.length > 512 * 1024) {
        throw new Error(`key ${page.id}/${idx} image is too large (max 512KB)`);
      }
    }
  }
}

/** JSON-file backed config. Emits 'change' after every save. */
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
      validateProfile(merged.profile);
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
    fs.renameSync(tmp, this.file);
  }

  get(): AppConfig {
    return this.data;
  }

  update(mutator: (cfg: AppConfig) => void): void {
    const next: AppConfig = structuredClone(this.data);
    mutator(next);
    validateProfile(next.profile);
    this.data = next;
    this.write(next);
    this.emit('change', next);
  }
}
