import * as QRCode from 'qrcode';
import { ConfigStore } from './config';
import { PairingManager } from './pairing';
import { ActionRunner, Opener } from './actions';
import { DeckServer } from './server';
import { Discovery } from './discovery';
import { lanAddresses } from './net';
import { DryRunInputDriver, InputDriver, NutInputDriver } from './input';

/**
 * Wires the core pieces together. Used by both the Electron main process and headless mode.
 */
export class DeckApp {
  readonly config: ConfigStore;
  readonly pairing = new PairingManager();
  readonly server: DeckServer;
  readonly input: InputDriver;
  private readonly discovery = new Discovery();

  constructor(opts: { dataDir: string; opener: Opener; dryRun?: boolean }) {
    this.config = new ConfigStore(opts.dataDir);
    this.input = opts.dryRun ? new DryRunInputDriver() : new NutInputDriver();
    this.server = new DeckServer(this.config, this.pairing, new ActionRunner(this.input, opts.opener), { dryRun: opts.dryRun });
  }

  async start(): Promise<void> {
    const port = await this.server.start();
    const cfg = this.config.get();
    this.discovery.start({ name: cfg.serverName, port, serverId: cfg.serverId });
  }

  async stop(): Promise<void> {
    this.discovery.stop();
    this.pairing.dispose();
    await this.server.stop();
  }

  /**
   * Payload encoded in the pairing QR code. The phone tries each host in order,
   * then sends the code to pair without typing anything.
   */
  pairingUri(): string {
    const cfg = this.config.get();
    const params = new URLSearchParams({
      h: lanAddresses().join(','),
      p: String(this.server.port),
      id: cfg.serverId,
      n: cfg.serverName,
      c: this.pairing.current().code,
    });
    return `jsdeck://pair?${params.toString()}`;
  }

  async pairingQrDataUrl(): Promise<string> {
    return QRCode.toDataURL(this.pairingUri(), { margin: 1, width: 280 });
  }

  revokeDevice(deviceId: string): void {
    this.config.update((cfg) => {
      cfg.devices = cfg.devices.filter((d) => d.deviceId !== deviceId);
    });
    this.server.revoke(deviceId);
  }
}
