# SmcFanRepare — Feature & Verification Checklist

Status against `SPEC.md` (Part 0, items 1–38) and `features.md`.

| # | Feature | Status | Verified via |
|---|---|---|---|
| 1 | App identity: own name, icon, version in title bar | [x] | `selfcheck.js` (steps 1–2) |
| 2 | Fixed-size main window (740×310), min/close work, max disabled | [x] | `selfcheck.js` (step 1) |
| 3 | Top row: Active preset, dropdown, gear menu, Temperature sensors label | [x] | `selfcheck.js` (step 11) |
| 4 | Fan table with Fan / Min/Current/Max RPM / Control columns | [x] | `selfcheck.js` (step 4) |
| 5 | Fan row contents: name, 3 RPM numbers (current bold), Auto & Custom, blue active highlight | [x] | `selfcheck.js` (step 4), `styles.css` |
| 6 | Custom button label: `Custom...`, `Based on <sensor>`, `Constant <rpm> RPM` | [x] | `selfcheck.js` (steps 5–7) |
| 7 | Clicking Custom opens fan-control dialog | [x] | `selfcheck.js` (step 5) |
| 8 | Alternating row shading in tables | [x] | `styles.css` |
| 9 | Sensor table with Sensor / Value °C (°F) and vertical scrollbar | [x] | `selfcheck.js` (steps 4, 27) |
| 10 | Sensor-type icons (Wi-Fi, chip, GPU, battery, thermometer) | [x] | `selfcheck.js` (step 5) |
| 11 | Live updates every 1–2 seconds without freezing UI | [x] | `selfcheck.js` (steps 3, 31) |
| 12 | Fan control dialog | [x] | `selfcheck.js` (step 5) |
| 13 | Constant RPM radio with RPM field & slider | [x] | `selfcheck.js` (step 6) |
| 14 | Sensor-based radio with sensor dropdown & icons | [x] | `selfcheck.js` (steps 7–8) |
| 15 | Start temperature (default 50 °C) & maximum temperature (default 85 °C) | [x] | `selfcheck.js` (steps 7, 9) |
| 16 | Dialog OK / Cancel & validation | [x] | `selfcheck.js` (steps 6–10) |
| 17 | Presets: Automatic, Full blast, Custom*, user presets | [x] | `selfcheck.js` (steps 11–13) |
| 18 | Preset operations: save, save-as, switch, rename, delete, discard | [x] | `selfcheck.js` (steps 14–17) |
| 19 | Preset dropdown and gear menu both reach preset operations | [x] | `selfcheck.js` (steps 11–17) |
| 20 | Minimize / close to tray; app keeps running and monitoring | [x] | `selfcheck.js` (step 29) |
| 21 | Tray menu: Show, fan presets, Preferences, Quit | [x] | `main.js` (`buildTrayMenu`) |
| 22 | Preferences window with General / Sensors / Tray icon tabs | [x] | `selfcheck.js` (step 27) |
| 23 | Preferences options: autostart, updates, language, °F, precise, sensor sources, tray look/readings, safety log | [x] | `selfcheck.js` (step 27), `preferences.html` |
| 24 | About dialog with own text, icon, learning project & safety note | [x] | `selfcheck.js` (step 28) |
| 25 | Engine: read every fan's min/current/max RPM | [x] | `selfcheck.js` (step 3), `engine.js` |
| 26 | Engine: read every temperature sensor | [x] | `selfcheck.js` (step 3), `engine.js` |
| 27 | Engine: set fan to Auto (write target = max) | [x] | `selfcheck.js` (steps 10, 18, 30) |
| 28 | Engine: set fan to constant RPM | [x] | `selfcheck.js` (step 6) |
| 29 | Engine: sensor-based linear curve | [x] | `selfcheck.js` (step 21) |
| 30 | Safety: never write below min or above max (clamped) | [x] | `selfcheck.js` (steps 19–20) |
| 31 | Safety: unreadable sensor returns fan to Auto | [x] | `selfcheck.js` (step 22) |
| 32 | Safety: exit/crash always restores Auto | [x] | `selfcheck.js` (step 30), `main.js` |
| 33 | Safety: very high temperature warns and moves to full speed | [x] | `selfcheck.js` (step 23) |
| 34 | Performance: fast start, non-blocking UI, persistent helper | [x] | `selfcheck.js` (~7.6s full suite, <1s window load) |
| 35 | Settings and presets stored outside project folder (`userData/settings.json`) | [x] | `selfcheck.js` (step 14), `store.js` |
| 36 | Start with Windows (login item `--hidden`) | [x] | `main.js` (`applyLoginItem`) |
| 37 | Desktop & Start Menu shortcuts with own `.ico` icon | [x] | `scripts/install-shortcut.js` (`npm run shortcut`) |
| 38 | Self-check against simulator in `checks/` | [x] | `npm run selfcheck` (31/31 PASS) |

