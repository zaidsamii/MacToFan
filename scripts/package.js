'use strict';

// Packages SmcFanRepare into a ready-to-run Windows build.
//
//   node scripts/package.js                 build dist\SmcFanRepare-<version>-win-x64
//   node scripts/package.js --no-zip        skip the .zip (faster while trying things)
//
// No bundler and no build step: the Electron runtime that is already installed
// is copied as it is, our own plain HTML/CSS/JS files go into resources\app,
// the executable is renamed and carries our own icon and version, and the
// whole folder is zipped for download. The result needs no installer and no
// Node.js on the target machine.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { buildIco } = require('../src/icon');

const ROOT = path.resolve(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const APP_NAME = pkg.productName || 'MacToFan';
const VERSION = pkg.version;
const EXE_NAME = `${APP_NAME}.exe`;
const ICO_NAME = `${APP_NAME}.ico`;

const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const DIST_ROOT = path.join(ROOT, 'dist');
const FOLDER_NAME = `${APP_NAME}-${VERSION}-win-x64`;
const TARGET = path.join(DIST_ROOT, FOLDER_NAME);
const ZIP_PATH = path.join(DIST_ROOT, `${FOLDER_NAME}.zip`);

// Everything the app needs at run time, and nothing else.
const APP_FILES = ['main.js', 'preload.js', 'src', 'renderer'];

function say(message) {
  console.log(`[package] ${message}`);
}

function powershell(script) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8' }
  );
}

function checkRuntime() {
  const exe = path.join(ELECTRON_DIST, 'electron.exe');
  if (!fs.existsSync(exe)) {
    throw new Error(`Electron was not found at ${exe}. Run npm install first.`);
  }
  for (const name of APP_FILES) {
    if (!fs.existsSync(path.join(ROOT, name))) {
      throw new Error(`The app file ${name} is missing.`);
    }
  }
}

function freshTarget() {
  fs.rmSync(TARGET, { recursive: true, force: true });
  fs.rmSync(ZIP_PATH, { force: true });
  fs.mkdirSync(TARGET, { recursive: true });
}

function copyRuntime() {
  fs.cpSync(ELECTRON_DIST, TARGET, {
    recursive: true,
    force: true,
    dereference: true,
    filter: (source) => {
      const rel = path.relative(ELECTRON_DIST, source);
      // A leftover log from a dev run, and any app this runtime may have had.
      if (rel === 'debug.log') return false;
      if (rel === 'resources' || rel.startsWith(`resources${path.sep}`)) {
        return !rel.startsWith(`resources${path.sep}app`);
      }
      return true;
    },
  });

  const copiedExe = path.join(TARGET, 'electron.exe');
  const finalExe = path.join(TARGET, EXE_NAME);
  fs.rmSync(finalExe, { force: true });
  fs.renameSync(copiedExe, finalExe);
}

function copyApp() {
  const appDir = path.join(TARGET, 'resources', 'app');
  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(appDir, { recursive: true });

  for (const name of APP_FILES) {
    fs.cpSync(path.join(ROOT, name), path.join(appDir, name), { recursive: true, force: true });
  }

  // Only what Electron itself reads; the dev dependencies and scripts of this
  // project have no business in a shipped copy.
  const shipped = {
    name: pkg.name,
    productName: APP_NAME,
    version: VERSION,
    description: pkg.description,
    main: pkg.main,
    author: pkg.author,
    license: pkg.license,
    private: true,
  };
  fs.writeFileSync(path.join(appDir, 'package.json'), `${JSON.stringify(shipped, null, 2)}\n`, 'utf8');
  return appDir;
}

function writeIcon() {
  const ico = buildIco();
  fs.writeFileSync(path.join(TARGET, ICO_NAME), ico);
  return path.join(TARGET, ICO_NAME);
}

