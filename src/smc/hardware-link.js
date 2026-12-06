'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const { detectBackend, isWhitelistedWriteKey } = require('./backends');

// Hardware link: one persistent PowerShell helper that owns the device handle.
// Starting the helper is cheap; starting a new one for every read is not, so it
// is started once and reused for the lifetime of the app.

const HOST_SCRIPT = path.join(__dirname, 'smc-host.ps1');
const DEFAULT_TIMEOUT = 4000;

class HardwareLink {
  constructor(options = {}) {
    this.name = 'hardware';
    this.script = options.script || HOST_SCRIPT;
    this.readOnly = Boolean(options.readOnly);
    this.requestedBackend = options.backend || 'auto';
    this.proc = null;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = false;
    this.dead = false;
    this.backend = null;
    this.device = null;
    this.writable = false;
    this.probeInfo = null;
    this.stderr = [];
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

    let readyTimer = null;
    const clearReadyTimer = () => {
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
    };

    const readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = () => {
        clearReadyTimer();
        resolve();
      };
      this.rejectReady = (err) => {
        clearReadyTimer();
        reject(err);
      };
      readyTimer = setTimeout(() => {
        readyTimer = null;
        reject(new Error('smc helper did not start in time'));
      }, 15000);
    });

    readline.createInterface({ input: proc.stdout }).on('line', (line) => this.onLine(line));

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) this.stderr.push(text);
      if (this.stderr.length > 20) this.stderr.shift();
    });

    proc.on('exit', (code) => {
      this.dead = true;
      this.ready = false;
      this.failAll(new Error(`smc helper exited (code ${code})`));
      if (this.rejectReady) this.rejectReady(new Error(`smc helper exited (code ${code})`));
    });

    proc.on('error', (err) => {
      this.dead = true;
      this.failAll(err);
      if (this.rejectReady) this.rejectReady(err);
    });

    try {
      await readyPromise;
      const probe = await this.request('probe');
      this.probeInfo = probe;
      const targetBackend = this.requestedBackend && this.requestedBackend !== 'auto'
        ? this.requestedBackend
        : detectBackend(probe).backend;
      if (!targetBackend) {
        const detected = detectBackend(probe);
        throw new Error(detected.error);
      }
      // Open with GENERIC_READ first; write access is requested only when a
      // fan write is actually needed.
      const opened = await this.request('open', { backend: targetBackend, writable: false });
      this.backend = opened.backend || targetBackend;
      this.device = opened.device || null;
      this.writable = Boolean(opened.writable);
      this.ready = true;
    } catch (err) {
      await this.stop();
      throw err;
    }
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
      try {
        this.proc.stdin.write(`${JSON.stringify({ id, cmd, ...extra })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async ensureWritable() {
    if (this.readOnly) {
      throw new Error('refused: hardware link is in read-only mode');
    }
    if (!this.backend) {
      throw new Error('refused: no SMC backend is identified');
    }
    if (this.writable) return;
    const opened = await this.request('open', { backend: this.backend, writable: true });
    this.writable = Boolean(opened.writable);
  }

  async read(keys) {
    if (!keys || keys.length === 0) return {};
    const reply = await this.request('read', { keys });
    return reply.values || {};
  }

  async keyInfo(key) {
    if (!key) throw new Error('missing key');
    const reply = await this.request('info', { key });
    return {
      hex: reply.hex || '',
      size: Number.isFinite(reply.size) ? reply.size : null,
      type: typeof reply.type === 'string' ? reply.type : null,
      attr: Number.isFinite(reply.attr) ? reply.attr : null,
    };
  }

  async enumerate() {
    const reply = await this.request('enumerate');
    return {
      count: Number.isFinite(reply.count) ? reply.count : 0,
      keys: Array.isArray(reply.keys) ? reply.keys : [],
    };
  }

  async write(key, hex) {
    if (!this.backend) {
      throw new Error('refused: no SMC backend is identified');
    }
    if (!isWhitelistedWriteKey(key)) {
      throw new Error(`refused: key "${key}" is not on the fan-write whitelist`);
    }
    await this.ensureWritable();
    await this.request('write', { key, hex });
  }

  async restart() {
    await this.stop();
    this.dead = false;
    this.ready = false;
    await this.start();
  }

  async stop() {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    try {
      await Promise.race([
        this.requestRaw(proc, 'quit'),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
    } catch {
      // The helper may already be gone; nothing else to do.
    }
    try {
      proc.stdin.end();
    } catch {
      // ignore
    }
    if (!this.dead && !proc.killed) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
    this.dead = true;
    this.ready = false;
    this.failAll(new Error('smc helper stopped'));
  }

  requestRaw(proc, cmd) {
    if (this.dead || !proc) return Promise.resolve();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`smc helper timeout on ${cmd}`));
      }, 1000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(`${JSON.stringify({ id, cmd })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
}

module.exports = { HardwareLink };
