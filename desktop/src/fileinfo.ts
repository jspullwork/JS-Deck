/**
 * Turns a file / app / shortcut path into key defaults: title + icon image.
 * Used when the user picks a target with "찾기…" or drops a file on a key.
 */
import { app, nativeImage, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface FileKeyInfo {
  /** What the key should open (the shortcut itself for .lnk, so its args/working dir are kept). */
  target: string;
  title: string;
  /** 144x144 PNG data URL, or undefined if no icon could be read. */
  image?: string;
}

const KEY_IMAGE_SIZE = 144;
/**
 * The app icon fills the whole key; the title is drawn over its lower edge (with a shadow),
 * the same way as any picture set on a key.
 */
function iconToKeyImage(icon: Electron.NativeImage): string {
  return icon.resize({ width: KEY_IMAGE_SIZE, height: KEY_IMAGE_SIZE, quality: 'best' }).toDataURL();
}

function cleanTitle(p: string): string {
  const base = path.basename(p.replace(/[\\/]+$/, ''));
  return base.replace(/\.(exe|lnk|app|url|bat|cmd)$/i, '') || base;
}

/** For a Windows .lnk, the file whose icon should be shown. */
function shortcutIconSource(p: string): string {
  if (process.platform !== 'win32' || !/\.lnk$/i.test(p)) return p;
  try {
    const link = shell.readShortcutLink(p);
    // An explicit icon (e.g. "C:\\app\\icon.ico") wins over the target executable.
    if (link.icon && fs.existsSync(link.icon)) return link.icon;
    if (link.target && fs.existsSync(link.target)) return link.target;
  } catch {
    /* broken shortcut: fall back to the .lnk itself */
  }
  return p;
}

async function iconFor(file: string): Promise<Electron.NativeImage | null> {
  // 1) Shell thumbnail: gives large, sharp icons for .exe / .app / .ico on Windows and macOS.
  try {
    const thumb = await nativeImage.createThumbnailFromPath(file, { width: 256, height: 256 });
    if (!thumb.isEmpty()) return thumb;
  } catch {
    /* not supported for this file type */
  }
  // 2) Associated icon (smaller, but works for any file type).
  try {
    const icon = await app.getFileIcon(file, { size: 'large' });
    if (!icon.isEmpty()) return icon;
  } catch {
    /* ignore */
  }
  return null;
}

export async function describeFile(p: string): Promise<FileKeyInfo> {
  if (!p || !fs.existsSync(p)) throw new Error(`파일을 찾을 수 없습니다: ${p}`);
  const icon = await iconFor(shortcutIconSource(p));
  return {
    target: p,
    title: cleanTitle(p),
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
