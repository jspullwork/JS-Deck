/**
 * Turns a file / app / shortcut path into key defaults: title + icon image.
 * Used when the user picks a target with "찾기…" or drops a file on a key.
 */
import { app, nativeImage, shell } from 'electron';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commandFile, parseCommand, ParsedCommand } from './core/command';
import { findProgramWindow, findWebAppWindow, TopWindow } from './core/win-windows';

export interface FileKeyInfo {
  /** What the key should open (the shortcut itself for .lnk, so its args/working dir are kept). */
  target: string;
  title: string;
  /** KEY_IMAGE_SIZE PNG data URL, or undefined if no icon could be read. */
  image?: string;
}

/** Key pictures are stored at this size; phones show keys at roughly 200–350 physical pixels. */
export const KEY_IMAGE_SIZE = 256;

function cleanTitle(p: string): string {
  const base = path.basename(p.replace(/[\\/]+$/, ''));
  return base.replace(/\.(exe|lnk|app|url|bat|cmd)$/i, '') || base;
}

/** Expands %VAR% (shortcut icon paths often use %windir% / %ProgramFiles%). */
function expandEnv(p: string): string {
  return p.replace(/%([^%]+)%/g, (m, name) => process.env[name] ?? process.env[name.toUpperCase()] ?? m);
}

/** For a Windows .lnk, the file whose icon should be shown. */
function shortcutIconSource(p: string): string {
  if (process.platform !== 'win32' || !/\.lnk$/i.test(p)) return p;
  try {
    const link = shell.readShortcutLink(p);
    // An explicit icon (e.g. "C:\\app\\icon.ico") wins over the target executable.
    const icon = link.icon ? expandEnv(link.icon) : '';
    if (icon && fs.existsSync(icon)) return icon;
    const target = link.target ? expandEnv(link.target) : '';
    if (target && fs.existsSync(target)) return target;
  } catch {
    /* broken shortcut: fall back to the .lnk itself */
  }
  return p;
}

/**
 * Windows: the 256x256 "jumbo" icon from the shell image list — what Explorer shows in
 * "Extra large icons" view. Electron's getFileIcon tops out at 48px, and its thumbnail API
 * fails for executables on some machines, which made keys blurry.
 */
