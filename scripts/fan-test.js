'use strict';

const { HardwareLink } = require('../src/smc/hardware-link');
const { Engine } = require('../src/engine');
const { runFanControlSelfTest } = require('../src/fan-test');

const args = process.argv.slice(2);
const CONFIRMED = args.includes('--yes') || args.includes('-y');

if (!CONFIRMED) {
  process.stdout.write(
    [
      'WARNING: This self-test writes to Fan 0 to verify real fan control.',
      'It refuses if CPU temperature > 70 C, caps speed at 60% of max, samples for up to 20s,',
      'and ALWAYS restores the original mode and target in a finally block (verified for 10s).',
      'Pass --yes to run it.',
    ].join('\n') + '\n'
  );
  process.exit(0);
}

(async () => {
  const link = new HardwareLink();
  const engine = new Engine({ link, pollMs: 60000 });
  try {
    await engine.start();
    const res = await runFanControlSelfTest({
      engine,
      fanIndex: 0,
      onProgress: (ev) => {
        if (ev.phase === 'testing') {
          process.stdout.write(`Testing Fan 0: start=${ev.startAc} RPM, target=${ev.targetRpm} RPM\n`);
        } else if (ev.phase === 'sample') {
          process.stdout.write(`  t+${ev.second}s: F0Ac=${ev.actual} RPM, F0Tg=${ev.target} RPM\n`);
        }
      },
    });
    process.stdout.write(`Result: ${res.ok ? 'PASS' : 'FAIL'} (${res.tier || 'monitoring-only'})\n`);
    if (!res.ok && res.reason) process.stdout.write(`Reason: ${res.reason}\n`);
    process.exitCode = res.ok ? 0 : 1;
  } finally {
    await engine.shutdown().catch(() => {});
  }
})();
