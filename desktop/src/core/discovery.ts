import { Bonjour, Service } from 'bonjour-service';
import { PROTOCOL_VERSION, SERVICE_TYPE } from './protocol';

/** Advertises the server on the LAN as _jsdeck._tcp so phones can find it without typing an IP. */
export class Discovery {
  private bonjour?: Bonjour;
  private service?: Service;

  start(opts: { name: string; port: number; serverId: string }): void {
    this.stop();
    try {
      // The library's default error handler throws, asynchronously (e.g. a reply failing while
      // the network changes after sleep), which would crash the app: log instead.
      this.bonjour = new Bonjour({}, (e: Error) => console.warn('[mdns]', e?.message ?? e));
      (this.bonjour as unknown as { server?: { mdns?: NodeJS.EventEmitter } }).server?.mdns?.on('error', (e: Error) =>
        console.warn('[mdns]', e?.message ?? e),
      );
      this.service = this.bonjour.publish({
        name: `${opts.name} (JS-Deck)`,
        type: SERVICE_TYPE,
        port: opts.port,
        txt: { id: opts.serverId, v: String(PROTOCOL_VERSION) },
      });
      this.service.on('error', (e: Error) => console.warn('[mdns] publish error:', e.message));
    } catch (e: any) {
      // Discovery is a convenience; QR / manual IP still work without it.
      console.warn('[mdns] could not start:', e?.message ?? e);
    }
  }

  stop(): void {
    try {
      this.service?.stop?.();
      this.bonjour?.destroy();
    } catch {
      /* ignore */
    }
    this.service = undefined;
    this.bonjour = undefined;
  }
}
