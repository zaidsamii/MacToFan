'use strict';

// Safety layer. Every fan write in the app goes through these functions; there
// is no other path to the chip. Rules:
//   - never write when the fan's minimum or maximum is unknown;
//   - never write below the minimum or above the maximum;
//   - never write a value that is not a finite number;
//   - when a reading a fan depends on is missing, that fan goes back to Auto.

const MIN_SPAN_RPM = 50;
// Writing a fan's exact maximum is how the SMC firmware is told to take the fan
// back (Auto), so any held custom/full-speed target stays below it by this margin.
const FULL_SPEED_MARGIN_RPM = 25;

function heldMaxRpm(fan) {
  if (!fanLimitsKnown(fan)) return null;
  return Math.max(fan.min, fan.max - FULL_SPEED_MARGIN_RPM);
}

function fanLimitsKnown(fan) {
  return (
    fan &&
    Number.isFinite(fan.min) &&
    Number.isFinite(fan.max) &&
    fan.max > fan.min &&
    fan.max - fan.min >= MIN_SPAN_RPM
  );
}

function checkTarget(fan, rpm) {
  if (!fanLimitsKnown(fan)) {
    return { ok: false, reason: 'fan limits are unknown, so nothing is written' };
  }
  if (!Number.isFinite(rpm)) {
    return { ok: false, reason: 'the requested speed is not a number' };
  }
  const rounded = Math.round(rpm);
  const clamped = Math.max(fan.min, Math.min(fan.max, rounded));
  return {
    ok: true,
    rpm: clamped,
    clamped: clamped !== rounded,
    reason: clamped !== rounded ? `limited to the fan range ${fan.min}-${fan.max} RPM` : null,
  };
}

function curveSpeed(fan, temperature, startTemp, maxTemp) {
  if (!Number.isFinite(temperature)) return null;
  if (!fanLimitsKnown(fan)) return null;
  const span = maxTemp - startTemp;
  if (!(span > 0)) return null;
  const ratio = Math.max(0, Math.min(1, (temperature - startTemp) / span));
  return fan.min + (fan.max - fan.min) * ratio;
}

// A reading is usable only when it is present, finite and inside the range a
// laptop sensor can plausibly report.
function sensorUsable(value) {
  return Number.isFinite(value) && value > -20 && value < 130;
}

module.exports = {
  fanLimitsKnown,
  checkTarget,
  curveSpeed,
  sensorUsable,
  heldMaxRpm,
  MIN_SPAN_RPM,
  FULL_SPEED_MARGIN_RPM,
};
