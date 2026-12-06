'use strict';

const { runDiagnose } = require('../src/diagnose');

function parseBackendArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--backend' && argv[i + 1]) return argv[i + 1];
    if (arg.startsWith('--backend=')) return arg.slice('--backend='.length);
  }
  return 'auto';
}

(async () => {
  const backend = parseBackendArg(process.argv.slice(2));
  const report = await runDiagnose({ backend });
  process.stdout.write(`${report}\n`);
})();
