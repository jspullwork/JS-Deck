/**
 * Windows: find a program's existing top-level window and bring it to the front, so an "open"
 * key switches to an app that is already running instead of starting a second copy.
 */
import * as path from 'node:path';
import { winHotkey } from './win-sendinput';

type Koffi = typeof import('koffi');

export interface TopWindow {
  hwnd: unknown;
  title: string;
  /** Full path of the process that owns the window (lower-case), or '' if unknown. */
  exe: string;
}

interface Api {
  list(): TopWindow[];
  focus(hwnd: unknown): boolean;
}

let api: Api | null | undefined;

function load(): Api | null {
  if (api !== undefined) return api;
  if (process.platform !== 'win32') return (api = null);
  try {
    const koffi = require('koffi') as Koffi;
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    const dwmapi = koffi.load('dwmapi.dll');

    koffi.proto('bool __stdcall JsDeckEnumProc(void *hwnd, intptr_t lParam)');
    const EnumWindows = user32.func('bool __stdcall EnumWindows(JsDeckEnumProc *cb, intptr_t lParam)');
    const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(void *hwnd)');
    const IsIconic = user32.func('bool __stdcall IsIconic(void *hwnd)');
    const GetWindow = user32.func('void * __stdcall GetWindow(void *hwnd, uint32 cmd)');
    const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void *hwnd, _Out_ uint16_t *buf, int max)');
    const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)');
    const ShowWindow = user32.func('bool __stdcall ShowWindow(void *hwnd, int cmd)');
    const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(void *hwnd)');
    const BringWindowToTop = user32.func('bool __stdcall BringWindowToTop(void *hwnd)');
    const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()');
    const OpenProcess = kernel32.func('void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)');
    const QueryFullProcessImageNameW = kernel32.func(
      'bool __stdcall QueryFullProcessImageNameW(void *h, uint32 flags, _Out_ uint16_t *buf, _Inout_ uint32_t *size)',
    );
    const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *h)');
    const DwmGetWindowAttribute = dwmapi.func(
      'int32 __stdcall DwmGetWindowAttribute(void *hwnd, uint32 attr, _Out_ uint32_t *value, uint32 size)',
    );

    const GW_OWNER = 4;
    const SW_RESTORE = 9;
    const DWMWA_CLOAKED = 14;
    const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    const exeOf = (pid: number, cache: Map<number, string>): string => {
      const hit = cache.get(pid);
      if (hit !== undefined) return hit;
      let exe = '';
      const h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (h) {
        const buf = Buffer.alloc(1040);
        const size = [520];
        if (QueryFullProcessImageNameW(h, 0, buf, size)) exe = buf.toString('utf16le', 0, size[0] * 2).toLowerCase();
        CloseHandle(h);
      }
      cache.set(pid, exe);
      return exe;
    };

    api = {
      list() {
        const out: TopWindow[] = [];
        const exes = new Map<number, string>();
        const title = Buffer.alloc(1024);
        EnumWindows((hwnd: unknown) => {
          // Real app windows: visible, not owned by another window, not cloaked (hidden UWP frames), titled.
          if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER)) return true;
          const cloaked = [0];
          if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0]) return true;
          const n = GetWindowTextW(hwnd, title, 512);
          if (n <= 0) return true;
          const pid = [0];
          GetWindowThreadProcessId(hwnd, pid);
          out.push({ hwnd, title: title.toString('utf16le', 0, n * 2), exe: exeOf(pid[0], exes) });
          return true;
        }, 0);
        return out; // top of the Z-order first, i.e. most recently used first
      },
      focus(hwnd) {
        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        // Windows only lets the foreground process hand over focus. A synthetic Alt tap counts as
        // "last input" for us, which lifts that restriction for the next SetForegroundWindow.
        try {
          winHotkey(['alt']);
        } catch {
          /* best effort */
        }
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        const fg = GetForegroundWindow();
        return !!fg && koffi.address(fg) === koffi.address(hwnd);
      },
    };
  } catch (e: any) {
    console.warn('[windows] window lookup unavailable:', e?.message ?? e);
    api = null;
  }
  return api;
}

export function topWindows(): TopWindow[] {
  return load()?.list() ?? [];
}

export function focusWindow(w: TopWindow): boolean {
  return load()?.focus(w.hwnd) ?? false;
}

/**
 * The window of a running program started from `exePath`. Matches the exact path, or — for
 * apps whose launcher starts the real program from a sub folder (Slack: slack\slack.exe →
 * slack\app-4.x\slack.exe) — the same file name inside the launcher's folder.
 */
export function findProgramWindow(exePath: string): TopWindow | null {
  const exe = path.win32.normalize(exePath).toLowerCase();
  const dir = path.win32.dirname(exe) + '\\';
  const base = path.win32.basename(exe);
  return (
    topWindows().find((w) => w.exe === exe || (w.exe.startsWith(dir) && path.win32.basename(w.exe) === base)) ?? null
  );
}

/**
 * The window of a Chromium installed web app named `appName` (e.g. "Google Calendar"):
 * owned by the browser that runs it, titled with the app name, and not a normal browser window
 * (those end in "- Google Chrome" / "- Microsoft Edge").
 */
export function findWebAppWindow(browserDir: string, appName: string): TopWindow | null {
  const dir = path.win32.normalize(browserDir).toLowerCase() + '\\';
  const name = appName.toLowerCase();
  return (
    topWindows().find((w) => {
      if (!w.exe.startsWith(dir)) return false;
      const t = w.title.toLowerCase();
      if (/ - (google chrome|microsoft edge|brave)$/.test(t)) return false;
      return t === name || t.startsWith(name + ' - ') || t.startsWith(name + ' – ') || t.endsWith(' - ' + name);
    }) ?? null
  );
}
