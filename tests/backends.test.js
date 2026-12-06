'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BACKEND_ORDER,
  detectBackend,
  formatNoBackendError,
  isWhitelistedWriteKey,
} = require('../src/smc/backends');
const { HardwareLink } = require('../src/smc/hardware-link');
const { Engine } = require('../src/engine');
const { encodeFan } = require('../src/smc/keys');

test('detectBackend prefers applesmc over machal when both are openable', () => {
  assert.deepEqual(BACKEND_ORDER, ['applesmc', 'machal']);
  const res = detectBackend({
    services: {
      applesmc: { exists: true, status: 'Running' },
      MacHALDriver: { exists: true, status: 'Running' },
    },
    devices: {
      applesmc: { openable: true, error: 0 },
      machal: { openable: true, error: 0 },
    },
  });
  assert.equal(res.backend, 'applesmc');
  assert.equal(res.error, null);
});

test('detectBackend falls back to machal when applesmc is absent or stopped', () => {
  const res = detectBackend({
    services: {
      applesmc: { exists: false, status: 'NotFound' },
      MacHALDriver: { exists: true, status: 'Running' },
    },
    devices: {
      applesmc: { openable: false, error: 2 },
      machal: { openable: true, error: 0 },
    },
  });
  assert.equal(res.backend, 'machal');
  assert.equal(res.needsServiceStart, false);
  assert.equal(res.error, null);

  const stoppedRes = detectBackend({
    services: {
      applesmc: { exists: true, status: 'Stopped' },
      MacHALDriver: { exists: true, status: 'Running' },
    },
    devices: {
      applesmc: { openable: false, error: 2 },
      machal: { openable: true, error: 0 },
    },
  });
  assert.equal(stoppedRes.backend, 'machal');
  assert.equal(stoppedRes.needsServiceStart, false);
});

test('detectBackend returns null with clear human-readable error when no backend is found', () => {
  const res = detectBackend({
    services: {
      applesmc: { exists: false, status: 'NotFound' },
      MacHALDriver: { exists: false, status: 'NotFound' },
    },
    devices: {
      applesmc: { openable: false, error: 2 },
      machal: { openable: false, error: 2 },
    },
  });
  assert.equal(res.backend, null);
  assert.match(res.error, /\\\\\.\\APPLESMC/);
  assert.match(res.error, /\\\\\.\\MacHALDriver/);
  assert.match(res.error, /Boot Camp/);
  assert.match(res.error, /administrator/);
  assert.match(res.error, /Apple Silicon/);

  const denied = formatNoBackendError({
    services: {
      applesmc: { exists: false, status: 'NotFound' },
      MacHALDriver: { exists: true, status: 'Running' },
    },
    devices: {
      applesmc: { openable: false, error: 2 },
      machal: { openable: false, error: 5 },
    },
  });
  assert.match(denied, /access denied \(error 5\)/);
  assert.match(denied, /administrator/);
});

test('isWhitelistedWriteKey allows only fan target keys and force mask', () => {
  assert.equal(isWhitelistedWriteKey('F0Tg'), true);
  assert.equal(isWhitelistedWriteKey('F1Tg'), true);
  assert.equal(isWhitelistedWriteKey('FS! '), true);
  assert.equal(isWhitelistedWriteKey('F0Ac'), false);
  assert.equal(isWhitelistedWriteKey('F0Mn'), false);
  assert.equal(isWhitelistedWriteKey('F0Mx'), false);
  assert.equal(isWhitelistedWriteKey('TC0P'), false);
  assert.equal(isWhitelistedWriteKey('#KEY'), false);
  assert.equal(isWhitelistedWriteKey(''), false);
});

test('HardwareLink.write refuses unidentified backend, read-only mode, and non-whitelisted keys', async () => {
  const link = new HardwareLink();
  await assert.rejects(() => link.write('F0Tg', '1f40'), /no SMC backend is identified/);

  link.backend = 'machal';
  link.readOnly = true;
  await assert.rejects(() => link.write('F0Tg', '1f40'), /read-only/);

  link.readOnly = false;
  link.writable = true;
  await assert.rejects(() => link.write('TC0P', '1f40'), /not on the fan-write whitelist/);
});

