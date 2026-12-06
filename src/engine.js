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
  heldMaxRpm,
  FULL_SPEED_MARGIN_RPM,
} = require('./safety');

const WRITE_THRESHOLD_RPM = 25;
const MISSED_READS_BEFORE_AUTO = 2;
const HOT_TEMP = 90;
const COOL_TEMP = 85;
// Writing a fan's maximum is how the firmware is told to take the fan back, so
// a held "highest speed" has to stay a little below it.
const EMERGENCY_MARGIN_RPM = FULL_SPEED_MARGIN_RPM;
// A reading older than this is not trusted for a new fan write.
const STALE_READING_MS = 4000;

class Engine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.link = options.link;
    this.pollMs = options.pollMs || 1000;
    this.logger = options.logger || (() => {});
    this.safetyLog = options.safetyLog || (() => {});
    this.mode = 'monitor'; // 'hardware' | 'simulator' | 'monitor'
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
    this.lastGoodPollAt = 0;
    this.hot = false;
    // The chip's fan-force mask (key "FS! "). Null means this model has no
    // such key and the target is written on its own.
    this.forceMask = null;
    this.initialForceMask = null;
    this.everForced = false;
    this.smoothedSensors = new Map();
    this.lastRestartAt = 0;
    this.restartAttempts = 0;
    this.stats = { polls: 0, writes: 0, lastPollMs: 0, lastError: null };
  }

  enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  async start() {
    const startedAt = Date.now();
    await this.link.start();
    const chipMs = Date.now() - startedAt;
    this.mode = this.link.name === 'simulator' ? 'simulator' : 'hardware';

    // One reading for the whole start: it finds the fans and fills the first
    // table in the same round trip, so the window is not empty for two of them.
    const values = await this.link.read(this.startupKeys());
    this.discoverFans(values);
    this.applyValues(values);
    await this.applyControls(values);
    this.ready = true;
    this.lastGoodPollAt = Date.now();
    // A force bit left behind by a crash must not keep a fan at a fixed speed.
    if (this.forceMask) await this.clearForce('startup: every fan released to the firmware');

    this.logger(
      `engine ready in ${Date.now() - startedAt} ms (chip ${chipMs} ms, ${this.fans.length} fans, ${this.sensors.length} sensors)`
    );

    this.timer = setInterval(() => {
      this.poll().catch(() => {});
    }, this.pollMs);
    const snapshot = this.snapshot();
    this.emit('update', snapshot);
    return snapshot;
  }

  // Every fan slot the chip could have, plus the sensors, in one request.
  startupKeys() {
    const keys = ['FNum'];
    for (let index = 0; index < FAN_LIMIT; index++) keys.push(...Object.values(fanKeys(index)));
    for (const sensor of SENSOR_TABLE) keys.push(sensor.key);
    keys.push('FS! ');
    return keys;
  }

  // Fan discovery -----------------------------------------------------------
  discoverFans(values) {
    const probes = [];
    for (let index = 0; index < FAN_LIMIT; index++) {
      const keys = fanKeys(index);
      probes.push({ index, keys });
    }

    const found = [];
    for (const probe of probes) {
      const min = decodeFan(values[probe.keys.min]?.hex);
      const max = decodeFan(values[probe.keys.max]?.hex);
      if (min == null || max == null || !(max > min)) continue;

      const actual = decodeFan(values[probe.keys.actual]?.hex);
      const target = decodeFan(values[probe.keys.target]?.hex);
      found.push({
        index: probe.index,
        name: found.length === 0 ? 'Left side' : found.length === 1 ? 'Right side' : `Fan ${found.length + 1}`,
        keys: probe.keys,
        min: Math.round(min),
        max: Math.round(max),
        actual: actual == null ? null : Math.round(actual),
        target: target == null ? null : Math.round(target),
        initialTarget: target == null ? null : Math.round(target),
        control: { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null, note: null },
        writable: target != null,
        missedReads: 0,
        lastWritten: null,
      });
    }

    this.fans = found;
    if (found.length === 0) {
      this.mode = 'monitor';
      this.notice = 'Expected fan keys (FNum, min, max, target) are missing or incomplete. Staying in read-only monitoring mode.';
    } else if (found.every((f) => !f.writable)) {
      this.mode = 'monitor';
      this.notice = 'Fan target keys could not be read-verified. Staying in read-only monitoring mode.';
    }
    return found;
  }

  // Polling -----------------------------------------------------------------
  async poll() {
    if (this.shuttingDown) return this.snapshot();
    return this.enqueue(() => this._pollOnce());
  }

  async _pollOnce() {
    if (this.polling || this.shuttingDown) return this.snapshot();
    this.polling = true;
    const started = Date.now();
    try {
      if (this.link.dead && typeof this.link.restart === 'function' && this.restartAttempts < 3) {
        const now = Date.now();
        if (now - this.lastRestartAt >= 5000) {
          this.lastRestartAt = now;
          this.restartAttempts += 1;
          this.logger(`smc helper exited; attempting restart (${this.restartAttempts}/3)`);
          await this.link.restart();
        }
      }
      const keys = [];
      for (const fan of this.fans) keys.push(...Object.values(fan.keys));
      for (const sensor of SENSOR_TABLE) keys.push(sensor.key);
      keys.push('FS! ');

      const values = await this.link.read(keys);
      const anyValid = this.applyValues(values);
      if (anyValid) {
        this.lastGoodPollAt = Date.now();
        this.restartAttempts = 0;
      }
      await this.applyControls(values);

      this.consecutiveFailures = 0;
      if (this.mode === 'monitor') {
        this.mode = this.link.name === 'simulator' ? 'simulator' : 'hardware';
        if (!this.hot) this.notice = null;
      }
    } catch (err) {
      this.consecutiveFailures += 1;
      this.stats.lastError = err.message;
      this.logger(`poll failed: ${err.message}`);
      if (this.consecutiveFailures >= 3 && this.mode !== 'monitor') {
        this.mode = 'monitor';
        this.hot = false;
        this.notice = `Readings are not available (${err.message}). Monitoring only; every fan is back on Auto.`;
        for (const fan of this.fans) {
          fan.control = { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null, note: null };
          fan.lastWritten = null;
        }
      }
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
    let anyReadableFan = false;
    const maskHex = values['FS! '] && values['FS! '].hex;
    // Keep the last known mask when a single read fails: forgetting it could
    // leave a force bit behind after the fan was given back to Auto.
    if (maskHex && maskHex.length >= 4) {
      this.forceMask = parseInt(maskHex.slice(0, 4), 16);
      if (this.initialForceMask === null) this.initialForceMask = this.forceMask;
    }
    for (const fan of this.fans) {
      const min = decodeFan(values[fan.keys.min]?.hex);
      const max = decodeFan(values[fan.keys.max]?.hex);
      const actual = decodeFan(values[fan.keys.actual]?.hex);
      const target = decodeFan(values[fan.keys.target]?.hex);

      if (min != null) fan.min = Math.round(min);
      if (max != null) fan.max = Math.round(max);
      fan.actual = actual == null ? null : Math.round(actual);
      fan.target = target == null ? null : Math.round(target);

      const readable = min != null && max != null && target != null && fanLimitsKnown(fan);
      if (readable) {
        anyReadableFan = true;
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

    // Sensor list: only keys that answered, plus the computed CPU average.
    const list = [];
    let averagePlaced = false;
    for (const sensor of SENSOR_TABLE) {
      const value = decodeTemp(values[sensor.key]?.hex);
      if (!sensorUsable(value)) continue;

      if (!averagePlaced && sensor.key.startsWith('TC')) {
        const average = this.cpuAverage(values);
        if (average != null) {
          list.push({ key: 'cpu-average', name: 'CPU Core (average)', value: Math.round(average * 10) / 10 });
        }
        averagePlaced = true;
      }
      list.push({ key: sensor.key, name: sensor.name, value: Math.round(value * 10) / 10 });
    }
    if (!averagePlaced) {
      const average = this.cpuAverage(values);
      if (average != null) list.push({ key: 'cpu-average', name: 'CPU Core (average)', value: Math.round(average * 10) / 10 });
    }
    this.sensors = list;
    const seen = new Set();
    for (const s of list) {
      seen.add(s.key);
      const prev = this.smoothedSensors.get(s.key);
      if (!Number.isFinite(prev)) {
        this.smoothedSensors.set(s.key, s.value);
      } else {
        // Respond quickly when temperature rises; smooth gently when it falls to avoid fan hunting.
        const alpha = s.value >= prev ? 0.7 : 0.25;
        this.smoothedSensors.set(s.key, prev + alpha * (s.value - prev));
      }
    }
    for (const key of this.smoothedSensors.keys()) {
      if (!seen.has(key)) this.smoothedSensors.delete(key);
    }
    return anyReadableFan || list.length > 0;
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

  smoothedSensorValue(key) {
    const raw = this.sensorValue(key);
    if (!sensorUsable(raw)) return null;
    const smoothed = this.smoothedSensors.get(key);
    return sensorUsable(smoothed) ? smoothed : raw;
  }

  // The chip only follows a fan target while that fan's force bit is set. The
  // bit is set just before a speed is written and cleared when the fan goes
  // back to Auto, so the firmware always owns a fan we are not holding.
  async holdFan(fan) {
    if (this.forceMask == null) return true; // model without the force key
    const bit = 1 << fan.index;
    if ((this.forceMask & bit) !== 0) return true;
    const next = this.forceMask | bit;
    try {
      await this.link.write('FS! ', next.toString(16).padStart(4, '0'));
      this.forceMask = next;
      this.everForced = true;
      this.safetyLog('force', `fan ${fan.index}: the chip was told to follow our speed`);
      return true;
    } catch (err) {
      this.safetyLog('force-failed', `fan ${fan.index}: ${err.message}`);
      return false;
    }
  }

  async releaseFan(fan) {
    if (this.forceMask == null) return true;
    const bit = 1 << fan.index;
    const originalBit = (this.initialForceMask ?? 0) & bit;
    if ((this.forceMask & bit) === originalBit) return true;
    const next = (this.forceMask & ~bit) | originalBit;
    try {
      await this.link.write('FS! ', next.toString(16).padStart(4, '0'));
      this.forceMask = next;
      this.safetyLog('release', `fan ${fan.index}: the firmware owns the fan again`);
      return true;
    } catch (err) {
      this.safetyLog('release-failed', `fan ${fan.index}: ${err.message}`);
      return false;
    }
  }

  async clearForce(reason) {
    // A model without the force key (null) has nothing to clear unless this
    // run forced a fan before the key stopped answering.
    const original = this.initialForceMask ?? 0;
    if ((this.forceMask === original || this.forceMask === null) && !this.everForced) return true;
    try {
      await this.link.write('FS! ', original.toString(16).padStart(4, '0'));
      this.forceMask = original;
      this.everForced = false;
      this.safetyLog('force-clear', reason);
      return true;
    } catch (err) {
      this.safetyLog('force-clear-failed', `${reason}: ${err.message}`);
      return false;
    }
  }

  // Controls ----------------------------------------------------------------
  async applyControls(values) {
    if (this.mode === 'monitor') return;

    this.applyHeatRule();

    for (const fan of this.fans) {
      // A fan already resting on Auto needs nothing written, unless a heat
      // warning is holding it fast.
      const fanForced = this.forceMask != null && (this.forceMask & (1 << fan.index)) !== 0;
      const restingOnAuto =
        !this.hot &&
        fan.control.mode === 'auto' &&
        !fanForced &&
        (fan.lastWritten == null || Math.abs(fan.lastWritten - fan.max) < WRITE_THRESHOLD_RPM);
      if (restingOnAuto) continue;

      if (!fan.writable || !fanLimitsKnown(fan)) {
        await this.returnToAuto(fan, 'the fan limits could not be read, so it was given back to Auto');
        continue;
      }

      let wanted = null;
      let holdBelowAuto = false;
      if (this.hot) {
        // The maximum itself means "Auto" to the chip, so full speed is held a
        // little below it.
        wanted = heldMaxRpm(fan);
        holdBelowAuto = true;
      } else if (fan.control.mode === 'constant') {
        wanted = fan.control.rpm;
        holdBelowAuto = true;
      } else if (fan.control.mode === 'sensor') {
        const temperature = this.smoothedSensorValue(fan.control.sensor);
        if (!sensorUsable(temperature)) {
          await this.returnToAuto(fan, `the sensor "${this.sensorName(fan.control.sensor)}" cannot be read, so the fan was given back to Auto`);
          continue;
        }
        wanted = curveSpeed(fan, temperature, fan.control.start, fan.control.maxTemp);
        holdBelowAuto = true;
      } else if (fan.control.mode === 'auto' && fan.lastWritten != null) {
        // Cooling down after a heat warning: restore the original target.
        wanted = this.restoreTargetRpm(fan);
      }

      if (wanted == null) continue;
      const check = checkTarget(fan, wanted);
      if (!check.ok) {
        await this.returnToAuto(fan, check.reason);
        continue;
      }
      const targetRpm = holdBelowAuto ? Math.min(check.rpm, heldMaxRpm(fan)) : check.rpm;

      if (holdBelowAuto && !(await this.holdFan(fan))) {
        await this.returnToAuto(fan, 'the chip would not let the app take the fan, so it was given back to Auto');
        continue;
      }

      const previous = fan.lastWritten;
      const chipMatches = !holdBelowAuto || (fan.target != null && Math.abs(targetRpm - fan.target) < WRITE_THRESHOLD_RPM);
      if (previous != null && Math.abs(targetRpm - previous) < WRITE_THRESHOLD_RPM && chipMatches) continue;

      try {
        await this.link.write(fan.keys.target, encodeFan(targetRpm));
        fan.lastWritten = targetRpm;
        this.stats.writes += 1;
        if (!holdBelowAuto) await this.releaseFan(fan);
      } catch (err) {
        await this.returnToAuto(fan, `the fan did not accept the speed (${err.message}), so it was given back to Auto`);
      }
    }
  }

  // High temperature ---------------------------------------------------------
  hottestReading() {
    let hottest = null;
    for (const sensor of this.sensors) {
      if (!sensorUsable(sensor.value)) continue;
      if (!hottest || sensor.value > hottest.value) hottest = sensor;
    }
    return hottest;
  }

  applyHeatRule() {
    const hottest = this.hottestReading();
    if (!hottest) return;
    if (!this.hot && hottest.value >= HOT_TEMP) {
      this.hot = true;
      this.notice = `The chip is very hot (${hottest.name} ${hottest.value} °C), so every fan is held at full speed until it cools below ${COOL_TEMP} °C.`;
      this.safetyLog('hot-start', `${hottest.name} ${hottest.value} C: every fan to full speed`);
    } else if (this.hot && hottest.value <= COOL_TEMP) {
      this.hot = false;
      this.notice = null;
      this.safetyLog('hot-end', `${hottest.name} ${hottest.value} C: normal control returns`);
    }
  }

  // A write is only allowed when the last good reading is recent.
  readingIsFresh() {
    if (this.mode === 'monitor') return false;
    return this.lastGoodPollAt > 0 && Date.now() - this.lastGoodPollAt <= STALE_READING_MS;
  }

  hotRefusal() {
    if (!this.hot) return null;
    return `the chip is very hot, so the fans stay at full speed until it cools below ${COOL_TEMP} °C`;
  }

  sensorName(key) {
    const found = SENSOR_TABLE.find((sensor) => sensor.key === key);
    if (found) return found.name;
    if (key === 'cpu-average') return 'CPU Core (average)';
    return key;
  }

  setAutoLocal(fan, note) {
    fan.control = { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null, note: note || null };
    fan.lastWritten = null;
  }

  restoreTargetRpm(fan) {
    if (Number.isFinite(fan.initialTarget)) return fan.initialTarget;
    return fan.min;
  }

  // Give a fan back to Auto for real: restore its original target, then
  // remember that the fan is on Auto. Used whenever a safety rule fires.
  async returnToAuto(fan, note) {
    this.safetyLog('auto', `fan ${fan.index}: ${note}`);
    if (fanLimitsKnown(fan)) {
      const target = this.restoreTargetRpm(fan);
      try {
        await this.link.write(fan.keys.target, encodeFan(target));
        fan.lastWritten = target;
        this.stats.writes += 1;
      } catch (err) {
        note = `${note} (Auto could not be written: ${err.message})`;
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
      if (!fanLimitsKnown(fan)) {
        this.setAutoLocal(fan, 'the fan limits are unknown');
        return { ok: false, error: 'the fan limits are unknown, so nothing is written' };
      }
      const target = this.restoreTargetRpm(fan);
      try {
        await this.link.write(fan.keys.target, encodeFan(target));
        this.setAutoLocal(fan, null);
        await this.releaseFan(fan);
        this.stats.writes += 1;
        await this._pollOnce();
        return { ok: true, mode: 'auto', rpm: target };
      } catch (err) {
        this.setAutoLocal(fan, `Auto could not be written (${err.message})`);
        return { ok: false, error: err.message };
      }
    });
  }

  backendIdentified() {
    if (!this.link) return false;
    return this.link.name === 'simulator' || Boolean(this.link.backend);
  }

  async setConstant(index, rpm) {
    return this.enqueue(async () => {
      const fan = this.findFan(index);
      if (!fan) return { ok: false, error: 'no such fan' };
      if (!this.backendIdentified()) {
        this.safetyLog('write-refused', `fan ${index}: no SMC backend identified`);
        return { ok: false, error: 'no SMC backend is identified, so nothing is written' };
      }
      const hot = this.hotRefusal();
      if (hot) return { ok: false, error: hot };
      if (!this.readingIsFresh()) {
        this.safetyLog('write-refused', `fan ${index}: the last reading is stale`);
        return { ok: false, error: 'the last reading is too old, so nothing is written' };
      }
      if (!fan.writable || fan.target == null || !fanLimitsKnown(fan)) {
        return { ok: false, error: 'the fan limits or target key could not be read-verified, so nothing is written' };
      }
      const check = checkTarget(fan, rpm);
      if (!check.ok) return { ok: false, error: check.reason };
      const maxHeld = heldMaxRpm(fan);
      const targetRpm = Math.min(check.rpm, maxHeld);
      const clamped = check.clamped || targetRpm !== check.rpm;
      const reason = clamped ? `limited to the held fan range ${fan.min}-${maxHeld} RPM` : null;
      if (clamped) this.safetyLog('clamped', `fan ${index}: ${reason}`);
      if (!(await this.holdFan(fan))) {
        return { ok: false, error: 'the chip would not let the app take the fan' };
      }

      try {
        await this.link.write(fan.keys.target, encodeFan(targetRpm));
        fan.control = {
          mode: 'constant',
          rpm: targetRpm,
          sensor: null,
          start: null,
          maxTemp: null,
          note: reason,
        };
        fan.lastWritten = targetRpm;
        this.stats.writes += 1;
        await this._pollOnce();
        if (fan.target == null || Math.abs(fan.target - targetRpm) > WRITE_THRESHOLD_RPM) {
          const msg = 'the chip did not accept the fan target on read-back; staying in read-only monitoring mode';
          await this.returnToAuto(fan, msg);
          fan.writable = false;
          return { ok: false, error: msg };
        }
        return { ok: true, mode: 'constant', rpm: targetRpm, clamped, note: reason };
      } catch (err) {
        await this.releaseFan(fan);
        this.setAutoLocal(fan, `the speed could not be written (${err.message})`);
        return { ok: false, error: err.message };
      }
    });
  }

  async setSensorMode(index, sensorKey, startTemp, maxTemp) {
    return this.enqueue(async () => {
      const fan = this.findFan(index);
      if (!fan) return { ok: false, error: 'no such fan' };
      if (!this.backendIdentified()) {
        this.safetyLog('write-refused', `fan ${index}: no SMC backend identified`);
        return { ok: false, error: 'no SMC backend is identified, so nothing is written' };
      }
      const hot = this.hotRefusal();
      if (hot) return { ok: false, error: hot };
      if (!this.readingIsFresh()) {
        this.safetyLog('write-refused', `fan ${index}: the last reading is stale`);
        return { ok: false, error: 'the last reading is too old, so nothing is written' };
      }
      if (!fan.writable || fan.target == null || !fanLimitsKnown(fan)) {
        return { ok: false, error: 'the fan limits or target key could not be read-verified, so nothing is written' };
      }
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
      const targetRpm = Math.min(check.rpm, heldMaxRpm(fan));
      if (!(await this.holdFan(fan))) {
        return { ok: false, error: 'the chip would not let the app take the fan' };
      }

      try {
        await this.link.write(fan.keys.target, encodeFan(targetRpm));
        fan.control = {
          mode: 'sensor',
          rpm: null,
          sensor: sensorKey,
          start: startTemp,
          maxTemp,
          note: null,
        };
        fan.lastWritten = targetRpm;
        this.stats.writes += 1;
        await this._pollOnce();
        return { ok: true, mode: 'sensor', rpm: targetRpm };
      } catch (err) {
        await this.releaseFan(fan);
        this.setAutoLocal(fan, `the speed could not be written (${err.message})`);
        return { ok: false, error: err.message };
      }
    });
  }

  // Shutdown ----------------------------------------------------------------
  async restoreAllAuto() {
    return this.enqueue(async () => {
      const notes = [];
      for (const fan of this.fans) {
        if (!fanLimitsKnown(fan)) {
          notes.push(`fan ${fan.index}: limits unknown, nothing to restore`);
          continue;
        }
        const target = this.restoreTargetRpm(fan);
        if (fan.control.mode === 'auto' && !this.hot && fan.lastWritten == null && fan.target === target) {
          continue;
        }
        try {
          await this.link.write(fan.keys.target, encodeFan(target));
          this.setAutoLocal(fan, null);
          notes.push(`fan ${fan.index}: back on Auto`);
        } catch (err) {
          notes.push(`fan ${fan.index}: Auto restore failed (${err.message})`);
        }
      }
      this.hot = false;
      await this.clearForce('shutdown: every fan released to the firmware');
      this.safetyLog('auto-restore', notes.join(' | '));
      return notes;
    });
  }

  async shutdown() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const notes = await this.restoreAllAuto();
    try {
      await this.link.stop();
    } catch {
      // The helper is allowed to be gone already.
    }
    return notes;
  }

  // Snapshot ----------------------------------------------------------------
  snapshot() {
    return {
      mode: this.mode,
      ready: this.ready,
      at: Date.now(),
      uptimeMs: Date.now() - this.startedAt,
      notice: this.notice,
      hot: this.hot,
      forced: this.forceMask,
      stats: {
        polls: this.stats.polls,
        writes: this.stats.writes,
        lastPollMs: this.stats.lastPollMs,
        lastError: this.stats.lastError,
      },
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
