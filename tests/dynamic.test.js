'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { SimulatorLink } = require('../src/smc/simulator-link');
const { planFor, makePreset } = require('../src/presets');
const { buildTrayTemplate } = require('../src/tray');

function makeSensorMap(count) {
  const sensors = {};
  for (let i = 0; i < count; i++) {
    const key = i === 0 ? 'TC0P' : `T${String.fromCharCode(65 + (i % 26))}${String(Math.floor(i / 26))}${(i % 10)}`;
    sensors[key] = 35 + (i % 25);
  }
  return sensors;
}

const PROFILES = [
  { name: '0 fans + 8 sensors', fans: 0, sensors: 8 },
  { name: '1 fan + 6 sensors', fans: 1, sensors: 6 },
  { name: '2 fans + 11 sensors', fans: 2, sensors: 11 },
  { name: '3 fans + 30 sensors', fans: 3, sensors: 30 },
  { name: '4 fans + 60 sensors', fans: 4, sensors: 60 },
];

for (const profile of PROFILES) {
  test(`Dynamic profile: ${profile.name}`, async () => {
    const fanDefs = Array.from({ length: profile.fans }, (_, i) => ({
      min: 1800 + i * 100,
      max: 5500 + i * 100,
    }));
    const sensorMap = makeSensorMap(profile.sensors);
    const link = new SimulatorLink({ fans: fanDefs, sensors: sensorMap });
    const engine = new Engine({ link, pollMs: 60000 });
    const snap = await engine.start();

    try {
      assert.equal(snap.fans.length, profile.fans);
      assert.equal(snap.sensors.length, profile.sensors);
      for (let i = 0; i < profile.fans; i++) {
        assert.equal(snap.fans[i].name, `Fan ${i + 1}`);
      }
      if (profile.fans === 0) {
        assert.equal(snap.mode, 'monitor');
        assert.equal(snap.tier, 'monitoring-only');
      } else {
        assert.equal(snap.tier, 'control-capable');
      }

      const tray = buildTrayTemplate({
        state: { presets: [{ id: 'auto', name: 'Default Mac' }], activeId: 'auto' },
        snapshot: snap,
      });
      const fanLabelItems = tray.filter((item) => item.label && item.label.includes('RPM ('));
      assert.equal(fanLabelItems.length, profile.fans);
    } finally {
      await engine.shutdown();
    }
  });
}

test('planFor safely adapts presets across different fan counts and missing sensors', () => {
  const threeFanPreset = makePreset('ThreeFan', [
    { index: 0, mode: 'constant', rpm: 3000, sensor: null, start: null, maxTemp: null },
    { index: 1, mode: 'sensor', rpm: null, sensor: 'TG0D', start: 50, maxTemp: 85 },
    { index: 2, mode: 'constant', rpm: 4000, sensor: null, start: null, maxTemp: null },
  ]);

  const oneFanSnap = {
    fans: [{ index: 0, min: 2000, max: 6000 }],
    sensors: [{ key: 'TC0P', value: 45 }],
  };
  const plan1 = planFor(threeFanPreset, oneFanSnap);
  assert.equal(plan1.length, 1);
  assert.equal(plan1[0].index, 0);
  assert.equal(plan1[0].rpm, 3000);

  const fourFanSnap = {
    fans: [
      { index: 0, min: 2000, max: 6000 },
      { index: 1, min: 2000, max: 6000 },
      { index: 2, min: 2000, max: 6000 },
      { index: 3, min: 2000, max: 6000 },
    ],
    sensors: [{ key: 'TC0P', value: 45 }],
  };
  const plan4 = planFor(threeFanPreset, fourFanSnap);
  assert.equal(plan4.length, 4);
  assert.equal(plan4[1].mode, 'sensor');
  assert.equal(plan4[1].sensor, 'TC0P');
  assert.equal(plan4[1].fallbackFrom, 'TG0D');
  assert.equal(plan4[3].mode, 'auto');
});