// Our own icon and our own version text inside the executable, so Windows shows
// the app and not the runtime it was built on.
function stampExe(icoPath) {
  const exe = path.join(TARGET, EXE_NAME);
  const candidates = ['rcedit-x64.exe', 'rcedit.exe'].map((name) =>
    path.join(ROOT, 'node_modules', 'rcedit', 'bin', name)
  );
  const rcedit = candidates.find((candidate) => fs.existsSync(candidate));
  if (!rcedit) {
    say('rcedit is not installed: the executable keeps the runtime icon (the shortcut still shows ours).');
    return false;
  }

  const args = [
    exe,
    '--set-icon', icoPath,
    '--set-file-version', VERSION.includes('.') ? `${VERSION}.0`.split('.').slice(0, 4).join('.') : '1.0.0.0',
    '--set-product-version', VERSION,
    '--set-version-string', 'ProductName', APP_NAME,
    '--set-version-string', 'FileDescription', `${APP_NAME} — fan and temperature control for Intel Macs`,
    '--set-version-string', 'CompanyName', APP_NAME,
    '--set-version-string', 'LegalCopyright', `Copyright © ${new Date().getFullYear()} ${APP_NAME}`,
    '--set-version-string', 'OriginalFilename', EXE_NAME,
    '--set-version-string', 'InternalName', APP_NAME,
  ];
  try {
    execFileSync(rcedit, args, { stdio: 'pipe' });
    say(`stamped ${EXE_NAME} with our icon and version ${VERSION}`);
    return true;
  } catch (err) {
    const detail = (err.stderr || err.message || '').toString().trim();
    say(`the executable could not be stamped (${detail}); the shortcut still shows our icon.`);
    return false;
  }
}

const README = `MacToFan ${VERSION}
Fan and temperature monitor and fan controller for Intel Macs running Windows.
This is our own program: no Apple, Macs Fan Control or Crystal Idea code, name or logo.

WHAT THIS FOLDER IS
  A complete, portable copy of the app. Nothing has to be installed and Node.js
  is not needed. The folder can be moved anywhere, for example to
  C:\\Program Files\\MacToFan or to a USB stick.

HOW TO START
  1. Run "Install shortcuts.cmd" once. It puts MacToFan on the Desktop and in
     the Start Menu and asks Windows for administrator rights.
  2. Start the app from the shortcut.
  You can also start ${EXE_NAME} directly, but then Windows does not raise the
  administrator prompt, the fan chip stays closed and the app can only monitor.

WHY ADMINISTRATOR RIGHTS
  On a Mac with Boot Camp the fan chip is reached through the "applesmc" driver.
  Windows only lets an elevated program open it. Without that the app says so,
  shows no invented numbers and never writes a fan value.

SAFETY
  - A fan is never told to go below its minimum or above its maximum.
  - If a sensor stops answering, its fan goes back to Auto.
  - Above 90 C every fan is pushed to full speed and manual changes are refused.
  - Auto is restored when the app closes, even after a crash.

WHERE YOUR DATA IS
  Settings, presets and the safety log live in
  %APPDATA%\\SmcFanRepare  (outside this folder, so an update keeps them).
  The general log is in %TEMP%\\smcfanrepare\\main.log.

SELF-CHECK (NO HARDWARE NEEDED)
  ${EXE_NAME} --simulate --selfcheck
  Runs the whole app against a pretend fan chip, writes the report to
  %TEMP%\\smcfanrepare-checks and closes itself.

UNINSTALL
  Run "Remove shortcuts.cmd", then delete this folder. If you want the settings
  gone as well, delete %APPDATA%\\SmcFanRepare.

FIRST START FROM A DOWNLOAD
  Windows may warn that the file came from the internet. The build is not code
  signed, so choose "More info" and then "Run anyway".
`;

