'use strict';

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

const SENSOR_TABLE = [
  { key: 'TC0C', name: 'CPU Core 1' },
  { key: 'TC1C', name: 'CPU Core 2' },
  { key: 'TC2C', name: 'CPU Core 3' },
  { key: 'TC3C', name: 'CPU Core 4' },
  { key: 'TC0P', name: 'CPU Proximity' },
  { key: 'TG0D', name: 'GPU Die' },
  { key: 'TM0P', name: 'Memory Proximity' },
  { key: 'TS0P', name: 'Palm Rest' },
];

const CPU_CORE_KEYS = ['TC0C', 'TC1C', 'TC2C', 'TC3C'];

module.exports = {
  FAN_LIMIT,
  SENSOR_TABLE,
  CPU_CORE_KEYS,
  fanKeys,
  decodeFan,
  encodeFan,
  decodeTemp,
};
