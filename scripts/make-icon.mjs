// Draws the app icon (an envelope on a stack, on a teal tile) and writes build/icon.ico and build/icon.png.
// No image library: shapes are signed-distance functions, supersampled for smooth edges.
import fs from "node:fs";
import zlib from "node:zlib";

const S = 256;
const SS = 4;

const roundRect = (x, y, x0, y0, x1, y1, r) => {
  const cx = Math.max(x0 + r - x, 0, x - (x1 - r));
  const cy = Math.max(y0 + r - y, 0, y - (y1 - r));
  return Math.hypot(cx, cy) - r;
};
const segment = (x, y, ax, ay, bx, by) => {
  const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - dx * t, py - dy * t);
};

// The mbox.atroesx.com mark: an envelope on a stack, on a teal tile (drawn on a 16-unit grid x16).
const TEAL = [15, 118, 110];
const WHITE = [255, 255, 255];
const mix = (t) => TEAL.map((c, i) => Math.round(c + (WHITE[i] - c) * t));

function sample(x, y) {
  if (roundRect(x, y, 0, 0, 256, 256, 64) > 0) return null;
  if (roundRect(x, y, 48, 56, 208, 160, 16) <= 0) {
    const flap = Math.min(segment(x, y, 57.6, 67.2, 128, 118.4), segment(x, y, 128, 118.4, 198.4, 67.2));
    return flap <= 8.8 ? TEAL : WHITE;
  }
  if (roundRect(x, y, 48, 176, 208, 195.2, 9.6) <= 0) return mix(0.75);
  if (roundRect(x, y, 64, 206.4, 192, 224, 8.8) <= 0) return mix(0.5);
  return TEAL;
}

// Renders the 256-unit drawing at `size` pixels, inset by `pad` pixels on each side.
function render(size, pad = 0) {
  const scale = 256 / (size - 2 * pad);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample((x - pad + (sx + 0.5) / SS) * scale, (y - pad + (sy + 0.5) / SS) * scale);
          if (c) {
            r += c[0]; g += c[1]; b += c[2]; a++;
          }
        }
      }
      const i = (y * size + x) * 4;
      if (a) {
        px[i] = Math.round(r / a); px[i + 1] = Math.round(g / a); px[i + 2] = Math.round(b / a);
        px[i + 3] = Math.round((a / (SS * SS)) * 255);
      }
    }
  }
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};

function encodePng(px, size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = encodePng(render(S), S);
// The Mac icon follows Apple's grid: the tile is 824 of 1024 pixels, centred, so it lines up with
// other apps in the Dock. electron-builder turns this into the .icns file.
const macPng = encodePng(render(1024, 100), 1024);

const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2); // type: icon
ico.writeUInt16LE(1, 4); // one image
ico[6] = 0; // 256 wide
ico[7] = 0; // 256 high
ico.writeUInt16LE(1, 10); // planes
ico.writeUInt16LE(32, 12); // bits per pixel
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);

fs.mkdirSync("build", { recursive: true });
fs.writeFileSync("build/icon.png", png);
fs.writeFileSync("build/icon.ico", Buffer.concat([ico, png]));
fs.writeFileSync("build/icon-mac.png", macPng);
console.log("build/icon.ico", png.length, "bytes; build/icon-mac.png", macPng.length, "bytes");
