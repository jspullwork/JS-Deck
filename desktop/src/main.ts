/**
 * Electron entry: runs the deck server in the main process, shows a tray icon,
 * and hosts the profile editor / pairing window.
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, screen, shell, systemPreferences, Tray } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeckApp } from './core/app';
import { lanAddresses } from './core/net';
import type { Profile, ProfileFile } from './core/protocol';
import { validateProfile } from './core/config';
import { parseCommand, runCommand } from './core/command';
import { describeFile, describeUrl, findRunningWindow, KEY_IMAGE_SIZE } from './fileinfo';
import { focusWindow } from './core/win-windows';
import { applyAutostart } from './autostart';

// Last line of defence: a stray error in a library callback must not take the deck down
// (in the Electron app it would also pop up an error box). Log it and keep running.
process.on('uncaughtException', (e) => console.error('[jsdeck] uncaught:', e));
process.on('unhandledRejection', (e) => console.error('[jsdeck] unhandled rejection:', e));

/** Launched by the OS at login: start quietly in the tray. */
const START_HIDDEN = process.argv.includes('--hidden');

/**
 * Registers/unregisters start-at-login (a logon task, see autostart.ts). Only for installed
 * builds: in development the executable is the generic electron.exe, which must not be added to
 * the user's startup.
 */
function applyLoginItem(enabled: boolean): void {
  applyAutostart(enabled).catch((e) => console.warn('[autostart]', e?.message ?? e));
}

/** The saved setting is the source of truth; applyLoginItem keeps Windows in line with it. */
function loginItemEnabled(): boolean {
  return deck.config.get().openAtLogin;
}

