'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FAN_LIMIT,
  SENSOR_TABLE,
  CPU_CORE_KEYS,
  fanKeys,
  decodeFan,
  encodeFan,
  decodeTemp,
} = require('../src/smc/keys');

test('fanKeys builds standard SMC key names for a fan index', () => {
  assert.deepEqual(fanKeys(0), {
    actual: 'F0Ac',
    min: 'F0Mn',
    max: 'F0Mx',
    target: 'F0Tg',
  });
  assert.equal(FAN_LIMIT, 4);
});

test('encodeFan and decodeFan round-trip 14.2 fixed-point RPM values', () => {
  const hex = encodeFan(3000);
  assert.equal(hex, '2ee0');
  assert.equal(decodeFan(hex), 3000);
  assert.equal(decodeFan('0000'), 0);
});

test('decodeFan returns null for malformed inputs', () => {
  assert.equal(decodeFan(null), null);
  assert.equal(decodeFan('ab'), null);
});

test('decodeTemp decodes signed 8.8 fixed-point Celsius values', () => {
  assert.equal(decodeTemp('3200'), 50);
  assert.equal(decodeTemp('2d80'), 45.5);
  assert.equal(decodeTemp('0000'), 0);
  assert.equal(decodeTemp('ff00'), -1);
});

test('decodeTemp rejects out-of-range or invalid hex values', () => {
  assert.equal(decodeTemp(''), null);
  assert.equal(decodeTemp('8000'), null); // -128 C
  assert.equal(decodeTemp('7fff'), 127.99609375);
});

test('SENSOR_TABLE includes all 15 known Mac SMC sensors and CPU cores', () => {
  assert.equal(SENSOR_TABLE.length, 15);
  for (const core of CPU_CORE_KEYS) {
    assert.ok(SENSOR_TABLE.some((s) => s.key === core));
  }
});
