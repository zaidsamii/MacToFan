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
const { fanLimitsKnown, sensorUsable } = require('./safety');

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
    this.shuttingDown = false;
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
      const values = await this.link.read(keys);
      this.applyValues(values);
    } catch (err) {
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
    for (const fan of this.fans) {
      const actual = decodeFan(values[fan.keys.actual]?.hex);
      const target = decodeFan(values[fan.keys.target]?.hex);
      fan.actual = actual == null ? null : Math.round(actual);
      fan.target = target == null ? null : Math.round(target);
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

  async restoreAllAuto() {
    const notes = [];
    for (const fan of this.fans) {
      if (!fanLimitsKnown(fan)) continue;
      await this.link.write(fan.keys.target, encodeFan(fan.max));
      fan.control = { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null, note: null };
      notes.push(`fan ${fan.index}: back on Auto`);
    }
    return notes;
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
