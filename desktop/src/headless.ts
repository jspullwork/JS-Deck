/**
 * Runs the server without Electron (no editor UI). Useful for development and tests.
 *   JSDECK_DATA_DIR  config directory (default ./.jsdeck-data)
 *   JSDECK_DRY_RUN=1 log actions instead of pressing real keys
 *   JSDECK_PORT      override port
 */
import * as path from 'node:path';
import { DeckApp } from './core/app';
import { spawnOpener } from './core/actions';
import { lanAddresses } from './core/net';

// Last line of defence: a stray error in a library callback must not take the deck down
// (in the Electron app it would also pop up an error box). Log it and keep running.
process.on('uncaughtException', (e) => console.error('[jsdeck] uncaught:', e));
process.on('unhandledRejection', (e) => console.error('[jsdeck] unhandled rejection:', e));

async function main() {
  const dryRun = process.env.JSDECK_DRY_RUN === '1';
  const dataDir = process.env.JSDECK_DATA_DIR ?? path.resolve('.jsdeck-data');
  const app = new DeckApp({
    dataDir,
    dryRun,
    opener: dryRun ? async (t) => console.log(`[dry-run] open ${t}`) : spawnOpener,
  });
  if (process.env.JSDECK_PORT) app.config.update((c) => (c.port = Number(process.env.JSDECK_PORT)));

  await app.start();
  const print = () => {
    const { code } = app.pairing.current();
    console.log(`[jsdeck] listening on port ${app.server.port}  addresses: ${lanAddresses().join(', ') || '(none)'}`);
    console.log(`[jsdeck] pairing code: ${code}`);
    console.log(`[jsdeck] pairing uri : ${app.pairingUri()}`);
  };
  print();
  app.pairing.on('change', ({ code }) => console.log(`[jsdeck] new pairing code: ${code}`));
  app.server.on('sessions', (list) => console.log(`[jsdeck] connected devices: ${list.map((s: any) => s.deviceName).join(', ') || '(none)'}`));
  app.server.on('press', (p) => {
    console.log(`[jsdeck] press ${p.pageId}/${p.index}${p.long ? ' long' : ''} ${p.ok ? 'ok' : 'FAILED: ' + p.error}`);
    if (dryRun) console.log(`[dry-run] ${(app.input as any).log.slice(-1)[0] ?? ''}`);
  });

  const shutdown = async () => {
    await app.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
