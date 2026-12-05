'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const presets = require('../src/presets');

const sampleSnapshot = {
  fans: [
    {
      index: 0,
      min: 2160,
      max: 6156,
      control: { mode: 'constant', rpm: 3200, sensor: null, start: null, maxTemp: null },
    },
    {
      index: 1,
      min: 2000,
      max: 5700,
      control: { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null },
    },
  ],
};

test('cleanName trims, collapses whitespace, and enforces MAX_NAME', () => {
  assert.equal(presets.cleanName('   Quiet   Mode  '), 'Quiet Mode');
  assert.equal(presets.cleanName('x'.repeat(60)).length, presets.MAX_NAME);
  assert.equal(presets.cleanName(null), '');
});

test('planFor builds auto and held full-blast plans from fan limits', () => {
  const autoPlan = presets.planFor({ id: 'auto' }, sampleSnapshot);
  assert.equal(autoPlan.length, 2);
  assert.equal(autoPlan[0].mode, 'auto');

  const fullPlan = presets.planFor({ id: 'full' }, sampleSnapshot);
  assert.equal(fullPlan[0].mode, 'constant');
  assert.equal(fullPlan[0].rpm, 6156 - 25);
  assert.equal(fullPlan[1].rpm, 5700 - 25);
});

test('capture, makePreset, matches, and nameTaken work together', () => {
  const controls = presets.capture(sampleSnapshot);
  const custom = presets.makePreset('Gaming', controls);
  assert.equal(custom.builtin, false);
  assert.equal(presets.matches(custom, controls, sampleSnapshot), true);
  assert.equal(presets.nameTaken([custom], '  gaming '), true);
  assert.equal(presets.nameTaken([custom], 'gaming', custom.id), false);
});

test('isBuiltinId identifies built-in presets only', () => {
  assert.equal(presets.isBuiltinId('auto'), true);
  assert.equal(presets.isBuiltinId('automatic'), true);
  assert.equal(presets.isBuiltinId('full'), true);
  assert.equal(presets.isBuiltinId('custom'), false);
});
