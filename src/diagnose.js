'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HardwareLink } = require('./smc/hardware-link');
const { BACKEND_ORDER, BACKENDS, detectBackend } = require('./smc/backends');
const {
  FAN_LIMIT,
  SENSOR_TABLE,
  fanKeys,
  decodeFanByType,
  decodeTempByType,
  decodeValue,
} = require('./smc/keys');
const { discoverSmcTable } = require('./smc/discovery');
const { selectModeStrategy } = require('./smc/strategies');
const { computeCapabilityTier, getModelProfile, isT2Model } = require('./smc/models');

function execPowerShellJson(script) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 6000 },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch {
          resolve(null);
        }
      }
    );
  });
}

async function getSystemInfo() {
  const ps = [
    '$os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber;',
    '$cs = Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer, Model, SystemFamily;',
    '$drv = @();',
    'foreach ($n in @("MacHALDriver.sys", "applesmc.sys")) {',
    '  $p = Join-Path $env:SystemRoot "System32\\drivers\\$n";',
    '  if (Test-Path $p) {',
    '    $vi = (Get-Item $p).VersionInfo;',
    '    $drv += @{ name = $n; fileVersion = $vi.FileVersion; productVersion = $vi.ProductVersion };',
    '  }',
    '};',
    '@{ os = $os; cs = $cs; drivers = $drv } | ConvertTo-Json -Compress -Depth 4',
  ].join(' ');
  return (await execPowerShellJson(ps)) || {};
}

