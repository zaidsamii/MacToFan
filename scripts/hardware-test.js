'use strict';

// One-off real-hardware check. It must be started from an elevated terminal:
// the helper needs to start the applesmc service and open \\.\APPLESMC.
//
// What it does, in order:
//   1. reads every fan and temperature sensor (read only),
//   2. sets one fan a little above its minimum for a few seconds,
//   3. reads the chip back,
//   4. gives that fan back to Auto, and
//   5. restores Auto for every fan on every exit path.
//
// The result is written to checks/hardware-test.txt, never to the screen only.

const fs = require('node:fs');
const path = require('node:path');
const { HardwareLink } = require('../src/smc/hardware-link');
const { Engine } = require('../src/engine');
const { heldMaxRpm } = require('../src/safety');

const OUT = path.join(__dirname, '..', 'checks', 'hardware-test.txt');
const lines = [];

function say(message) {
  lines.push(`${new Date().toISOString()} ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeResult() {
  try {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  } catch {
    // The exit code still tells the caller what happened.
  }
}

async function main() {
  const engine = new Engine({
    link: new HardwareLink(),
    pollMs: 1000,
    logger: (message) => say(`log: ${message}`),
    safetyLog: (event, detail) => say(`safety: ${event} ${detail || ''}`),
  });

  let failed = false;
  try {
    say('starting the real fan chip helper');
    await engine.start();
    say(`mode: ${engine.mode}`);

    const first = engine.snapshot();
    say(`fans: ${first.fans.length}, sensors: ${first.sensors.length}`);
    for (const fan of first.fans) {
      say(
        `fan ${fan.index} ${fan.name}: min ${fan.min}, max ${fan.max}, ` +
          `current ${fan.actual}, target ${fan.target}, writable ${fan.writable}`
      );
    }
    for (const sensor of first.sensors) {
      say(`sensor ${sensor.key} ${sensor.name}: ${sensor.value}`);
    }

    if (first.fans.length === 0) {
      throw new Error('no fan was found');
    }

    const fan = first.fans.find((item) => item.writable && item.max > item.min);
    if (!fan) {
      say('no writable fan with known limits: the write test is skipped');
    } else {
      const held = heldMaxRpm(fan);
      const wanted = Math.round(Math.min(fan.min + 400, held));
      say(`write test: fan ${fan.index} from ${fan.actual} RPM to ${wanted} RPM (range ${fan.min}-${fan.max})`);

      const result = await engine.setConstant(fan.index, wanted);
      say(`setConstant: ${JSON.stringify(result)}`);
      if (!result.ok) throw new Error(`the write was refused: ${result.error}`);

      await sleep(3500);
      const after = engine.snapshot().fans.find((item) => item.index === fan.index);
      say(`after 3.5 s: current ${after.actual} RPM, target ${after.target} RPM`);
      if (!(after.actual > fan.min - 50)) {
        throw new Error(`the fan did not spin up (${after.actual} RPM)`);
      }

      const auto = await engine.setAuto(fan.index);
      say(`setAuto: ${JSON.stringify(auto)}`);
      if (!auto.ok) throw new Error(`Auto was refused: ${auto.error}`);
      await sleep(2500);
      const restored = engine.snapshot().fans.find((item) => item.index === fan.index);
      say(`after Auto: current ${restored.actual} RPM, target ${restored.target} RPM, mode ${restored.control.mode}`);
      if (restored.control.mode !== 'auto') throw new Error('the fan is not back on Auto');
    }
  } catch (err) {
    failed = true;
    say(`FAILED: ${err.stack || err.message}`);
  } finally {
    try {
      const notes = await engine.shutdown();
      for (const note of notes) say(`restore: ${note}`);
    } catch (err) {
      say(`restore failed: ${err.message}`);
      failed = true;
    }
    const final = engine.snapshot();
    for (const fan of final.fans) {
      say(`final fan ${fan.index}: mode ${fan.control.mode}, current ${fan.actual}, target ${fan.target}`);
      if (fan.control.mode !== 'auto') failed = true;
    }
    say(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
    writeResult();
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  say(`unexpected failure: ${err.stack || err.message}`);
  writeResult();
  process.exit(1);
});
