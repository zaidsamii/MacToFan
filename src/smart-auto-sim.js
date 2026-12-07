'use strict';

const { createSmartAuto } = require('./smart-auto');
const { resolveProfileConfig } = require('./smart-auto-config');

function deterministicNoise(tick, amp) {
  if (!amp) return 0;
  // Deterministic pseudo-noise in [-amp, +amp]
  const s = Math.sin(tick * 12.9898 + 78.233) * 43758.5453;
  const frac = s - Math.floor(s);
  return (frac * 2 - 1) * amp;
}

function runThermalScenario({
  name,
  durationSec = 180,
  ambientC = 28,
  initialTempC = 40,
  loadGainC = 72,
  coolingGainC = 52,
  tauSec = 25,
  delaySec = 2,
  noiseAmpC = 0,
  quantizeC = 0,
  profile = 'balanced',
  overrides = {},
  canReleaseToAuto = true,
  fans = [
    { id: 0, minRpm: 2160, maxRpm: 6156, currentRpm: 2160 },
    { id: 1, minRpm: 2000, maxRpm: 5700, currentRpm: 2000 },
  ],
  loadAtSec = () => 0.2,
  sensorsAtTick = null,
  onTick = null,
}) {
  const ctrl = createSmartAuto(resolveProfileConfig(profile, overrides));
  const dt = 1;
  let trueTemp = initialTempC;
  const delayBuf = Array(Math.max(1, delaySec + 1)).fill(initialTempC);

  let prevPct = null;
  let prevDir = 0;
  let dirChanges = 0;
  let writes = 0;
  let peakTemp = -Infinity;
  let timeAbove90Sec = 0;
  let timeTo60Sec = null;
  let maxStepDrop = 0;
  let lastFanPct = 0;
  const decisions = [];

  for (let sec = 0; sec < durationSec; sec++) {
    const now = sec * 1000;
    const load = loadAtSec(sec);
    const targetEq = ambientC + load * loadGainC - (lastFanPct / 100) * coolingGainC;
    trueTemp = trueTemp + ((targetEq - trueTemp) * dt) / Math.max(1, tauSec);

    delayBuf.push(trueTemp);
    const delayedTemp = delayBuf.shift();
    let measured = delayedTemp + deterministicNoise(sec, noiseAmpC);
    if (quantizeC > 0) measured = Math.round(measured / quantizeC) * quantizeC;

    if (onTick) onTick(sec, ctrl, measured);

    const sensors = sensorsAtTick
      ? sensorsAtTick(sec, now, measured)
      : [{ id: 'TC0P', tempC: measured, ts: now, category: 'cpu' }];

    const d = ctrl.step({ now, sensors, fans, canReleaseToAuto });
    decisions.push(d);
    lastFanPct = d.mode === 'auto' ? 0 : d.percent;

    if (measured > peakTemp) peakTemp = measured;
    if (measured >= 90) timeAbove90Sec += 1;
    if (timeTo60Sec == null && d.percent >= 60) timeTo60Sec = sec;

    if (prevPct != null) {
      const diff = d.percent - prevPct;
      if (Math.abs(diff) >= 0.5) writes += 1;
      if (diff < 0) maxStepDrop = Math.max(maxStepDrop, -diff);
      const dir = diff > 0.5 ? 1 : diff < -0.5 ? -1 : 0;
      if (dir !== 0 && prevDir !== 0 && dir !== prevDir) dirChanges += 1;
      if (dir !== 0) prevDir = dir;
    }
    prevPct = d.percent;
  }

  const mins = Math.max(1 / 60, durationSec / 60);
  return {
    name,
    durationSec,
    peakTempC: Math.round(peakTemp * 10) / 10,
    timeAbove90Sec,
    directionChangesPerMin: Math.round((dirChanges / mins) * 10) / 10,
    writesPerMin: Math.round((writes / mins) * 10) / 10,
    timeTo60PercentSec: timeTo60Sec,
    maxStepDrop: Math.round(maxStepDrop * 10) / 10,
    finalDecision: decisions[decisions.length - 1],
    decisions,
  };
}

function runAllSimulations() {
  const results = [];

  results.push(runThermalScenario({
    name: 'idle-35C',
    durationSec: 90,
    ambientC: 24,
    initialTempC: 35,
    loadAtSec: () => 0.15,
  }));

  results.push(runThermalScenario({
    name: 'sudden-full-load-then-idle',
    durationSec: 420,
    ambientC: 26,
    initialTempC: 45,
    loadGainC: 85,
    coolingGainC: 45,
    tauSec: 8,
    delaySec: 1,
    loadAtSec: (s) => (s >= 5 && s < 305 ? 1.0 : 0.15),
  }));

  results.push(runThermalScenario({
    name: 'short-3s-spikes',
    durationSec: 120,
    ambientC: 25,
    initialTempC: 48,
    loadAtSec: (s) => ((s >= 20 && s < 23) || (s >= 60 && s < 63) ? 1.0 : 0.2),
  }));

  results.push(runThermalScenario({
    name: 'noisy-threshold-+-2C',
    durationSec: 180,
    ambientC: 26,
    initialTempC: 60,
    loadGainC: 44,
    coolingGainC: 10,
    noiseAmpC: 2,
    loadAtSec: () => 0.85,
  }));

  results.push(runThermalScenario({
    name: 'slow-rising-load',
    durationSec: 180,
    ambientC: 25,
    initialTempC: 40,
    loadAtSec: (s) => Math.min(1.0, 0.2 + s / 200),
  }));

  results.push(runThermalScenario({
    name: 'sensor-dropout',
    durationSec: 30,
    initialTempC: 60,
    sensorsAtTick: (s, now, measured) => (s >= 5 ? [] : [{ id: 'TC0P', tempC: measured, ts: now, category: 'cpu' }]),
  }));

  results.push(runThermalScenario({
    name: 'stuck-and-bad-sensors',
    durationSec: 90,
    initialTempC: 55,
    loadAtSec: () => 0.7,
    sensorsAtTick: (s, now, measured) => [
      { id: 'TC0P', tempC: measured, ts: now, category: 'cpu' },
      { id: 'TC1C', tempC: 55, ts: now, category: 'cpu' },
      { id: 'BAD0', tempC: 0, ts: now, category: 'cpu' },
      { id: 'BAD255', tempC: 255, ts: now, category: 'cpu' },
    ],
  }));

  results.push(runThermalScenario({
    name: 'critical-override-92C',
    durationSec: 40,
    initialTempC: 92,
    sensorsAtTick: (_s, now) => [{ id: 'TC0P', tempC: 92, ts: now, category: 'cpu' }],
  }));

  results.push(runThermalScenario({
    name: 'high-idle-70C',
    durationSec: 60,
    ambientC: 35,
    initialTempC: 70,
    loadGainC: 45,
    coolingGainC: 15,
    loadAtSec: () => 0.8,
  }));

  return results;
}

module.exports = {
  runThermalScenario,
  runAllSimulations,
};
