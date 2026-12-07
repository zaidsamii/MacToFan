# Smart Auto

Smart Auto is a hardware-agnostic automatic fan control algorithm used when the **Automatic** preset is active. It reads temperature sensors and each fan's `minRpm`/`maxRpm` and outputs a normalized `0–100%` speed (mapped per fan to its own RPM range) or hands control back to firmware Auto (**Default Mac** remains available as an explicit firmware-Auto preset).

> **Note:** All default numbers in `src/smart-auto-config.js` are generic starting points verified against the thermal simulator (`npm run smart-auto:sim`), not tuned on a wide fleet of physical Macs.

## Pipeline Stages (`src/smart-auto.js`)

Each tick calls `step(input)` through an ordered list of pure, individually exported stages:

1. **`validate`**: Drops readings outside `5..125 C`, older than `3000 ms`, or jumping more than `25 C` in one tick (unless confirmed on the next tick). Ignores sensors stuck for `60 s` while other sensors move.
2. **`controlTemp`**: Uses the maximum of valid `cpu`, `gpu`, and `die` sensors (or `chosenSensors` if configured; falls back to non-chassis/battery/storage/ambient sensors if categories are unknown).
3. **`smooth`**: Asymmetric EMA (`upAlpha: 0.6` for fast heating response, `downAlpha: 0.08` for quiet cooldown).
4. **`curve`**: Piecewise-linear temperature-to-percent curve (`[50,0]`, `[60,20]`, `[70,45]`, `[80,75]`, `[90,100]`, shifted by `curveShiftC`).
5. **`boost`**: Least-squares slope over the last `8 s`; adds `min(25, 8 * max(0, slope))` % when temperature rises rapidly.
6. **`hysteresis`**: Allows speed decreases only when target drops by at least `3%`, holds for `10 s`, and smoothed temperature is at least `3 C` below the temperature where speed was last raised. Increases are never delayed.
7. **`slew`**: Limits rise rate to `25%/s` and fall rate to `1.5%/s` (prevents jumps on profile switches).
8. **`deadband`**: Suppresses output changes smaller than `3%`.
9. **`safety`**: `warnC` (`85 C`) forces `>= 80%` until `< 80 C` for `30 s`; `criticalC` (`90 C`) forces `100%` immediately until `< 85 C` for `30 s`. Overrides cannot be raised above defaults.
10. **`handoff`**: Hands control back to firmware Auto if smoothed temperature stays `< 48 C` for `30 s` (when `canReleaseToAuto` is true), resuming above `54 C`.
11. **`failsafe`**: If no valid sensor answers for `> 3 s`, holds `max(lastPercent, 60%)` for up to `10 s`, then hands back to firmware Auto (or `100%` if release is unavailable).
12. **`applyStoppable`**: For `minRpm === 0` fans, enforces `30 s` minimum on/off times and a `40%` kickstart for `3 s`.

## Configuration & Profiles (`src/smart-auto-config.js`)

- **`balanced`**: Default config values.
- **`quiet`**: `curveShiftC: +5`, `slewUpPerSec: 15`, `slewDownPerSec: 1.0`.
- **`performance`**: `curveShiftC: -5`, `slewUpPerSec: 35`, `slewDownPerSec: 2.5`.
- Safety thresholds (`warnC`, `criticalC`) are clamped so profiles or user overrides can only lower them, never raise them above defaults.

## Tuning & Extending

- Adjust numbers in `src/smart-auto-config.js` (`defaultConfig` or `profiles`), then run `npm run smart-auto:sim` to inspect peak temperature, hunting, writes/min, and response time.
- To add a stage, write a pure function `(value, state, cfg) => nextValue`, export it from `src/smart-auto.js`, insert it in `step()`, and include its output in `decision.trace`.

## Future Ideas

- Optional PID mode alongside the piecewise-linear curve.
- Per-fan curves for multi-zone chassis (CPU-side vs GPU-side).
- Learned idle temperature baseline per Mac model.
