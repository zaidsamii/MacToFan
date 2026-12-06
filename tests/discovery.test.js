'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  decodeValue,
  encodeValue,
  decodeFanByType,
  encodeFanByType,
  decodeTempByType,
} = require('../src/smc/keys');
const { discoverSmcTable } = require('../src/smc/discovery');
const { selectModeStrategy, buildHoldWrite, buildReleaseWrite } = require('../src/smc/strategies');
const { computeCapabilityTier, getModelProfile, isT2Model } = require('../src/smc/models');
const { isWhitelistedWriteKey } = require('../src/smc/backends');
const { Engine } = require('../src/engine');

test('SMC type codecs round-trip fpe2, sp78, ui8, ui16, ui32, flt and reject unknown types', () => {
  assert.equal(decodeValue(encodeValue(3500, 'fpe2'), 'fpe2'), 3500);
  assert.equal(decodeValue(encodeValue(44.5, 'sp78'), 'sp78'), 44.5);
  assert.equal(decodeValue(encodeValue(2, 'ui8 '), 'ui8 '), 2);
  assert.equal(decodeValue(encodeValue(704, 'ui16'), 'ui16'), 704);
  assert.equal(decodeValue(encodeValue(704, 'ui32'), 'ui32'), 704);

  const fltHex = encodeValue(3250.5, 'flt ');
  assert.equal(fltHex.length, 8);
  assert.ok(Math.abs(decodeValue(fltHex, 'flt ') - 3250.5) < 0.01);

  assert.equal(encodeValue(2500, 'xxxx'), null);
  assert.equal(decodeValue('1234', 'xxxx'), null);
  assert.equal(encodeFanByType(2500, 'sp78'), null);
  assert.equal(decodeTempByType(encodeValue(42.25, 'flt '), 'flt '), 42.25);
});

test('discoverSmcTable and selectModeStrategy handle 1-fan, 2-fan FS!, 3-fan, flt, F0Md, and T2-like profiles', () => {
  const oneFanF0Md = discoverSmcTable([
    { key: 'F0Ac', type: 'flt ', size: 4 },
    { key: 'F0Mn', type: 'flt ', size: 4 },
    { key: 'F0Mx', type: 'flt ', size: 4 },
    { key: 'F0Tg', type: 'flt ', size: 4 },
    { key: 'F0Md', type: 'ui8 ', size: 1 },
    { key: 'TC0P', type: 'flt ', size: 4 },
  ], 1);
  assert.equal(oneFanF0Md.fans.length, 1);
  assert.equal(oneFanF0Md.temperatures.length, 1);
  assert.equal(selectModeStrategy(oneFanF0Md), 'fan-mode-key');

  const threeFanFs = discoverSmcTable([
    { key: 'F0Ac', type: 'fpe2', size: 2 },
    { key: 'F0Mn', type: 'fpe2', size: 2 },
    { key: 'F0Mx', type: 'fpe2', size: 2 },
    { key: 'F0Tg', type: 'fpe2', size: 2 },
    { key: 'F1Ac', type: 'fpe2', size: 2 },
    { key: 'F1Mn', type: 'fpe2', size: 2 },
    { key: 'F1Mx', type: 'fpe2', size: 2 },
    { key: 'F1Tg', type: 'fpe2', size: 2 },
    { key: 'F2Ac', type: 'fpe2', size: 2 },
    { key: 'F2Mn', type: 'fpe2', size: 2 },
    { key: 'F2Mx', type: 'fpe2', size: 2 },
    { key: 'F2Tg', type: 'fpe2', size: 2 },
    { key: 'FS! ', type: 'ui16', size: 2 },
  ], 3);
  assert.equal(threeFanFs.fans.length, 3);
  assert.equal(selectModeStrategy(threeFanFs), 'force-mask');

  const t2Like = discoverSmcTable([
    { key: 'F0Ac', type: 'flt ', size: 4 },
    { key: 'F0Mn', type: 'flt ', size: 4 },
    { key: 'F0Mx', type: 'flt ', size: 4 },
    { key: 'F0Tg', type: 'flt ', size: 4 },
    { key: 'Ftst', type: 'ui8 ', size: 1 },
  ], 1);
  assert.equal(selectModeStrategy(t2Like), 'none');
});

