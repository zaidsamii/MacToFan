'use strict';

const { defaultConfig, mergeConfig } = require('./smart-auto-config');

function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function validate(sensors, now, state, cfg) {
  if (!Array.isArray(sensors)) return [];
  const lastById = state.sensorHistory || (state.sensorHistory = new Map());
  const candidates = [];
  let anyOtherMoved = false;

  for (const s of sensors) {
    if (!s || typeof s.id !== 'string') continue;
    const temp = Number(s.tempC);
    if (!Number.isFinite(temp) || temp < cfg.validMinC || temp > cfg.validMaxC) continue;
    if (Number.isFinite(s.ts) && now - s.ts > cfg.staleMs) continue;

    const prev = lastById.get(s.id);
    if (prev && Math.abs(temp - prev.temp) > 0.05) {
      anyOtherMoved = true;
    }
    candidates.push({
      id: s.id,
      tempC: temp,
      ts: Number.isFinite(s.ts) ? s.ts : now,
      category: typeof s.category === 'string' ? s.category.toLowerCase() : 'other',
    });
  }

  const valid = [];
  for (const s of candidates) {
    const prev = lastById.get(s.id);
    if (!prev) {
      lastById.set(s.id, { temp: s.tempC, changedAt: now, pendingSpike: null });
      valid.push(s);
      continue;
    }

    // Spike check: > spikeJumpC since last accepted tick requires next-tick confirmation.
    if (Math.abs(s.tempC - prev.temp) > cfg.spikeJumpC) {
      if (prev.pendingSpike != null && Math.abs(s.tempC - prev.pendingSpike) <= cfg.spikeJumpC) {
        prev.temp = s.tempC;
        prev.changedAt = now;
        prev.pendingSpike = null;
        valid.push(s);
      } else {
        prev.pendingSpike = s.tempC;
      }
      continue;
    }
    prev.pendingSpike = null;

    if (Math.abs(s.tempC - prev.temp) > 0.05) {
      prev.temp = s.tempC;
      prev.changedAt = now;
    } else if (anyOtherMoved && now - prev.changedAt >= cfg.stuckMs) {
      // Stuck sensor while others moved: ignore.
      continue;
    }
    valid.push(s);
  }

  return valid;
}

function controlTemp(validSensors, cfg) {
  if (!Array.isArray(validSensors) || validSensors.length === 0) return null;

  if (Array.isArray(cfg.chosenSensors) && cfg.chosenSensors.length > 0) {
    const chosenSet = new Set(cfg.chosenSensors);
    const chosen = validSensors.filter((s) => chosenSet.has(s.id));
    if (chosen.length > 0) {
      return Math.max(...chosen.map((s) => s.tempC));
    }
  }

  const ctrlCats = new Set(cfg.controlCategories || ['cpu', 'gpu', 'die']);
  const primary = validSensors.filter((s) => ctrlCats.has(s.category));
  if (primary.length > 0) {
    return Math.max(...primary.map((s) => s.tempC));
  }

  const excluded = new Set(cfg.excludedFallbackCategories || ['battery', 'ambient', 'storage', 'skin']);
  const fallback = validSensors.filter((s) => !excluded.has(s.category));
  if (fallback.length > 0) {
    return Math.max(...fallback.map((s) => s.tempC));
  }
  return Math.max(...validSensors.map((s) => s.tempC));
}

function smooth(rawTemp, state, cfg) {
  if (!Number.isFinite(rawTemp)) return state.smoothedTemp ?? null;
  if (!Number.isFinite(state.smoothedTemp)) {
    state.smoothedTemp = rawTemp;
    return rawTemp;
  }
  const alpha = rawTemp >= state.smoothedTemp ? cfg.upAlpha : cfg.downAlpha;
  state.smoothedTemp = state.smoothedTemp + alpha * (rawTemp - state.smoothedTemp);
  return state.smoothedTemp;
}

