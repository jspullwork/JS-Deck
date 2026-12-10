/**
 * OS-level keyboard / clipboard injection, backed by nut-js (libnut prebuilt binaries
 * for Windows / macOS / Linux).
 *
 * macOS note: the app must be granted "Accessibility" permission
 * (System Settings > Privacy & Security > Accessibility) or key events are silently dropped.
 */
import type { MediaCommand } from './protocol';
import { winHotkey, winMedia, winSendInputAvailable } from './win-sendinput';

type NutModule = typeof import('@nut-tree-fork/nut-js');

let nut: NutModule | null = null;
function loadNut(): NutModule {
  if (!nut) {
    nut = require('@nut-tree-fork/nut-js') as NutModule;
    nut.keyboard.config.autoDelayMs = 0;
  }
  return nut;
}

const isMac = process.platform === 'darwin';

/** Friendly key name -> nut-js Key enum member name. */
const ALIASES: Record<string, string> = {
  ctrl: 'LeftControl',
  control: 'LeftControl',
  shift: 'LeftShift',
  alt: 'LeftAlt',
  option: 'LeftAlt',
  opt: 'LeftAlt',
  cmd: 'LeftCmd',
  command: 'LeftCmd',
  meta: 'LeftSuper',
  win: 'LeftWin',
  super: 'LeftSuper',
  mod: isMac ? 'LeftCmd' : 'LeftControl',
  enter: 'Enter',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  capslock: 'CapsLock',
  printscreen: 'Print',
  menu: 'Menu',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'LeftBracket',
  ']': 'RightBracket',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '`': 'Grave',
};

const MEDIA: Record<MediaCommand, string> = {
  playpause: 'AudioPlay',
  next: 'AudioNext',
  prev: 'AudioPrev',
  stop: 'AudioStop',
  volup: 'AudioVolUp',
  voldown: 'AudioVolDown',
  mute: 'AudioMute',
};

/** Resolves a friendly key name to a nut-js enum member name, or throws. */
export function resolveKeyName(name: string): string {
  const n = name.trim();
  const lower = n.toLowerCase();
  let member: string | undefined = ALIASES[lower];
  if (!member && /^[a-z]$/.test(lower)) member = lower.toUpperCase();
  if (!member && /^[0-9]$/.test(lower)) member = 'Num' + lower;
  if (!member && /^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) member = lower.toUpperCase();
  if (!member) member = n; // allow raw nut-js names such as "NumPad5"
  const { Key } = loadNut();
  if (!(member in Key)) throw new Error(`Unknown key: "${name}"`);
  return member;
}

export interface InputDriver {
  hotkey(keys: string[]): Promise<void>;
  media(command: MediaCommand): Promise<void>;
  typeText(text: string): Promise<void>;
  pasteText(text: string): Promise<void>;
}

export class NutInputDriver implements InputDriver {
  async hotkey(names: string[]): Promise<void> {
    if (names.length === 0) throw new Error('hotkey has no keys');
    // Windows: one atomic SendInput batch (see win-sendinput.ts for why).
    if (winSendInputAvailable()) {
      winHotkey(names);
      return;
    }
    const { keyboard, Key } = loadNut();
    const keys = names.map((n) => (Key as any)[resolveKeyName(n)] as number);
    try {
      await keyboard.pressKey(...keys);
    } finally {
      // Always let go, even if pressing failed part-way, so no modifier stays stuck down.
      for (const k of [...keys].reverse()) {
        try {
          await keyboard.releaseKey(k);
        } catch {
          /* keep releasing the rest */
        }
      }
    }
  }

  async media(command: MediaCommand): Promise<void> {
    if (winSendInputAvailable()) {
      winMedia(command);
      return;
    }
    const member = MEDIA[command];
    if (!member) throw new Error(`Unknown media command: ${command}`);
    const { keyboard, Key } = loadNut();
    const key = (Key as any)[member] as number;
    await keyboard.pressKey(key);
    await keyboard.releaseKey(key);
  }

  async typeText(text: string): Promise<void> {
    await loadNut().keyboard.type(text);
  }

  /** Puts text on the clipboard, sends Cmd/Ctrl+V, then restores the previous clipboard. */
  async pasteText(text: string): Promise<void> {
    const { clipboard } = loadNut();
    let previous: string | null = null;
    try {
      previous = await clipboard.getContent();
    } catch {
      /* clipboard may hold non-text data */
    }
    await clipboard.setContent(text);
    await this.hotkey(['mod', 'v']);
    if (previous !== null) {
      const restore = previous;
      setTimeout(() => clipboard.setContent(restore).catch(() => {}), 400);
    }
  }
}

/** Driver that only logs — used for tests (JSDECK_DRY_RUN=1). */
export class DryRunInputDriver implements InputDriver {
  readonly log: string[] = [];
  async hotkey(keys: string[]) {
    keys.forEach(resolveKeyName);
    this.log.push(`hotkey ${keys.join('+')}`);
  }
  async media(command: MediaCommand) {
    if (!MEDIA[command]) throw new Error(`Unknown media command: ${command}`);
    this.log.push(`media ${command}`);
  }
  async typeText(text: string) {
    this.log.push(`type ${text}`);
  }
  async pasteText(text: string) {
    this.log.push(`paste ${text}`);
  }
}
