'use strict';

const MIN_SPAN_RPM = 50;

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

function sensorUsable(value) {
  return Number.isFinite(value) && value > -20 && value < 130;
}

module.exports = {
  fanLimitsKnown,
  checkTarget,
  curveSpeed,
  sensorUsable,
  MIN_SPAN_RPM,
};
