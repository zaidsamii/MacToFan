'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ALGORITHM_VERSION,
  defaultConfig,
  mergeConfig,
  resolveProfileConfig,
} = require('../src/smart-auto-config');
const {
  createSmartAuto,
  validate,
  controlTemp,
  smooth,
  curve,
  boost,
  hysteresis,
  slew,
  deadband,
  safety,
  handoff,
  failsafe,
  applyStoppable,
} = require('../src/smart-auto');
const { runThermalScenario } = require('../src/smart-auto-sim');
const { Engine } = require('../src/engine');
const { SimulatorLink } = require('../src/smc/simulator-link');
const { normalizeSmartAuto } = require('../src/presets');

test('mergeConfig validates, clamps, ignores garbage, and locks safety limits', () => {
  const garbage = mergeConfig(defaultConfig, {
    warnC: 110,
    criticalC: 120,
    warnMinPercent: 10,
    slewUpPerSec: 'fast',
    curve: 'bad',
    unknownKey: 999,
  });
  assert.equal(garbage.warnC, defaultConfig.warnC);
  assert.equal(garbage.criticalC, defaultConfig.criticalC);
  assert.equal(garbage.warnMinPercent, defaultConfig.warnMinPercent);
  assert.equal(garbage.slewUpPerSec, defaultConfig.slewUpPerSec);
  assert.deepEqual(garbage.curve, defaultConfig.curve);
  assert.equal(garbage.unknownKey, undefined);

  const lowerSafety = mergeConfig(defaultConfig, { warnC: 75, criticalC: 82 });
  assert.equal(lowerSafety.warnC, 75);
  assert.equal(lowerSafety.criticalC, 82);
});

test('individual Smart Auto stages behave deterministically', () => {
  const state = {};
  const v1 = validate(
    [
      { id: 'TC0P', tempC: 50, ts: 1000, category: 'cpu' },
      { id: 'BAD0', tempC: 0, ts: 1000, category: 'cpu' },
      { id: 'BAD255', tempC: 255, ts: 1000, category: 'cpu' },
      { id: 'STALE', tempC: 60, ts: 0, category: 'cpu' },
      { id: 'TB0T', tempC: 80, ts: 1000, category: 'battery' },
    ],
    4000,
    state,
    defaultConfig
  );
  assert.equal(v1.length, 2);
  assert.equal(controlTemp(v1, defaultConfig), 50);

  const s1 = smooth(60, {}, defaultConfig);
  assert.equal(s1, 60);
  assert.equal(curve(60, defaultConfig), 20);
  assert.equal(curve(95, defaultConfig), 100);

  const bState = {};
  boost(50, 0, bState, defaultConfig);
  const b = boost(54, 2000, bState, defaultConfig);
  assert.ok(b > 0 && b <= 25);

  assert.equal(slew(100, 50, 1, defaultConfig), 75);
  assert.equal(slew(0, 50, 1, defaultConfig), 48.5);
  assert.equal(deadband(52, 50, defaultConfig), 50);
  assert.equal(deadband(54, 50, defaultConfig), 54);
});

test('safety, hysteresis, handoff, failsafe, and stoppable fan rules', () => {
  const hState = {};
  assert.equal(hysteresis(60, 75, 0, hState, defaultConfig), 60);
  assert.equal(hysteresis(50, 71, 5000, hState, defaultConfig), 60);
  assert.equal(hysteresis(50, 71, 16000, hState, defaultConfig), 50);

  const safState = {};
  assert.deepEqual(safety(20, 90, 0, safState, defaultConfig), { percent: 100, level: 'critical' });
  assert.equal(safety(20, 82, 10000, safState, defaultConfig).percent, 100);
  assert.equal(safety(20, 78, 45000, safState, defaultConfig).level, 'warn');
  assert.equal(safety(20, 78, 76000, safState, defaultConfig).level, 'none');

  const hoState = {};
  assert.equal(handoff(10, 45, 0, true, hoState, defaultConfig).mode, 'manual');
  assert.equal(handoff(10, 45, 31000, true, hoState, defaultConfig).mode, 'auto');
  assert.equal(handoff(10, 55, 32000, true, hoState, defaultConfig).mode, 'manual');

  const fsState = {};
  assert.equal(failsafe(0, false, true, fsState, defaultConfig), null);
  assert.equal(failsafe(4000, false, true, fsState, defaultConfig).reason, 'failsafe-hold');
  assert.equal(failsafe(15000, false, true, fsState, defaultConfig).mode, 'auto');
  assert.equal(failsafe(15000, false, false, fsState, defaultConfig).percent, 100);

  const stopState = {};
  const fan = { id: 0, minRpm: 0, maxRpm: 4000, currentRpm: 0 };
  assert.equal(applyStoppable(fan, 0, 0, stopState, defaultConfig), 0);
  assert.equal(applyStoppable(fan, 20, 35000, stopState, defaultConfig), 40);
});

