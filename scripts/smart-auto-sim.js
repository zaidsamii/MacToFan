'use strict';

const { runAllSimulations } = require('../src/smart-auto-sim');

const results = runAllSimulations();

process.stdout.write('Scenario                  | Peak C | >90s | DirChg/m | Writes/m | To60%s\n');
process.stdout.write('--------------------------|--------|------|----------|----------|-------\n');
for (const r of results) {
  const to60 = r.timeTo60PercentSec != null ? `${r.timeTo60PercentSec}s` : '-';
  process.stdout.write(
    `${r.name.padEnd(25)} | ${String(r.peakTempC).padStart(6)} | ${String(r.timeAbove90Sec).padStart(4)} | ` +
      `${String(r.directionChangesPerMin).padStart(8)} | ${String(r.writesPerMin).padStart(8)} | ${to60.padStart(6)}\n`
  );
}

const crit = results.find((r) => r.name === 'critical-override-92C');
const load = results.find((r) => r.name === 'sudden-full-load-then-idle');
const noisy = results.find((r) => r.name === 'noisy-threshold-+-2C');

const loadStartSec = 5;
const loadTimeTo60AfterStep = load && load.timeTo60PercentSec != null ? load.timeTo60PercentSec - loadStartSec : null;

const checks = [
  {
    name: 'critical override reaches 100% within 1 tick',
    pass: crit && crit.decisions[0].percent === 100,
    measured: `${crit?.decisions[0]?.percent}%`,
  },
  {
    name: 'peak temp stays below criticalC (90 C) under sustained load',
    pass: load && load.peakTempC < 90,
    measured: `${load?.peakTempC} C`,
  },
  {
    name: 'direction changes <= 2/min under +-2 C noise',
    pass: noisy && noisy.directionChangesPerMin <= 2,
    measured: `${noisy?.directionChangesPerMin}/min`,
  },
  {
    name: 'output falls no faster than slew limit (1.5%/s)',
    pass: noisy && noisy.maxStepDrop <= 1.6,
    measured: `${noisy?.maxStepDrop}%/s`,
  },
  {
    name: 'no write when change is below deadband (3%)',
    pass: noisy && noisy.writesPerMin <= 2,
    measured: `${noisy?.writesPerMin} writes/min`,
  },
  {
    name: 'sudden load reaches >= 60% within 10s (not sluggish)',
    pass: loadTimeTo60AfterStep != null && loadTimeTo60AfterStep <= 10,
    measured: `timeTo60=${loadTimeTo60AfterStep}s after step, peak=${load?.peakTempC} C`,
  },
];

process.stdout.write('\nAcceptance criteria:\n');
let allPass = true;
for (const c of checks) {
  if (!c.pass) allPass = false;
  process.stdout.write(`  [${c.pass ? 'PASS' : 'FAIL'}] ${c.name} (${c.measured})\n`);
}
process.exitCode = allPass ? 0 : 1;