const INSTALL_SHORTCUTS_PS1 = `# Registers an elevated Scheduled Task for ${APP_NAME} (once) and puts
# shortcuts on the Desktop and in the Start Menu so it starts without a UAC prompt.
$ErrorActionPreference = 'Stop'

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $dir '${EXE_NAME}'
$ico = Join-Path $dir '${ICO_NAME}'
$taskName = '${APP_NAME}'

if (-not (Test-Path -LiteralPath $exe)) {
    throw "Start this from the folder that holds ${EXE_NAME}."
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$useTask = $false

$registerBlock = @"
\`$ErrorActionPreference = 'Stop'
\`$action = New-ScheduledTaskAction -Execute '$($exe.Replace("'", "''"))' -WorkingDirectory '$($dir.Replace("'", "''"))'
\`$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
\`$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances Parallel
Register-ScheduledTask -TaskName '$taskName' -Action \`$action -Principal \`$principal -Settings \`$settings -Force | Out-Null
"@

if ($isAdmin) {
    Invoke-Expression $registerBlock
    $useTask = $true
} else {
    try {
        $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($registerBlock))
        $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -Verb RunAs -Wait -PassThru
        if ($proc.ExitCode -eq 0) {
            $useTask = $true
        }
    } catch {
        $useTask = $false
    }
}

$shell = New-Object -ComObject WScript.Shell
$targets = @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) '${APP_NAME}.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) '${APP_NAME}.lnk')
)

$schtasks = Join-Path $env:SystemRoot 'System32\\schtasks.exe'

foreach ($lnkPath in $targets) {
    $lnk = $shell.CreateShortcut($lnkPath)
    if ($useTask) {
        $lnk.TargetPath = $schtasks
        $lnk.Arguments = "/Run /TN \`"$taskName\`""
        $lnk.WindowStyle = 7
    } else {
        $lnk.TargetPath = $exe
        $lnk.Arguments = ''
        $lnk.WindowStyle = 1
    }
    $lnk.WorkingDirectory = $dir
    $lnk.IconLocation = "$ico,0"
    $lnk.Description = '${APP_NAME} - fan and temperature control for Intel Macs'
    $lnk.Save()

    if (-not $useTask) {
        # Fallback: set the "Run as administrator" flag directly on the shortcut.
        $bytes = [System.IO.File]::ReadAllBytes($lnkPath)
        $bytes[0x15] = $bytes[0x15] -bor 0x20
        [System.IO.File]::WriteAllBytes($lnkPath, $bytes)
        Write-Output "Created $lnkPath (administrator prompt)"
    } else {
        Write-Output "Created $lnkPath (Scheduled Task, no UAC prompt)"
    }
}

# Register in Windows Settings -> Apps -> Installed apps (per-user).
$regPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP_NAME}'
$removeScript = Join-Path $dir 'Remove shortcuts.ps1'
$sizeBytes = (Get-ChildItem -LiteralPath $dir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
$sizeKb = [int][Math]::Max(1, [Math]::Round(($sizeBytes / 1KB)))
$uninstallCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \`"$removeScript\`""
New-Item -Path $regPath -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'DisplayName' -Value '${APP_NAME}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'DisplayVersion' -Value '${VERSION}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'Publisher' -Value '${APP_NAME}' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'DisplayIcon' -Value $ico -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'InstallLocation' -Value $dir -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'UninstallString' -Value $uninstallCmd -PropertyType String -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'NoModify' -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'NoRepair' -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $regPath -Name 'EstimatedSize' -Value $sizeKb -PropertyType DWord -Force | Out-Null
Write-Output 'Registered in Windows Settings -> Apps -> Installed apps'
`;

const INSTALL_SHORTCUTS_CMD = `@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install shortcuts.ps1"
echo.
echo Start ${APP_NAME} from the Desktop or the Start Menu.
pause
`;

