# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-11-17

### Added
- SMC key table and 14.2 / 8.8 fixed-point codecs in `src/smc/keys.js`.
- Safety layer (`src/safety.js`) for RPM range validation, clamping, and temperature curve math.
- `SimulatorLink` and `HardwareLink` (`smc-host.ps1`) behind a shared read/write protocol.
- Core `Engine` with fan discovery, polling loop, constant speed, sensor curve, and Auto restore.
- Unit tests for keys, safety rules, and engine controls.