function curve(smoothedTemp, cfg) {
  if (!Number.isFinite(smoothedTemp)) return 0;
  const pts = (cfg.curve || defaultConfig.curve).map(([t, p]) => [t + (cfg.curveShiftC || 0), p]);
  if (pts.length === 0) return 0;
  if (smoothedTemp <= pts[0][0]) return clamp(pts[0][1], 0, 100);
  const last = pts[pts.length - 1];
  if (smoothedTemp >= last[0]) return clamp(last[1], 0, 100);
  for (let i = 1; i < pts.length; i++) {
    const [t0, p0] = pts[i - 1];
    const [t1, p1] = pts[i];
    if (smoothedTemp <= t1) {
      const span = Math.max(0.001, t1 - t0);
      const ratio = (smoothedTemp - t0) / span;
      return clamp(p0 + (p1 - p0) * ratio, 0, 100);
    }
  }
  return clamp(last[1], 0, 100);
}

function boost(smoothedTemp, now, state, cfg) {
  if (!Number.isFinite(smoothedTemp)) return 0;
  const hist = state.tempWindow || (state.tempWindow = []);
  hist.push({ t: now, y: smoothedTemp });
  const cutoff = now - cfg.boostWindowMs;
  while (hist.length > 0 && hist[0].t < cutoff) hist.shift();
  if (hist.length < 2) return 0;

  const n = hist.length;
  const t0 = hist[0].t;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (const pt of hist) {
    const x = (pt.t - t0) / 1000;
    sumX += x;
    sumY += pt.y;
    sumXX += x * x;
    sumXY += x * pt.y;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom <= 1e-6) return 0;
  const slope = (n * sumXY - sumX * sumY) / denom;
  if (slope <= 0) return 0;
  return clamp(cfg.boostGain * slope, 0, cfg.boostMaxPercent);
}

function hysteresis(targetPercent, smoothedTemp, now, state, cfg) {
  if (!Number.isFinite(state.hystOutput)) {
    state.hystOutput = targetPercent;
    state.raiseTemp = smoothedTemp;
    state.dropSince = null;
    return targetPercent;
  }

  if (targetPercent > state.hystOutput) {
    state.hystOutput = targetPercent;
    state.raiseTemp = smoothedTemp;
    state.dropSince = null;
    return targetPercent;
  }

  const enoughDrop = targetPercent <= state.hystOutput - cfg.hysteresisPercent;
  const tempDropped =
    !Number.isFinite(state.raiseTemp) ||
    !Number.isFinite(smoothedTemp) ||
    smoothedTemp <= state.raiseTemp - cfg.hysteresisTempDropC;

  if (enoughDrop && tempDropped) {
    if (state.dropSince == null) state.dropSince = now;
    if (now - state.dropSince >= cfg.hysteresisDwellMs) {
      state.hystOutput = targetPercent;
      state.dropSince = null;
      return targetPercent;
    }
  } else {
    state.dropSince = null;
  }

  return state.hystOutput;
}

function slew(targetPercent, prevPercent, dtSec, cfg) {
  if (!Number.isFinite(prevPercent) || dtSec <= 0) return clamp(targetPercent, 0, 100);
  const maxUp = cfg.slewUpPerSec * dtSec;
  const maxDown = cfg.slewDownPerSec * dtSec;
  if (targetPercent > prevPercent) return clamp(Math.min(targetPercent, prevPercent + maxUp), 0, 100);
  return clamp(Math.max(targetPercent, prevPercent - maxDown), 0, 100);
}

function deadband(candidatePercent, prevPercent, cfg) {
  if (!Number.isFinite(prevPercent)) return clamp(candidatePercent, 0, 100);
  if (Math.abs(candidatePercent - prevPercent) < cfg.deadbandPercent) return prevPercent;
  return clamp(candidatePercent, 0, 100);
}

function safety(percent, smoothedTemp, now, state, cfg) {
  if (!Number.isFinite(smoothedTemp)) return { percent, level: 'none' };

  if (smoothedTemp >= cfg.criticalC) {
    state.criticalActive = true;
    state.criticalBelowSince = null;
  } else if (state.criticalActive) {
    if (smoothedTemp < cfg.criticalExitC) {
      if (state.criticalBelowSince == null) state.criticalBelowSince = now;
      if (now - state.criticalBelowSince >= cfg.criticalHoldMs) {
        state.criticalActive = false;
        state.criticalBelowSince = null;
      }
    } else {
      state.criticalBelowSince = null;
    }
  }

  if (smoothedTemp >= cfg.warnC) {
    state.warnActive = true;
    state.warnBelowSince = null;
  } else if (state.warnActive) {
    if (smoothedTemp < cfg.warnExitC) {
      if (state.warnBelowSince == null) state.warnBelowSince = now;
      if (now - state.warnBelowSince >= cfg.warnHoldMs) {
        state.warnActive = false;
        state.warnBelowSince = null;
      }
    } else {
      state.warnBelowSince = null;
    }
  }

  if (state.criticalActive) {
    return { percent: Math.max(percent, cfg.criticalMinPercent), level: 'critical' };
  }
  if (state.warnActive) {
    return { percent: Math.max(percent, cfg.warnMinPercent), level: 'warn' };
  }
  return { percent, level: 'none' };
}

