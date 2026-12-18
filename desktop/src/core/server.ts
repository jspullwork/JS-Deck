import * as http from 'node:http';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket, RawData } from 'ws';
import { ConfigStore, pageOrderOf } from './config';
import { PairingManager, hashToken, newToken, tokenMatches } from './pairing';
import { ActionRunner, NavigationTarget } from './actions';
import { LiveManager } from './live';
import {
  ClientMessage,
  KeyAction,
  KeyConfig,
  PROTOCOL_VERSION,
  Page,
  ServerMessage,
  WireKey,
  pageGrid,
} from './protocol';

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 15_000;
const MAX_PAIR_ATTEMPTS = 5;
/** Wrong pairing codes (all connections together) before pairing is locked for a while. */
const MAX_PAIR_FAILS = 10;
const PAIR_LOCK_FIRST_MS = 60_000;
const PAIR_LOCK_MAX_MS = 30 * 60_000;
const MAX_PAGE_STACK = 16;

export interface SessionInfo {
  deviceId: string;
  deviceName: string;
  platform: string;
  address: string;
  pageId: string;
}

class Session implements NavigationTarget {
  deviceId = '';
  deviceName = '';
  platform = '';
  authed = false;
  pairAttempts = 0;
  alive = true;
  pageStack: string[] = [];
  /** Last live-key JSON sent to this phone, per key index (only changes are pushed). */
  liveCache = new Map<number, string>();
  /** Optional features from hello (e.g. 'images'). */
  caps = new Set<string>();
  /** Picture ids this phone already has. */
  sentImages = new Set<string>();
  prefetchTimer?: NodeJS.Timeout;
  /** Serializes actions so key presses run in the order they were made. */
  queue: Promise<void> = Promise.resolve();

  constructor(
    readonly ws: WebSocket,
    readonly address: string,
    private readonly server: DeckServer,
  ) {}

  send(msg: ServerMessage): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  get pageId(): string {
    return this.pageStack[this.pageStack.length - 1];
  }

  goToPage(pageId: string): void {
    if (!this.server.config.get().profile.pages[pageId]) throw new Error(`Page not found: ${pageId}`);
    if (pageId === this.pageId) return;
    this.pageStack.push(pageId);
    if (this.pageStack.length > MAX_PAGE_STACK) this.pageStack.splice(1, 1);
    this.server.sendLayout(this);
  }

  goBack(): void {
    if (this.pageStack.length > 1) this.pageStack.pop();
    this.server.sendLayout(this);
  }

  /** Flips among top-level pages. From inside a folder it moves relative to the folder's root page. */
  stepPage(delta: 1 | -1): void {
    const order = pageOrderOf(this.server.config.get().profile);
    let i = order.indexOf(this.pageId);
    if (i < 0) i = Math.max(0, order.indexOf(this.pageStack[0]));
    // Wrap around: past the last page comes the first, before the first comes the last.
    const next = (i + delta + order.length) % order.length;
    this.pageStack = [order[next]];
    this.server.sendLayout(this);
  }

  info(): SessionInfo {
    return {
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      platform: this.platform,
      address: this.address,
      pageId: this.pageId,
    };
  }
}

function toWireKey(index: number, k: KeyConfig, toggled: boolean): WireKey {
  const s = toggled && k.toggle ? k.toggle : undefined;
  // In the second state, an explicitly set icon or image replaces both of the first state's.
  const ownVisual = s && (s.icon || s.image);
  return {
    index,
    title: s?.title ?? k.title,
    icon: ownVisual ? s!.icon : k.icon,
    image: ownVisual ? s!.image : k.image,
    color: s?.color ?? k.color,
    textColor: s?.textColor ?? k.textColor,
    kind: (s?.action ?? k.action).type,
    titlePosition: k.titlePosition,
    titleSize: k.titleSize,
    // A repeating key fires on touch and repeats while held, so it never waits for a long press.
    hasLong: (!!k.longAction && !k.repeat) || undefined,
    repeatMs: k.repeat && !k.live ? k.repeat.intervalMs : undefined,
    toggled: k.toggle ? toggled : undefined,
  };
}

