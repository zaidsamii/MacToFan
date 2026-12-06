'use strict';

const { execFile } = require('node:child_process');
const os = require('node:os');
const { HardwareLink } = require('./smc/hardware-link');
const { BACKEND_ORDER, BACKENDS, detectBackend } = require('./smc/backends');
const { FAN_LIMIT, SENSOR_TABLE, fanKeys, decodeFan, decodeTemp } = require('./smc/keys');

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

function decodeUint32BE(hex) {
  if (typeof hex !== 'string' || hex.length < 8) return null;
  const buf = Buffer.from(hex, 'hex');
  if (buf.length < 4) return null;
  return buf.readUInt32BE(0);
}

function decodeUint8(hex) {
  if (typeof hex !== 'string' || hex.length < 2) return null;
  const buf = Buffer.from(hex, 'hex');
  if (buf.length < 1) return null;
  return buf.readUInt8(0);
}

async function runDiagnose() {
  const lines = [];
  lines.push('=== MacToFan Diagnose Report ===');
  lines.push('Mode: READ-ONLY, nothing was written');

  const sys = await getSystemInfo();
  const osInfo = sys.os || {};
  const csInfo = sys.cs || {};
  const winVer = osInfo.Caption
    ? `${osInfo.Caption} (${osInfo.Version || os.release()}, build ${osInfo.BuildNumber || '?'})`
    : `Windows ${os.release()}`;
  const macModel = csInfo.Model
    ? `${csInfo.Manufacturer || ''} ${csInfo.Model}${csInfo.SystemFamily ? ` (${csInfo.SystemFamily})` : ''}`.trim()
    : 'Unknown';

  lines.push(`Windows: ${winVer}`);
  lines.push(`Mac model: ${macModel}`);

  const drivers = Array.isArray(sys.drivers) ? sys.drivers : [];
  if (drivers.length === 0) {
    lines.push('Drivers in System32\\drivers: none (MacHALDriver.sys / applesmc.sys not found)');
  } else {
    for (const d of drivers) {
      lines.push(`Driver: ${d.name} (FileVersion ${d.fileVersion || '?'}, ProductVersion ${d.productVersion || '?'})`);
    }
  }

  const link = new HardwareLink({ readOnly: true });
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

    const keys = ['#KEY', 'FNum', 'FS! '];
    for (let i = 0; i < FAN_LIMIT; i++) keys.push(...Object.values(fanKeys(i)));
    for (const s of SENSOR_TABLE) keys.push(s.key);

    const values = await link.read(keys);
    const keyCount = decodeUint32BE(values['#KEY']?.hex);
    const fanCount = decodeUint8(values.FNum?.hex);
    lines.push(`SMC #KEY count: ${keyCount != null ? keyCount : 'unavailable'}`);
    lines.push(`SMC FNum: ${fanCount != null ? fanCount : 'unavailable'}`);
    if (values['FS! ']?.ok) {
      lines.push(`SMC FS! : 0x${values['FS! '].hex}`);
    }

    lines.push('Fans:');
    let anyFan = false;
    for (let i = 0; i < FAN_LIMIT; i++) {
      const k = fanKeys(i);
      const ac = decodeFan(values[k.actual]?.hex);
      const mn = decodeFan(values[k.min]?.hex);
      const mx = decodeFan(values[k.max]?.hex);
      const tg = decodeFan(values[k.target]?.hex);
      if (ac == null && mn == null && mx == null && tg == null) continue;
      anyFan = true;
      lines.push(
        `  Fan ${i}: Ac=${ac != null ? Math.round(ac) : '?'} RPM, ` +
          `Mn=${mn != null ? Math.round(mn) : '?'} RPM, ` +
          `Mx=${mx != null ? Math.round(mx) : '?'} RPM, ` +
          `Tg=${tg != null ? Math.round(tg) : '?'} RPM`
      );
    }
    if (!anyFan) {
      lines.push('  none answered (newer Macs such as T2 models may require an extra unlock step not yet implemented)');
    }

    lines.push('Temperatures:');
    let anyTemp = false;
    for (const s of SENSOR_TABLE) {
      const val = decodeTemp(values[s.key]?.hex);
      if (val == null) continue;
      anyTemp = true;
      lines.push(`  ${s.key} (${s.name}): ${val.toFixed(1)} C`);
    }
    if (!anyTemp) {
      lines.push('  none answered');
    }
  } catch (err) {
    lines.push(`Chosen backend: none`);
    lines.push(`Error: ${err.message}`);
  } finally {
    await link.stop().catch(() => {});
  }

  lines.push('=== End Diagnose Report ===');
  return lines.join('\n');
}

module.exports = { runDiagnose };