test('strategy hold/release helpers build valid writes', () => {
  assert.deepEqual(buildHoldWrite('fan-mode-key', 0, 0, 'ui8'), { key: 'F0Md', hex: '01' });
  assert.deepEqual(buildReleaseWrite('fan-mode-key', 0, 0, 0, 'ui8'), { key: 'F0Md', hex: '00' });
  assert.deepEqual(buildHoldWrite('force-mask', 1, 0x0000), { key: 'FS! ', hex: '0002', nextMask: 2 });
  assert.deepEqual(buildReleaseWrite('force-mask', 1, 0x0003, 0x0002), { key: 'FS! ', hex: '0003', nextMask: 3 });
  assert.equal(buildHoldWrite('none', 0), null);
});

test('computeCapabilityTier and model profiles enforce monitoring-only on T2 and unknown types', () => {
  assert.equal(isT2Model('MacBookPro15,1'), true);
  assert.equal(isT2Model('MacBookPro11,4'), false);
  assert.equal(getModelProfile('MacBookPro11,4').status, 'verified-control');
  assert.equal(getModelProfile('MacBookPro99,1').status, 'untested');

  assert.equal(computeCapabilityTier({ backend: null }).tier, 'unsupported');

  const t2Tier = computeCapabilityTier({
    backend: 'machal',
    fans: [{ index: 0, writable: true, targetType: 'flt' }],
    strategy: 'fan-mode-key',
    model: 'MacBookPro16,1',
  });
  assert.equal(t2Tier.tier, 'monitoring-only');

  const unknownTypeTier = computeCapabilityTier({
    backend: 'machal',
    fans: [{ index: 0, writable: true, targetType: 'zzzz' }],
    strategy: 'force-mask',
    model: 'MacBookPro11,4',
  });
  assert.equal(unknownTypeTier.tier, 'monitoring-only');

  const okTier = computeCapabilityTier({
    backend: 'machal',
    fans: [{ index: 0, writable: true, targetType: 'flt' }],
    strategy: 'fan-mode-key',
    model: 'MacBookPro14,1',
  });
  assert.equal(okTier.tier, 'control-capable');
});

