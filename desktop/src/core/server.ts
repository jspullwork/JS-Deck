import * as http from 'node:http';
import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket, RawData } from 'ws';
import { ConfigStore } from './config';
import { PairingManager, hashToken, newToken, tokenMatches } from './pairing';
import { ActionRunner, NavigationTarget } from './actions';
import {
  ClientMessage,
  KeyConfig,
  PROTOCOL_VERSION,
  Page,
  ServerMessage,
  WireKey,
} from './protocol';

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 15_000;
const MAX_PAIR_ATTEMPTS = 5;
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

function toWireKey(index: number, k: KeyConfig): WireKey {
  return {
    index,
    title: k.title,
    icon: k.icon,
    image: k.image,
    color: k.color,
    textColor: k.textColor,
    kind: k.action.type,
  };
}

/**
 * WebSocket server the phones connect to.
 * Events: 'sessions' (SessionInfo[]), 'listening' (port), 'press' ({deviceId, pageId, index, ok, error}).
 */
export class DeckServer extends EventEmitter {
  private http?: http.Server;
  private wss?: WebSocketServer;
  private readonly sessions = new Set<Session>();
  private heartbeat?: NodeJS.Timeout;
  private lastProfileJson: string;
  port = 0;

  constructor(
    readonly config: ConfigStore,
    readonly pairing: PairingManager,
    private readonly runner: ActionRunner,
  ) {
    super();
    this.lastProfileJson = JSON.stringify(config.get().profile);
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
      const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject);
        this.http = server;
        this.wss = wss;
        wss.on('connection', (ws, req) => this.onConnection(ws, req));
        this.heartbeat = setInterval(() => this.checkAlive(), HEARTBEAT_MS);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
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
    const keys: WireKey[] = Object.entries(page.keys)
      .map(([i, k]) => toWireKey(Number(i), k))
      .filter((k) => k.index < profile.rows * profile.cols)
      .sort((a, b) => a.index - b.index);
    s.send({
      type: 'layout',
      pageId: page.id,
      pageName: page.name,
      rows: profile.rows,
      cols: profile.cols,
      canGoBack: s.pageStack.length > 1,
      keys,
    });
  }

  private onConfigChange(): void {
    const { profile, devices } = this.config.get();
    const profileJson = JSON.stringify(profile);
    const profileChanged = profileJson !== this.lastProfileJson;
    this.lastProfileJson = profileJson;
    for (const s of this.sessions) {
      if (!s.authed) continue;
      if (!devices.some((d) => d.deviceId === s.deviceId)) {
        s.send({ type: 'revoked' });
        s.ws.close(4001, 'revoked');
        continue;
      }
      if (!profileChanged) continue;
      // Drop pages that no longer exist from the navigation stack.
      s.pageStack = s.pageStack.filter((id) => profile.pages[id]);
      if (s.pageStack.length === 0 || s.pageStack[0] !== profile.homePageId) {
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
      const result = this.pairing.verify(msg.code);
      if (result !== 'ok') {
        s.send({ type: 'pairFailed', reason: result });
        return;
      }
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
      this.onPress(s, msg.pageId, msg.index);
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
    this.config.update((cfg) => {
      const d = cfg.devices.find((x) => x.deviceId === s.deviceId);
      if (d) {
        d.lastSeen = new Date().toISOString();
        d.name = s.deviceName;
      }
    });
    this.sendLayout(s);
    this.emit('sessions', this.sessionList());
  }

  private onPress(s: Session, pageId: string, index: number): void {
    const { profile } = this.config.get();
    // Ignore presses from a stale layout (the page changed under the user's finger).
    if (pageId !== s.pageId) {
      this.sendLayout(s);
      return;
    }
    const key = profile.pages[pageId]?.keys[String(index)];
    if (!key) return;
    s.queue = s.queue.then(async () => {
      let ok = true;
      let error: string | undefined;
      try {
        await this.runner.run(key.action, s);
      } catch (e: any) {
        ok = false;
        error = e?.message ?? String(e);
        console.warn(`[action] ${pageId}/${index} failed:`, error);
      }
      s.send({ type: 'keyResult', pageId, index, ok, error });
      this.emit('press', { deviceId: s.deviceId, pageId, index, ok, error });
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
