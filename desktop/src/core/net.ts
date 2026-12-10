import * as os from 'node:os';

/** Non-internal IPv4 addresses, private LAN ranges first, virtual adapters last. */
export function lanAddresses(): string[] {
  const out: { addr: string; score: number }[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      let score = 0;
      if (/^192\.168\./.test(info.address)) score += 3;
      else if (/^10\./.test(info.address)) score += 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(info.address)) score += 1;
      if (/^169\.254\./.test(info.address)) score -= 5; // link-local
      if (/vmware|virtualbox|vethernet|hyper-v|docker|wsl|loopback|tailscale|zerotier|utun/i.test(name)) score -= 4;
      out.push({ addr: info.address, score });
    }
  }
  return out.sort((a, b) => b.score - a.score).map((x) => x.addr);
}
