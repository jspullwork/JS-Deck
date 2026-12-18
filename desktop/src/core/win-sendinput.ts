/**
 * Windows: inject a whole key combo (all key-downs, then all key-ups) with ONE SendInput call.
 *
 * Sending press and release separately breaks combos that bring up an elevated window, e.g.
 * Ctrl+Shift+Esc (Task Manager): once that window has focus, Windows (UIPI) blocks input from
 * a normal process, so the separate key-ups never arrive and Ctrl/Shift stay stuck down.
 * A single SendInput batch is delivered before the new window appears.
 */
import type { MediaCommand } from './protocol';

type Koffi = typeof import('koffi');

interface WinApi {
  sendInput: (events: { vk: number; up: boolean }[]) => number;
}

let api: WinApi | null | undefined;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
/**
 * Number pad Enter has the same key code as Enter (0x0D) and differs only by the "extended"
 * flag, so it gets a private code here that is sent as 0x0D + extended.
 */
const VK_NUMPAD_ENTER = 0x10d;
const KEYEVENTF_KEYUP = 0x0002;
const INPUT_KEYBOARD = 1;

/** Keys that need the "extended" flag to behave like the real key (arrows, navigation, media…). */
const EXTENDED = new Set([
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, // page up/down, end, home, arrows
  0x2c, 0x2d, 0x2e, // print screen, insert, delete
  0x5b, 0x5c, 0x5d, // left/right win, apps
  0x6f, 0x90, // numpad divide, num lock
  0xa3, 0xa5, // right ctrl, right alt
  0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb2, 0xb3, // volume + media keys
]);