## Packaging (final download)
`npm run pack` builds `dist\SmcFanRepare-<version>-win-x64\` and its `.zip` with
`scripts/package.js`; no bundler and no install step.

| Item | Status | Verified via |
|---|---|---|
| Portable folder and zip produced | [x] | `npm run pack` → `SmcFanRepare-0.7.0-win-x64.zip` (151 MB) |
| Executable carries our own icon and version text | [x] | `rcedit` stamp; `VersionInfo` reads ProductName `SmcFanRepare`, FileVersion `0.7.0.0` |
| Version 0.7.0 shows everywhere | [x] | window title, page title and About read `SmcFanRepare` / `Version 0.7.0`; the self-check asserts the new title |
| Ready-to-run folder `only_app` | [x] | 278.2 MB, 34 files, two subfolders (`locales`, `resources`); English UI only; no readme, no shortcut scripts, no project or study material; self-check 31/31 PASS and a normal launch opens the window |
| Trimmed files are really unused | [x] | removed `dxcompiler.dll`, `vk_swiftshader.dll`, `vulkan-1.dll`, `vk_swiftshader_icd.json`, `electron_wer.dll`, 50 extra locales; every removal covered by a passing self-check; `ffmpeg.dll` must stay (the window stays blank without it) |
| Packaged app runs and closes cleanly | [x] | window title correct, exit code 0 |
| Packaged self-check | [x] | 31/31 PASS from `dist\`, from the extracted zip and from the installed copy in `%LOCALAPPDATA%` |
| Real chip without administrator rights | [x] | app opens, reports monitoring only, restores Auto on exit |
| Shortcut installer in the download | [x] | `Install shortcuts.cmd` created Desktop + Start Menu links with our icon and the administrator flag; exactly one PowerShell run measured in the Windows event log; `Remove shortcuts.cmd` deleted them |
| Shipped text files use CR LF only | [x] | packager refuses a bare LF; the earlier LF-only `.cmd` was misread by `cmd.exe` and started PowerShell 59 times |
| No automatic start at login | [x] | default is off (`store.DEFAULTS.general.startWithWindows = false`); after a full app run no `Run` key exists |
| Window is readable before the chip answers | [x] | the table says "Opening the fan chip…" / "Waiting for the first reading…" until the first reading arrives, instead of "No fans were found" |
| Start is fast and parallel | [x] | page load and chip open now run together; one reading finds the fans and fills the first table; the C# host is compiled once and cached; measured on the real chip: 5.9 s → 2.5 s from start to both fans |

## Hardware Note
- Machine model: `MacBookPro11,4` with `applesmc` service (`Manual` start, currently `Stopped`).
- Hardware mode (`npm start`) requires an elevated Administrator terminal so `smc-host.ps1` can start the `applesmc` service and open `\\.\APPLESMC`. When unprivileged, the app safely falls back to monitoring-only mode without crashing.
- The chip only follows a fan target while that fan's bit in the `FS! ` force mask is set. The engine sets the bit before a speed is written and clears it when the fan goes back to Auto; startup and shutdown clear the whole mask, so a crash never leaves a fan held.
- Verified on the real chip on 2026-11-27 (`scripts/hardware-test.js`, elevated): 2 fans and 12 sensors read; fan 0 written from 6155 to 2560 RPM and measured at 3152 RPM; `FS! ` bit 0 accepted; Auto restored the target to 6156 RPM and the mask to `0000`. Result: PASS.
