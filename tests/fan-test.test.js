'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { runFanControlSelfTest } = require('../src/fan-test');
const { encodeFanByType, encodeValue } = require('../src/smc/keys');
const { isWhitelistedWriteKey } = require('../src/smc/backends');

function makeSelfTestMock({ cpuTemp = 45, moves = true, throwOnSample = false } = {}) {
  const origTarget = encodeFanByType(2274, 'fpe2');
  const origForce = '0003';
  const store = {
    FNum: '01',
    F0Ac: encodeFanByType(2278, 'fpe2'),
    F0Mn: encodeFanByType(2160, 'fpe2'),
    F0Mx: encodeFanByType(6156, 'fpe2'),
    F0Tg: origTarget,
    'FS! ': origForce,
    TC0P: encodeValue(cpuTemp, 'sp78'),
  };
  const writes = [];
  let sampleCount = 0;

  return {
    origTarget,
    origForce,
    writes,
    link: {
      name: 'hardware',
      backend: 'machal',
      async start() {},
      async stop() {},
      async enumerate() {
        return {
          count: 7,
          keys: [
            { key: 'F0Ac', type: 'fpe2', size: 2 },
            { key: 'F0Mn', type: 'fpe2', size: 2 },
            { key: 'F0Mx', type: 'fpe2', size: 2 },
            { key: 'F0Tg', type: 'fpe2', size: 2 },
            { key: 'FS! ', type: 'ui16', size: 2 },
            { key: 'TC0P', type: 'sp78', size: 2 },
          ],
        };
      },
      async keyInfo() {
        return { hex: '', size: 2, type: 'fpe2', attr: 0xd0 };
      },
      async read(keys) {
        if (throwOnSample && writes.length > 0 && keys.length <= 2) {
          throw new Error('simulated mid-test read failure');
        }
        const out = {};
        for (const k of keys) {
          if (k === 'F0Ac' && moves && writes.length > 0) {
            sampleCount += 1;
            const targetWritten = writes.some((w) => w.key === 'F0Tg' && w.hex !== origTarget);
            const restored = writes[writes.length - 1]?.key === 'FS! ' || store.F0Tg === origTarget;
            if (targetWritten && !restored) {
              out[k] = { ok: true, hex: encodeFanByType(2278 + sampleCount * 200, 'fpe2') };
              continue;
            }
          }
          if (store[k] != null) out[k] = { ok: true, hex: store[k] };
          else out[k] = { ok: false, missing: true, error: 'key not present' };
        }
        return out;
      },
      async write(key, hex) {
        if (!isWhitelistedWriteKey(key)) throw new Error(`refused: ${key}`);
        writes.push({ key, hex });
        store[key] = hex;
      },
    },
  };
}

test('runFanControlSelfTest passes when fan moves and restores exact original values', async () => {
  const mock = makeSelfTestMock({ cpuTemp: 45, moves: true });
  const engine = new Engine({ link: mock.link, pollMs: 60000, model: 'MacBookPro11,4' });
  await engine.start();
  try {
    const res = await runFanControlSelfTest({
      engine,
      fanIndex: 0,
      sampleIntervalMs: 0,
      maxWaitSamples: 5,
      restoreSamples: 3,
    });
    assert.equal(res.ok, true);
    assert.equal(res.tier, 'control-capable (self-tested)');
    assert.equal(engine.capabilityTier, 'control-capable (self-tested)');
    assert.equal(res.restoreTrace.length, 3);

    const lastTg = mock.writes.filter((w) => w.key === 'F0Tg').pop();
    assert.equal(lastTg.hex, mock.origTarget);
    const lastFs = mock.writes.filter((w) => w.key === 'FS! ').pop();
    assert.equal(lastFs.hex, mock.origForce);
  } finally {
    await engine.shutdown();
  }
});

test('runFanControlSelfTest fails and marks monitoring-only when fan does not move', async () => {
  const mock = makeSelfTestMock({ cpuTemp: 45, moves: false });
  const engine = new Engine({ link: mock.link, pollMs: 60000, model: 'MacBookPro11,4' });
  await engine.start();
  try {
    const res = await runFanControlSelfTest({
      engine,
      fanIndex: 0,
      sampleIntervalMs: 0,
      maxWaitSamples: 4,
      restoreSamples: 2,
    });
    assert.equal(res.ok, false);
    assert.equal(res.tier, 'monitoring-only');
    assert.match(res.reason, /did not move/);
    assert.equal(engine.capabilityTier, 'monitoring-only');
    assert.equal(engine.mode, 'monitor');

    const lastTg = mock.writes.filter((w) => w.key === 'F0Tg').pop();
    assert.equal(lastTg.hex, mock.origTarget);
  } finally {
    await engine.shutdown();
  }
});

test('runFanControlSelfTest refuses to run when CPU temperature is above 70 C', async () => {
  const mock = makeSelfTestMock({ cpuTemp: 75, moves: true });
  const engine = new Engine({ link: mock.link, pollMs: 60000, model: 'MacBookPro11,4' });
  await engine.start();
  try {
    const res = await runFanControlSelfTest({
      engine,
      fanIndex: 0,
      sampleIntervalMs: 0,
      maxWaitSamples: 4,
      restoreSamples: 2,
    });
    assert.equal(res.ok, false);
    assert.match(res.reason, /> 70 C/);
    assert.equal(mock.writes.length, 0);
  } finally {
    await engine.shutdown();
  }
});

test('runFanControlSelfTest restores original values and marks monitoring-only on mid-test error', async () => {
  const mock = makeSelfTestMock({ cpuTemp: 45, moves: true, throwOnSample: true });
  const engine = new Engine({ link: mock.link, pollMs: 60000, model: 'MacBookPro11,4' });
  await engine.start();
  try {
    const res = await runFanControlSelfTest({
      engine,
      fanIndex: 0,
      sampleIntervalMs: 0,
      maxWaitSamples: 4,
      restoreSamples: 2,
    });
    assert.equal(res.ok, false);
    assert.equal(res.tier, 'monitoring-only');
    assert.match(res.reason, /simulated mid-test read failure/);
    assert.equal(engine.capabilityTier, 'monitoring-only');

    const lastTg = mock.writes.filter((w) => w.key === 'F0Tg').pop();
    assert.equal(lastTg.hex, mock.origTarget);
    const lastFs = mock.writes.filter((w) => w.key === 'FS! ').pop();
    assert.equal(lastFs.hex, mock.origForce);
  } finally {
    await engine.shutdown();
  }
});