let deck: DeckApp;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const electronOpener = async (target: string, opts?: { focusExisting?: boolean }) => {
  // Already running? Bring that window forward instead of starting a second copy.
  if (opts?.focusExisting !== false) {
    const running = findRunningWindow(target);
    if (running) {
      focusWindow(running);
      return;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) {
    await shell.openExternal(target);
    return;
  }
  // "C:\...\app.exe --flag=value": start the program with those arguments.
  const cmd = parseCommand(target);
  if (cmd) return runCommand(cmd);
  const err = await shell.openPath(target);
  if (err) throw new Error(err);
};

const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.png');

function trayIcon(): Electron.NativeImage {
  const img = nativeImage.createFromPath(ICON_PATH);
  if (!img.isEmpty()) return img.resize({ width: 16, height: 16, quality: 'best' });
  return fallbackTrayIcon();
}

/** 16x16 tray icon drawn in code, used if build/icon.png is missing. */
function fallbackTrayIcon(): Electron.NativeImage {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const inKey = x % 8 >= 1 && x % 8 <= 6 && y % 8 >= 1 && y % 8 <= 6;
      // BGRA
      buf[i] = inKey ? 0xdf : 0;
      buf[i + 1] = inKey ? 0x6c : 0;
      buf[i + 2] = inKey ? 0x2d : 0;
      buf[i + 3] = inKey ? 0xff : 0;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

async function snapshot() {
  const cfg = deck.config.get();
  const pairing = deck.pairing.current();
  return {
    serverName: cfg.serverName,
    port: deck.server.port,
    addresses: lanAddresses(),
    profile: cfg.profile,
    devices: cfg.devices.map(({ tokenHash: _omit, ...d }) => d),
    sessions: deck.server.sessionList(),
    pairing: {
      code: pairing.code,
      expiresAt: pairing.expiresAt,
      qr: await deck.pairingQrDataUrl(),
      lockedUntil: deck.server.pairLockedUntil,
    },
    platform: process.platform,
    settings: {
      openAtLogin: loginItemEnabled(),
      // Start-at-login can only be registered for installed builds.
      openAtLoginAvailable: app.isPackaged,
      phoneScreenTimeout: cfg.phoneScreenTimeout,
    },
  };
}

let pushTimer: NodeJS.Timeout | undefined;
function pushState() {
  if (pushTimer) return;
  pushTimer = setTimeout(async () => {
    pushTimer = undefined;
    if (win && !win.isDestroyed()) win.webContents.send('state', await snapshot());
  }, 50);
}

/** 30% larger than the original 1180x760, but never bigger than the screen's work area. */
function initialWindowSize(): { width: number; height: number } {
  const want = { width: Math.round(1180 * 1.3), height: Math.round(760 * 1.3) };
  const area = screen.getPrimaryDisplay().workAreaSize;
  return {
    width: Math.min(want.width, Math.round(area.width * 0.95)),
    height: Math.min(want.height, Math.round(area.height * 0.95)),
  };
}

function showWindow() {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    ...initialWindowSize(),
    minWidth: 900,
    minHeight: 600,
    title: 'JS-Deck',
    icon: ICON_PATH,
    backgroundColor: '#15171c',
    autoHideMenuBar: true,
    // Dev aid: screenshot runs render offscreen so they work with the monitor off / screen locked.
    ...(process.env.JSDECK_SCREENSHOT ? { show: false } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      ...(process.env.JSDECK_SCREENSHOT ? { offscreen: true } : {}),
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The editor never navigates; anything that tries (a dropped link, a bug) is stopped.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Pairing is possible only while this window is on screen (see DeckServer.pairingOpen).
  const pairingWindow = () => {
    if (deck) deck.server.pairingOpen = !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  };
  for (const ev of ['show', 'hide', 'minimize', 'restore', 'closed'] as const) win.on(ev as 'show', pairingWindow);
  pairingWindow();
  // Dev aid: JSDECK_SCREENSHOT=out.png captures the window once and quits.
  const shotPath = process.env.JSDECK_SCREENSHOT;
  if (shotPath) {
    win.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        if (process.env.JSDECK_SCREENSHOT_JS) {
          const result = await win!.webContents.executeJavaScript(process.env.JSDECK_SCREENSHOT_JS);
          if (result !== undefined) console.log('[screenshot-js]', result);
          await new Promise((r) => setTimeout(r, 300));
        }
        const img = await win!.webContents.capturePage();
        fs.writeFileSync(shotPath, img.toPNG());
        app.quit();
      }, 1500),
    );
  }
  win.on('close', (e) => {
    // Closing the window keeps the server running in the tray.
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
}

/** Phones are at most ~2400 px tall; 1920 px on the long side keeps it sharp and light. */
function backgroundDataUrl(img: Electron.NativeImage): string {
  const { width, height } = img.getSize();
  const scale = Math.min(1, 1920 / Math.max(width, height));
  if (scale < 1) img = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
  return 'data:image/jpeg;base64,' + img.toJPEG(85).toString('base64');
}

/**
 * A picture on the clipboard: copied image data (screenshot, image copied in a browser), or a
 * picture file copied in Explorer (arrives as a file:// URL). Null when there is neither.
 */
async function clipboardPicture(): Promise<Electron.NativeImage | null> {
  for (const item of await clipboard.read()) {
    const imageType = item.types.find((t) => t.startsWith('image/'));
    if (imageType) {
      const blob = (await item.getType(imageType)) as Blob;
      const img = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      if (!img.isEmpty()) return img;
    }
    if (item.types.includes('text/uri-list')) {
      const blob = (await item.getType('text/uri-list')) as Blob;
      for (const line of (await blob.text()).split(/\r?\n/)) {
        if (!/^file:/i.test(line.trim())) continue;
        const file = fileURLToPath(line.trim());
        if (!/\.(png|jpe?g|gif|bmp|webp)$/i.test(file) || !fs.existsSync(file)) continue;
        const img = nativeImage.createFromPath(file);
        if (!img.isEmpty()) return img;
      }
    }
  }
  return null;
}

function registerIpc() {
  ipcMain.handle('state:get', () => snapshot());
  ipcMain.handle('profile:save', (_e, profile: Profile) => {
    deck.config.update((cfg) => {
      cfg.profile = profile;
    });
  });
  ipcMain.handle('server:rename', (_e, name: string) => {
    const clean = String(name).trim().slice(0, 64);
    if (!clean) throw new Error('Name cannot be empty');
    deck.config.update((cfg) => {
      cfg.serverName = clean;
    });
  });
  ipcMain.handle('device:revoke', (_e, deviceId: string) => deck.revokeDevice(deviceId));
  ipcMain.handle('pairing:rotate', () => deck.pairing.rotate());
  ipcMain.handle('dialog:image', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const img = nativeImage.createFromPath(r.filePaths[0]);
    if (img.isEmpty()) throw new Error('Could not read image');
    // Keys are small; 144px keeps payloads light while staying sharp on 3x screens.
    return img.resize({ width: KEY_IMAGE_SIZE, height: KEY_IMAGE_SIZE, quality: 'best' }).toDataURL();
  });
  ipcMain.handle('dialog:background', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const img = nativeImage.createFromPath(r.filePaths[0]);
    if (img.isEmpty()) throw new Error('이미지를 읽지 못했습니다');
    return backgroundDataUrl(img);
  });
  // Phone background from the clipboard: a copied picture (screenshot, browser image), or a
  // picture file copied in Explorer. Resolves to null when the clipboard holds neither.
  ipcMain.handle('clipboard:background', async () => {
    const img = await clipboardPicture();
    return img ? backgroundDataUrl(img) : null;
  });
  ipcMain.handle('dialog:target', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: process.platform === 'darwin' ? ['openFile', 'openDirectory', 'treatPackageAsDirectory'] : ['openFile'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    let p = r.filePaths[0];
    // On macOS let users pick the .app bundle itself.
    const appIdx = p.indexOf('.app/');
    if (appIdx > 0) p = p.slice(0, appIdx + 4);
    if (!fs.existsSync(p)) return null;
    return describeFile(p);
  });
  // A file dropped from Explorer/Finder, or a URL dragged from a browser.
  ipcMain.handle('file:describe', (_e, p: string) => describeFile(String(p)));
  ipcMain.handle('url:describe', (_e, url: string) => describeUrl(String(url)));
  ipcMain.handle('profile:export', async () => {
    const profile = deck.config.get().profile;
    const safeName = profile.name.replace(/[\\/:*?"<>|]+/g, '_');
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(app.getPath('documents'), `JS-Deck-${safeName}.jsdeck.json`),
      filters: [{ name: 'JS-Deck 프로필', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const file: ProfileFile = { format: 'jsdeck-profile', version: 1, exportedAt: new Date().toISOString(), profile };
    fs.writeFileSync(r.filePath, JSON.stringify(file, null, 2));
    return r.filePath;
  });
  ipcMain.handle('profile:import', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: 'JS-Deck 프로필', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    let data: any;
    try {
      data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    } catch {
      throw new Error('JSON 파일이 아닙니다');
    }
    // Accept our export format, or a bare profile object.
    const profile: Profile = data?.format === 'jsdeck-profile' ? data.profile : data;
    try {
      validateProfile(profile);
    } catch (e: any) {
      throw new Error(`JS-Deck 프로필 파일이 아니거나 손상되었습니다 (${e?.message ?? e})`);
    }
    deck.config.update((cfg) => {
      cfg.profile = profile;
    });
    return profile.name || path.basename(r.filePaths[0]);
  });
  ipcMain.handle('settings:phoneScreenTimeout', (_e, minutes: number) => {
    const m = Number(minutes);
    if (![-1, 0, 1, 5, 10, 30].includes(m)) throw new Error('invalid timeout');
    deck.config.update((cfg) => {
      cfg.phoneScreenTimeout = m;
    });
  });
  ipcMain.handle('settings:openAtLogin', (_e, enabled: boolean) => {
    deck.config.update((cfg) => {
      cfg.openAtLogin = !!enabled;
    });
    applyLoginItem(!!enabled);
  });
  // Colour values copied / pasted in the colour picker (text only).
  ipcMain.handle('clipboard:read', async () => (await clipboard.readText()).slice(0, 200));
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text).slice(0, 200)));
  ipcMain.handle('action:test', async (_e, action) => {
    const { ActionRunner } = await import('./core/actions');
    await new ActionRunner(deck.input, electronOpener).run(action, { goToPage() {}, goBack() {}, stepPage() {} });
  });
}