function handoff(percent, smoothedTemp, now, canReleaseToAuto, state, cfg) {
  if (state.idleAuto) {
    if (Number.isFinite(smoothedTemp) && smoothedTemp > cfg.idleResumeC) {
      state.idleAuto = false;
      state.idleBelowSince = null;
      return { mode: 'manual', percent };
    }
    if (canReleaseToAuto) return { mode: 'auto', percent: 0 };
    return { mode: 'manual', percent };
  }

  if (Number.isFinite(smoothedTemp) && smoothedTemp < cfg.idleHandoffC) {
    if (state.idleBelowSince == null) state.idleBelowSince = now;
    if (now - state.idleBelowSince >= cfg.idleHandoffMs && canReleaseToAuto) {
      state.idleAuto = true;
      return { mode: 'auto', percent: 0 };
    }
  } else {
    state.idleBelowSince = null;
  }

  return { mode: 'manual', percent };
}

function failsafe(now, hasValidSensor, canReleaseToAuto, state, cfg) {
  if (hasValidSensor) {
    state.noSensorSince = null;
    return null;
  }
  if (state.noSensorSince == null) state.noSensorSince = now;
  const elapsed = now - state.noSensorSince;
  if (elapsed <= cfg.failsafeNoSensorMs) return null;

  if (elapsed <= cfg.failsafeNoSensorMs + cfg.failsafeHoldMs) {
    const holdPct = Math.max(Number.isFinite(state.lastPercent) ? state.lastPercent : 0, cfg.failsafeHoldPercent);
    return { mode: 'manual', percent: clamp(holdPct, 0, 100), reason: 'failsafe-hold' };
  }
  if (canReleaseToAuto) {
    return { mode: 'auto', percent: 0, reason: 'failsafe-auto' };
  }
  return { mode: 'manual', percent: 100, reason: 'failsafe-max' };
}

function applyStoppable(fan, rawPercent, now, state, cfg) {
  if (!fan || fan.minRpm > 0) return rawPercent;
  const fState = (state.stoppable || (state.stoppable = new Map())).get(fan.id) || {
    running: (fan.currentRpm || 0) > 0,
    changedAt: now,
    kickstartUntil: 0,
  };

  let pct = rawPercent;
  if (fState.running) {
    if (pct <= 0 && now - fState.changedAt >= cfg.stoppableMinOnMs) {
      fState.running = false;
      fState.changedAt = now;
      pct = 0;
    } else if (pct <= 0) {
      pct = Math.max(pct, 1);
    } else if (now < fState.kickstartUntil) {
      pct = Math.max(pct, cfg.kickstartPercent);
    }
  } else if (pct > 0 && now - fState.changedAt >= cfg.stoppableMinOffMs) {
    fState.running = true;
    fState.changedAt = now;
    fState.kickstartUntil = now + cfg.kickstartMs;
    pct = Math.max(pct, cfg.kickstartPercent);
  } else {
    pct = 0;
  }

  state.stoppable.set(fan.id, fState);
  return clamp(pct, 0, 100);
}