function load(): WinApi | null {
  if (api !== undefined) return api;
  if (process.platform !== 'win32') return (api = null);
  try {
    const koffi = require('koffi') as Koffi;
    const user32 = koffi.load('user32.dll');
    const KEYBDINPUT = koffi.struct('JSDECK_KEYBDINPUT', {
      wVk: 'uint16',
      wScan: 'uint16',
      dwFlags: 'uint32',
      time: 'uint32',
      dwExtraInfo: 'uintptr_t',
    });
    const MOUSEINPUT = koffi.struct('JSDECK_MOUSEINPUT', {
      dx: 'int32',
      dy: 'int32',
      mouseData: 'uint32',
      dwFlags: 'uint32',
      time: 'uint32',
      dwExtraInfo: 'uintptr_t',
    });
    const HARDWAREINPUT = koffi.struct('JSDECK_HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
    const INPUT_UNION = koffi.union('JSDECK_INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
    const INPUT = koffi.struct('JSDECK_INPUT', { type: 'uint32', u: INPUT_UNION });
    const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, _In_ JSDECK_INPUT *pInputs, int cbSize)');
    const MapVirtualKeyW = user32.func('uint32 __stdcall MapVirtualKeyW(uint32 uCode, uint32 uMapType)');
    const size = koffi.sizeof(INPUT);
    api = {
      sendInput(events) {
        const inputs = events.map(({ vk: code, up }) => {
          const vk = code & 0xff;
          const extended = EXTENDED.has(code) || code === VK_NUMPAD_ENTER;
          return {
            type: INPUT_KEYBOARD,
            u: {
              ki: {
                wVk: vk,
                wScan: MapVirtualKeyW(vk, 0) & 0xffff, // MAPVK_VK_TO_VSC: some apps read scan codes
                dwFlags: (up ? KEYEVENTF_KEYUP : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0),
                time: 0,
                dwExtraInfo: 0,
              },
            },
          };
        });
        return SendInput(inputs.length, inputs, size);
      },
    };
  } catch (e: any) {
    console.warn('[input] SendInput unavailable, using nut-js:', e?.message ?? e);
    api = null;
  }
  return api;
}

/** Friendly key name -> Windows virtual-key code. */
const VK_NAMES: Record<string, number> = {
  ctrl: 0x11, control: 0x11, mod: 0x11,
  shift: 0x10,
  alt: 0x12, option: 0x12, opt: 0x12,
  win: 0x5b, meta: 0x5b, super: 0x5b, cmd: 0x5b, command: 0x5b,
  enter: 0x0d, return: 0x0d,
  esc: 0x1b, escape: 0x1b,
  tab: 0x09, space: 0x20, backspace: 0x08,
  delete: 0x2e, del: 0x2e, insert: 0x2d,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  capslock: 0x14, printscreen: 0x2c, print: 0x2c, menu: 0x5d, numlock: 0x90,
  '-': 0xbd, minus: 0xbd, '=': 0xbb, equal: 0xbb,
  '[': 0xdb, leftbracket: 0xdb, ']': 0xdd, rightbracket: 0xdd, '\\': 0xdc, backslash: 0xdc,
  ';': 0xba, semicolon: 0xba, "'": 0xde, quote: 0xde,
  ',': 0xbc, comma: 0xbc, '.': 0xbe, period: 0xbe, '/': 0xbf, slash: 0xbf, '`': 0xc0, grave: 0xc0,
  // Number pad symbols ("+" itself can't be typed: it separates the keys of a combo).
  numpadadd: 0x6b, numadd: 0x6b, numpadplus: 0x6b, numplus: 0x6b,
  numpadsubtract: 0x6d, numsubtract: 0x6d, numpadminus: 0x6d, numminus: 0x6d,
  numpadmultiply: 0x6a, nummultiply: 0x6a,
  numpaddivide: 0x6f, numdivide: 0x6f,
  numpaddecimal: 0x6e, numdecimal: 0x6e,
  numpadenter: VK_NUMPAD_ENTER, numenter: VK_NUMPAD_ENTER,
};

export function vkFor(name: string): number {
  const n = name.trim().toLowerCase();
  if (VK_NAMES[n] !== undefined) return VK_NAMES[n];
  if (/^[a-z]$/.test(n)) return n.toUpperCase().charCodeAt(0); // 0x41..0x5A
  if (/^[0-9]$/.test(n)) return n.charCodeAt(0); // 0x30..0x39
  let m = /^f([1-9]|1[0-9]|2[0-4])$/.exec(n);
  if (m) return 0x70 + Number(m[1]) - 1;
  m = /^(?:numpad|num)([0-9])$/.exec(n);
  if (m) return 0x60 + Number(m[1]);
  throw new Error(`Unknown key: "${name}"`);
}

const MEDIA_VK: Record<MediaCommand, number> = {
  playpause: 0xb3, next: 0xb0, prev: 0xb1, stop: 0xb2, volup: 0xaf, voldown: 0xae, mute: 0xad,
};

/** True if this process can use the batched Windows path. */
export function winSendInputAvailable(): boolean {
  return load() !== null;
}

/** Press every key in order, release in reverse — all in one SendInput call. */
export function winHotkey(names: string[]): void {
  const w = load();
  if (!w) throw new Error('SendInput unavailable');
  const vks = names.map(vkFor);
  const events = [...vks.map((vk) => ({ vk, up: false })), ...[...vks].reverse().map((vk) => ({ vk, up: true }))];
  const sent = w.sendInput(events);
  if (sent !== events.length) {
    // Blocked part-way (e.g. an elevated window has focus): make sure nothing stays held down.
    w.sendInput(vks.map((vk) => ({ vk, up: true })));
    throw new Error('Windows가 키 입력을 막았습니다 (관리자 권한으로 실행 중인 창이 앞에 있을 수 있습니다)');
  }
}

export function winMedia(command: MediaCommand): void {
  const w = load();
  if (!w) throw new Error('SendInput unavailable');
  const vk = MEDIA_VK[command];
  if (vk === undefined) throw new Error(`Unknown media command: ${command}`);
  w.sendInput([{ vk, up: false }, { vk, up: true }]);
}
