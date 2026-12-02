'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SimulatorLink, SENSOR_BASE, FAN_PROFILE } = require('../src/smc/simulator-link');
const { encodeFan, decodeFan } = require('../src/smc/keys');

test('SimulatorLink reads all sensors and fan keys', async () => {
  const link = new SimulatorLink();
  await link.start();
  const res = await link.read(['F0Mn', 'F0Mx', 'F0Ac', 'F0Tg', 'FS! ', ...Object.keys(SENSOR_BASE)]);
  assert.equal(res.F0Mn.ok, true);
  assert.equal(decodeFan(res.F0Mn.hex), FAN_PROFILE[0].min);
  assert.equal(decodeFan(res.F0Mx.hex), FAN_PROFILE[0].max);
  assert.equal(res['FS! '].ok, true);
  for (const key of Object.keys(SENSOR_BASE)) {
    assert.equal(res[key].ok, true);
  }
  await link.stop();
});

test('SimulatorLink rejects invalid writes and honors fault injection', async () => {
  const link = new SimulatorLink();
  await link.start();

  await assert.rejects(() => link.write('TC0C', '0000'), /only fan target keys/);
  await assert.rejects(() => link.write('F0Tg', encodeFan(99999)), /outside the fan range/);

  link.setUnreadable('TC0C', true);
  const partial = await link.read(['TC0C', 'TC1C']);
  assert.equal(partial.TC0C.ok, false);
  assert.equal(partial.TC1C.ok, true);

  link.setAllReadsFailing(true);
  await assert.rejects(() => link.read(['F0Ac']), /device unavailable/);
  link.setAllReadsFailing(false);

  link.setWritesFailing(true);
  await assert.rejects(() => link.write('F0Tg', encodeFan(3000)), /write failed/);
  await link.stop();
});
