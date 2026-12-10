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
/** App icon size inside the key image; the rest stays transparent (key color + title show through). */
const ICON_SIZE = 88;
const ICON_TOP = 16;

/**
 * Places the icon in the upper part of a transparent 144x144 canvas, leaving room for the title
 * underneath, the way hardware deck keys show app icons.
 */
function iconToKeyImage(icon: Electron.NativeImage): string {
  const src = icon.resize({ width: ICON_SIZE, height: ICON_SIZE, quality: 'best' });
  const { width: w, height: h } = src.getSize();
  const srcBuf = src.toBitmap(); // BGRA on every platform
  const out = Buffer.alloc(KEY_IMAGE_SIZE * KEY_IMAGE_SIZE * 4);
  const left = Math.round((KEY_IMAGE_SIZE - w) / 2);
  for (let y = 0; y < h; y++) {
    const ty = ICON_TOP + y;
    if (ty >= KEY_IMAGE_SIZE) break;
    srcBuf.copy(out, (ty * KEY_IMAGE_SIZE + left) * 4, y * w * 4, (y + 1) * w * 4);
  }
  return nativeImage.createFromBitmap(out, { width: KEY_IMAGE_SIZE, height: KEY_IMAGE_SIZE }).toDataURL();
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
