'use strict';

const ALGORITHM_VERSION = 1;

const defaultConfig = Object.freeze({
  tickMs: 1000,
  validMinC: 5,
  validMaxC: 125,
  staleMs: 3000,
  spikeJumpC: 25,
  stuckMs: 60000,
  controlCategories: ['cpu', 'gpu', 'die'],
  excludedFallbackCategories: ['battery', 'ambient', 'storage', 'skin'],
  chosenSensors: [],
  upAlpha: 0.6,
  downAlpha: 0.08,
  curve: [
    [50, 0],
    [60, 20],
    [70, 45],
    [80, 75],
    [90, 100],
  ],
  curveShiftC: 0,
  boostWindowMs: 8000,
  boostGain: 8,
  boostMaxPercent: 25,
  hysteresisPercent: 3,
  hysteresisDwellMs: 10000,
  hysteresisTempDropC: 3,
  slewUpPerSec: 25,
  slewDownPerSec: 1.5,
  deadbandPercent: 3,
  warnC: 85,
  warnMinPercent: 80,
  warnExitC: 80,
  warnHoldMs: 30000,
  criticalC: 90,
  criticalMinPercent: 100,
  criticalExitC: 85,
  criticalHoldMs: 30000,
  idleHandoffC: 48,
  idleHandoffMs: 30000,
  idleResumeC: 54,
  failsafeNoSensorMs: 3000,
  failsafeHoldPercent: 60,
  failsafeHoldMs: 10000,
  stoppableMinOnMs: 30000,
  stoppableMinOffMs: 30000,
  kickstartPercent: 40,
  kickstartMs: 3000,
});

const profiles = Object.freeze({
  quiet: Object.freeze({
    curveShiftC: 5,
    slewUpPerSec: 15,
    slewDownPerSec: 1.0,
  }),
  balanced: Object.freeze({}),
  performance: Object.freeze({
    curveShiftC: -5,
    slewUpPerSec: 35,
    slewDownPerSec: 2.5,
  }),
});

function numInRange(val, fallback, min, max) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function sanitizeCurve(raw, fallback) {
  if (!Array.isArray(raw) || raw.length < 2) return fallback.map((p) => [...p]);
  const pts = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const t = Number(item[0]);
    const p = Number(item[1]);
    if (!Number.isFinite(t) || !Number.isFinite(p)) continue;
    pts.push([Math.max(0, Math.min(120, t)), Math.max(0, Math.min(100, p))]);
  }
  if (pts.length < 2) return fallback.map((p) => [...p]);
  pts.sort((a, b) => a[0] - b[0]);
  return pts;
}