async function runDiagnose(options = {}) {
  const requestedBackend = options.backend || 'auto';
  const lines = [];
  lines.push('=== MacToFan Diagnose Report ===');
  lines.push('Mode: READ-ONLY, nothing was written');

  const sys = await getSystemInfo();
  const osInfo = sys.os || {};
  const csInfo = sys.cs || {};
  const modelId = csInfo.Model ? String(csInfo.Model).trim() : '';
  const winVer = osInfo.Caption
    ? `${osInfo.Caption} (${osInfo.Version || os.release()}, build ${osInfo.BuildNumber || '?'})`
    : `Windows ${os.release()}`;
  const macModel = modelId
    ? `${csInfo.Manufacturer || ''} ${modelId}${csInfo.SystemFamily ? ` (${csInfo.SystemFamily})` : ''}`.trim()
    : 'Unknown';

  const profile = getModelProfile(modelId);
  lines.push(`Windows: ${winVer}`);
  lines.push(`Mac model: ${macModel}`);
  lines.push(`Model profile: ${profile.status} (${profile.notes})`);
  if (isT2Model(modelId)) {
    lines.push('T2 notice: T2-era Macs (2018+) are not implemented or tested for fan control; runs in monitoring mode.');
  }

  const drivers = Array.isArray(sys.drivers) ? sys.drivers : [];
  if (drivers.length === 0) {
    lines.push('Drivers in System32\\drivers: none (MacHALDriver.sys / applesmc.sys not found)');
  } else {
    for (const d of drivers) {
      lines.push(`Driver: ${d.name} (FileVersion ${d.fileVersion || '?'}, ProductVersion ${d.productVersion || '?'})`);
    }
  }

  const link = new HardwareLink({ readOnly: true, backend: requestedBackend });
  try {
    await link.start();
    const probe = link.probeInfo || {};
    const detection = detectBackend(probe);

    lines.push('Services:');
    for (const id of BACKEND_ORDER) {
      const meta = BACKENDS[id];
      const svc = probe.services && probe.services[meta.service];
      lines.push(`  ${meta.service}: ${svc && svc.exists ? svc.status : 'NotFound'}`);
    }
    lines.push('Devices:');
    for (const id of BACKEND_ORDER) {
      const meta = BACKENDS[id];
      const dev = probe.devices && probe.devices[id];
      const status = dev && dev.openable ? 'openable' : `not openable (error ${dev ? dev.error : '?'})`;
      lines.push(`  ${meta.device}: ${status}`);
    }
    lines.push(`Chosen backend: ${link.backend} (${link.device || BACKENDS[link.backend]?.device || '?'})`);
    if (!detection.backend) {
      lines.push(`Detection note: ${detection.error}`);
    }

    const enumRes = await link.enumerate().catch(() => ({ count: null, keys: [] }));
    const fnumEarly = await link.read(['FNum', 'FS! ', '#KEY']);
    const fnumVal = decodeValue(fnumEarly.FNum?.hex, 'ui8');
    const keyCount = enumRes.count != null ? enumRes.count : decodeValue(fnumEarly['#KEY']?.hex, 'ui32');
    const table = discoverSmcTable(enumRes.keys || [], fnumVal);
    const strategy = table.fans.length > 0
      ? selectModeStrategy(table)
      : fnumEarly['FS! ']?.ok
        ? 'force-mask'
        : 'none';

    const readKeys = new Set(['FS! ']);
    const fanSlots = table.fans.length > 0
      ? table.fans
      : Array.from({ length: FAN_LIMIT }, (_, i) => ({ index: i, keys: fanKeys(i), types: {} }));
    for (const f of fanSlots) {
      for (const k of Object.values(f.keys)) readKeys.add(k);
    }
    const tempSpecs = table.temperatures.length > 0 ? table.temperatures : SENSOR_TABLE;
    for (const t of tempSpecs) readKeys.add(t.key);

    const values = await link.read(Array.from(readKeys));
    const discoveredFans = [];
    for (const f of fanSlots) {
      const types = f.types || {};
      const ac = decodeFanByType(values[f.keys.actual]?.hex, types.actual || 'fpe2');
      const mn = decodeFanByType(values[f.keys.min]?.hex, types.min || 'fpe2');
      const mx = decodeFanByType(values[f.keys.max]?.hex, types.max || 'fpe2');
      const tg = decodeFanByType(values[f.keys.target]?.hex, types.target || 'fpe2');
      if (ac == null && mn == null && mx == null && tg == null) continue;
      discoveredFans.push({
        index: f.index,
        types,
        targetType: types.target || 'fpe2',
        writable: mn != null && mx != null && tg != null,
        ac,
        mn,
        mx,
        tg,
      });
    }

    const tierResult = computeCapabilityTier({
      backend: link.backend,
      fans: discoveredFans,
      strategy,
      model: modelId,
    });

    lines.push(`SMC #KEY count: ${keyCount != null ? keyCount : 'unavailable'}`);
    lines.push(`SMC enumerated keys (F/T/#KEY): ${Array.isArray(enumRes.keys) ? enumRes.keys.length : 0}`);
    lines.push(`SMC FNum / discovered fans: ${fnumVal != null ? fnumVal : '?'} / ${discoveredFans.length}`);
    lines.push(`Mode strategy: ${strategy}`);
    lines.push(`Support tier: ${tierResult.tier}`);
    if (tierResult.reasons.length > 0) {
      lines.push(`Tier reasons: ${tierResult.reasons.join(' | ')}`);
    }
    try {
      const appData = process.env.APPDATA;
      if (appData) {
        const raw = fs.readFileSync(path.join(appData, 'SmcFanRepare', 'settings.json'), 'utf8');
        const saved = JSON.parse(raw);
        if (saved && saved.selfTest && saved.selfTest.status) {
          const st = saved.selfTest;
          lines.push(`Last self-test: ${st.status} (${st.tier || '?'})${st.reason ? ` - ${st.reason}` : ''}`);
        }
      }
    } catch {
      // No saved self-test result yet.
    }
    if (fnumEarly['FS! ']?.ok) {
      lines.push(`SMC FS! : 0x${fnumEarly['FS! '].hex}`);
    }

    lines.push('Fans:');
    if (discoveredFans.length === 0) {
      lines.push('  none answered');
    } else {
      for (const f of discoveredFans) {
        const t = f.types || {};
        lines.push(
          `  Fan ${f.index} [Ac:${t.actual || '?'} Mn:${t.min || '?'} Mx:${t.max || '?'} Tg:${t.target || '?'}${t.mode ? ` Md:${t.mode}` : ''}]: ` +
            `Ac=${f.ac != null ? Math.round(f.ac) : '?'} Mn=${f.mn != null ? Math.round(f.mn) : '?'} ` +
            `Mx=${f.mx != null ? Math.round(f.mx) : '?'} Tg=${f.tg != null ? Math.round(f.tg) : '?'} RPM`
        );
      }
    }

    lines.push('Temperatures:');
    let anyTemp = false;
    for (const s of tempSpecs) {
      const val = decodeTempByType(values[s.key]?.hex, s.type || 'sp78');
      if (val == null) continue;
      anyTemp = true;
      lines.push(`  ${s.key} [${s.type || 'sp78'}] (${s.name}): ${val.toFixed(1)} C`);
    }
    if (!anyTemp) {
      lines.push('  none answered');
    }
  } catch (err) {
    lines.push('Chosen backend: none');
    lines.push('Support tier: unsupported');
    lines.push(`Error: ${err.message}`);
  } finally {
    await link.stop().catch(() => {});
  }

  lines.push('=== End Diagnose Report ===');
  return lines.join('\n');
}

module.exports = { runDiagnose };
