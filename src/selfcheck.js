'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CHECKS_DIR = process.env.SMCFANREPARE_CHECKS || path.join(__dirname, '..', 'checks');
const LOG_FILE = path.join(CHECKS_DIR, 'selfcheck.log');

function logLine(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    fs.mkdirSync(CHECKS_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // ignore
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error('timed out waiting for the expected state');
}

async function runSelfCheck({ app, window, loaded, engine, shutdown }) {
  fs.mkdirSync(CHECKS_DIR, { recursive: true });
  logLine(`self-check starting (${engine ? engine.mode : 'no engine'})`);
  await loaded;
  await sleep(300);

  const [width, height] = window.getContentSize();
  if (Math.abs(width - 740) > 2 || Math.abs(height - 310) > 2) {
    throw new Error(`unexpected window size ${width}x${height}`);
  }

  const snapshot = await waitFor(() => {
    const current = engine.snapshot();
    return current.fans.length > 0 && current.sensors.length > 0 ? current : null;
  }, 10000);

  const report = {
    app: 'MacToFan',
    version: app.getVersion(),
    passed: true,
    fans: snapshot.fans.length,
    sensors: snapshot.sensors.length,
  };
  fs.writeFileSync(path.join(CHECKS_DIR, 'selfcheck.json'), JSON.stringify(report, null, 2), 'utf8');
  await shutdown('self-check finished');
  return report;
}

module.exports = { runSelfCheck };