const REMOVE_SHORTCUTS_PS1 = `# Removes the ${APP_NAME} Scheduled Task and shortcuts. The app folder itself is left alone.
$ErrorActionPreference = 'Stop'

$taskName = '${APP_NAME}'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($isAdmin) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
        Write-Output "Removed Scheduled Task $taskName"
    } else {
        try {
            $cmd = "Unregister-ScheduledTask -TaskName '$taskName' -Confirm:\`$false -ErrorAction SilentlyContinue"
            $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($cmd))
            Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -Verb RunAs -Wait -ErrorAction SilentlyContinue | Out-Null
            Write-Output "Removed Scheduled Task $taskName"
        } catch {
            Write-Output "Could not remove Scheduled Task $taskName (admin needed)"
        }
    }
}

$targets = @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) '${APP_NAME}.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) '${APP_NAME}.lnk')
)

foreach ($lnkPath in $targets) {
    if (Test-Path -LiteralPath $lnkPath) {
        Remove-Item -LiteralPath $lnkPath -Force
        Write-Output "Removed $lnkPath"
    }
}

$regPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP_NAME}'
if (Test-Path -LiteralPath $regPath) {
    Remove-Item -LiteralPath $regPath -Recurse -Force
    Write-Output 'Removed Windows Installed apps entry'
}
`;

const REMOVE_SHORTCUTS_CMD = `@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Remove shortcuts.ps1"
echo.
echo You can now delete this folder.
pause
`;

// Windows reads .cmd files line by line, and a line that ends in a bare LF is
// not the end of a line there: the file is then parsed as one long command and
// the same script can run many times. Every text file we ship therefore ends
// its lines with CR LF, and the check below refuses to build if one does not.
function writeText(name, text) {
  const body = text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  fs.writeFileSync(path.join(TARGET, name), body, 'utf8');
  return body;
}

function checkLineEndings() {
  for (const name of fs.readdirSync(TARGET)) {
    if (!/\.(cmd|ps1|txt)$/i.test(name)) continue;
    const bytes = fs.readFileSync(path.join(TARGET, name));
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] === 10 && (i === 0 || bytes[i - 1] !== 13)) {
        throw new Error(`${name} has a bare LF at byte ${i}; Windows would misread it.`);
      }
    }
  }
}

function writeDocs() {
  writeText('README.txt', README);
  writeText('Install shortcuts.ps1', INSTALL_SHORTCUTS_PS1);
  writeText('Install shortcuts.cmd', INSTALL_SHORTCUTS_CMD);
  writeText('Remove shortcuts.ps1', REMOVE_SHORTCUTS_PS1);
  writeText('Remove shortcuts.cmd', REMOVE_SHORTCUTS_CMD);
  checkLineEndings();
}

function makeZip() {
  const script = `
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory('${TARGET.replace(/'/g, "''")}', '${ZIP_PATH.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $true)
`;
  powershell(script);
  if (!fs.existsSync(ZIP_PATH)) throw new Error('The zip was not created.');
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function writeChecksums(stamped) {
  const lines = [
    `MacToFan ${VERSION}`,
    `built ${new Date().toISOString()}`,
    `executable icon and version: ${stamped ? 'ours' : 'runtime default'}`,
    '',
    `${sha256(ZIP_PATH)}  ${path.basename(ZIP_PATH)}`,
    `${sha256(path.join(TARGET, EXE_NAME))}  ${EXE_NAME}`,
  ];
  fs.writeFileSync(path.join(DIST_ROOT, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8');
}

function main() {
  const wantZip = !process.argv.includes('--no-zip');

  say(`packing ${APP_NAME} ${VERSION}`);
  checkRuntime();
  freshTarget();
  copyRuntime();
  copyApp();
  const ico = writeIcon();
  const stamped = stampExe(ico);
  writeDocs();

  const exeBytes = fs.statSync(path.join(TARGET, EXE_NAME)).size;
  say(`folder ready: ${TARGET} (${(exeBytes / 1024 / 1024).toFixed(1)} MB executable)`);

  if (wantZip) {
    say('zipping (this takes a moment)...');
    makeZip();
    const size = fs.statSync(ZIP_PATH).size;
    say(`zip ready: ${ZIP_PATH} (${(size / 1024 / 1024).toFixed(1)} MB)`);
    writeChecksums(stamped);
  }

  say('done');
}

main();
