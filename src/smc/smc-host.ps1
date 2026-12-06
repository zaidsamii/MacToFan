# SmcFanRepare - SMC host
# A long-lived helper that talks to an already-installed SMC driver
# (applesmc or Boot Camp MacHALDriver) through DeviceIoControl. It reads one
# JSON request per line from stdin and writes one JSON reply per line to stdout.
#
# It never modifies drivers, service configurations, files or the registry.
# Writes are refused unless the key is a fan target key (F<n>Tg) or FS! .

$ErrorActionPreference = 'Stop'

try {
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    [Console]::InputEncoding  = [Text.Encoding]::UTF8
} catch { }

# The C# helper below is compiled once and kept as a small DLL next to the
# app's settings. Later starts only load it, which is a fraction of the work of
# compiling it again on every launch. Change the version in the file name when
# the C# itself changes, so an old DLL is never reused by mistake.
$asmVersion = 'v3'
$asmPath = Join-Path (Join-Path $env:LOCALAPPDATA 'SmcFanRepare') "SmcFanRepare.Smc.$asmVersion.dll"

if (-not ('SmcFanRepare.Smc' -as [type])) {
$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace SmcFanRepare {
    public static class Smc {
        const uint APPLESMC_READ_KEY   = 0x220000;
        const uint APPLESMC_WRITE_KEY  = 0x220004;
        const uint APPLESMC_KEY_INFO   = 0x220008;
        const uint APPLESMC_KEY_INDEX  = 0x22000c;
        const uint APPLESMC_CAPABILITY = 0x220020;

        const uint MACHAL_READ_KEY     = 0x9C402454;
        const uint MACHAL_WRITE_KEY    = 0x9C402458;
        const uint MACHAL_KEY_INDEX    = 0x9C40245C;
        const uint MACHAL_KEY_INFO     = 0x9C402460;

        const uint GENERIC_READ  = 0x80000000u;
        const uint GENERIC_WRITE = 0x40000000u;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFileW(string name, uint access, uint share,
            IntPtr security, uint creation, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(SafeFileHandle handle, uint code,
            byte[] inBuffer, int inSize, byte[] outBuffer, int outSize,
            out int returned, IntPtr overlapped);

        public static string DevicePath(string backend) {
            if (backend == "applesmc") return @"\\.\APPLESMC";
            if (backend == "machal") return @"\\.\MacHALDriver";
            throw new ArgumentException("unknown backend: " + backend);
        }

        public static SafeFileHandle Open(string backend, bool writable) {
            uint access = writable ? (GENERIC_READ | GENERIC_WRITE) : GENERIC_READ;
            return CreateFileW(DevicePath(backend), access, 0x00000003u,
                IntPtr.Zero, 3u, 0u, IntPtr.Zero);
        }

        public static bool CanOpen(string backend, bool writable, out int errorCode) {
            using (var h = Open(backend, writable)) {
                errorCode = h.IsInvalid ? Marshal.GetLastWin32Error() : 0;
                return !h.IsInvalid;
            }
        }

        public static int LastError() { return Marshal.GetLastWin32Error(); }

        static byte[] Call(SafeFileHandle handle, uint code, byte[] input, int outputSize) {
            byte[] output = new byte[outputSize < 1 ? 1 : outputSize];
            int returned;
            if (!DeviceIoControl(handle, code, input, input == null ? 0 : input.Length,
                    output, outputSize, out returned, IntPtr.Zero)) {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            byte[] result = new byte[returned];
            Array.Copy(output, result, returned);
            return result;
        }

        static byte[] KeyCode(string key) {
            return System.Text.Encoding.ASCII.GetBytes(key.PadRight(4).Substring(0, 4));
        }

        public static byte[] KeyInfo(SafeFileHandle handle, string backend, string key) {
            if (backend == "machal") {
                byte[] input = new byte[5];
                Array.Copy(KeyCode(key), input, 4);
                return Call(handle, MACHAL_KEY_INFO, input, 12);
            }
            return Call(handle, APPLESMC_KEY_INFO, KeyCode(key), 4);
        }

        public static string KeyByIndex(SafeFileHandle handle, string backend, uint index) {
            byte[] idxBytes = BitConverter.GetBytes(index);
            if (backend == "machal") {
                byte[] res = Call(handle, MACHAL_KEY_INDEX, idxBytes, 5);
                return System.Text.Encoding.ASCII.GetString(res, 0, Math.Min(4, res.Length));
            }
            byte[] resA = Call(handle, APPLESMC_KEY_INDEX, idxBytes, 4);
            return System.Text.Encoding.ASCII.GetString(resA, 0, Math.Min(4, resA.Length));
        }

        public static byte[] ReadKey(SafeFileHandle handle, string backend, string key) {
            if (backend == "machal") {
                byte[] info = KeyInfo(handle, backend, key);
                int size = info.Length > 0 ? info[0] : 0;
                if (size < 1 || size > 32) {
                    throw new InvalidOperationException("invalid SMC key size: " + size);
                }
                return Call(handle, MACHAL_READ_KEY, KeyCode(key), size);
            }
            return Call(handle, APPLESMC_READ_KEY, KeyCode(key), 32);
        }

        public static void WriteKey(SafeFileHandle handle, string backend, string key, byte[] data) {
            if (data == null || data.Length < 1 || data.Length > 32) {
                throw new ArgumentException("data length out of range");
            }
            byte[] input = new byte[5 + data.Length];
            Array.Copy(KeyCode(key), input, 4);
            input[4] = (byte)data.Length;
            Array.Copy(data, 0, input, 5, data.Length);
            if (backend == "machal") {
                Call(handle, MACHAL_WRITE_KEY, input, 0);
                return;
            }
            // The applesmc driver refuses a write whose output buffer is empty.
            Call(handle, APPLESMC_WRITE_KEY, input, 8);
        }

        public static bool Capability(SafeFileHandle handle, string backend) {
            if (backend == "machal") return true;
            byte[] r = Call(handle, APPLESMC_CAPABILITY, null, 1);
            return r.Length > 0 && r[0] != 0;
        }
    }
}
'@

$loaded = $false
if (Test-Path -LiteralPath $asmPath) {
    try {
        Add-Type -Path $asmPath -ErrorAction Stop
        $loaded = $true
    } catch {
        $loaded = $false
    }
}

if (-not $loaded) {
    try {
        $folder = Split-Path -Parent $asmPath
        if (-not (Test-Path -LiteralPath $folder)) {
            New-Item -ItemType Directory -Path $folder -Force | Out-Null
        }
        Add-Type -TypeDefinition $source -OutputAssembly $asmPath -ErrorAction Stop
        Add-Type -Path $asmPath -ErrorAction Stop
    } catch {
        # A locked or read-only folder is no reason to stop: keep it in memory.
        Add-Type -TypeDefinition $source -ErrorAction Stop
    }
}
}

$script:device = $null
$script:backend = $null
$script:writable = $false
$script:didWrite = $false
$script:originalTargets = @{}
$script:originalForceMask = $null

function Send-Reply($reply) {
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress -Depth 8))
    [Console]::Out.Flush()
}

