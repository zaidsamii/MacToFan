'use strict';

// Our own icon, drawn from numbers: a blue rounded square with a three-blade
// fan in white. Nothing is copied from another program, and no image file is
// needed: the pixels are made here and encoded as a PNG in memory.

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
    raw[y * (stride + 1)] = 0; // no per-row filter
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // red, green, blue, alpha
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Rounded square: inside when the point is inside the straight sides, or
// inside one of the four corner circles.
function insideRounded(x, y, half, radius) {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax > half || ay > half) return false;
  if (ax <= half - radius || ay <= half - radius) return true;
  const dx = ax - (half - radius);
  const dy = ay - (half - radius);
  return dx * dx + dy * dy <= radius * radius;
}

// A blade is an ellipse pushed out from the middle and turned around it.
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
    // A very small dot in the hub keeps the fan readable at 16 px.
    if (hub <= span * 0.038) return [10, 110, 209, 255];
    return [255, 255, 255, 255];
  }

  // A soft vertical shade, so the square does not look flat.
  const t = (y + half) / span;
  const r = Math.round(10 + 6 * t);
  const g = Math.round(110 + 10 * t);
  const b = Math.round(209 + 18 * t);
  return [r, g, b, 255];
}

const ICON_CACHE = new Map();
function drawIcon(size = 32, mode = 'colour') {
  const key = `${size}:${mode}`;
  if (ICON_CACHE.has(key)) return ICON_CACHE.get(key);
  const span = size * 2; // work in a larger space, then average down
  const sub = 4;
  const pixels = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < sub; sy += 1) {
        for (let sx = 0; sx < sub; sx += 1) {
          const px = ((x + (sx + 0.5) / sub) / size) * span - span / 2;
          const py = ((y + (sy + 0.5) / sub) / size) * span - span / 2;
          const [sr, sg, sb, sa] = sample(px, py, span, mode);
          r += sr * sa;
          g += sg * sa;
          b += sb * sa;
          a += sa;
        }
      }
      const index = (y * size + x) * 4;
      const samples = sub * sub;
      if (a > 0) {
        pixels[index] = Math.round(r / a);
        pixels[index + 1] = Math.round(g / a);
        pixels[index + 2] = Math.round(b / a);
      }
      pixels[index + 3] = Math.round(a / samples);
    }
  }

  const png = encodePng(size, pixels);
  ICON_CACHE.set(key, png);
  return png;
}

// Build a multi-size Windows .ico (PNG-in-ICO, supported on Windows 7/10/11)
// from our own programmatic icon, so the shortcuts, the packaged executable and
// the window can all share one picture that was drawn here.
function buildIco(sizes = [16, 24, 32, 48, 64, 256], mode = 'colour') {
  const images = sizes.map((size) => ({ size, data: drawIcon(size, mode) }));
  const headerSize = 6;
  const dirEntrySize = 16;
  let offset = headerSize + dirEntrySize * images.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  for (const img of images) {
    const entry = Buffer.alloc(dirEntrySize);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(img.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += img.data.length;
    entries.push(entry);
  }

  return Buffer.concat([header, ...entries, ...images.map((img) => img.data)]);
}

module.exports = { drawIcon, encodePng, buildIco };
