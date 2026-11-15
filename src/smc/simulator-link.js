'use strict';

const { decodeFan, encodeFan } = require('./keys');

const SENSOR_BASE = {
  TC0C: 50,
  TC1C: 53,
  TC2C: 50,
  TC3C: 48,
  TC0P: 47,
  TG0D: 45,
  TM0P: 40,
  TS0P: 33,
};

const FAN_PROFILE = [
  { min: 2160, max: 6156 },
  { min: 2000, max: 5700 },
];

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

class SimulatorLink {
  constructor() {
    this.name = 'simulator';
    this.ready = false;
    this.lastTick = Date.now();
    this.tick = 0;
    this.fans = FAN_PROFILE.map((profile, index) => ({
      index,
      min: profile.min,
      max: profile.max,
      actual: profile.min,
      target: profile.max,
      auto: true,
      constant: null,
    }));
    this.sensors = { ...SENSOR_BASE };
    this.forceMask = 0;
  }

  async start() {
    this.ready = true;
  }

  async stop() {
    this.ready = false;
  }

  advance() {
    const now = Date.now();
    const dt = Math.max(0.05, Math.min(2, (now - this.lastTick) / 1000));
    this.lastTick = now;
    this.tick += dt;

    const drift = Math.sin(this.tick / 6) * 1.5;
    for (const key of Object.keys(this.sensors)) {
      this.sensors[key] = SENSOR_BASE[key] + drift;
    }

    for (const fan of this.fans) {
      const wanted = fan.auto ? fan.min : fan.constant ?? fan.min;
      const step = 900 * dt;
      const delta = clamp(wanted - fan.actual, -step, step);
      fan.actual = clamp(fan.actual + delta, fan.min, fan.max);
      fan.target = clamp(Math.round(wanted), fan.min, fan.max);
    }
  }

  fanKey(index, suffix) {
    const fan = this.fans[index];
    if (!fan) return null;
    if (suffix === 'Ac') return fan.actual;
    if (suffix === 'Mn') return fan.min;
    if (suffix === 'Mx') return fan.max;
    if (suffix === 'Tg') return fan.target;
    return null;
  }

  async read(keys) {
    this.advance();
    const values = {};
    for (const key of keys) {
      const match = /^F(\d)(Ac|Mn|Mx|Tg)$/.exec(key);
      if (match) {
        const value = this.fanKey(Number(match[1]), match[2]);
        values[key] = value == null
          ? { ok: false, error: 'no such fan' }
          : { ok: true, hex: encodeFan(value) };
        continue;
      }
      if (key === 'FS! ') {
        const bytes = Buffer.alloc(2);
        bytes.writeUInt16BE(this.forceMask & 0xffff, 0);
        values[key] = { ok: true, hex: bytes.toString('hex') };
        continue;
      }
      if (key in this.sensors) {
        const raw = Math.round(this.sensors[key] * 256);
        const bytes = Buffer.alloc(2);
        bytes.writeInt16BE(clamp(raw, -32768, 32767), 0);
        values[key] = { ok: true, hex: bytes.toString('hex') };
        continue;
      }
      values[key] = { ok: false, error: 'unknown key' };
    }
    return values;
  }

  async write(key, hex) {
    if (key === 'FS! ') {
      this.forceMask = parseInt(hex, 16);
      return;
    }
    const match = /^F(\d)Tg$/.exec(key);
    if (!match) throw new Error('simulated: only fan target keys may be written');
    const fan = this.fans[Number(match[1])];
    if (!fan) throw new Error('simulated: no such fan');
    const value = decodeFan(hex);
    if (value == null) throw new Error('simulated: bad value');
    if (Math.abs(value - fan.max) < 0.5) {
      fan.auto = true;
      fan.constant = null;
    } else {
      fan.auto = false;
      fan.constant = Math.round(value);
    }
    fan.target = Math.round(value);
  }
}

module.exports = { SimulatorLink, SENSOR_BASE, FAN_PROFILE };
