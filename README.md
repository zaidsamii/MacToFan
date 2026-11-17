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
npm test             # run unit tests
```

## Safety

- No fan is ever told to go below its minimum or above its maximum.
- A sensor that stops answering puts its fan back on Auto.
- Auto is restored when the app closes, including crash and cleanup paths.
