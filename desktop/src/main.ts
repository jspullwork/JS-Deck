/**
 * Electron entry: runs the deck server in the main process, shows a tray icon,
 * and hosts the profile editor / pairing window.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, systemPreferences, Tray } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DeckApp } from './core/app';
import { lanAddresses } from './core/net';
import type { Profile } from './core/protocol';

let deck: DeckApp;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const electronOpener = async (target: string) => {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) {
    await shell.openExternal(target);
    return;
  }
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
    pairing: { code: pairing.code, expiresAt: pairing.expiresAt, qr: await deck.pairingQrDataUrl() },
    platform: process.platform,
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

function showWindow() {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: 'JS-Deck',
    icon: ICON_PATH,
    backgroundColor: '#15171c',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Dev aid: JSDECK_SCREENSHOT=out.png captures the window once and quits.
  const shotPath = process.env.JSDECK_SCREENSHOT;
  if (shotPath) {
    win.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        if (process.env.JSDECK_SCREENSHOT_JS) {
          await win!.webContents.executeJavaScript(process.env.JSDECK_SCREENSHOT_JS);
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
    return img.resize({ width: 144, height: 144, quality: 'best' }).toDataURL();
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
    return fs.existsSync(p) ? p : null;
  });
  ipcMain.handle('action:test', async (_e, action) => {
    const { ActionRunner } = await import('./core/actions');
    await new ActionRunner(deck.input, electronOpener).run(action, { goToPage() {}, goBack() {} });
  });
}

async function boot() {
  if (!app.requestSingleInstanceLock()) {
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

  deck = new DeckApp({ dataDir: app.getPath('userData'), opener: electronOpener, dryRun: process.env.JSDECK_DRY_RUN === '1' });
  registerIpc();
  deck.config.on('change', pushState);
  deck.pairing.on('change', pushState);
  deck.server.on('sessions', pushState);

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
      { label: 'Open JS-Deck', click: showWindow },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', showWindow);

  showWindow();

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
