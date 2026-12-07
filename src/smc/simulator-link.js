'use strict';

const { decodeFan, encodeFan } = require('./keys');

// Pretend fan chip. It speaks exactly the same little protocol as the hardware
// link (key in, hex value out) so the rest of the app cannot tell the two
// apart. Two fans and a full sensor list, no hardware and no elevation needed.

const SENSOR_BASE = {
  TA1P: 43,
  TB0T: 34,
  TB1T: 34,
  TB2T: 34,
  TC0C: 50,
  TC1C: 53,
  TC2C: 50,
  TC3C: 48,
  TC0E: 51,
  TC0P: 47,
  TG0D: 45,
  TM0P: 40,
  TM0S: 38,
  TP0P: 44,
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
  constructor(options = {}) {
    this.name = 'simulator';
    this.ready = false;
    this.startedAt = Date.now();
    this.lastTick = Date.now();
    this.tick = 0;
    this.faults = {
      unreadable: new Set(), // key names that fail to read
      allReads: false, // every read fails (chip gone)
      write: false, // every write fails
    };
    const fanProfiles = Array.isArray(options.fans) ? options.fans : FAN_PROFILE;
    this.fans = fanProfiles.map((profile, index) => ({
      index,
      min: profile.min,
      max: profile.max,
      actual: Number.isFinite(profile.actual) ? profile.actual : profile.min,
      target: Number.isFinite(profile.target) ? profile.target : profile.max,
      auto: true,
      constant: null,
    }));
    this.baseSensors = options.sensors ? { ...options.sensors } : { ...SENSOR_BASE };
    this.sensors = { ...this.baseSensors };
    this.overrides = {};
    this.forceMask = 0;
  }

  async enumerate() {
    const keys = [{ key: 'FS! ', type: 'ui16', size: 2 }];
    for (const fan of this.fans) {
      keys.push(
        { key: `F${fan.index}Ac`, type: 'fpe2', size: 2 },
        { key: `F${fan.index}Mn`, type: 'fpe2', size: 2 },
        { key: `F${fan.index}Mx`, type: 'fpe2', size: 2 },
        { key: `F${fan.index}Tg`, type: 'fpe2', size: 2 }
      );
    }
    for (const key of Object.keys(this.baseSensors)) {
      keys.push({ key, type: 'sp78', size: 2 });
    }
    return { count: keys.length, keys };
  }

  async start() {
    this.ready = true;
    this.startedAt = Date.now();
  }

  async stop() {
    this.ready = false;
  }

  // Test hooks -------------------------------------------------------------
  setUnreadable(key, unreadable = true) {
    if (unreadable) this.faults.unreadable.add(key);
    else this.faults.unreadable.delete(key);
  }

  setAllReadsFailing(failing) {
    this.faults.allReads = !!failing;
  }

  setWritesFailing(failing) {
    this.faults.write = !!failing;
  }

  setSensor(key, value) {
    if (!(key in this.sensors)) return;
    // Overrides survive the drift in advance(), so a check can hold a value.
    if (value == null) delete this.overrides[key];
    else this.overrides[key] = value;
  }

  // Dynamics ---------------------------------------------------------------
  advance() {
    const now = Date.now();
    const dt = Math.max(0.05, Math.min(2, (now - this.lastTick) / 1000));
    this.lastTick = now;
    this.tick += dt;

    const drift = Math.sin(this.tick / 6) * 1.5;
    for (const key of Object.keys(this.sensors)) {
      const base = this.baseSensors[key];
      this.sensors[key] = base + drift + (key.startsWith('TC') ? Math.sin(this.tick / 3) * 1.2 : 0);
    }
    for (const [key, value] of Object.entries(this.overrides)) {
      this.sensors[key] = value;
    }

    const cpuAverage = this.cpuAverage();
    for (const fan of this.fans) {
      const forced = (this.forceMask & (1 << fan.index)) !== 0;
      const wanted = fan.auto && !forced ? this.autoSpeed(fan, cpuAverage) : fan.constant ?? fan.min;
      const step = 900 * dt;
      const delta = clamp(wanted - fan.actual, -step, step);
      fan.actual = clamp(fan.actual + delta, fan.min, fan.max);
      fan.target = clamp(Math.round(wanted), fan.min, fan.max);
    }
  }

  autoSpeed(fan, temperature) {
    const span = Math.max(1, 85 - 50);
    const ratio = clamp((temperature - 50) / span, 0, 1);
    return fan.min + (fan.max - fan.min) * ratio;
  }

  cpuAverage() {
    const keys = ['TC0C', 'TC1C', 'TC2C', 'TC3C'];
    const values = keys.map((k) => this.sensors[k]).filter((v) => Number.isFinite(v));
    if (values.length === 0) return 50;
    return values.reduce((a, b) => a + b, 0) / values.length;
  }

  // Protocol ---------------------------------------------------------------
  fanKey(index, suffix) {
    const fan = this.fans[index];
    if (!fan) return null;
    switch (suffix) {
      case 'Ac':
        return fan.actual;
      case 'Mn':
        return fan.min;
      case 'Mx':
        return fan.max;
      case 'Tg':
        return fan.target;
      default:
        return null;
    }
  }

  async read(keys) {
    if (this.faults.allReads) {
      throw new Error('simulated: SMC device unavailable');
    }
    this.advance();
    const values = {};
    for (const key of keys) {
      if (this.faults.unreadable.has(key)) {
        values[key] = { ok: false, error: 'simulated: key did not answer' };
        continue;
      }
      const match = /^F(\d)(Ac|Mn|Mx|Tg)$/.exec(key);
      if (match) {
        const value = this.fanKey(Number(match[1]), match[2]);
        values[key] = value == null
          ? { ok: false, error: 'no such fan' }
          : { ok: true, hex: encodeFan(value) };
        continue;
      }
      if (key === 'FNum') {
        const bytes = Buffer.alloc(1);
        bytes.writeUInt8(this.fans.length & 0xff, 0);
        values[key] = { ok: true, hex: bytes.toString('hex') };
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
    if (this.faults.write) throw new Error('simulated: write failed');
    if (key === 'FS! ') {
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('simulated: bad force mask');
      const mask = parseInt(hex, 16);
      this.forceMask = mask;
      for (const fan of this.fans) {
        const forced = (mask & (1 << fan.index)) !== 0;
        if (!forced) {
          fan.auto = true;
          fan.constant = null;
        } else if (fan.auto) {
          fan.auto = false;
          fan.constant = fan.target;
        }
      }
      return;
    }
    const match = /^F(\d)Tg$/.exec(key);
    if (!match) throw new Error('simulated: only fan target keys may be written');
    const fan = this.fans[Number(match[1])];
    if (!fan) throw new Error('simulated: no such fan');
    const value = decodeFan(hex);
    if (value == null) throw new Error('simulated: bad value');
    if (value < fan.min - 1 || value > fan.max + 1) {
      throw new Error('simulated: value outside the fan range');
    }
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