const keyId = (pageId: string, index: number) => `${pageId}/${index}`;

/**
 * WebSocket server the phones connect to.
 * Events: 'sessions' (SessionInfo[]), 'listening' (port), 'press' ({deviceId, pageId, index, ok, error}).
 */
export class DeckServer extends EventEmitter {
  private http?: http.Server;
  private wss?: WebSocketServer;
  private readonly sessions = new Set<Session>();
  private heartbeat?: NodeJS.Timeout;
  private liveTimer?: NodeJS.Timeout;
  private lastProfileJson: string;
  private lastScreenTimeout: number;
  readonly live: LiveManager;
  port = 0;
  /**
   * New phones can pair only while this is true. The Electron app sets it while the JS-Deck
   * window is on screen (the code is read from there anyway), so nobody can pair while the
   * app sits in the tray. Headless / tests: always open.
   */
  pairingOpen = true;
  /** Until when pairing is locked after too many wrong codes (0 = not locked). */
  pairLockedUntil = 0;
  private pairFails = 0;
  private pairLockMs = 0;

  constructor(
    readonly config: ConfigStore,
    readonly pairing: PairingManager,
    private readonly runner: ActionRunner,
    opts: { dryRun?: boolean } = {},
  ) {
    super();
    this.live = new LiveManager({ dryRun: opts.dryRun });
    this.lastProfileJson = JSON.stringify(config.get().profile);
    this.live.onChange = () => this.tickLive();
    this.lastScreenTimeout = config.get().phoneScreenTimeout;
    // Push layout changes from the editor to every connected phone immediately.
    config.on('change', () => this.onConfigChange());
  }