function sanitizeStringArray(raw, fallback) {
  if (!Array.isArray(raw)) return [...fallback];
  const out = raw.filter((v) => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
  return out;
}

function mergeConfig(base = defaultConfig, overrides = {}) {
  const b = base && typeof base === 'object' ? { ...defaultConfig, ...base } : { ...defaultConfig };
  const o = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};

  const warnC = numInRange(o.warnC, b.warnC, 40, defaultConfig.warnC);
  const criticalC = numInRange(o.criticalC, b.criticalC, warnC, defaultConfig.criticalC);
  const warnExitC = numInRange(o.warnExitC, b.warnExitC, 30, Math.min(warnC, defaultConfig.warnExitC));
  const criticalExitC = numInRange(o.criticalExitC, b.criticalExitC, 30, Math.min(criticalC, defaultConfig.criticalExitC));

  return {
    tickMs: numInRange(o.tickMs, b.tickMs, 200, 10000),
    validMinC: numInRange(o.validMinC, b.validMinC, -40, 50),
    validMaxC: numInRange(o.validMaxC, b.validMaxC, 60, 150),
    staleMs: numInRange(o.staleMs, b.staleMs, 500, 30000),
    spikeJumpC: numInRange(o.spikeJumpC, b.spikeJumpC, 5, 60),
    stuckMs: numInRange(o.stuckMs, b.stuckMs, 5000, 300000),
    controlCategories: sanitizeStringArray(o.controlCategories, b.controlCategories),
    excludedFallbackCategories: sanitizeStringArray(o.excludedFallbackCategories, b.excludedFallbackCategories),
    chosenSensors: sanitizeStringArray(o.chosenSensors, b.chosenSensors),
    upAlpha: numInRange(o.upAlpha, b.upAlpha, 0.05, 1),
    downAlpha: numInRange(o.downAlpha, b.downAlpha, 0.01, 1),
    curve: sanitizeCurve(o.curve, b.curve),
    curveShiftC: numInRange(o.curveShiftC, b.curveShiftC, -15, 15),
    boostWindowMs: numInRange(o.boostWindowMs, b.boostWindowMs, 2000, 30000),
    boostGain: numInRange(o.boostGain, b.boostGain, 0, 30),
    boostMaxPercent: numInRange(o.boostMaxPercent, b.boostMaxPercent, 0, 50),
    hysteresisPercent: numInRange(o.hysteresisPercent, b.hysteresisPercent, 0, 20),
    hysteresisDwellMs: numInRange(o.hysteresisDwellMs, b.hysteresisDwellMs, 0, 60000),
    hysteresisTempDropC: numInRange(o.hysteresisTempDropC, b.hysteresisTempDropC, 0, 20),
    slewUpPerSec: numInRange(o.slewUpPerSec, b.slewUpPerSec, 1, 100),
    slewDownPerSec: numInRange(o.slewDownPerSec, b.slewDownPerSec, 0.2, 50),
    deadbandPercent: numInRange(o.deadbandPercent, b.deadbandPercent, 0, 15),
    warnC,
    warnMinPercent: numInRange(o.warnMinPercent, b.warnMinPercent, defaultConfig.warnMinPercent, 100),
    warnExitC,
    warnHoldMs: numInRange(o.warnHoldMs, b.warnHoldMs, defaultConfig.warnHoldMs, 120000),
    criticalC,
    criticalMinPercent: numInRange(o.criticalMinPercent, b.criticalMinPercent, defaultConfig.criticalMinPercent, 100),
    criticalExitC,
    criticalHoldMs: numInRange(o.criticalHoldMs, b.criticalHoldMs, defaultConfig.criticalHoldMs, 120000),
    idleHandoffC: numInRange(o.idleHandoffC, b.idleHandoffC, 25, 70),
    idleHandoffMs: numInRange(o.idleHandoffMs, b.idleHandoffMs, 1000, 120000),
    idleResumeC: numInRange(o.idleResumeC, b.idleResumeC, 30, 80),
    failsafeNoSensorMs: numInRange(o.failsafeNoSensorMs, b.failsafeNoSensorMs, 500, 30000),
    failsafeHoldPercent: numInRange(o.failsafeHoldPercent, b.failsafeHoldPercent, 30, 100),
    failsafeHoldMs: numInRange(o.failsafeHoldMs, b.failsafeHoldMs, 1000, 60000),
    stoppableMinOnMs: numInRange(o.stoppableMinOnMs, b.stoppableMinOnMs, 0, 120000),
    stoppableMinOffMs: numInRange(o.stoppableMinOffMs, b.stoppableMinOffMs, 0, 120000),
    kickstartPercent: numInRange(o.kickstartPercent, b.kickstartPercent, 10, 100),
    kickstartMs: numInRange(o.kickstartMs, b.kickstartMs, 0, 15000),
  };
}

function resolveProfileConfig(profileName = 'balanced', overrides = {}) {
  const key = typeof profileName === 'string' && profiles[profileName] ? profileName : 'balanced';
  return mergeConfig(mergeConfig(defaultConfig, profiles[key]), overrides);
}

module.exports = {
  ALGORITHM_VERSION,
  defaultConfig,
  profiles,
  mergeConfig,
  resolveProfileConfig,
};
