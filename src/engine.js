'use strict';

const { EventEmitter } = require('node:events');
const {
  FAN_LIMIT,
  SENSOR_TABLE,
  CPU_CORE_KEYS,
  fanKeys,
  decodeFan,
  decodeTemp,
  encodeFan,
} = require('./smc/keys');
const {
  fanLimitsKnown,
  checkTarget,
  curveSpeed,
  sensorUsable,
} = require('./safety');

const WRITE_THRESHOLD_RPM = 25;
const MISSED_READS_BEFORE_AUTO = 2;

class Engine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.link = options.link;
    this.pollMs = options.pollMs || 1000;
    this.logger = options.logger || (() => {});
    this.safetyLog = options.safetyLog || (() => {});
    this.mode = 'monitor';
    this.fans = [];
    this.sensors = [];
    this.ready = false;
    this.notice = null;
    this.startedAt = Date.now();
    this.timer = null;
    this.polling = false;
    this._queue = Promise.resolve();
    this.consecutiveFailures = 0;
    this.shuttingDown = false;
    this.forceMask = null;
    this.everForced = false;
    this.stats = { polls: 0, writes: 0, lastPollMs: 0, lastError: null };
  }

  enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  async start() {
    await this.link.start();
    this.mode = this.link.name === 'simulator' ? 'simulator' : 'hardware';
    const values = await this.link.read(this.startupKeys());
    this.discoverFans(values);
    this.applyValues(values);
    await this.applyControls(values);
    this.ready = true;
    this.timer = setInterval(() => {
      this.poll().catch(() => {});
    }, this.pollMs);
    const snapshot = this.snapshot();
    this.emit('update', snapshot);
    return snapshot;
  }

  startupKeys() {
    const keys = [];
    for (let index = 0; index < FAN_LIMIT; index++) keys.push(...Object.values(fanKeys(index)));
    for (const sensor of SENSOR_TABLE) keys.push(sensor.key);
    keys.push('FS! ');
    return keys;
  }

  discoverFans(values) {
    const found = [];
    for (let index = 0; index < FAN_LIMIT; index++) {
      const keys = fanKeys(index);
      const min = decodeFan(values[keys.min]?.hex);
      const max = decodeFan(values[keys.max]?.hex);
      if (min == null || max == null || !(max > min)) continue;
      const actual = decodeFan(values[keys.actual]?.hex);
      const target = decodeFan(values[keys.target]?.hex);
      found.push({
        index,
        name: found.length === 0 ? 'Left side' : found.length === 1 ? 'Right side' : `Fan ${found.length + 1}`,
        keys,
        min: Math.round(min),
        max: Math.round(max),
        actual: actual == null ? null : Math.round(actual),
        target: target == null ? null : Math.round(target),
        control: { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null, note: null },
        writable: true,
        missedReads: 0,
        lastWritten: null,
      });
    }
    this.fans = found;
    if (found.length === 0) {
      this.notice = 'No fans were found. The app keeps monitoring only.';
    }
    return found;
  }

  async poll() {
    if (this.shuttingDown) return this.snapshot();
    return this.enqueue(() => this._pollOnce());
  }

  async _pollOnce() {
    if (this.polling || this.shuttingDown) return this.snapshot();
    this.polling = true;
    const started = Date.now();
    try {
      const keys = [];
      for (const fan of this.fans) keys.push(...Object.values(fan.keys));
      for (const sensor of SENSOR_TABLE) keys.push(sensor.key);
      keys.push('FS! ');
      const values = await this.link.read(keys);
      this.applyValues(values);
      await this.applyControls(values);
      this.consecutiveFailures = 0;
    } catch (err) {
      this.consecutiveFailures += 1;
      this.stats.lastError = err.message;
      this.logger(`poll failed: ${err.message}`);
    } finally {
      this.polling = false;
      this.stats.polls += 1;
      this.stats.lastPollMs = Date.now() - started;
    }
    const snapshot = this.snapshot();
    this.emit('update', snapshot);
    return snapshot;
  }

  applyValues(values) {
    const maskHex = values['FS! '] && values['FS! '].hex;
    if (maskHex && maskHex.length >= 4) this.forceMask = parseInt(maskHex.slice(0, 4), 16);
    for (const fan of this.fans) {
      const min = decodeFan(values[fan.keys.min]?.hex);
      const max = decodeFan(values[fan.keys.max]?.hex);
      const actual = decodeFan(values[fan.keys.actual]?.hex);
      const target = decodeFan(values[fan.keys.target]?.hex);
      if (min != null) fan.min = Math.round(min);
      if (max != null) fan.max = Math.round(max);
      fan.actual = actual == null ? null : Math.round(actual);
      fan.target = target == null ? null : Math.round(target);

      const readable = min != null && max != null && fanLimitsKnown(fan);
      if (readable) {
        fan.missedReads = 0;
        fan.writable = true;
      } else {
        fan.missedReads += 1;
        fan.writable = false;
        if (fan.missedReads >= MISSED_READS_BEFORE_AUTO && fan.control.mode !== 'auto') {
          this.setAutoLocal(fan, 'the fan stopped answering, so it was given back to Auto');
        }
      }
    }
    const list = [];
    for (const sensor of SENSOR_TABLE) {
      const value = decodeTemp(values[sensor.key]?.hex);
      if (!sensorUsable(value)) continue;
      list.push({ key: sensor.key, name: sensor.name, value: Math.round(value * 10) / 10 });
    }
    const avg = this.cpuAverage(values);
    if (avg != null) list.unshift({ key: 'cpu-average', name: 'CPU Core (average)', value: Math.round(avg * 10) / 10 });
    this.sensors = list;
    return this.fans.length > 0 || list.length > 0;
  }

  cpuAverage(values) {
    const temps = CPU_CORE_KEYS.map((key) => decodeTemp(values[key]?.hex)).filter(sensorUsable);
    if (temps.length === 0) return null;
    return temps.reduce((a, b) => a + b, 0) / temps.length;
  }

  sensorValue(key) {
    const found = this.sensors.find((sensor) => sensor.key === key);
    return found ? found.value : null;
  }

  async holdFan(fan) {
    if (this.forceMask == null) return true;
    const bit = 1 << fan.index;
    if ((this.forceMask & bit) !== 0) return true;
    const next = this.forceMask | bit;
    try {
      await this.link.write('FS! ', next.toString(16).padStart(4, '0'));
      this.forceMask = next;
      this.everForced = true;
      return true;
    } catch {
      return false;
    }
  }

  async releaseFan(fan) {
    if (this.forceMask == null) return true;
    const bit = 1 << fan.index;
    if ((this.forceMask & bit) === 0) return true;
    const next = this.forceMask & ~bit;
    try {
      await this.link.write('FS! ', next.toString(16).padStart(4, '0'));
      this.forceMask = next;
      return true;
    } catch {
      return false;
    }
  }

  async applyControls() {
    if (this.mode === 'monitor') return;
    for (const fan of this.fans) {
      if (fan.control.mode === 'auto') continue;
      if (!fan.writable || !fanLimitsKnown(fan)) {
        await this.returnToAuto(fan, 'the fan limits could not be read, so it was given back to Auto');
        continue;
      }
      let wanted = null;
      if (fan.control.mode === 'constant') {
        wanted = fan.control.rpm;
      } else if (fan.control.mode === 'sensor') {
        const temperature = this.sensorValue(fan.control.sensor);
        if (!sensorUsable(temperature)) {
          await this.returnToAuto(fan, 'the sensor cannot be read, so the fan was given back to Auto');
          continue;
        }
        wanted = curveSpeed(fan, temperature, fan.control.start, fan.control.maxTemp);
      }
      if (wanted == null) continue;
      const check = checkTarget(fan, wanted);
      if (!check.ok) {
        await this.returnToAuto(fan, check.reason);
        continue;
      }
      if (!(await this.holdFan(fan))) continue;
      if (fan.lastWritten != null && Math.abs(check.rpm - fan.lastWritten) < WRITE_THRESHOLD_RPM) continue;
      await this.link.write(fan.keys.target, encodeFan(check.rpm));
      fan.lastWritten = check.rpm;
      this.stats.writes += 1;
    }
  }

  setAutoLocal(fan, note) {
    fan.control = { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null, note: note || null };
    fan.lastWritten = null;
  }

  async returnToAuto(fan, note) {
    this.safetyLog('auto', `fan ${fan.index}: ${note}`);
    if (fanLimitsKnown(fan)) {
      try {
        await this.link.write(fan.keys.target, encodeFan(fan.max));
      } catch {
        // ignore
      }
    }
    await this.releaseFan(fan);
    this.setAutoLocal(fan, note);
  }

  findFan(index) {
    return this.fans.find((fan) => fan.index === index);
  }

  async setAuto(index) {
    return this.enqueue(async () => {
      const fan = this.findFan(index);
      if (!fan) return { ok: false, error: 'no such fan' };
      await this.link.write(fan.keys.target, encodeFan(fan.max));
      this.setAutoLocal(fan, null);
      await this.releaseFan(fan);
      this.stats.writes += 1;
      await this._pollOnce();
      return { ok: true, mode: 'auto', rpm: fan.max };
    });
  }

  async setConstant(index, rpm) {
    return this.enqueue(async () => {
      const fan = this.findFan(index);
      if (!fan) return { ok: false, error: 'no such fan' };
      const check = checkTarget(fan, rpm);
      if (!check.ok) return { ok: false, error: check.reason };
      await this.holdFan(fan);
      await this.link.write(fan.keys.target, encodeFan(check.rpm));
      fan.control = { mode: 'constant', rpm: check.rpm, sensor: null, start: null, maxTemp: null, note: check.reason };
      fan.lastWritten = check.rpm;
      this.stats.writes += 1;
      await this._pollOnce();
      return { ok: true, mode: 'constant', rpm: check.rpm, clamped: check.clamped, note: check.reason };
    });
  }

  async setSensorMode(index, sensorKey, startTemp, maxTemp) {
    return this.enqueue(async () => {
      const fan = this.findFan(index);
      if (!fan) return { ok: false, error: 'no such fan' };
      if (!Number.isFinite(startTemp) || !Number.isFinite(maxTemp) || !(maxTemp > startTemp)) {
        return { ok: false, error: 'the temperature range is not valid' };
      }
      const temperature = this.sensorValue(sensorKey);
      if (!sensorUsable(temperature)) {
        return { ok: false, error: 'the chosen sensor cannot be read' };
      }
      const wanted = curveSpeed(fan, temperature, startTemp, maxTemp);
      const check = checkTarget(fan, wanted);
      if (!check.ok) return { ok: false, error: check.reason };
      await this.holdFan(fan);
      await this.link.write(fan.keys.target, encodeFan(check.rpm));
      fan.control = { mode: 'sensor', rpm: null, sensor: sensorKey, start: startTemp, maxTemp, note: null };
      fan.lastWritten = check.rpm;
      this.stats.writes += 1;
      await this._pollOnce();
      return { ok: true, mode: 'sensor', rpm: check.rpm };
    });
  }

  async restoreAllAuto() {
    return this.enqueue(async () => {
      const notes = [];
      for (const fan of this.fans) {
        if (!fanLimitsKnown(fan)) continue;
        await this.link.write(fan.keys.target, encodeFan(fan.max));
        this.setAutoLocal(fan, null);
        await this.releaseFan(fan);
        notes.push(`fan ${fan.index}: back on Auto`);
      }
      return notes;
    });
  }

  async shutdown() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const notes = await this.restoreAllAuto();
    await this.link.stop();
    return notes;
  }

  snapshot() {
    return {
      mode: this.mode,
      ready: this.ready,
      at: Date.now(),
      uptimeMs: Date.now() - this.startedAt,
      notice: this.notice,
      forced: this.forceMask,
      stats: { ...this.stats },
      fans: this.fans.map((fan) => ({
        index: fan.index,
        name: fan.name,
        actual: fan.actual,
        min: fan.min,
        max: fan.max,
        target: fan.target,
        writable: fan.writable && fanLimitsKnown(fan),
        control: { ...fan.control },
      })),
      sensors: this.sensors.map((sensor) => ({ ...sensor })),
    };
  }
}

module.exports = { Engine };
