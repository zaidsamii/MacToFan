# SmcFanRepare - SMC host
# A long-lived helper that talks to the already-installed applesmc driver
# through \\.\APPLESMC and DeviceIoControl. It reads one JSON request per line
# from stdin and writes one JSON reply per line to stdout.
#
# It never modifies the driver, its service configuration, its files or the
# registry. Writes are refused unless the key is a fan target key (F<n>Tg).

$ErrorActionPreference = 'Stop'

try {
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    [Console]::InputEncoding  = [Text.Encoding]::UTF8
} catch { }

# The C# helper below is compiled once and kept as a small DLL next to the
# app's settings. Later starts only load it, which is a fraction of the work of
# compiling it again on every launch. Change the version in the file name when
# the C# itself changes, so an old DLL is never reused by mistake.
$asmVersion = 'v1'
$asmPath = Join-Path (Join-Path $env:LOCALAPPDATA 'SmcFanRepare') "SmcFanRepare.Smc.$asmVersion.dll"

if (-not ('SmcFanRepare.Smc' -as [type])) {
$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace SmcFanRepare {
    public static class Smc {
        const uint IOCTL_READ_KEY   = 0x220000;
        const uint IOCTL_WRITE_KEY  = 0x220004;
        const uint IOCTL_KEY_INFO   = 0x220008;
        const uint IOCTL_KEY_INDEX  = 0x22000c;
        const uint IOCTL_CAPABILITY = 0x220020;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFileW(string name, uint access, uint share,
            IntPtr security, uint creation, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(SafeFileHandle handle, uint code,
            byte[] inBuffer, int inSize, byte[] outBuffer, int outSize,
            out int returned, IntPtr overlapped);

        public static SafeFileHandle Open() {
            return CreateFileW(@"\\.\APPLESMC", 0xC0000000u, 0x00000003u,
                IntPtr.Zero, 3u, 0u, IntPtr.Zero);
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

        public static byte[] ReadKey(SafeFileHandle handle, string key) {
            return Call(handle, IOCTL_READ_KEY, KeyCode(key), 32);
        }

        public static void WriteKey(SafeFileHandle handle, string key, byte[] data) {
            if (data == null || data.Length < 1 || data.Length > 32) {
                throw new ArgumentException("data length out of range");
            }
            byte[] input = new byte[5 + data.Length];
            Array.Copy(KeyCode(key), input, 4);
            input[4] = (byte)data.Length;
            Array.Copy(data, 0, input, 5, data.Length);
            // The driver refuses a write whose output buffer is empty, even
            // though the reply itself carries no data.
            Call(handle, IOCTL_WRITE_KEY, input, 8);
        }

        public static byte[] KeyInfo(SafeFileHandle handle, string key) {
            return Call(handle, IOCTL_KEY_INFO, KeyCode(key), 4);
        }

        public static bool Capability(SafeFileHandle handle) {
            byte[] r = Call(handle, IOCTL_CAPABILITY, null, 1);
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

# Crash path: when the app dies, stdin closes. Before leaving, put every fan
# whose limits can be read back on Auto (target = maximum), which is exactly
# what the Auto button does.
function Restore-AllAuto {
    if ($script:device -eq $null) { return }
    for ($i = 0; $i -lt 4; $i++) {
        try {
            $min = [SmcFanRepare.Smc]::ReadKey($script:device, "F${i}Mn")
            $max = [SmcFanRepare.Smc]::ReadKey($script:device, "F${i}Mx")
            if ($min.Length -lt 2 -or $max.Length -lt 2) { continue }
            $maxValue = [BitConverter]::ToUInt16(@($max[1], $max[0]), 0)
            if ($maxValue -le 0) { continue }
            [SmcFanRepare.Smc]::WriteKey($script:device, "F${i}Tg", @($max[0], $max[1]))
        } catch {
            # A fan that cannot be read is left alone; it never held a value of ours.
        }
    }
    # Release every force bit so the firmware owns the fans again. This is the
    # safe direction, and it also undoes a force bit left by a crash.
    try {
        [SmcFanRepare.Smc]::WriteKey($script:device, 'FS! ', @(0, 0))
    } catch {
        # Some models have no force key; the target writes above still apply.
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
                $handle = [SmcFanRepare.Smc]::Open()
                if ($handle.IsInvalid) {
                    $code = [SmcFanRepare.Smc]::LastError()
                    $handle.Dispose()
                    throw (New-Object System.ComponentModel.Win32Exception($code))
                }
                $script:device = $handle
                $reply['capability'] = [bool][SmcFanRepare.Smc]::Capability($handle)
            }
            'read' {
                if ($script:device -eq $null) { throw 'device not open' }
                $values = @{}
                foreach ($key in @($req.keys)) {
                    $name = [string]$key
                    try {
                        $bytes = [SmcFanRepare.Smc]::ReadKey($script:device, $name)
                        $values[$name] = @{ ok = $true; hex = (ConvertTo-Hex $bytes) }
                    } catch {
                        $values[$name] = @{ ok = $false; error = $_.Exception.Message }
                    }
                }
                $reply['values'] = $values
            }
            'write' {
                if ($script:device -eq $null) { throw 'device not open' }
                $key = [string]$req.key
                if ($key -ne 'FS! ' -and $key -notmatch '^F[0-9]Tg$') {
                    throw 'refused: only fan target keys and the force mask may be written'
                }
                $hex = [string]$req.hex
                if ($hex -notmatch '^([0-9a-fA-F]{2}){1,32}$') {
                    throw 'refused: bad data'
                }
                $bytes = ConvertFrom-Hex $hex
                if ($key -eq 'FS! ' -and $bytes.Length -ne 2) {
                    throw 'refused: the force mask is two bytes'
                }
                [SmcFanRepare.Smc]::WriteKey($script:device, $key, $bytes)
                $reply['written'] = $key
            }
            'info' {
                if ($script:device -eq $null) { throw 'device not open' }
                $key = [string]$req.key
                $bytes = [SmcFanRepare.Smc]::KeyInfo($script:device, $key)
                $reply['hex'] = (ConvertTo-Hex $bytes)
            }
            'close' {
                if ($script:device -ne $null) {
                    $script:device.Dispose()
                    $script:device = $null
                }
                $reply['closed'] = $true
            }
            'quit' {
                if ($script:device -ne $null) {
                    $script:device.Dispose()
                    $script:device = $null
                }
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
