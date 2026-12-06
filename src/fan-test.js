'use strict';

const { decodeFanByType } = require('./smc/keys');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hottestCpuTemp(engine) {
  let hottest = null;
  for (const s of engine.sensors || []) {
    if (s.key === 'cpu-average' || s.key.startsWith('TC')) {
      if (Number.isFinite(s.value) && (hottest == null || s.value > hottest)) {
        hottest = s.value;
      }
    }
  }
  return hottest;
}

async function runFanControlSelfTest({
  engine,
  fanIndex = 0,
  sampleIntervalMs = 1000,
  maxWaitSamples = 20,
  restoreSamples = 10,
  onProgress = () => {},
} = {}) {
  if (!engine || !engine.ready) {
    return { ok: false, reason: 'Engine is not ready.' };
  }
  const tier = engine.capabilityTier || 'monitoring-only';
  if (tier !== 'control-capable' && tier !== 'control-capable (self-tested)') {
    const reason = (engine.capabilityReasons && engine.capabilityReasons[0]) || `Machine tier is ${tier}; fan control self-test cannot run.`;
    return { ok: false, reason };
  }
  const fan = engine.findFan(fanIndex);
  if (!fan || !fan.writable) {
    return { ok: false, reason: `Fan ${fanIndex} is not available or not writable.` };
  }

  const cpuTemp = hottestCpuTemp(engine);
  if (cpuTemp != null && cpuTemp > 70) {
    return {
      ok: false,
      reason: `CPU temperature is ${cpuTemp.toFixed(1)} C (> 70 C); fan self-test refused for safety.`,
    };
  }

  const startAc = Number.isFinite(fan.actual) ? fan.actual : fan.min;
  const cap60 = Math.floor(fan.max * 0.6);
  if (cap60 < fan.min) {
    return {
      ok: false,
      reason: `60% of Fan ${fanIndex} max (${cap60} RPM) is below its minimum (${fan.min} RPM).`,
    };
  }
  const wanted = Math.max(fan.min, Math.min(cap60, startAc + 500));

  const readKeys = [fan.keys.target, fan.keys.actual];
  if (engine.modeStrategy === 'force-mask') readKeys.push('FS! ');
  if (engine.modeStrategy === 'fan-mode-key') readKeys.push(`F${fan.index}Md`);

  const before = await engine.link.read(readKeys);
  const origTargetHex = before[fan.keys.target]?.hex;
  const origForceHex = before['FS! ']?.hex;
  const origModeHex = before[`F${fan.index}Md`]?.hex;
  if (!origTargetHex) {
    return { ok: false, reason: `Could not read original ${fan.keys.target} before self-test.` };
  }

  const samples = [];
  const restoreTrace = [];
  let moved = false;
  let peakAc = startAc;
  let testError = null;

  try {
    const held = await engine.holdFan(fan);
    if (!held) {
      throw new Error('Could not switch fan into manual control mode.');
    }
    const targetHex = await engine.encodeTargetForFan(fan, wanted);
    await engine.link.write(fan.keys.target, targetHex);
    onProgress({ phase: 'testing', targetRpm: wanted, startAc });

    for (let s = 1; s <= maxWaitSamples; s++) {
      if (sampleIntervalMs > 0) await sleep(sampleIntervalMs);
      const poll = await engine.link.read([fan.keys.actual, fan.keys.target]);
      const ac = decodeFanByType(poll[fan.keys.actual]?.hex, fan.types?.actual || 'fpe2');
      const tg = decodeFanByType(poll[fan.keys.target]?.hex, fan.targetType || 'fpe2');
      if (ac != null && ac > peakAc) peakAc = ac;
      samples.push({ second: s, actual: ac, target: tg });
      onProgress({ phase: 'sample', second: s, actual: ac, target: tg });

      if (ac != null && (ac - startAc >= 500 || Math.abs(ac - wanted) <= 300)) {
        moved = true;
        if (s >= 3) break;
      }
    }
  } catch (err) {
    testError = err;
  } finally {
    try {
      await engine.link.write(fan.keys.target, origTargetHex);
    } catch {
      // Best-effort restore
    }
    if (engine.modeStrategy === 'force-mask' && origForceHex) {
      try {
        await engine.link.write('FS! ', origForceHex);
        engine.forceMask = parseInt(origForceHex.slice(0, 4), 16);
      } catch {
        // Best-effort restore
      }
    } else if (engine.modeStrategy === 'fan-mode-key' && origModeHex) {
      try {
        await engine.link.write(`F${fan.index}Md`, origModeHex);
      } catch {
        // Best-effort restore
      }
    }

    for (let s = 1; s <= restoreSamples; s++) {
      if (sampleIntervalMs > 0) await sleep(sampleIntervalMs);
      try {
        const poll = await engine.link.read([fan.keys.actual, fan.keys.target]);
        const ac = decodeFanByType(poll[fan.keys.actual]?.hex, fan.types?.actual || 'fpe2');
        const tg = decodeFanByType(poll[fan.keys.target]?.hex, fan.targetType || 'fpe2');
        restoreTrace.push({ second: s, actual: ac, target: tg });
      } catch {
        restoreTrace.push({ second: s, actual: null, target: null });
      }
    }
  }

  if (testError || !moved) {
    const reason = testError
      ? `Fan control self-test failed: ${testError.message}`
      : `Fan ${fanIndex} did not move toward target ${wanted} RPM (start ${startAc} RPM, peak ${peakAc} RPM).`;
    engine.capabilityTier = 'monitoring-only';
    engine.capabilityReasons = [reason];
    engine.mode = 'monitor';
    engine.notice = reason;
    engine.selfTestStatus = { status: 'failed', label: 'monitoring-only', reason, at: new Date().toISOString() };
    return { ok: false, tier: 'monitoring-only', reason, startAc, targetRpm: wanted, peakAc, samples, restoreTrace };
  }

  engine.capabilityTier = 'control-capable (self-tested)';
  engine.capabilityReasons = [];
  engine.selfTestStatus = {
    status: 'passed',
    label: 'control-capable (self-tested)',
    at: new Date().toISOString(),
  };
  return {
    ok: true,
    tier: 'control-capable (self-tested)',
    startAc,
    targetRpm: wanted,
    peakAc,
    samples,
    restoreTrace,
  };
}

module.exports = { runFanControlSelfTest, hottestCpuTemp };
