'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { SimulatorLink } = require('../src/smc/simulator-link');

test('Engine discovers simulator fans and sensors on start', async () => {
  const link = new SimulatorLink();
  const engine = new Engine({ link, pollMs: 60000 });
  const snap = await engine.start();
  try {
    assert.equal(snap.ready, true);
    assert.equal(snap.mode, 'simulator');
    assert.equal(snap.fans.length, 2);
    assert.equal(snap.fans[0].name, 'Left side');
    assert.equal(snap.fans[1].name, 'Right side');
    assert.ok(snap.sensors.some((s) => s.key === 'cpu-average'));
  } finally {
    await engine.shutdown();
  }
});

test('Engine setConstant clamps out-of-range speeds and setAuto restores Auto', async () => {
  const link = new SimulatorLink();
  const engine = new Engine({ link, pollMs: 60000 });
  await engine.start();
  try {
    const res = await engine.setConstant(0, 3200);
    assert.equal(res.ok, true);
    assert.equal(res.rpm, 3200);

    const low = await engine.setConstant(0, 100);
    assert.equal(low.ok, true);
    assert.equal(low.clamped, true);
    assert.equal(low.rpm, 2160);

    const auto = await engine.setAuto(0);
    assert.equal(auto.ok, true);
    assert.equal(engine.snapshot().fans[0].control.mode, 'auto');
  } finally {
    await engine.shutdown();
  }
});

test('Engine setSensorMode validates range and applies curve speed', async () => {
  const link = new SimulatorLink();
  const engine = new Engine({ link, pollMs: 60000 });
  await engine.start();
  try {
    const bad = await engine.setSensorMode(0, 'TC0C', 80, 50);
    assert.equal(bad.ok, false);

    const ok = await engine.setSensorMode(0, 'TC0C', 45, 85);
    assert.equal(ok.ok, true);
    assert.equal(engine.snapshot().fans[0].control.mode, 'sensor');
  } finally {
    await engine.shutdown();
  }
});