const JUMBO_ICON_PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class JsDeckJumboIcon {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEINFO {
    public IntPtr hIcon; public int iIcon; public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
  }
  [ComImport, Guid("46EB5926-582E-4017-9FDF-E8998DAA0950"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IImageList {
    [PreserveSig] int Add(IntPtr a, IntPtr b, ref int c);
    [PreserveSig] int ReplaceIcon(int i, IntPtr h, ref int pi);
    [PreserveSig] int SetOverlayImage(int a, int b);
    [PreserveSig] int Replace(int i, IntPtr a, IntPtr b);
    [PreserveSig] int AddMasked(IntPtr a, int b, ref int c);
    [PreserveSig] int Draw(IntPtr p);
    [PreserveSig] int Remove(int i);
    [PreserveSig] int GetIcon(int i, int flags, ref IntPtr picon);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SHGetFileInfo(string path, uint attr, ref SHFILEINFO info, uint size, uint flags);
  [DllImport("shell32.dll")]
  static extern int SHGetImageList(int list, ref Guid riid, out IImageList ppv);
  [DllImport("user32.dll")]
  static extern bool DestroyIcon(IntPtr h);
  public static void Save(string path, string outPng) {
    SHFILEINFO info = new SHFILEINFO();
    SHGetFileInfo(path, 0, ref info, (uint)Marshal.SizeOf(info), 0x4000); // SHGFI_SYSICONINDEX
    Guid iid = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
    IImageList list;
    if (SHGetImageList(4, ref iid, out list) != 0) throw new Exception("no jumbo image list"); // SHIL_JUMBO
    IntPtr h = IntPtr.Zero;
    list.GetIcon(info.iIcon, 1, ref h); // ILD_TRANSPARENT
    if (h == IntPtr.Zero) throw new Exception("no icon");
    try {
      using (Icon ic = Icon.FromHandle(h))
      using (Bitmap bmp = ic.ToBitmap()) bmp.Save(outPng, ImageFormat.Png);
    } finally { DestroyIcon(h); }
  }
}
'@
[JsDeckJumboIcon]::Save($env:JSDECK_ICON_SRC, $env:JSDECK_ICON_OUT)
`;

function windowsJumboIcon(file: string): Promise<Electron.NativeImage | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const out = path.join(os.tmpdir(), `jsdeck-icon-${process.pid}-${Date.now()}.png`);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', JUMBO_ICON_PS],
      // Paths go through the environment so quoting never mangles them.
      { env: { ...process.env, JSDECK_ICON_SRC: path.win32.normalize(file), JSDECK_ICON_OUT: out }, timeout: 15_000, windowsHide: true },
      (err) => {
        let img: Electron.NativeImage | null = null;
        if (!err && fs.existsSync(out)) {
          img = nativeImage.createFromPath(out);
          if (img.isEmpty()) img = null;
        }
        fs.rm(out, { force: true }, () => {});
        resolve(img);
      },
    );
  });
}

/**
 * Crops fully transparent borders. A program that only ships a 32px icon comes back as a
 * small icon in the middle of a 256px canvas; cropping lets it fill the key.
 */
function trimTransparent(img: Electron.NativeImage): Electron.NativeImage {
  const { width: w, height: h } = img.getSize();
  const px = img.toBitmap(); // BGRA
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return img; // fully transparent: leave as is
  // Keep it square (centred) so the icon isn't stretched.
  const side = Math.max(maxX - minX + 1, maxY - minY + 1);
  const cx = Math.round((minX + maxX) / 2);
  const cy = Math.round((minY + maxY) / 2);
  const x = Math.min(Math.max(0, cx - Math.floor(side / 2)), Math.max(0, w - side));
  const y = Math.min(Math.max(0, cy - Math.floor(side / 2)), Math.max(0, h - side));
  if (side >= w && side >= h) return img;
  return img.crop({ x, y, width: Math.min(side, w), height: Math.min(side, h) });
}

async function iconFor(file: string): Promise<Electron.NativeImage | null> {
  // 1) Windows: 256px jumbo icon from the shell (sharpest, works for .exe/.lnk/.ico/documents).
  const jumbo = await windowsJumboIcon(file);
  if (jumbo) return jumbo;
  // 2) Shell thumbnail (macOS QuickLook; on Windows it fails for executables on some machines).
  try {
    const thumb = await nativeImage.createThumbnailFromPath(path.normalize(file), { width: 256, height: 256 });
    if (!thumb.isEmpty()) return thumb;
  } catch {
    /* not supported for this file type */
  }
  // 3) Associated icon (32–48px, blurry when enlarged, but works for any file type).
  try {
    const icon = await app.getFileIcon(file, { size: 'large' });
    if (!icon.isEmpty()) return icon;
  } catch {
    /* ignore */
  }
  return null;
}

/** The app icon fills the whole key; the title is drawn over its lower edge. */
function iconToKeyImage(icon: Electron.NativeImage): string {
  return trimTransparent(icon).resize({ width: KEY_IMAGE_SIZE, height: KEY_IMAGE_SIZE, quality: 'best' }).toDataURL();
}

// ---------- icons for targets with arguments ----------

const normPath = (p: string) => path.win32.normalize(expandEnv(p.trim().replace(/^"(.*)"$/, '$1'))).toLowerCase();
const normArgs = (a: string) => a.trim().replace(/\s+/g, ' ');

/** Start-menu and desktop folders where installers put shortcuts. */
function shortcutFolders(): string[] {
  const e = process.env;
  return [
    e.APPDATA && path.join(e.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    e.PROGRAMDATA && path.join(e.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    e.USERPROFILE && path.join(e.USERPROFILE, 'Desktop'),
    e.PUBLIC && path.join(e.PUBLIC, 'Desktop'),
  ].filter((d): d is string => !!d && fs.existsSync(d));
}

function listShortcuts(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 4) return out;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listShortcuts(full, depth + 1, out);
    else if (/\.lnk$/i.test(ent.name)) out.push(full);
  }
  return out;
}

interface ShortcutInfo {
  lnk: string;
  target: string; // normalised
  args: string; // normalised
  hasIcon: boolean; // the shortcut sets its own icon
}

let shortcutCache: { at: number; list: ShortcutInfo[] } | null = null;

/** Every Start-menu / desktop shortcut, read once and reused for 30 s. */
function allShortcuts(): ShortcutInfo[] {
  if (shortcutCache && Date.now() - shortcutCache.at < 30_000) return shortcutCache.list;
  const list: ShortcutInfo[] = [];
  for (const dir of shortcutFolders()) {
    for (const lnk of listShortcuts(dir)) {
      try {
        const link = shell.readShortcutLink(lnk);
        if (!link.target) continue;
        list.push({ lnk, target: normPath(link.target), args: normArgs(link.args ?? ''), hasIcon: !!link.icon });
      } catch {
        /* unreadable shortcut */
      }
    }
  }
  shortcutCache = { at: Date.now(), list };
  return list;
}

/**
 * A shortcut that runs exactly this program with these arguments (e.g. the "Chrome 앱" shortcut
 * for a Chrome web app, or a desktop shortcut a tool made for its launcher .bat).
 */
function findMatchingShortcut(cmd: ParsedCommand, opts: { needIcon?: boolean } = {}): string | null {
  if (process.platform !== 'win32') return null;
  const file = normPath(cmd.file);
  const args = normArgs(cmd.args);
  const hit = allShortcuts().find((x) => x.target === file && x.args === args && (!opts.needIcon || x.hasIcon));
  return hit?.lnk ?? null;
}

/**
 * Chromium web apps ("--app-id=…"): the browser keeps each app's icon at
 *   <User Data>\<profile>\Web Applications\_crx_<app-id>\<App Name>.ico
 */
function chromiumAppIcon(cmd: ParsedCommand): { ico: string; title: string } | null {
  const appId = /--app-id=([a-p]{32})/i.exec(cmd.args)?.[1];
  const local = process.env.LOCALAPPDATA;
  if (!appId || !local) return null;
  const prof = /--profile-directory=(?:"([^"]+)"|(\S+))/i.exec(cmd.args);
  const profile = prof?.[1] ?? prof?.[2] ?? 'Default';
  const browsers = [
    ['Google', 'Chrome'],
    ['Microsoft', 'Edge'],
    ['Google', 'Chrome Beta'],
    ['BraveSoftware', 'Brave-Browser'],
  ];
  // Look in the browser the command belongs to first.
  const exe = cmd.file.toLowerCase();
  browsers.sort((a, b) => Number(exe.includes(b[1].toLowerCase())) - Number(exe.includes(a[1].toLowerCase())));
  for (const [vendor, name] of browsers) {
    const dir = path.join(local, vendor, name, 'User Data', profile, 'Web Applications', `_crx_${appId}`);
    try {
      const ico = fs.readdirSync(dir).find((f) => /\.ico$/i.test(f));
      if (ico) return { ico: path.join(dir, ico), title: ico.replace(/\.ico$/i, '') };
    } catch {
      /* not this browser / profile */
    }
  }
  return null;
}

export async function describeFile(p: string): Promise<FileKeyInfo> {
  // A target with arguments ("app.exe --flag") takes its icon and title from the program part,
  // unless a better match is known: a shortcut with the same command, or a browser web-app icon.
  const file = commandFile(p);
  if (!file || !fs.existsSync(file)) throw new Error(`파일을 찾을 수 없습니다: ${file || p}`);
  const cmd = parseCommand(p);
  let iconSource = shortcutIconSource(file);
  let title = cleanTitle(file);
  if (cmd) {
    const lnk = findMatchingShortcut(cmd);
    const app = lnk ? null : chromiumAppIcon(cmd);
    if (lnk) {
      iconSource = shortcutIconSource(lnk);
      title = cleanTitle(lnk);
    } else if (app) {
      iconSource = app.ico;
      title = app.title;
    }
  } else if (!/\.lnk$/i.test(file)) {
    // A plain file (e.g. a launcher .bat) that some shortcut gives a proper icon: use that icon,
    // keep the file's own name as the title.
    const lnk = findMatchingShortcut({ file, args: '' }, { needIcon: true });
    if (lnk) iconSource = shortcutIconSource(lnk);
  }
  const icon = await iconFor(iconSource);
  return {
    target: p,
    title,
    image: icon ? iconToKeyImage(icon) : undefined,
  };
}

/** Key defaults for a dropped/typed URL. */
export function describeUrl(url: string): FileKeyInfo {
  let title = url;
  try {
    title = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    /* keep raw */
  }
  return { target: url, title };
}

/**
 * The window of an already-running copy of what `target` starts, if it can be told apart:
 * a program (.exe, or a shortcut to one) by its process path, a Chromium web app by its
 * window title. Documents, scripts and URLs return null (no reliable way to tell).
 */
export function findRunningWindow(target: string): TopWindow | null {
  if (process.platform !== 'win32' || /^[a-z][a-z0-9+.-]*:\/\//i.test(target.trim())) return null;
  let file = commandFile(target);
  let args = parseCommand(target)?.args ?? '';
  if (/\.lnk$/i.test(file)) {
    try {
      const link = shell.readShortcutLink(file);
      if (!link.target) return null;
      file = expandEnv(link.target);
      args = link.args ?? '';
    } catch {
      return null;
    }
  }
  if (!/\.exe$/i.test(file)) return null;
  if (/--app-id=/i.test(args)) {
    const app = chromiumAppIcon({ file, args });
    return app ? findWebAppWindow(path.win32.dirname(file), app.title) : null;
  }
  return findProgramWindow(file);
}
