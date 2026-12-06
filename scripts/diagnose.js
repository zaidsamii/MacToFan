'use strict';

const { runDiagnose } = require('../src/diagnose');

(async () => {
  const report = await runDiagnose();
  process.stdout.write(`${report}\n`);
})();