function createSmartAuto(initialConfig = {}) {
  let cfg = mergeConfig(defaultConfig, initialConfig);
  let state = {};

  function reset() {
    state = {};
  }

  function setConfig(nextConfig) {
    cfg = mergeConfig(defaultConfig, nextConfig);
  }

  function step(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : 0;
    const prevTime = Number.isFinite(state.lastNow) ? state.lastNow : now - cfg.tickMs;
    const dtSec = Math.max(0, (now - prevTime) / 1000);
    state.lastNow = now;

    const canReleaseToAuto = Boolean(input.canReleaseToAuto);
    const fans = Array.isArray(input.fans) ? input.fans : [];

    const validSensors = validate(input.sensors, now, state, cfg);
    const rawControlTemp = controlTemp(validSensors, cfg);
    const hasValidSensor = Number.isFinite(rawControlTemp);

    const fs = failsafe(now, hasValidSensor, canReleaseToAuto, state, cfg);
    let smoothedTemp = smooth(rawControlTemp, state, cfg);
    let curvePercent = curve(smoothedTemp, cfg);
    let boostPercent = boost(smoothedTemp, now, state, cfg);
    let targetPercent = clamp(curvePercent + boostPercent, 0, 100);
    let hystPercent = hysteresis(targetPercent, smoothedTemp, now, state, cfg);
    let slewedPercent = slew(hystPercent, state.lastPercent, dtSec, cfg);
    let finalPercent = deadband(slewedPercent, state.lastPercent, cfg);
    let safetyRes = safety(finalPercent, smoothedTemp, now, state, cfg);

    if (safetyRes.level !== 'none') {
      // Safety overrides bypass slew, dwell, and deadband immediately.
      finalPercent = safetyRes.percent;
      state.hystOutput = Math.max(state.hystOutput ?? 0, finalPercent);
    }

    let mode = 'manual';
    let reason = 'curve';
    if (fs) {
      mode = fs.mode;
      finalPercent = fs.percent;
      reason = fs.reason;
    } else if (safetyRes.level !== 'none') {
      mode = 'manual';
      reason = safetyRes.level === 'critical' ? 'critical-override' : 'warn-override';
    } else {
      const ho = handoff(finalPercent, smoothedTemp, now, canReleaseToAuto, state, cfg);
      mode = ho.mode;
      finalPercent = ho.percent;
      if (mode === 'auto') reason = 'idle-handoff';
    }

    finalPercent = clamp(Math.round(finalPercent * 10) / 10, 0, 100);
    const prevOut = state.lastPercent;
    state.lastPercent = mode === 'auto' ? 0 : finalPercent;

    const rpmPerFan = {};
    for (const fan of fans) {
      if (!fan || fan.id == null) continue;
      const minRpm = Number.isFinite(fan.minRpm) ? fan.minRpm : 0;
      const maxRpm = Number.isFinite(fan.maxRpm) ? fan.maxRpm : minRpm;
      if (mode === 'auto') {
        rpmPerFan[fan.id] = maxRpm;
        continue;
      }
      const effPct = applyStoppable(fan, finalPercent, now, state, cfg);
      const rpm = Math.round(minRpm + ((maxRpm - minRpm) * effPct) / 100);
      rpmPerFan[fan.id] = clamp(rpm, minRpm, maxRpm);
    }

    const firstFanRpm = fans.length > 0 && fans[0]?.id != null ? rpmPerFan[fans[0].id] : null;
    const tempText = Number.isFinite(smoothedTemp) ? `${Math.round(smoothedTemp)} C` : '-- C';
    let trendText = 'steady';
    if (reason === 'idle-handoff') trendText = 'firmware Auto (idle)';
    else if (reason === 'critical-override') trendText = 'critical heat protection';
    else if (reason === 'warn-override') trendText = 'high temperature warning';
    else if (reason.startsWith('failsafe')) trendText = 'sensor fail-safe';
    else if (Number.isFinite(prevOut) && finalPercent > prevOut + 0.5) trendText = 'ramping up';
    else if (Number.isFinite(prevOut) && finalPercent < prevOut - 0.5) trendText = 'cooling down slowly';

    const status =
      mode === 'auto'
        ? `${tempText} -> Firmware Auto (${trendText})`
        : firstFanRpm != null
          ? `${tempText} -> ${firstFanRpm} RPM (${Math.round(finalPercent)}%), ${trendText}`
          : `${tempText} -> ${Math.round(finalPercent)}%, ${trendText}`;

    return {
      mode,
      percent: finalPercent,
      rpmPerFan,
      reason,
      status,
      trace: {
        controlTemp: rawControlTemp,
        smoothedTemp,
        curvePercent,
        boostPercent,
        hysteresisHold: hystPercent,
        slewedValue: slewedPercent,
        safetyLevel: safetyRes.level,
        final: finalPercent,
      },
    };
  }

  return { step, reset, setConfig };
}

module.exports = {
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
};
