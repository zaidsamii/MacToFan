# Contributing to MacToFan

Thank you for your interest in MacToFan.

## Development setup

```powershell
npm install
npm run sim
```

Always develop and test against the simulated SMC chip (`npm run sim`) before testing on real Mac hardware.

## Running checks

```powershell
npm run selfcheck
```

Unit tests can be run with Node's built-in test runner:

```powershell
node --test tests/*.test.js
```

## Safety guidelines

- Every fan write must go through `src/safety.js`.
- Never request below a fan's minimum or above its maximum RPM.
- Always restore Auto on exit, suspend, and error/cleanup paths.
- Keep the app free of bundlers, compilers, and third-party UI frameworks.
