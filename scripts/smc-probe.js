'use strict';

// Read-only look at the keys that decide whether the firmware obeys a fan
// target. Nothing is written. Needs an elevated terminal, like the main app.

const fs = require('node:fs');
const path = require('node:path');
const { HardwareLink } = require('../src/smc/hardware-link');

const OUT = path.join(__dirname, '..', 'checks', 'smc-probe.txt');
const lines = [];
const say = (message) => lines.push(message);

const KEYS = [
  'FS! ',
  'F0Md',
  'F1Md',
  'F0Tg',
  'F1Tg',
  'F0Ac',
  'F1Ac',
  'F0Mn',
  'F0Mx',
  'Ftst',
  'FNum',
  'F0ID',
  'FS!!',
  'REV ',
];

function u16be(hex) {
  if (!hex || hex.length < 4) return null;
  return parseInt(hex.slice(0, 4), 16);
}

(async () => {
  const link = new HardwareLink();
  try {
    await link.start();
    for (const key of KEYS) {
      const values = await link.read([key]);
      const value = values[key];
      if (!value || !value.ok) {
        say(`${key} -> ${value ? value.error : 'no answer'}`);
        continue;
      }
      const info = await link.request('info', { key }).catch((err) => ({ error: err.message }));
      say(
        `${key} -> hex ${value.hex} (u16 ${u16be(value.hex)})` +
          (info.hex ? ` info ${info.hex}` : ` info error ${info.error}`)
      );
    }
    say('RESULT: PASS');
  } catch (err) {
    say(`FAILED: ${err.stack || err.message}`);
  } finally {
    try {
      await link.stop();
    } catch {
      // ignore
    }
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  }
  process.exit(0);
})();