async function boot() {
  // Screenshot runs (dev aid) may run next to a normal instance.
  if (!process.env.JSDECK_SCREENSHOT && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', showWindow);
  await app.whenReady();

  if (process.platform === 'darwin') {
    // Prompts for Accessibility permission, required to inject keystrokes.
    systemPreferences.isTrustedAccessibilityClient(true);
    app.dock?.hide();
  }

  deck = new DeckApp({
    // JSDECK_DATA_DIR lets tests use a throwaway config instead of the real one.
    dataDir: process.env.JSDECK_DATA_DIR ?? app.getPath('userData'),
    opener: electronOpener,
    dryRun: process.env.JSDECK_DRY_RUN === '1',
  });
  registerIpc();
  deck.config.on('change', pushState);
  deck.pairing.on('change', pushState);
  deck.server.on('sessions', pushState);
  deck.server.on('pairingLock', pushState);
  deck.server.pairingOpen = false; // until the window is shown

  try {
    await deck.start();
  } catch (e: any) {
    dialog.showErrorBox('JS-Deck', `Could not start the server: ${e?.message ?? e}`);
    app.exit(1);
    return;
  }

  tray = new Tray(trayIcon());
  tray.setToolTip('JS-Deck');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'JS-Deck 열기', click: showWindow },
      { type: 'separator' },
      { label: '종료', click: () => app.quit() },
    ]),
  );
  tray.on('click', showWindow);

  // Keep the OS login item in sync with the saved setting (default: on).
  applyLoginItem(deck.config.get().openAtLogin);

  if (!START_HIDDEN) showWindow();

  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', (e) => {
    e.preventDefault();
    deck.stop().finally(() => app.exit(0));
  });
  // Keep running in the tray when all windows are closed.
  app.on('window-all-closed', () => {});
  app.on('activate', showWindow);
}

boot();