function makeMockHardwareLink(initialValues = {}) {
  const store = { ...initialValues };
  const writes = [];
  return {
    name: 'hardware',
    backend: 'machal',
    writes,
    failWrites: false,
    ignoreTargetWrite: false,
    async start() {},
    async stop() {},
    async read(keys) {
      const out = {};
      for (const k of keys) {
        if (store[k]) out[k] = { ok: true, hex: store[k] };
        else out[k] = { ok: false, missing: true, error: 'key not present' };
      }
      return out;
    },
    async write(key, hex) {
      if (!isWhitelistedWriteKey(key)) throw new Error(`refused: ${key}`);
      if (this.failWrites) throw new Error('simulated write error');
      writes.push({ key, hex });
      if (!this.ignoreTargetWrite || key !== 'F0Tg') {
        store[key] = hex;
      }
    },
  };
}

test('Engine treats missing keys as absent and stays in monitor mode if fan keys are missing', async () => {
  const link = makeMockHardwareLink({
    TC0P: '2c00', // 44 C
  });
  const engine = new Engine({ link, pollMs: 60000 });
  const snap = await engine.start();
  try {
    assert.equal(snap.mode, 'monitor');
    assert.equal(snap.fans.length, 0);
    assert.match(snap.notice, /No fans with valid min\/max\/target keys|Expected fan keys/);
    assert.equal(snap.sensors.length, 1);
    assert.equal(snap.sensors[0].key, 'TC0P');
  } finally {
    await engine.shutdown();
  }
});

test('Engine refuses write path when backend cannot be identified', async () => {
  const link = makeMockHardwareLink({
    FNum: '01',
    F0Mn: encodeFan(2000),
    F0Mx: encodeFan(6000),
    F0Ac: encodeFan(2200),
    F0Tg: encodeFan(2200),
    'FS! ': '0000',
  });
  link.backend = null;
  const engine = new Engine({ link, pollMs: 60000 });
  await engine.start();
  try {
    const res = await engine.setConstant(0, 3000);
    assert.equal(res.ok, false);
    assert.match(res.error, /no SMC backend is identified/);
    assert.equal(link.writes.length, 0);
  } finally {
    await engine.shutdown();
  }
});

test('Engine clamps RPM, restores Auto on write error, and restores original values on exit', async () => {
  const origTargetHex = encodeFan(2274);
  const origForceHex = '0002';
  const link = makeMockHardwareLink({
    FNum: '01',
    F0Mn: encodeFan(2000),
    F0Mx: encodeFan(6000),
    F0Ac: encodeFan(2278),
    F0Tg: origTargetHex,
    'FS! ': origForceHex,
  });
  const engine = new Engine({ link, pollMs: 60000 });
  await engine.start();
  try {
    const clamped = await engine.setConstant(0, 9000);
    assert.equal(clamped.ok, true);
    assert.equal(clamped.clamped, true);
    assert.equal(clamped.rpm, 6000 - 25);

    link.failWrites = true;
    const failed = await engine.setConstant(0, 3500);
    assert.equal(failed.ok, false);
    assert.equal(engine.snapshot().fans[0].control.mode, 'auto');

    link.failWrites = false;
    await engine.setConstant(0, 3000);
  } finally {
    await engine.shutdown();
  }
  const lastTargetWrite = link.writes.filter((w) => w.key === 'F0Tg').pop();
  assert.equal(lastTargetWrite.hex, origTargetHex);
  const lastForceWrite = link.writes.filter((w) => w.key === 'FS! ').pop();
  assert.equal(lastForceWrite.hex, origForceHex);
});

test('Engine refuses control and restores Auto when chip ignores written target on read-back', async () => {
  const link = makeMockHardwareLink({
    FNum: '01',
    F0Mn: encodeFan(2000),
    F0Mx: encodeFan(6000),
    F0Ac: encodeFan(2200),
    F0Tg: encodeFan(2200),
    'FS! ': '0000',
  });
  link.ignoreTargetWrite = true;
  const engine = new Engine({ link, pollMs: 60000 });
  await engine.start();
  try {
    const res = await engine.setConstant(0, 3200);
    assert.equal(res.ok, false);
    assert.match(res.error, /read-back/);
    assert.equal(engine.snapshot().fans[0].control.mode, 'auto');
    assert.equal(engine.snapshot().fans[0].writable, false);
  } finally {
    await engine.shutdown();
  }
});