test('property tests: bounds, no NaN, determinism, monotonic at >= 90 C', () => {
  const a = createSmartAuto(defaultConfig);
  const b = createSmartAuto(defaultConfig);
  const temps = [30, 55, 75, 92, 95, 91, 60];
  for (let i = 0; i < temps.length; i++) {
    const inp = {
      now: i * 1000,
      sensors: [{ id: 'TC0P', tempC: temps[i], ts: i * 1000, category: 'cpu' }],
      fans: [{ id: 0, minRpm: 2000, maxRpm: 6000, currentRpm: 2000 }],
      canReleaseToAuto: true,
    };
    const da = a.step(inp);
    const db = b.step(inp);
    assert.deepEqual(da, db);
    assert.ok(Number.isFinite(da.percent) && da.percent >= 0 && da.percent <= 100);
    if (da.trace.smoothedTemp >= 90) assert.equal(da.percent, 100);
  }
});

test('thermal simulator acceptance criteria and profile switching', () => {
  const load = runThermalScenario({
    name: 'sudden-load',
    durationSec: 180,
    ambientC: 26,
    initialTempC: 45,
    loadGainC: 85,
    coolingGainC: 45,
    tauSec: 8,
    delaySec: 1,
    loadAtSec: (s) => (s >= 5 ? 1.0 : 0.15),
  });
  assert.ok(load.peakTempC < 90, `peak ${load.peakTempC} >= 90`);
  assert.ok(load.timeTo60PercentSec != null && load.timeTo60PercentSec <= 15);

  const noisy = runThermalScenario({
    name: 'noisy',
    durationSec: 180,
    ambientC: 26,
    initialTempC: 60,
    loadGainC: 44,
    coolingGainC: 10,
    noiseAmpC: 2,
    loadAtSec: () => 0.85,
  });
  assert.ok(noisy.directionChangesPerMin <= 2);
  assert.ok(noisy.maxStepDrop <= 1.6);

  const ctrl = createSmartAuto(resolveProfileConfig('balanced'));
  const d1 = ctrl.step({
    now: 0,
    sensors: [{ id: 'TC0P', tempC: 70, ts: 0, category: 'cpu' }],
    fans: [{ id: 0, minRpm: 2000, maxRpm: 6000, currentRpm: 2000 }],
    canReleaseToAuto: true,
  });
  ctrl.setConfig(resolveProfileConfig('performance'));
  const d2 = ctrl.step({
    now: 1000,
    sensors: [{ id: 'TC0P', tempC: 70, ts: 1000, category: 'cpu' }],
    fans: [{ id: 0, minRpm: 2000, maxRpm: 6000, currentRpm: 2000 }],
    canReleaseToAuto: true,
  });
  assert.ok(Math.abs(d2.percent - d1.percent) <= 35);
});

test('Engine wires Smart Auto, handles old presets, and degrades on write failure', async () => {
  assert.equal(normalizeSmartAuto(null).version, ALGORITHM_VERSION);

  const link = new SimulatorLink();
  const engine = new Engine({ link, pollMs: 60000 });
  await engine.start();
  try {
    engine.enableSmartAuto({ profile: 'balanced' });
    link.setSensor('TC0C', 75);
    await engine.poll();
    const snap = engine.snapshot();
    assert.equal(snap.smartAuto.active, true);
    assert.ok(typeof snap.smartAuto.status === 'string' && snap.smartAuto.status.length > 0);

    link.setWritesFailing(true);
    link.setSensor('TC0C', 95);
    await engine.poll();
    assert.equal(engine.snapshot().mode, 'monitor');
    assert.equal(engine.snapshot().tier, 'monitoring-only');
  } finally {
    await engine.shutdown();
  }
});