function ConvertTo-Hex([byte[]]$bytes) {
    if ($bytes -eq $null -or $bytes.Length -eq 0) { return '' }
    return (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
}

function ConvertFrom-Hex([string]$hex) {
    if ($hex.Length % 2 -ne 0) { throw 'odd hex length' }
    $out = New-Object byte[] ($hex.Length / 2)
    for ($i = 0; $i -lt $out.Length; $i++) {
        $out[$i] = [Convert]::ToByte($hex.Substring($i * 2, 2), 16)
    }
    return $out
}

function Get-ServiceState([string]$name) {
    try {
        $svc = Get-Service -Name $name -ErrorAction Stop
        return @{ exists = $true; status = [string]$svc.Status }
    } catch {
        return @{ exists = $false; status = 'NotFound' }
    }
}

function Open-Backend([string]$backend, [bool]$writable) {
    $handle = [SmcFanRepare.Smc]::Open($backend, $writable)
    if ($handle.IsInvalid) {
        $code = [SmcFanRepare.Smc]::LastError()
        $handle.Dispose()
        return @{ ok = $false; code = $code; path = [SmcFanRepare.Smc]::DevicePath($backend) }
    }
    return @{ ok = $true; handle = $handle; backend = $backend; path = [SmcFanRepare.Smc]::DevicePath($backend) }
}

# Crash path: when the app dies, stdin closes. Before leaving, restore the
# original fan targets and force mask that were saved before the first write.
function Save-OriginalFanState {
    if ($script:device -eq $null -or -not $script:backend) { return }
    for ($i = 0; $i -lt 4; $i++) {
        $k = "F${i}Tg"
        if (-not $script:originalTargets.ContainsKey($k)) {
            try {
                $tg = [SmcFanRepare.Smc]::ReadKey($script:device, $script:backend, $k)
                if ($tg.Length -ge 2) { $script:originalTargets[$k] = @($tg[0], $tg[1]) }
            } catch { }
        }
    }
    if ($null -eq $script:originalForceMask) {
        try {
            $fs = [SmcFanRepare.Smc]::ReadKey($script:device, $script:backend, 'FS! ')
            if ($fs.Length -ge 2) { $script:originalForceMask = @($fs[0], $fs[1]) }
        } catch { }
    }
}

function Restore-AllAuto {
    if ($script:device -eq $null -or -not $script:writable -or -not $script:didWrite -or -not $script:backend) { return }
    foreach ($entry in $script:originalTargets.GetEnumerator()) {
        try {
            [SmcFanRepare.Smc]::WriteKey($script:device, $script:backend, $entry.Key, $entry.Value)
        } catch {
            # A fan that could not be read originally is left alone.
        }
    }
    if ($null -ne $script:originalForceMask) {
        try {
            [SmcFanRepare.Smc]::WriteKey($script:device, $script:backend, 'FS! ', $script:originalForceMask)
        } catch {
            # Some models have no force key; the target writes above still apply.
        }
    }
}

Send-Reply @{ ready = $true; pid = $PID }

$done = $false
while (-not $done) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim().Length -eq 0) { continue }

    $id = 0
    $reply = @{ id = 0; ok = $false; error = 'bad request' }

    try {
        $req = $line | ConvertFrom-Json
        if ($req.id -ne $null) { $id = [int]$req.id }
        $reply = @{ id = $id; ok = $true }

        switch ([string]$req.cmd) {
            'ping' {
                $reply['pong'] = $true
            }
            'probe' {
                $errA = 0
                $errM = 0
                $openA = [SmcFanRepare.Smc]::CanOpen('applesmc', $false, [ref]$errA)
                $openM = [SmcFanRepare.Smc]::CanOpen('machal', $false, [ref]$errM)
                $reply['services'] = @{
                    applesmc = (Get-ServiceState 'applesmc')
                    MacHALDriver = (Get-ServiceState 'MacHALDriver')
                }
                $reply['devices'] = @{
                    applesmc = @{ path = '\\.\APPLESMC'; openable = $openA; error = $errA }
                    machal = @{ path = '\\.\MacHALDriver'; openable = $openM; error = $errM }
                }
            }
            'service' {
                $svc = Get-Service -Name 'applesmc' -ErrorAction Stop
                if ($svc.Status -ne 'Running') {
                    Start-Service -Name 'applesmc' -ErrorAction Stop
                    $svc.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Running,
                        [TimeSpan]::FromSeconds(5))
                }
                $reply['service'] = [string]$svc.Status
            }
            'open' {
                if ($script:device -ne $null) {
                    $script:device.Dispose()
                    $script:device = $null
                }
                $script:backend = $null
                $script:writable = $false

                $requestedBackend = if ($req.backend) { [string]$req.backend } else { 'auto' }
                $wantWrite = [bool]$req.writable
                $candidates = if ($requestedBackend -eq 'auto') { @('applesmc', 'machal') } else { @($requestedBackend) }

                $opened = $null
                $errors = @()
                foreach ($cand in $candidates) {
                    $res = Open-Backend $cand $wantWrite
                    if ($res.ok) {
                        $opened = $res
                        break
                    }
                    $errors += @{ backend = $cand; path = $res.path; code = $res.code }
                }

                if ($null -eq $opened) {
                    $denied = $errors | Where-Object { $_.code -eq 5 } | Select-Object -First 1
                    if ($wantWrite -and $denied) {
                        throw ("Write access to " + $denied.path + " was denied (error 5). Please run MacToFan as administrator to control fan speeds.")
                    }
                    $checked = ($errors | ForEach-Object { "$($_.path) (error $($_.code))" }) -join ', '
                    throw ("No SMC driver was found. Checked: $checked. Install Apple Boot Camp drivers (MacHALDriver) or run as administrator.")
                }

                $script:device = $opened.handle
                $script:backend = $opened.backend
                $script:writable = $wantWrite
                $reply['backend'] = $opened.backend
                $reply['device'] = $opened.path
                $reply['writable'] = $wantWrite
                $reply['capability'] = [bool][SmcFanRepare.Smc]::Capability($opened.handle, $opened.backend)
            }
            'read' {
                if ($script:device -eq $null -or -not $script:backend) { throw 'device not open' }
                $values = @{}
                foreach ($key in @($req.keys)) {
                    $name = [string]$key
                    try {
                        $bytes = [SmcFanRepare.Smc]::ReadKey($script:device, $script:backend, $name)
                        $values[$name] = @{ ok = $true; hex = (ConvertTo-Hex $bytes) }
                    } catch [System.ComponentModel.Win32Exception] {
                        if ($_.Exception.NativeErrorCode -eq 31) {
                            $values[$name] = @{ ok = $false; missing = $true; error = 'key not present' }
                        } else {
                            $values[$name] = @{ ok = $false; error = $_.Exception.Message }
                        }
                    } catch {
                        $values[$name] = @{ ok = $false; error = $_.Exception.Message }
                    }
                }
                $reply['values'] = $values
            }
            'write' {
                if ($script:device -eq $null -or -not $script:backend) { throw 'device not open' }
                if (-not $script:writable) { throw 'refused: device is opened read-only' }
                $key = [string]$req.key
                if ($key -ne 'FS! ' -and $key -notmatch '^F[0-9](Tg|Md)$') {
                    throw 'refused: only fan target, fan mode and force mask keys may be written'
                }
                $hex = [string]$req.hex
                if ($hex -notmatch '^([0-9a-fA-F]{2}){1,32}$') {
                    throw 'refused: bad data'
                }
                $bytes = ConvertFrom-Hex $hex
                if ($key -eq 'FS! ' -and $bytes.Length -ne 2) {
                    throw 'refused: the force mask is two bytes'
                }
                if (-not $script:didWrite) {
                    Save-OriginalFanState
                }
                [SmcFanRepare.Smc]::WriteKey($script:device, $script:backend, $key, $bytes)
                $script:didWrite = $true
                $reply['written'] = $key
            }
            'info' {
                if ($script:device -eq $null -or -not $script:backend) { throw 'device not open' }
                $key = [string]$req.key
                $bytes = [SmcFanRepare.Smc]::KeyInfo($script:device, $script:backend, $key)
                $reply['hex'] = (ConvertTo-Hex $bytes)
                if ($bytes.Length -ge 1) { $reply['size'] = [int]$bytes[0] }
                if ($bytes.Length -ge 8) {
                    $reply['type'] = [System.Text.Encoding]::ASCII.GetString($bytes, 4, 4)
                }
                if ($bytes.Length -ge 9) { $reply['attr'] = [int]$bytes[8] }
            }
            'enumerate' {
                if ($script:device -eq $null -or -not $script:backend) { throw 'device not open' }
                $countBytes = [SmcFanRepare.Smc]::ReadKey($script:device, $script:backend, '#KEY')
                $count = 0
                if ($countBytes.Length -ge 4) {
                    $count = ([uint32]$countBytes[0] -shl 24) -bor ([uint32]$countBytes[1] -shl 16) -bor ([uint32]$countBytes[2] -shl 8) -bor [uint32]$countBytes[3]
                }
                if ($count -gt 4096) { $count = 4096 }
                $items = New-Object System.Collections.Generic.List[object]
                for ([uint32]$idx = 0; $idx -lt $count; $idx++) {
                    try {
                        $k = [SmcFanRepare.Smc]::KeyByIndex($script:device, $script:backend, $idx)
                        if ($k -match '^(F|T|#KEY)') {
                            try {
                                $ib = [SmcFanRepare.Smc]::KeyInfo($script:device, $script:backend, $k)
                                $sz = if ($ib.Length -ge 1) { [int]$ib[0] } else { 0 }
                                $tp = if ($ib.Length -ge 8) { [System.Text.Encoding]::ASCII.GetString($ib, 4, 4) } else { '' }
                                $at = if ($ib.Length -ge 9) { [int]$ib[8] } else { 0 }
                                $items.Add(@{ key = $k; size = $sz; type = $tp; attr = $at })
                            } catch {
                                $items.Add(@{ key = $k; size = 0; type = ''; attr = 0 })
                            }
                        }
                    } catch {
                        # Skip unreadable index entries.
                    }
                }
                $reply['count'] = $count
                $reply['keys'] = $items.ToArray()
            }
            'close' {
                if ($script:device -ne $null) {
                    $script:device.Dispose()
                    $script:device = $null
                }
                $script:backend = $null
                $script:writable = $false
                $reply['closed'] = $true
            }
            'quit' {
                if ($script:device -ne $null) {
                    $script:device.Dispose()
                    $script:device = $null
                }
                $script:backend = $null
                $script:writable = $false
                $reply['bye'] = $true
                $done = $true
            }
            default {
                throw ('unknown command: ' + [string]$req.cmd)
            }
        }
    } catch {
        $reply = @{ id = $id; ok = $false; error = $_.Exception.Message }
    }

    Send-Reply $reply
}

# stdin closed: the app is gone (crash or kill). Give every fan back to Auto.
if ($script:device -ne $null) {
    Restore-AllAuto
    $script:device.Dispose()
    $script:device = $null
}
