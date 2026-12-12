# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0] - 2026-12-12

### Added
- Hardware-agnostic Smart Auto fan control algorithm (`src/smart-auto.js`, `src/smart-auto-config.js`), wired to the **Automatic** preset with Quiet/Balanced/Performance profiles, Advanced overrides, thermal simulator (`npm run smart-auto:sim`), and `docs/SMART_AUTO.md`.
- Dynamic fan and sensor rendering across 0, 1, 2, 3+ fans and variable sensor counts, with cross-machine preset adaptation and missing-sensor fallback.
- Dynamic SMC key discovery (`KEY_BY_INDEX` / `KEY_INFO`) and support for `fpe2`, `sp78`, `ui8`, `ui16`, `ui32`, and `flt` data types.
- Fan mode strategy layer (`F<n>Md` per-fan mode key and `FS! ` bitmask) with monitoring-only fallback when no strategy matches.
- Capability tier classification (`control-capable`, `monitoring-only`, `unsupported`), T2-era model detection, and `src/smc/models.json` model profiles.
- Extended `npm run diagnose` output with discovered fan count, key types, mode strategy, and capability tier.
- "Add / report a Mac model" GitHub issue template and README "Is your Mac supported?" / "Help us test" sections.
- Boot Camp `MacHALDriver.sys` (`\\.\MacHALDriver`) SMC backend with auto-detection (`applesmc` first, then `MacHALDriver`).
- Minimum-access device opening (`GENERIC_READ` for monitoring and diagnostics; write access requested only when writing fan speeds).
- `npm run diagnose` CLI command and "Copy Diagnose Report" tray menu item for read-only hardware diagnostics.
- Unit tests covering backend detection order, error messages, missing-key handling, write whitelist, clamping, and Auto restore.
- GitHub bug report issue template and README hardware/troubleshooting documentation.

### Fixed
- Treat Win32 error 31 (`ERROR_GEN_FAILURE`) from absent SMC keys as "key not present" rather than a fatal error.
- Enforce read-verification of fan keys and backend identification before allowing the write path.
- Restore exact original `FS! ` and `F<n>Tg` values on Auto-restore, exit, and crash instead of writing `F<n>Mx`.

## [0.7.0] - 2026-12-05

### Added
- `CONTRIBUTING.md`, final `README.md`, and full unit + end-to-end selfcheck verification.

### Changed
- Finalized `package.json` scripts and `package-lock.json` for the 0.7.0 open-source release.

## [0.6.0] - 2026-12-04

### Added
- `CONTRIBUTING.md`, finalized `README.md`, and `package-lock.json`.

## [0.5.0] - 2026-12-03

### Changed
- Hardened `HardwareLink` restart cooldown, ready-timeout cleanup, and service fallback on `open`.
- Completed the 15-sensor SMC table in `src/smc/keys.js`.

### Added
- `SimulatorLink` fault-injection tests and full sensor table tests.
- Project specification (`SPEC.md`), feature checklist (`CHECKLIST.md`), and `features.md`.

## [0.4.0] - 2026-11-29

### Added
- End-to-end `selfcheck` runner (`src/selfcheck.js`) driving the Electron app against `SimulatorLink`.
- Diagnostic CLI scripts (`scripts/smc-probe.js`, `scripts/hardware-test.js`).
- Windows shortcut installer (`scripts/install-shortcut.js`) and portable packager (`scripts/package.js`).

## [0.3.0] - 2026-11-27

### Added
- Full preset toolbar (Save, Save as, Rename, Delete, Discard changes) and `Custom*` tracking.
- Sensor picker with icons, live curve preview, Settings dialog, and About dialog.
- Fahrenheit/Celsius toggle, precise temperature display, and Windows login item setting.
- Heat protection hysteresis (>= 90 C full speed, <= 85 C release) and asymmetric sensor smoothing.
- `powerMonitor` suspend/resume Auto restore, single-instance lock, and `uncaughtException` cleanup.

## [0.2.0] - 2026-11-22

### Added
- Electron main process, `preload.js` context bridge, and split-pane renderer UI.
- Fan control dialog for Automatic and Constant RPM modes.
- Settings persistence (`src/store.js`) and preset model helpers (`src/presets.js`).
- Programmatic PNG icon renderer (`src/icon.js`).

### Fixed
- Clamp held custom and full-blast fan targets below `fan.max` by 25 RPM so firmware Auto is not triggered.

## [0.1.0] - 2026-11-17

### Added
- SMC key table and 14.2 / 8.8 fixed-point codecs in `src/smc/keys.js`.
- Safety layer (`src/safety.js`) for RPM range validation, clamping, and temperature curve math.
- `SimulatorLink` and `HardwareLink` (`smc-host.ps1`) behind a shared read/write protocol.
- Core `Engine` with fan discovery, polling loop, constant speed, sensor curve, and Auto restore.
- Unit tests for keys, safety rules, and engine controls.
