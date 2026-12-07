# MacToFan

Our own fan and temperature monitor and fan controller for Intel Macs running
Windows. Plain HTML, CSS and JavaScript in Electron: no React, no bundler, no
build step and no package that has to be compiled.

The app carries no Apple, Macs Fan Control or Crystal Idea name, code or logo.
The app adapts to the number of fans and sensors your Mac reports.

## Requirements

- An **Intel Mac** running **Windows** via Boot Camp.
- **Boot Camp drivers** installed (`MacHALDriver.sys`, included in Apple Boot Camp Support Software) or an already-installed `applesmc` driver. MacToFan does not bundle or install any third-party drivers.
- **Administrator rights** when changing fan speeds (read-only monitoring and `npm run diagnose` open the driver with read-only access).

## Supported hardware

| Model identifier | Years | Status | Notes |
|---|---|---|---|
| `MacBookPro11,4` | 2015 | Verified control | 2 fans (`fpe2`), `FS!` bitmask mode, tested with `MacHALDriver.sys` `6.200.6.0` |
| Other pre-2018 Intel Macs | 2006–2017 | Untested | Monitoring works; fan control only enabled if keys, types, and mode strategy verify |
| T2-era Intel Macs (`MacBookPro15,*`, `16,*`, `MacBookAir8,*`, `9,*`, `Macmini8,1`, `iMac20,*`, `iMacPro1,1`, `MacPro7,1`) | 2018–2020 | Monitoring only | T2 SMC unlock is not implemented or tested; fan writes are refused |
| Apple Silicon Macs (M1/M2/M3/M4) | 2020+ | Unsupported | Apple Silicon Macs do not run Boot Camp |

## Is your Mac supported?

Run the read-only diagnostic command:

```powershell
npm run diagnose
```

It reports your Mac model, Boot Camp driver version, discovered SMC keys/types, mode strategy, and one of three support tiers:

- **`control-capable`**: fan keys, supported data types (`fpe2`, `flt`, `ui16`, `ui8`), and a known mode strategy (`F<n>Md` or `FS!`) were all discovered. On untested models, the first fan write requires an explicit user action in the UI and read-back verification.
- **`monitoring-only`**: sensors and/or fan RPMs can be read safely, but fan control is disabled (for example on T2-era Macs, unknown key types, or missing mode keys).
- **`unsupported`**: no SMC backend (`applesmc` or `MacHALDriver`) was found.

## Help us test

If you run Windows via Boot Camp on an Intel Mac other than `MacBookPro11,4`, you can help expand the verified table:

1. Run `npm run diagnose` (or click **Copy Diagnose Report** in the tray menu). It is strictly read-only and contains no usernames or personal paths.
2. Open an issue using the **Add / report a Mac model** template and paste the report.

## Start it

```powershell
npm install          # once
npm start            # the real fan chip (auto-detects applesmc, then MacHALDriver)
npm run sim          # a pretend fan chip, safe on any machine
npm run diagnose     # read-only hardware diagnostic report (never writes)
```

If no supported SMC driver is found or write access is denied, the app opens in monitoring-only mode, explains what was checked, and never writes a fan value.

## Check it

```powershell
npm run selfcheck
```

Drives the whole app against the simulated chip, writes the report, the start
time, the memory use and one screenshot per error to `checks\`, then closes.

## Pack it

```powershell
npm run pack         # dist\MacToFan-<version>-win-x64\ and its .zip
npm run pack:quick   # same folder, no zip
```

`scripts/package.js` copies the installed Electron runtime as it is, puts our
files into `resources\app`, renames the executable, stamps our own icon and
version into it and zips the folder. The result needs no installer and no
Node.js on the target machine; `Install shortcuts.cmd` inside it puts the app on
the Desktop and in the Start Menu with administrator rights.

## Layout

| Path | What it is |
|---|---|
| `main.js` | app window, tray, presets, settings, shutdown safety |
| `preload.js` | the small bridge the pages may use |
| `src\engine.js` | polling, fan modes, Auto restore |
| `src\safety.js` | limits, clamping, heat rule, curve |
| `src\smc\` | hardware link, PowerShell chip host, simulator |
| `src\selfcheck.js` | the end-to-end check against the simulator |
| `renderer\` | the two windows, plain HTML/CSS/JS |
| `scripts\` | shortcut installer, packager, probe, hardware test |

## Safety

> **Use at your own risk.** Controlling hardware fans overrides firmware cooling behavior. Although MacToFan enforces strict safety limits, you are responsible for monitoring your system temperatures.

- Only whitelisted fan keys (`F<n>Tg` and `FS! `) may be written; all other SMC keys are read-only.
- Fan targets are read-verified before writing and clamped to the hardware `min`/`max` RPM range.
- A sensor that stops answering puts its fan back on Auto.
- Above 90 °C every fan goes to full speed and manual changes are refused.
- Auto is restored when the app closes, on suspend, on backend errors, and on crash/cleanup paths.

The app is never started on its own: it runs only when you open it. "Start with
Windows" is off by default and can be switched on in Preferences.

Settings, presets and the safety log are kept in `%APPDATA%\SmcFanRepare`, never
in this folder.

## Troubleshooting

Run the read-only diagnostic command (or click **Copy Diagnose Report** in the tray menu):

```powershell
npm run diagnose
```

It prints your Windows version, Mac model, driver file versions, detected services/devices, chosen backend, `#KEY` count, `FNum`, fan RPMs, and temperatures without writing anything to the hardware.

- **No SMC driver found:** Install Apple Boot Camp Support Software for your Mac model so `MacHALDriver.sys` is installed and running.
- **Access denied when changing fan speed:** Run MacToFan as Administrator.
- **Reporting an issue:** Open a GitHub issue and paste the full output of `npm run diagnose`.
