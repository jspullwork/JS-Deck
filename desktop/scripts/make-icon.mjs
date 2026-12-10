// Renders the JS-Deck app icon (2x2 rounded keys on a dark rounded tile) to PNG
// without any image libraries. Usage: node scripts/make-icon.mjs <out.png> [size] [--full-bleed]
//   --full-bleed: no rounded/transparent margin (iOS & Android adaptive icons add their own mask)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const out = process.argv[2] ?? 'build/icon.png';
const size = Number(process.argv[3] ?? 1024);
const fullBleed = process.argv.includes('--full-bleed');
// --keys-only: transparent background, keys only (Android adaptive icon foreground; the
// launcher crops ~1/3 of the canvas, so keys are drawn smaller to stay in the safe zone).
const keysOnly = process.argv.includes('--keys-only');

const BG = [0x15, 0x17, 0x1c];
const KEYS = [
  [0x2d, 0x6c, 0xdf],
  [0x2d, 0x6c, 0xdf],
  [0x2d, 0x6c, 0xdf],
  [0x7a, 0x3f, 0xd1],
];

/** Coverage (0..1) of a rounded rect at pixel center, with 1px anti-aliasing. */
function roundRect(px, py, x, y, w, h, r) {
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  const d = Math.hypot(px - cx, py - cy) - r;
  const inside = px >= x && px <= x + w && py >= y && py <= y + h;
  if (!inside) return 0;
  return Math.max(0, Math.min(1, 0.5 - d));
}

const s = size;
const tile = fullBleed ? { x: 0, y: 0, w: s, h: s, r: 0 } : { x: s * 0.06, y: s * 0.06, w: s * 0.88, h: s * 0.88, r: s * 0.2 };
const pad = s * (keysOnly ? 0.33 : 0.24);
const gap = s * (keysOnly ? 0.045 : 0.06);
const k = (s - pad * 2 - gap) / 2;

const raw = Buffer.alloc((s * 4 + 1) * s);
for (let y = 0; y < s; y++) {
  raw[y * (s * 4 + 1)] = 0; // filter: none
  for (let x = 0; x < s; x++) {
    const px = x + 0.5;
    const py = y + 0.5;
    let a = fullBleed ? 1 : roundRect(px, py, tile.x, tile.y, tile.w, tile.h, tile.r);
    let [r, g, b] = BG;
    let keyCover = 0;
    for (let i = 0; i < 4; i++) {
      const kx = pad + (i % 2) * (k + gap);
      const ky = pad + Math.floor(i / 2) * (k + gap);
      const c = roundRect(px, py, kx, ky, k, k, k * 0.22);
      if (c > 0) {
        keyCover = Math.max(keyCover, c);
        r = keysOnly ? KEYS[i][0] : r + (KEYS[i][0] - r) * c;
        g = keysOnly ? KEYS[i][1] : g + (KEYS[i][1] - g) * c;
        b = keysOnly ? KEYS[i][2] : b + (KEYS[i][2] - b) * c;
      }
    }
    if (keysOnly) a = keyCover;
    const o = y * (s * 4 + 1) + 1 + x * 4;
    raw[o] = r;
    raw[o + 1] = g;
    raw[o + 2] = b;
    raw[o + 3] = Math.round(a * 255);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(s, 0);
ihdr.writeUInt32BE(s, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, png);
console.log(`wrote ${out} (${s}x${s}${fullBleed ? ', full-bleed' : ''})`);
