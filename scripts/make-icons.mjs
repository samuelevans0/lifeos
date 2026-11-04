// One-shot PWA icon generator -- no image library, no network fetch (the
// global constraint "icons must be generated locally, not fetched"). Hand-
// rolled PNG encoding via Node's built-in zlib deflate, adapted from the
// same pattern already proven in ../../Undercut/scripts/make-icons.mjs.
// Run with: node scripts/make-icons.mjs
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// Two accent-teal bars on the Console dark background -- the same
// two-card grid the dashboard itself renders (client/ui/shell.js's
// --cards grid, Task 12), not an arbitrary mark. iOS/Android both apply
// their own corner mask on top of whatever's drawn here, so there's no
// need to hand-round any corners.
function png(size) {
  const bg = [0x10, 0x13, 0x12]; // --bg
  const accent = [0x7f, 0xd4, 0xc1]; // --accent
  const pad = Math.round(size * 0.24);
  const gap = Math.round(size * 0.09);
  const usable = size - pad * 2;
  const barW = Math.round((usable - gap) / 2);
  const bar1X = pad;
  const bar2X = pad + barW + gap;

  const raw = Buffer.alloc(size * (size * 4 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // filter: none
    const inBarY = y >= pad && y < size - pad;
    for (let x = 0; x < size; x++) {
      const inBar1 = inBarY && x >= bar1X && x < bar1X + barW;
      const inBar2 = inBarY && x >= bar2X && x < bar2X + barW;
      const c = inBar1 || inBar2 ? accent : bg;
      raw[o++] = c[0];
      raw[o++] = c[1];
      raw[o++] = c[2];
      raw[o++] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(new URL("../public/icons/", import.meta.url), { recursive: true });
for (const size of [192, 512]) {
  writeFileSync(new URL(`../public/icons/icon-${size}.png`, import.meta.url), png(size));
  console.log(`wrote icon-${size}.png`);
}