  /** Listens on the configured port, trying the next few ports if it is taken. */
  async start(): Promise<number> {
    const base = this.config.get().port;
    let lastErr: unknown;
    for (let port = base; port < base + 10; port++) {
      try {
        await this.listen(port);
        this.port = port;
        this.emit('listening', port);
        return port;
      } catch (e: any) {
        lastErr = e;
        if (e?.code !== 'EADDRINUSE') break;
      }
    }
    throw lastErr;
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.onHttp(req, res));
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject);
        // Attach the WebSocket server only once the port is ours: it re-emits the HTTP server's
        // errors on itself, and an unhandled EADDRINUSE there crashed the app instead of
        // letting start() move on to the next port.
        const wss = new WebSocketServer({
          server,
          maxPayload: 64 * 1024,
          // Phones (dart:io) send no Origin header; browsers always do. Refusing those keeps
          // web pages (opened on any device in the network) from talking to the deck.
          verifyClient: (info: { req: http.IncomingMessage }) => !info.req.headers.origin,
        });
        wss.on('error', (e) => console.warn('[ws] server error:', e.message));
        this.http = server;
        this.wss = wss;
        wss.on('connection', (ws, req) => this.onConnection(ws, req));
        this.heartbeat = setInterval(() => this.checkAlive(), HEARTBEAT_MS);
        // Tick just after each wall-clock second so clocks flip on time.
        const startLive = () => {
          this.tickLive();
          this.liveTimer = setInterval(() => this.tickLive(), 1000);
        };
        this.liveTimer = setTimeout(startLive, 1000 - (Date.now() % 1000) + 20);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.liveTimer) clearInterval(this.liveTimer);
    this.live.dispose();
    for (const s of this.sessions) s.ws.terminate();
    this.sessions.clear();
    await new Promise<void>((r) => (this.wss ? this.wss.close(() => r()) : r()));
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
  }

  /** Small HTTP endpoint so a phone can verify a manually typed IP before opening the socket. */
  private onHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.method === 'GET' && req.url === '/info') {
      const cfg = this.config.get();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ app: 'jsdeck', v: PROTOCOL_VERSION, serverId: cfg.serverId, serverName: cfg.serverName }));
      return;
    }
    res.writeHead(404).end();
  }

  sessionList(): SessionInfo[] {
    return [...this.sessions].filter((s) => s.authed).map((s) => s.info());
  }

  /** Called when a device is removed in the PC UI. */
  revoke(deviceId: string): void {
    for (const s of this.sessions) {
      if (s.deviceId === deviceId) {
        s.send({ type: 'revoked' });
        s.ws.close(4001, 'revoked');
      }
    }
  }

  sendLayout(s: Session): void {
    const { profile } = this.config.get();
    const page: Page | undefined = profile.pages[s.pageId];
    if (!page) return;
    const needed: Record<string, string> = {};
    const size = pageGrid(profile, page);
    const keys: WireKey[] = Object.entries(page.keys)
      .map(([i, k]) => this.forSession(s, this.wireKey(page.id, Number(i), k), needed))
      .filter((k) => k.index < size.rows * size.cols)
      .sort((a, b) => a.index - b.index);
    let background: { image?: string; imageId?: string; dim: number } | undefined;
    if (profile.background?.image) {
      background = { dim: profile.background.dim ?? 0.3 };
      if (s.caps.has('images')) {
        const id = this.imageId(profile.background.image);
        if (!s.sentImages.has(id)) {
          needed[id] = profile.background.image;
          s.sentImages.add(id);
        }
        background.imageId = id;
      } else {
        background.image = profile.background.image;
      }
    }
    // Pictures this page needs and the phone doesn't have yet go first, so the layout draws complete.
    if (Object.keys(needed).length) s.send({ type: 'images', images: needed });
    s.liveCache = new Map(keys.filter((k) => page.keys[k.index]?.live).map((k) => [k.index, JSON.stringify(k)]));
    const order = pageOrderOf(profile);
    const pageIndex = order.indexOf(page.id);
    s.send({
      type: 'layout',
      pageId: page.id,
      pageName: page.name,
      rows: size.rows,
      cols: size.cols,
      canGoBack: s.pageStack.length > 1,
      ...(pageIndex >= 0 ? { pageIndex, pageCount: order.length } : {}),
      keys,
      ...(background ? { background } : {}),
    });
    this.schedulePrefetch(s);
  }

  // ----- key pictures: sent once per phone, then referenced by id -----

  private readonly imageIds = new Map<string, string>();

  private imageId(dataUrl: string): string {
    let id = this.imageIds.get(dataUrl);
    if (!id) {
      if (this.imageIds.size > 2000) this.imageIds.clear();
      id = createHash('sha1').update(dataUrl).digest('base64url').slice(0, 16);
      this.imageIds.set(dataUrl, id);
    }
    return id;
  }

  /**
   * For phones that understand picture ids: replace the inline picture with its id and collect
   * pictures the phone hasn't received yet into `needed`. Older phones get the picture inline.
   */
  private forSession(s: Session, w: WireKey, needed?: Record<string, string>): WireKey {
    if (!w.image || !s.caps.has('images')) return w;
    const id = this.imageId(w.image);
    if (!s.sentImages.has(id)) {
      if (needed) needed[id] = w.image;
      s.sentImages.add(id);
    }
    return { ...w, image: undefined, imageId: id };
  }

  /** Shortly after a layout, send every other picture of the profile so later pages open instantly. */
  private schedulePrefetch(s: Session): void {
    if (!s.caps.has('images')) return;
    if (s.prefetchTimer) clearTimeout(s.prefetchTimer);
    s.prefetchTimer = setTimeout(() => {
      s.prefetchTimer = undefined;
      const { profile } = this.config.get();
      let batch: Record<string, string> = {};
      let size = 0;
      const flush = () => {
        if (size) s.send({ type: 'images', images: batch });
        batch = {};
        size = 0;
      };
      for (const page of Object.values(profile.pages)) {
        for (const k of Object.values(page.keys)) {
          for (const img of [k.image, k.toggle?.image]) {
            if (!img) continue;
            const id = this.imageId(img);
            if (s.sentImages.has(id)) continue;
            s.sentImages.add(id);
            batch[id] = img;
            size += img.length;
            if (size > 1_000_000) flush(); // keep single messages reasonably small
          }
        }
      }
      flush();
    }, 150);
  }

  /** A key as the phone should see it right now (toggle state and live values applied). */
  private wireKey(pageId: string, index: number, k: KeyConfig): WireKey {
    const w = toWireKey(index, k, this.isToggled(pageId, index));
    if (!k.live) return w;
    const v = this.live.view(keyId(pageId, index), k);
    if (!v) return w;
    return {
      ...w,
      icon: v.icon,
      image: undefined, // live text replaces any picture
      title: v.title,
      color: v.color ?? w.color,
      progress: v.progress,
      meters: v.meters,
      stopwatch: v.stopwatch,
      hasLong: w.hasLong || LiveManager.hasBuiltInLong(k.live) || undefined,
    };
  }

  /** Pushes live keys whose value changed to every phone looking at them. */
  private tickLive(): void {
    const { profile } = this.config.get();
    for (const s of this.sessions) {
      if (!s.authed) continue;
      const page = profile.pages[s.pageId];
      if (!page) continue;
      const changed: WireKey[] = [];
      for (const [i, k] of Object.entries(page.keys)) {
        if (!k.live) continue;
        const index = Number(i);
        const size = pageGrid(profile, page);
        if (index >= size.rows * size.cols) continue;
        const needed: Record<string, string> = {};
        const w = this.forSession(s, this.wireKey(page.id, index, k), needed);
        if (Object.keys(needed).length) s.send({ type: 'images', images: needed });
        const json = JSON.stringify(w);
        if (s.liveCache.get(index) !== json) {
          s.liveCache.set(index, json);
          changed.push(w);
        }
      }
      if (changed.length) s.send({ type: 'keys', pageId: page.id, keys: changed });
    }
  }

  // ----- toggle keys: state is shared by every phone (it mirrors something on the PC) -----

  private readonly toggleStates = new Map<string, boolean>();

  private isToggled(pageId: string, index: number): boolean {
    return this.toggleStates.get(keyId(pageId, index)) ?? false;
  }

  private flipToggle(pageId: string, index: number): void {
    this.toggleStates.set(keyId(pageId, index), !this.isToggled(pageId, index));
    for (const s of this.sessions) if (s.authed && s.pageId === pageId) this.sendLayout(s);
  }

  private settingsMessage(): ServerMessage {
    return { type: 'settings', screenTimeoutMinutes: this.config.get().phoneScreenTimeout };
  }

  private onConfigChange(): void {
    const { profile, devices, phoneScreenTimeout } = this.config.get();
    const settingsChanged = phoneScreenTimeout !== this.lastScreenTimeout;
    this.lastScreenTimeout = phoneScreenTimeout;
    const profileJson = JSON.stringify(profile);
    const profileChanged = profileJson !== this.lastProfileJson;
    this.lastProfileJson = profileJson;
    // Picture ids are content hashes: forgetting them only costs a re-hash, and pictures
    // removed from the profile no longer stay in memory.
    if (profileChanged) this.imageIds.clear();
    for (const s of this.sessions) {
      if (!s.authed) continue;
      if (!devices.some((d) => d.deviceId === s.deviceId)) {
        s.send({ type: 'revoked' });
        s.ws.close(4001, 'revoked');
        continue;
      }
      if (settingsChanged) s.send(this.settingsMessage());
      if (!profileChanged) continue;
      // Drop pages that no longer exist from the navigation stack; the root must be a top-level page.
      s.pageStack = s.pageStack.filter((id) => profile.pages[id]);
      if (s.pageStack.length === 0 || !pageOrderOf(profile).includes(s.pageStack[0])) {
        s.pageStack.unshift(profile.homePageId);
      }
      this.sendLayout(s);
    }
  }

  private onConnection(ws: WebSocket, req: http.IncomingMessage): void {
    const s = new Session(ws, req.socket.remoteAddress ?? '?', this);
    this.sessions.add(s);
    const helloTimer = setTimeout(() => {
      if (!s.deviceId) ws.close(4000, 'hello timeout');
    }, HELLO_TIMEOUT_MS);

    ws.on('pong', () => (s.alive = true));
    ws.on('message', (data: RawData) => {
      s.alive = true;
      let msg: ClientMessage;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        s.send({ type: 'error', code: 'badJson', message: 'Message is not valid JSON' });
        return;
      }
      try {
        this.onMessage(s, msg);
      } catch (e: any) {
        s.send({ type: 'error', code: 'internal', message: e?.message ?? String(e) });
      }
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (s.prefetchTimer) clearTimeout(s.prefetchTimer);
      s.prefetchTimer = undefined;
      const wasAuthed = s.authed;
      this.sessions.delete(s);
      if (wasAuthed) this.emit('sessions', this.sessionList());
    });
    ws.on('error', () => {});
  }

  private onMessage(s: Session, msg: ClientMessage): void {
    if (msg.type === 'ping') {
      s.send({ type: 'pong', t: msg.t });
      return;
    }

    if (msg.type === 'hello') {
      if (msg.v !== PROTOCOL_VERSION) {
        s.send({ type: 'error', code: 'version', message: `Server speaks protocol v${PROTOCOL_VERSION}, client v${msg.v}` });
        s.ws.close(4002, 'protocol version');
        return;
      }
      if (typeof msg.deviceId !== 'string' || !msg.deviceId || msg.deviceId.length > 128) {
        s.ws.close(4003, 'bad deviceId');
        return;
      }
      s.deviceId = msg.deviceId;
      s.caps = new Set(Array.isArray(msg.caps) ? msg.caps.filter((c): c is string => typeof c === 'string') : []);
      s.sentImages.clear();
      // Pictures the phone kept from the last connection (screen was off, app reopened): only
      // the new ones need to be sent. Ids are content hashes, so this can't show a stale picture.
      if (s.caps.has('images') && Array.isArray(msg.have)) {
        for (const id of msg.have.slice(0, 2000)) {
          if (typeof id === 'string' && id.length <= 64) s.sentImages.add(id);
        }
      }
      s.deviceName = String(msg.deviceName ?? 'Phone').slice(0, 64);
      s.platform = String(msg.platform ?? '').slice(0, 32);
      const cfg = this.config.get();
      const known = cfg.devices.find((d) => d.deviceId === s.deviceId);
      const authed = !!(known && msg.token && tokenMatches(msg.token, known.tokenHash));
      s.send({ type: 'welcome', v: PROTOCOL_VERSION, serverId: cfg.serverId, serverName: cfg.serverName, authed });
      if (authed) this.onAuthenticated(s);
      return;
    }

    if (!s.deviceId) {
      s.send({ type: 'error', code: 'noHello', message: 'Send hello first' });
      return;
    }

    if (msg.type === 'pair') {
      if (s.authed) return;
      if (++s.pairAttempts > MAX_PAIR_ATTEMPTS) {
        s.send({ type: 'pairFailed', reason: 'tooManyAttempts' });
        s.ws.close(4004, 'too many pairing attempts');
        return;
      }
      if (!this.pairingOpen) {
        s.send({ type: 'pairFailed', reason: 'closed' });
        return;
      }
      if (Date.now() < this.pairLockedUntil) {
        s.send({ type: 'pairFailed', reason: 'locked' });
        return;
      }
      const result = this.pairing.verify(msg.code);
      if (result !== 'ok') {
        // Guessing over many connections: after a few wrong codes in total, lock pairing for a
        // minute (doubling up to 30) and show a new code. The 6 digits can't be brute-forced.
        if (result === 'badCode' && ++this.pairFails >= MAX_PAIR_FAILS) {
          this.pairFails = 0;
          this.pairLockMs = Math.min(PAIR_LOCK_MAX_MS, this.pairLockMs ? this.pairLockMs * 2 : PAIR_LOCK_FIRST_MS);
          this.pairLockedUntil = Date.now() + this.pairLockMs;
          this.pairing.rotate();
          console.warn(`[pair] too many wrong codes; pairing locked for ${this.pairLockMs / 1000}s`);
          this.emit('pairingLock', this.pairLockedUntil);
          s.send({ type: 'pairFailed', reason: 'locked' });
          return;
        }
        s.send({ type: 'pairFailed', reason: result });
        return;
      }
      this.pairFails = 0;
      this.pairLockMs = 0;
      const token = newToken();
      this.config.update((cfg) => {
        cfg.devices = cfg.devices.filter((d) => d.deviceId !== s.deviceId);
        cfg.devices.push({
          deviceId: s.deviceId,
          name: s.deviceName,
          platform: s.platform,
          tokenHash: hashToken(token),
          pairedAt: new Date().toISOString(),
        });
      });
      s.send({ type: 'paired', token });
      this.onAuthenticated(s);
      return;
    }

    if (!s.authed) {
      s.send({ type: 'error', code: 'unauthorized', message: 'Pair this device first' });
      return;
    }

    if (msg.type === 'press') {
      this.onPress(s, msg.pageId, msg.index, msg.long === true);
      return;
    }

    if (msg.type === 'navigate') {
      if (msg.dir === 'next' || msg.dir === 'prev') s.stepPage(msg.dir === 'next' ? 1 : -1);
      return;
    }

    s.send({ type: 'error', code: 'unknownType', message: `Unknown message type: ${(msg as any).type}` });
  }

  private onAuthenticated(s: Session): void {
    s.authed = true;
    // One live session per device: drop an older connection (e.g. after a Wi-Fi roam).
    for (const other of this.sessions) {
      if (other !== s && other.deviceId === s.deviceId) {
        other.authed = false;
        other.ws.close(4005, 'replaced');
      }
    }
    s.pageStack = [this.config.get().profile.homePageId];
    // Remember when the phone was last seen, but don't rewrite the whole config (pictures
    // included) on every reconnect: only when the name changed or the date is old.
    const known = this.config.get().devices.find((x) => x.deviceId === s.deviceId);
    const stale = !known?.lastSeen || Date.now() - Date.parse(known.lastSeen) > 10 * 60_000;
    if (known && (stale || known.name !== s.deviceName)) {
      try {
        this.config.update((cfg) => {
          const d = cfg.devices.find((x) => x.deviceId === s.deviceId);
          if (d) {
            d.lastSeen = new Date().toISOString();
            d.name = s.deviceName;
          }
        });
      } catch (e: any) {
        console.warn('[config] could not save last seen:', e?.message ?? e); // the phone still gets its keys
      }
    }
    s.send(this.settingsMessage());
    this.sendLayout(s);
    this.emit('sessions', this.sessionList());
  }

  private onPress(s: Session, pageId: string, index: number, long: boolean): void {
    const { profile } = this.config.get();
    // Ignore presses from a stale layout (the page changed under the user's finger).
    if (pageId !== s.pageId) {
      this.sendLayout(s);
      return;
    }
    const key = profile.pages[pageId]?.keys[String(index)];
    if (!key) return;
    // Timer / stopwatch keys: short = start/pause, long = reset; update every phone at once.
    if (key.live && this.live.press(keyId(pageId, index), key.live, long && !key.longAction)) {
      s.send({ type: 'keyResult', pageId, index, ok: true });
      this.tickLive();
      this.emit('press', { deviceId: s.deviceId, pageId, index, long, ok: true });
      return;
    }
    // Long press runs the long action and leaves toggle state alone.
    const isToggle = !!key.toggle && !(long && key.longAction);
    let action: KeyAction;
    if (long && key.longAction) action = key.longAction;
    else if (key.toggle && this.isToggled(pageId, index)) action = key.toggle.action;
    else action = key.action;

    s.queue = s.queue.then(async () => {
      let ok = true;
      let error: string | undefined;
      try {
        await this.runner.run(action, s);
      } catch (e: any) {
        ok = false;
        error = e?.message ?? String(e);
        console.warn(`[action] ${pageId}/${index}${long ? ' (long)' : ''} failed:`, error);
      }
      s.send({ type: 'keyResult', pageId, index, ok, error });
      // Flip only when the action worked, so the key keeps matching the PC's real state.
      if (ok && isToggle) this.flipToggle(pageId, index);
      this.emit('press', { deviceId: s.deviceId, pageId, index, long, ok, error });
    }).catch((e: any) => {
      // Keep the queue usable: one failure must not swallow this phone's later presses.
      console.warn('[press] failed after the action ran:', e?.message ?? e);
    });
  }

  private checkAlive(): void {
    for (const s of this.sessions) {
      if (!s.alive) {
        s.ws.terminate();
        continue;
      }
      s.alive = false;
      s.ws.ping();
    }
  }
}
