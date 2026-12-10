import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';

const CODE_TTL_MS = 5 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function tokenMatches(token: string, expectedHash: string): boolean {
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Holds the current 6-digit pairing code shown on the PC (and inside the QR code).
 * The code rotates after a successful pairing or when it expires. Emits 'change'.
 */
export class PairingManager extends EventEmitter {
  private code = '';
  private expiresAt = 0;
  private timer?: NodeJS.Timeout;

  constructor() {
    super();
    this.rotate();
  }

  current(): { code: string; expiresAt: number } {
    if (Date.now() >= this.expiresAt) this.rotate();
    return { code: this.code, expiresAt: this.expiresAt };
  }

  /** Returns 'ok' and rotates the code on success. */
  verify(code: unknown): 'ok' | 'badCode' | 'expired' {
    if (Date.now() >= this.expiresAt) {
      this.rotate();
      return 'expired';
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return 'badCode';
    if (!timingSafeEqual(Buffer.from(code), Buffer.from(this.code))) return 'badCode';
    this.rotate();
    return 'ok';
  }

  rotate(): void {
    this.code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.expiresAt = Date.now() + CODE_TTL_MS;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.rotate(), CODE_TTL_MS);
    this.timer.unref();
    this.emit('change', { code: this.code, expiresAt: this.expiresAt });
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
