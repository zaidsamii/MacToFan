# MacToFan

Our own fan and temperature monitor and fan controller for Intel Macs running
Windows. Plain HTML, CSS and JavaScript in Electron: no React, no bundler, no
build step and no package that has to be compiled.

The app carries no Apple, Macs Fan Control or Crystal Idea name, code or logo.

## Start it

```powershell
npm install          # once
npm start            # the real fan chip (asks for administrator rights)
npm run sim          # a pretend fan chip, safe on any machine
npm test             # unit tests
```

## Check it

```powershell
npm run selfcheck
```

Drives the whole app against the simulated chip, writes the report, the start
time, the memory use and one screenshot per error to `checks\`, then closes.

## Layout

| Path | What it is |
|---|---|
| `main.js` | app window, tray, presets, settings, shutdown safety |
| `preload.js` | the small bridge the pages may use |
| `src\engine.js` | polling, fan modes, Auto restore |
| `src\safety.js` | limits, clamping, heat rule, curve |
| `src\smc\` | hardware link, PowerShell chip host, simulator |
| `src\selfcheck.js` | the end-to-end check against the simulator |
| `renderer\` | the window, plain HTML/CSS/JS |
| `scripts\` | probe, hardware test |

## Safety

- No fan is ever told to go below its minimum or above its maximum.
- A sensor that stops answering puts its fan back on Auto.
- Above 90 °C every fan goes to full speed and manual changes are refused.
- Auto is restored when the app closes, including crash and cleanup paths.
