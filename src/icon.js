'use strict';

const zlib = require('node:zlib');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = ~0;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function encodePng(size, pixels) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRounded(x, y, half, radius) {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax > half || ay > half) return false;
  if (ax <= half - radius || ay <= half - radius) return true;
  const dx = ax - (half - radius);
  const dy = ay - (half - radius);
  return dx * dx + dy * dy <= radius * radius;
}

function insideBlade(x, y, span, angle, distance, longRadius, shortRadius) {
  const cos = Math.cos(angle + 0.55);
  const sin = Math.sin(angle + 0.55);
  const u = x * cos + y * sin;
  const v = -x * sin + y * cos;
  const along = v + distance;
  return (u / longRadius) ** 2 + (along / shortRadius) ** 2 <= 1;
}

function sample(x, y, span, mode) {
  const half = span * 0.5;
  if (!insideRounded(x, y, half - span * 0.01, span * 0.22)) return [0, 0, 0, 0];

  const distance = span * 0.24;
  let white = false;
  for (let blade = 0; blade < 3; blade += 1) {
    const angle = (Math.PI * 2 * blade) / 3;
    if (insideBlade(x, y, span, angle, distance, span * 0.17, span * 0.105)) {
      white = true;
      break;
    }
  }
  const hub = Math.hypot(x, y);
  if (hub <= span * 0.095) white = true;

  if (mode === 'mono') {
    return white ? [58, 70, 84, 255] : [0, 0, 0, 0];
  }
  if (white) {
    if (hub <= span * 0.038) return [10, 110, 209, 255];
    return [255, 255, 255, 255];
  }
  const t = (y + half) / span;
  return [Math.round(10 + 6 * t), Math.round(110 + 10 * t), Math.round(209 + 18 * t), 255];
}

const ICON_CACHE = new Map();
function drawIcon(size = 32, mode = 'colour') {
  const key = `${size}:${mode}`;
  if (ICON_CACHE.has(key)) return ICON_CACHE.get(key);
  const span = size * 2;
  const sub = 4;
  const pixels = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < sub; sy += 1) {
        for (let sx = 0; sx < sub; sx += 1) {
          const px = ((x + (sx + 0.5) / sub) / size) * span - span / 2;
          const py = ((y + (sy + 0.5) / sub) / size) * span - span / 2;
          const [sr, sg, sb, sa] = sample(px, py, span, mode);
          r += sr * sa; g += sg * sa; b += sb * sa; a += sa;
        }
      }
      const index = (y * size + x) * 4;
      if (a > 0) {
        pixels[index] = Math.round(r / a);
        pixels[index + 1] = Math.round(g / a);
        pixels[index + 2] = Math.round(b / a);
      }
      pixels[index + 3] = Math.round(a / (sub * sub));
    }
  }
  const png = encodePng(size, pixels);
  ICON_CACHE.set(key, png);
  return png;
}

module.exports = { drawIcon, encodePng };
