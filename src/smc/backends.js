'use strict';

// SMC backend definitions and auto-detection order.
// Order: (a) applesmc / \\.\APPLESMC, (b) \\.\MacHALDriver, (c) none.
// Simulator is an explicit flag (--simulate / --selfcheck) and is never
// selected as a fallback on real hardware.

const BACKEND_ORDER = ['applesmc', 'machal'];

const BACKENDS = {
  applesmc: {
    id: 'applesmc',
    label: 'AppleSMC',
    service: 'applesmc',
    device: '\\\\.\\APPLESMC',
  },
  machal: {
    id: 'machal',
    label: 'Boot Camp MacHALDriver',
    service: 'MacHALDriver',
    device: '\\\\.\\MacHALDriver',
  },
};

function isWhitelistedWriteKey(key) {
  return typeof key === 'string' && (key === 'FS! ' || /^F[0-9](Tg|Md)$/.test(key));
}

function describeProbeEntry(meta, svc, dev) {
  const svcText = svc && svc.exists ? `service ${svc.status || 'present'}` : 'service not installed';
  let devText = 'device unavailable';
  if (dev && dev.openable) {
    devText = 'device openable';
  } else if (dev && dev.error) {
    devText = dev.error === 5 ? 'access denied (error 5)' : `device error ${dev.error}`;
  }
  return `${meta.device} (${svcText}, ${devText})`;
}

function formatNoBackendError(probe = {}) {
  const services = probe.services || {};
  const devices = probe.devices || {};
  const checked = BACKEND_ORDER.map((id) => {
    const meta = BACKENDS[id];
    return describeProbeEntry(meta, services[meta.service], devices[id]);
  });

  const accessDenied = BACKEND_ORDER.some((id) => devices[id] && devices[id].error === 5);
  const actions = [
    'install Apple Boot Camp drivers (provides MacHALDriver.sys) on an Intel Mac running Windows',
    accessDenied ? 'run MacToFan as administrator (device access was denied)' : 'run MacToFan as administrator',
  ];

  return (
    `No supported SMC driver was found. ` +
    `Checked: ${checked.join('; ')}. ` +
    `To fix this: ${actions.join('; ')}. ` +
    `Note: Apple Silicon Macs do not run Boot Camp.`
  );
}

function detectBackend(probe = {}) {
  const services = probe.services || {};
  const devices = probe.devices || {};
  const checked = [];

  for (const id of BACKEND_ORDER) {
    const meta = BACKENDS[id];
    const svc = services[meta.service] || { exists: false, status: 'NotFound' };
    const dev = devices[id] || { openable: false, error: 0 };
    checked.push({ id, service: meta.service, device: meta.device, svc, dev });

    if (dev.openable) {
      return {
        backend: id,
        needsServiceStart: false,
        checked,
        error: null,
      };
    }

    if (id === 'applesmc' && svc.exists && svc.status !== 'Running') {
      return {
        backend: id,
        needsServiceStart: true,
        checked,
        error: null,
      };
    }
  }

  return {
    backend: null,
    needsServiceStart: false,
    checked,
    error: formatNoBackendError(probe),
  };
}

module.exports = {
  BACKEND_ORDER,
  BACKENDS,
  isWhitelistedWriteKey,
  describeProbeEntry,
  formatNoBackendError,
  detectBackend,
};
