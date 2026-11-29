'use strict';

// Installs a self-contained copy of SmcFanRepare under
// %LOCALAPPDATA%\Programs\SmcFanRepare and puts shortcuts on the Desktop and
// in the Start Menu. The installed copy does not need this project folder and
// does not use any build tool: the Electron runtime is copied as it is and our
// plain HTML/CSS/JS files go into resources\app.
//
//   node scripts/install-shortcut.js             install (or refresh)
//   node scripts/install-shortcut.js --uninstall remove the app and shortcuts

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildIco } = require('../src/icon');

const APP_FILES = ['main.js', 'preload.js', 'package.json', 'src', 'renderer'];

const pkg = require('../package.json');
const TASK_NAME = 'MacToFan';
const UNINSTALL_REG_PATH = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MacToFan';

function runPowerShell(script) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8' }
  );
}

function registerScheduledTask(exePath, workDir) {
  const escapedExe = exePath.replace(/'/g, "''");
  const escapedDir = workDir.replace(/'/g, "''");
  const psScript = `
$ErrorActionPreference = 'Stop'
$taskName = '${TASK_NAME}'
$exe = '${escapedExe}'
$dir = '${escapedDir}'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$registerBlock = @"
\$ErrorActionPreference = 'Stop'
\$action = New-ScheduledTaskAction -Execute '$exe' -WorkingDirectory '$dir'
\$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
\$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances Parallel
Register-ScheduledTask -TaskName '$taskName' -Action \$action -Principal \$principal -Settings \$settings -Force | Out-Null
"@

if ($isAdmin) {
  Invoke-Expression $registerBlock
  Write-Output 'TASK_OK'
} else {
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($registerBlock))
  $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -Verb RunAs -Wait -PassThru
  if ($proc.ExitCode -eq 0) {
    Write-Output 'TASK_OK'
  } else {
    Write-Output 'TASK_SKIPPED'
  }
}
`;
  try {
    return runPowerShell(psScript).trim() === 'TASK_OK';
  } catch {
    return false;
  }
}

function removeScheduledTask() {
  const psScript = `
$taskName = '${TASK_NAME}'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($isAdmin) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  } else {
    $cmd = "Unregister-ScheduledTask -TaskName '$taskName' -Confirm:\$false -ErrorAction SilentlyContinue"
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($cmd))
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -Verb RunAs -Wait -ErrorAction SilentlyContinue | Out-Null
  }
}
`;
  try {
    runPowerShell(psScript);
  } catch {
    // Ignore if the user cancels UAC or the task was already absent.
  }
}

function createShortcuts(exePath, workDir, icoPath, useTask) {
  const schtasksPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe');
  const targetPath = useTask ? schtasksPath : exePath;
  const args = useTask ? `/Run /TN "${TASK_NAME}"` : '';
  const psScript = `
$shell = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'MacToFan.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'MacToFan.lnk')
)
foreach ($lnkPath in $targets) {
  $lnk = $shell.CreateShortcut($lnkPath)
  $lnk.TargetPath = '${targetPath.replace(/'/g, "''")}'
  $lnk.Arguments = '${args.replace(/'/g, "''")}'
  $lnk.WorkingDirectory = '${workDir.replace(/'/g, "''")}'
  $lnk.IconLocation = '${icoPath.replace(/'/g, "''")}'
  $lnk.WindowStyle = ${useTask ? 7 : 1}
  $lnk.Description = 'MacToFan — fan and temperature monitor for Intel Macs'
  $lnk.Save()
  ${useTask ? '' : `
  $bytes = [System.IO.File]::ReadAllBytes($lnkPath)
  $bytes[0x15] = $bytes[0x15] -bor 0x20
  [System.IO.File]::WriteAllBytes($lnkPath, $bytes)`}
  Write-Output $lnkPath
}
`;
  return runPowerShell(psScript);
}

function writeUninstallScript(installRoot) {
  const uninstallPs1 = path.join(installRoot, 'uninstall.ps1');
  const escapedRoot = installRoot.replace(/'/g, "''");
  const script = `$ErrorActionPreference = 'SilentlyContinue'
$taskName = '${TASK_NAME}'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($isAdmin) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  } else {
    $cmd = "Unregister-ScheduledTask -TaskName '$taskName' -Confirm:\`$false -ErrorAction SilentlyContinue"
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($cmd))
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -Verb RunAs -Wait -ErrorAction SilentlyContinue | Out-Null
  }
}
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'MacToFan.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'MacToFan.lnk')
)
foreach ($lnkPath in $targets) {
  if (Test-Path -LiteralPath $lnkPath) { Remove-Item -LiteralPath $lnkPath -Force }
}
if (Test-Path -LiteralPath '${UNINSTALL_REG_PATH}') {
  Remove-Item -LiteralPath '${UNINSTALL_REG_PATH}' -Recurse -Force
}
Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', "timeout /t 1 /nobreak >nul & rmdir /s /q \`"${escapedRoot}\`"") -WindowStyle Hidden
`;
  fs.writeFileSync(uninstallPs1, script.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), 'utf8');
  return uninstallPs1;
}

function registerUninstallEntry(installRoot, icoPath, uninstallPs1) {
  const escapedRoot = installRoot.replace(/'/g, "''");
  const escapedIco = icoPath.replace(/'/g, "''");
  const escapedPs1 = uninstallPs1.replace(/'/g, "''");
  const version = String(pkg.version || '0.7.0');
  const name = String(pkg.productName || 'MacToFan');
  const psScript = `
$ErrorActionPreference = 'Stop'
$regPath = '${UNINSTALL_REG_PATH}'
New-Item -Path $regPath -Force | Out-Null
$sizeBytes = (Get-ChildItem -LiteralPath '${escapedRoot}' -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
$sizeKb = [int][Math]::Max(1, [Math]::Round(($sizeBytes / 1KB)))
$uninstallCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"${escapedPs1}\`""
New-ItemProperty -Path $regPath -Name 'DisplayName' -Value '${name}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'DisplayVersion' -Value '${version}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'Publisher' -Value '${name}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'DisplayIcon' -Value '${escapedIco}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'InstallLocation' -Value '${escapedRoot}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'UninstallString' -Value $uninstallCmd -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'NoModify' -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'NoRepair' -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'EstimatedSize' -Value $sizeKb -PropertyType DWord -Force | Out-Null
`;
  runPowerShell(psScript);
}

function removeUninstallEntry() {
  runPowerShell(`
if (Test-Path -LiteralPath '${UNINSTALL_REG_PATH}') {
  Remove-Item -LiteralPath '${UNINSTALL_REG_PATH}' -Recurse -Force -ErrorAction SilentlyContinue
}
`);
}

function uninstall(installRoot) {
  removeScheduledTask();
  removeUninstallEntry();
  runPowerShell(`
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'MacToFan.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'MacToFan.lnk')
)
foreach ($lnkPath in $targets) {
  if (Test-Path -LiteralPath $lnkPath) { Remove-Item -LiteralPath $lnkPath -Force }
}
`);
  if (fs.existsSync(installRoot)) {
    fs.rmSync(installRoot, { recursive: true, force: true });
  }
  console.log(`Removed the shortcuts and ${installRoot}`);
}

function install() {
  const root = path.resolve(__dirname, '..');
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  const electronExe = path.join(dist, 'electron.exe');
  if (!fs.existsSync(electronExe)) {
    throw new Error(`Electron executable not found at ${electronExe}. Run npm install first.`);
  }

  const localAppData =
    process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || root, 'AppData', 'Local');
  const installRoot = path.join(localAppData, 'Programs', 'MacToFan');
  const exePath = path.join(installRoot, 'MacToFan.exe');
  const appDir = path.join(installRoot, 'resources', 'app');

  fs.mkdirSync(installRoot, { recursive: true });

  // Copy the runtime, but never the old copy of our app or a stray log.
  fs.cpSync(dist, installRoot, {
    recursive: true,
    force: true,
    dereference: true,
    filter: (source) => {
      const rel = path.relative(dist, source);
      return rel !== 'debug.log' && !rel.startsWith(`resources${path.sep}app`);
    },
  });
  const copiedExe = path.join(installRoot, 'electron.exe');
  if (fs.existsSync(copiedExe)) {
    fs.rmSync(exePath, { force: true });
    fs.renameSync(copiedExe, exePath);
  }

  // Replace the app payload so an upgrade never keeps stale files.
  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(appDir, { recursive: true });
  for (const name of APP_FILES) {
    const from = path.join(root, name);
    const to = path.join(appDir, name);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, to, { recursive: true, force: true });
  }

  const icoPath = path.join(installRoot, 'MacToFan.ico');
  fs.writeFileSync(icoPath, buildIco());

  const uninstallPs1 = writeUninstallScript(installRoot);
  registerUninstallEntry(installRoot, icoPath, uninstallPs1);

  const useTask = registerScheduledTask(exePath, installRoot);
  const output = createShortcuts(exePath, installRoot, icoPath, useTask);

  console.log(`Installed to: ${installRoot}`);
  console.log(`Icon written: ${icoPath}`);
  console.log('Registered in Windows Settings -> Apps -> Installed apps.');
  console.log(`Shortcuts created:\n${output.trim()}`);
  console.log('');
  if (useTask) {
    console.log(`Scheduled Task "${TASK_NAME}" registered with highest privileges.`);
    console.log('Start MacToFan from the Desktop or Start Menu shortcut — no UAC prompt needed.');
  } else {
    console.log('Scheduled Task could not be registered (UAC cancelled or unavailable).');
    console.log('Shortcuts were created with "Run as administrator" enabled.');
  }
}

function main() {
  const localAppData =
    process.env.LOCALAPPDATA ||
    path.join(process.env.USERPROFILE || path.resolve(__dirname, '..'), 'AppData', 'Local');
  const installRoot = path.join(localAppData, 'Programs', 'MacToFan');

  if (process.argv.includes('--uninstall')) {
    uninstall(installRoot);
    return;
  }
  install();
}

main();
