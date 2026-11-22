'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fanLimitsKnown,
  checkTarget,
  curveSpeed,
  sensorUsable,
  heldMaxRpm,
  FULL_SPEED_MARGIN_RPM,
} = require('../src/safety');

const sampleFan = { min: 2000, max: 6000 };

test('fanLimitsKnown validates finite ranges with minimum span', () => {
  assert.equal(fanLimitsKnown(sampleFan), true);
  assert.equal(fanLimitsKnown({ min: 2000, max: 2010 }), false);
  assert.equal(fanLimitsKnown({ min: 3000, max: 2000 }), false);
  assert.equal(fanLimitsKnown({ min: NaN, max: 6000 }), false);
  assert.equal(Boolean(fanLimitsKnown(null)), false);
});

test('checkTarget clamps out-of-range RPM and rejects invalid inputs', () => {
  assert.deepEqual(checkTarget(sampleFan, 3500), {
    ok: true,
    rpm: 3500,
    clamped: false,
    reason: null,
  });

  const low = checkTarget(sampleFan, 500);
  assert.equal(low.ok, true);
  assert.equal(low.rpm, 2000);
  assert.equal(low.clamped, true);

  const high = checkTarget(sampleFan, 9000);
  assert.equal(high.ok, true);
  assert.equal(high.rpm, 6000);
  assert.equal(high.clamped, true);

  assert.equal(checkTarget({ min: 0, max: 0 }, 3000).ok, false);
  assert.equal(checkTarget(sampleFan, NaN).ok, false);
});

test('curveSpeed interpolates linearly and clamps endpoints', () => {
  assert.equal(curveSpeed(sampleFan, 40, 50, 80), 2000);
  assert.equal(curveSpeed(sampleFan, 65, 50, 80), 4000);
  assert.equal(curveSpeed(sampleFan, 95, 50, 80), 6000);
  assert.equal(curveSpeed(sampleFan, 65, 80, 50), null);
});

test('sensorUsable filters plausible laptop temperatures', () => {
  assert.equal(sensorUsable(45.5), true);
  assert.equal(sensorUsable(-25), false);
  assert.equal(sensorUsable(140), false);
  assert.equal(sensorUsable(Infinity), false);
});

test('heldMaxRpm stays below fan.max by FULL_SPEED_MARGIN_RPM', () => {
  assert.equal(heldMaxRpm(sampleFan), 6000 - FULL_SPEED_MARGIN_RPM);
  assert.equal(heldMaxRpm({ min: 2000, max: 2010 }), null);
});
