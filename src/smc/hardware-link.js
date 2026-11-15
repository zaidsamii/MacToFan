'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

const HOST_SCRIPT = path.join(__dirname, 'smc-host.ps1');
const DEFAULT_TIMEOUT = 4000;

class HardwareLink {
  constructor(options = {}) {
    this.name = 'hardware';
    this.script = options.script || HOST_SCRIPT;
    this.proc = null;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = false;
    this.dead = false;
    this.timeout = options.timeout || DEFAULT_TIMEOUT;
  }

  async start() {
    if (this.proc) return;
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    this.proc = proc;

    const readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });

    readline.createInterface({ input: proc.stdout }).on('line', (line) => this.onLine(line));

    proc.on('exit', (code) => {
      this.dead = true;
      this.ready = false;
      this.failAll(new Error(`smc helper exited (code ${code})`));
    });

    await readyPromise;
    await this.request('open');
    this.ready = true;
  }

  onLine(line) {
    const text = line.trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.ready) {
      this.resolveReady && this.resolveReady();
      return;
    }
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg);
    else entry.reject(new Error(msg.error || 'smc helper error'));
  }

  failAll(err) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  request(cmd, extra = {}) {
    if (this.dead || !this.proc) {
      return Promise.reject(new Error('smc helper is not running'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`smc helper timeout on ${cmd}`));
      }, this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${JSON.stringify({ id, cmd, ...extra })}\n`);
    });
  }

  async read(keys) {
    if (!keys || keys.length === 0) return {};
    const reply = await this.request('read', { keys });
    return reply.values || {};
  }

  async write(key, hex) {
    await this.request('write', { key, hex });
  }

  async stop() {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    try {
      proc.stdin.end();
      proc.kill();
    } catch {
      // ignore
    }
    this.dead = true;
    this.ready = false;
  }
}

module.exports = { HardwareLink };