function makeEnumeratedMock({ enumKeys, values, keyTypes = {} }) {
  const store = { ...values };
  const writes = [];
  return {
    name: 'hardware',
    backend: 'machal',
    writes,
    async start() {},
    async stop() {},
    async enumerate() {
      return { count: enumKeys.length, keys: enumKeys };
    },
    async keyInfo(key) {
      return { hex: '', size: 4, type: keyTypes[key] || 'fpe2', attr: 0xd0 };
    },
    async read(keys) {
      const out = {};
      for (const k of keys) {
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
  };
}

test('Engine supports flt-typed fans with F0Md mode strategy and restores original values', async () => {
  const enumKeys = [
    { key: 'F0Ac', type: 'flt ', size: 4 },
    { key: 'F0Mn', type: 'flt ', size: 4 },
    { key: 'F0Mx', type: 'flt ', size: 4 },
    { key: 'F0Tg', type: 'flt ', size: 4 },
    { key: 'F0Md', type: 'ui8 ', size: 1 },
    { key: 'TC0P', type: 'flt ', size: 4 },
  ];
  const origTg = encodeValue(2000, 'flt ');
  const link = makeEnumeratedMock({
    enumKeys,
    keyTypes: { F0Tg: 'flt ', F0Md: 'ui8 ' },
    values: {
      FNum: '01',
      F0Ac: encodeValue(2000, 'flt '),
      F0Mn: encodeValue(1500, 'flt '),
      F0Mx: encodeValue(5500, 'flt '),
      F0Tg: origTg,
      F0Md: '00',
      TC0P: encodeValue(45, 'flt '),
    },
  });

  const engine = new Engine({ link, pollMs: 60000, model: 'MacBookPro14,1' });
  const snap = await engine.start();
  assert.equal(snap.tier, 'control-capable');
  assert.equal(snap.strategy, 'fan-mode-key');
  assert.equal(snap.fans.length, 1);

  try {
    const res = await engine.setConstant(0, 3200);
    assert.equal(res.ok, true);
    assert.equal(res.rpm, 3200);
    assert.ok(link.writes.some((w) => w.key === 'F0Md' && w.hex === '01'));
    assert.ok(link.writes.some((w) => w.key === 'F0Tg' && w.hex === encodeValue(3200, 'flt ')));
  } finally {
    await engine.shutdown();
  }

  const lastTg = link.writes.filter((w) => w.key === 'F0Tg').pop();
  assert.equal(lastTg.hex, origTg);
  const lastMd = link.writes.filter((w) => w.key === 'F0Md').pop();
  assert.equal(lastMd.hex, '00');
});

test('Engine supports 3-fan machine and refuses writes on T2-like machine with no mode strategy', async () => {
  const threeFanKeys = [{ key: 'FS! ', type: 'ui16', size: 2 }];
  const threeFanVals = { FNum: '03', 'FS! ': '0000', TC0P: encodeValue(44, 'sp78') };
  for (let i = 0; i < 3; i++) {
    threeFanKeys.push(
      { key: `F${i}Ac`, type: 'fpe2', size: 2 },
      { key: `F${i}Mn`, type: 'fpe2', size: 2 },
      { key: `F${i}Mx`, type: 'fpe2', size: 2 },
      { key: `F${i}Tg`, type: 'fpe2', size: 2 }
    );
    threeFanVals[`F${i}Ac`] = encodeFanByType(1200, 'fpe2');
    threeFanVals[`F${i}Mn`] = encodeFanByType(1000, 'fpe2');
    threeFanVals[`F${i}Mx`] = encodeFanByType(4000, 'fpe2');
    threeFanVals[`F${i}Tg`] = encodeFanByType(1200, 'fpe2');
  }
  const link3 = makeEnumeratedMock({ enumKeys: threeFanKeys, values: threeFanVals });
  const engine3 = new Engine({ link: link3, pollMs: 60000, model: 'MacPro6,1' });
  const snap3 = await engine3.start();
  try {
    assert.equal(snap3.fans.length, 3);
    assert.equal(snap3.tier, 'control-capable');
  } finally {
    await engine3.shutdown();
  }

  const t2Link = makeEnumeratedMock({
    enumKeys: [
      { key: 'F0Ac', type: 'flt ', size: 4 },
      { key: 'F0Mn', type: 'flt ', size: 4 },
      { key: 'F0Mx', type: 'flt ', size: 4 },
      { key: 'F0Tg', type: 'flt ', size: 4 },
      { key: 'Ftst', type: 'ui8 ', size: 1 },
    ],
    values: {
      FNum: '01',
      F0Ac: encodeValue(2000, 'flt '),
      F0Mn: encodeValue(1500, 'flt '),
      F0Mx: encodeValue(5500, 'flt '),
      F0Tg: encodeValue(2000, 'flt '),
    },
  });
  const t2Engine = new Engine({ link: t2Link, pollMs: 60000, model: 'MacBookPro16,1' });
  const t2Snap = await t2Engine.start();
  try {
    assert.equal(t2Snap.tier, 'monitoring-only');
    assert.equal(t2Snap.mode, 'monitor');
    const refused = await t2Engine.setConstant(0, 3000);
    assert.equal(refused.ok, false);
    assert.equal(t2Link.writes.length, 0);
  } finally {
    await t2Engine.shutdown();
  }
});
