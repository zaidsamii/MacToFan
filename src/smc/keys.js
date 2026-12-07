'use strict';

// Our own key table. The chip in this machine cannot enumerate its keys, so we
// ask for a known list and keep whatever answers. Keys that do not answer are
// simply not shown; nothing is invented.

const FAN_LIMIT = 4;

function fanKeys(index) {
  return {
    actual: `F${index}Ac`,
    min: `F${index}Mn`,
    max: `F${index}Mx`,
    target: `F${index}Tg`,
  };
}

// Fan values are 16 bit fixed point with two fractional bits: RPM = raw / 4.
function decodeFan(hex) {
  if (typeof hex !== 'string' || hex.length < 4) return null;
  const bytes = Buffer.from(hex, 'hex');
  if (bytes.length < 2) return null;
  return bytes.readUInt16BE(0) / 4;
}

function encodeFan(rpm) {
  const raw = Math.max(0, Math.min(0xffff, Math.round(rpm * 4)));
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(raw, 0);
  return bytes.toString('hex');
}

// Temperature values are signed 8.8 fixed point: Celsius = raw / 256.
function decodeTemp(hex) {
  if (typeof hex !== 'string' || hex.length < 4) return null;
  const bytes = Buffer.from(hex, 'hex');
  if (bytes.length < 2) return null;
  const raw = bytes.readInt16BE(0);
  const value = raw / 256;
  if (!Number.isFinite(value) || value <= -100 || value >= 200) return null;
  return value;
}

function normalizeType(type) {
  return typeof type === 'string' ? type.trim() : '';
}

const SUPPORTED_TYPES = new Set(['fpe2', 'sp78', 'ui8', 'ui16', 'ui32', 'flt']);

function isSupportedType(type) {
  return SUPPORTED_TYPES.has(normalizeType(type));
}

function decodeValue(hex, type) {
  if (typeof hex !== 'string') return null;
  const t = normalizeType(type);
  const bytes = Buffer.from(hex, 'hex');
  switch (t) {
    case 'fpe2':
      return decodeFan(hex);
    case 'sp78':
      return decodeTemp(hex);
    case 'ui8':
      return bytes.length >= 1 ? bytes.readUInt8(0) : null;
    case 'ui16':
      return bytes.length >= 2 ? bytes.readUInt16BE(0) : null;
    case 'ui32':
      return bytes.length >= 4 ? bytes.readUInt32BE(0) : null;
    case 'flt': {
      if (bytes.length < 4) return null;
      const v = bytes.readFloatLE(0);
      return Number.isFinite(v) ? v : null;
    }
    default:
      return null;
  }
}

function encodeValue(value, type) {
  if (!Number.isFinite(value)) return null;
  const t = normalizeType(type);
  switch (t) {
    case 'fpe2':
      return encodeFan(value);
    case 'sp78': {
      const bytes = Buffer.alloc(2);
      const raw = Math.max(-32768, Math.min(32767, Math.round(value * 256)));
      bytes.writeInt16BE(raw, 0);
      return bytes.toString('hex');
    }
    case 'ui8': {
      const bytes = Buffer.alloc(1);
      bytes.writeUInt8(Math.max(0, Math.min(255, Math.round(value))), 0);
      return bytes.toString('hex');
    }
    case 'ui16': {
      const bytes = Buffer.alloc(2);
      bytes.writeUInt16BE(Math.max(0, Math.min(65535, Math.round(value))), 0);
      return bytes.toString('hex');
    }
    case 'ui32': {
      const bytes = Buffer.alloc(4);
      bytes.writeUInt32BE(Math.max(0, Math.min(0xffffffff, Math.round(value))), 0);
      return bytes.toString('hex');
    }
    case 'flt': {
      const bytes = Buffer.alloc(4);
      bytes.writeFloatLE(value, 0);
      return bytes.toString('hex');
    }
    default:
      return null;
  }
}

function decodeFanByType(hex, type = 'fpe2') {
  const t = normalizeType(type) || 'fpe2';
  const v = decodeValue(hex, t);
  return v != null && Number.isFinite(v) && v >= 0 ? v : null;
}

function encodeFanByType(rpm, type = 'fpe2') {
  const t = normalizeType(type) || 'fpe2';
  if (!['fpe2', 'flt', 'ui16', 'ui8'].includes(t)) return null;
  return encodeValue(rpm, t);
}

function decodeTempByType(hex, type = 'sp78') {
  const t = normalizeType(type) || 'sp78';
  if (t !== 'sp78' && t !== 'flt') return null;
  const v = decodeValue(hex, t);
  if (v == null || !Number.isFinite(v) || v <= -100 || v >= 200) return null;
  return v;
}

// Sensor table in our own words. The order is the order the list is shown in.
const SENSOR_TABLE = [
  { key: 'TA1P', name: 'Airport Proximity' },
  { key: 'TB0T', name: 'Battery Max' },
  { key: 'TB1T', name: 'Battery Sensor 1' },
  { key: 'TB2T', name: 'Battery Sensor 2' },
  { key: 'TC0C', name: 'CPU Core 1' },
  { key: 'TC1C', name: 'CPU Core 2' },
  { key: 'TC2C', name: 'CPU Core 3' },
  { key: 'TC3C', name: 'CPU Core 4' },
  { key: 'TC0E', name: 'CPU PECI' },
  { key: 'TC0P', name: 'CPU Proximity' },
  { key: 'TG0D', name: 'GPU Die' },
  { key: 'TM0P', name: 'Memory Proximity' },
  { key: 'TM0S', name: 'Memory Slot' },
  { key: 'TP0P', name: 'Platform Controller Hub Die' },
  { key: 'TS0P', name: 'Palm Rest' },
];

const CPU_CORE_KEYS = ['TC0C', 'TC1C', 'TC2C', 'TC3C'];

function decodeFanId(hex) {
  if (typeof hex !== 'string' || hex.length < 4) return null;
  const bytes = Buffer.from(hex, 'hex');
  // F<n>ID on Apple SMC is either pure ASCII or a 4-byte header followed by 12-byte ASCII.
  const slice = bytes.length >= 16 ? bytes.subarray(4, 16) : bytes;
  const text = slice.toString('ascii').replace(/\0+/g, '').trim();
  if (text.length < 2 || !/^[\x20-\x7e]+$/.test(text)) return null;
  return text;
}

function sensorCategory(key) {
  if (typeof key !== 'string' || key.length < 2) return 'other';
  if (key.startsWith('TC')) return 'cpu';
  if (key.startsWith('TG')) return 'gpu';
  if (key.startsWith('TD') || key.startsWith('TP')) return 'die';
  if (key.startsWith('TB')) return 'battery';
  if (key.startsWith('TA')) return 'ambient';
  if (key.startsWith('TH')) return 'storage';
  if (key.startsWith('TS') || key.startsWith('Ts') || key.startsWith('Tp')) return 'skin';
  if (key.startsWith('TM')) return 'memory';
  return 'other';
}

module.exports = {
  FAN_LIMIT,
  SENSOR_TABLE,
  CPU_CORE_KEYS,
  fanKeys,
  decodeFan,
  encodeFan,
  decodeTemp,
  decodeFanId,
  sensorCategory,
  normalizeType,
  isSupportedType,
  decodeValue,
  encodeValue,
  decodeFanByType,
  encodeFanByType,
  decodeTempByType,
};
