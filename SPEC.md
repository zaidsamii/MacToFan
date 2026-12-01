# SmcFanRepare — Specification and Study Notes

Working document for our own reimplementation of a Boot Camp fan-control app.
Every point below is marked:

- **SEEN** — observed directly (screen, file, registry, protocol bytes).
- **GUESSED** — inferred from evidence, reasonable but not confirmed.
- **UNKNOWN** — not established yet; needs the live run.

We write our own code. No code, driver, image, icon or text is copied from
Macs Fan Control. Only public hardware facts (Apple's SMC key names and the
SMC wire protocol) are reused, because the hardware requires them.

---

## Part 0 — Complete numbered feature list

1. App identity: our own name, icon and version in the title bar.
2. Fixed-size main window, Windows 10 look, minimise and close work, maximise greyed out.
3. Top row: "Active preset:" label, preset dropdown, gear button with its own menu, "Temperature sensors:" label on the right.
4. Fan table with columns Fan / Min-Current-Max RPM / Control.
5. Fan row contents: fan icon, fan name, three RPM numbers with the current one in bold, Auto cell and Custom button, active cell highlighted blue.
6. Custom button label logic: "Custom...", "Based on <sensor>", or the constant RPM value.
7. Clicking the Custom button opens the fan-control dialog.
8. Alternating row shading in the fan table.
9. Sensor table with columns Sensor / Value °C and a vertical scrollbar.
10. Sensor-type icons (Wi-Fi for Airport, chip for CPU, graphics card for GPU, none for Battery).
11. Live updates of fan and sensor values every 1–2 seconds.
12. Fan control dialog: "Change fan control for the '<fan>' fan".
13. Dialog radio "Constant RPM value" with an RPM field.
14. Dialog radio "Sensor-based value" with a sensor dropdown that shows icons.
15. Dialog spinners: start temperature (default 50 °C) and maximum temperature (default 85 °C).
16. Dialog OK and Cancel; optional "Save to the current preset" checkbox.
17. Presets: Automatic, Full blast, Custom* (unsaved changes), plus user presets.
18. Preset operations: save, new, switch, rename, delete, overwrite/edit, discard.
19. Preset dropdown and gear menu both reach preset operations.
20. Minimise to tray; app keeps running and monitoring in the tray.
21. Tray menu: show window, available fans, fan presets, more links, check for updates, quit.
22. Preferences window with tabs General / Tray icon / Sensors / Diagnostics.
23. Preferences options: language, autostart minimised, check for updates on start, Fahrenheit, precise temperatures, sensor sources (eGPUs, drives, external drives), tray icon colour/monochrome/none, two-line readings, diagnostics log.
24. About dialog with our own text.
25. Engine: read every fan's min/current/max RPM.
26. Engine: read every temperature sensor.
27. Engine: set a fan to Auto (hand control back to the system).
28. Engine: set a fan to a constant RPM.
29. Engine: sensor-based curve, linear from min RPM at the start temperature to max RPM at the maximum temperature.
30. Safety: never write below the fan's minimum or above its maximum.
31. Safety: unreadable sensor puts that fan back to Auto.
32. Safety: exit/crash always restores Auto.
33. Safety: very high temperature warns and moves to full speed.
34. Performance: window opens in under 2 seconds; UI never freezes.
35. Settings and presets stored outside the project folder and restored after restart.
36. Start with Windows (user choice).
37. Installed desktop app with our own icon and a desktop shortcut.
38. Self-check against a pretend fan chip (simulator) that needs no hardware.

---

## 1. App identity and title bar — **SEEN**

What I see: the real app is version 1.5.23 (file version 1.5.23.725), a 32-bit
Qt 6 program (`MacsFanControl.exe`, 5.6 MB) that ships its own Qt runtime
(Qt6Core/Gui/Widgets/Network + `platforms\qwindows.dll` +
`styles\qmodernwindowsstyle.dll` for the Windows 10 look).
Its manifest asks for `requireAdministrator`, so it always runs elevated, and it
declares per-monitor-v2 DPI awareness.

Behind it: the title text of the real app is built from the app name, version
and the Mac model. The model comes from the machine's SMBIOS
(`MacBookPro11,4` on this computer).

Our version: title `SmcFanRepare 2 (MacBookPro11,4)`, our own icon, no
"Trial", no other brand names.

Test: open our app, confirm the title text matches exactly and that the icon
is ours.

## 2. Fixed-size main window — **SEEN** (live, measured)

Live measurement of the real window on this machine: **1480 x 619 physical
pixels = 740 x 310 logical pixels** (the display is 2880 x 1800 at 200 % scaling
and the app is per-monitor-v2 DPI aware). The size never changes, not even when
we forced a resize through `SetWindowPos` — the app immediately snapped back.

The shipped `languages\English.xml` (version 1.5.18) is the app's complete UI
dictionary. It defines the main window labels: "Temperature sensors:", column
headers "Fan", "Min/Current/Max RPM", "Control", "Sensor", "Value", the "Auto" /
"Custom..." control cells, and the bottom buttons "Minimize", "Preferences...",
"About...".

Live layout (coordinates in physical pixels inside the window, read from the
captures in `study/shots/`):

| Element | Position |
|---|---|
| "Active preset:" label | x 255-396, y 97 |
| preset combo ("Custom*" / "Automatic") | x 500-609, y 97 |
| "Temperature sensors:" label | x 1133-1265, y 97 |
| fan table headers "Fan" / "Min/Current/Max RPM" / "Control" | y 158-159 |
| fan rows "Left side" / "Right side" | y 218 / y 290 |
| sensor table headers "Sensor" / "Value °C" | x 1131 / x 1303, y 158-159 |
| "Minimize" button | x 994-1087, y 553 |
| "Preferences..." / "About..." buttons | x 1138 / x 1330, y 552 |

Behind it: the real window is a fixed-size Qt main window with a splitter
between the fan list (left) and the sensor list (right); the splitter position
is persisted in the registry as `WindowSplitterPosition`.

Our version: same fixed size (740 x 310 logical), our own title bar and icon.

Test: resize attempts do nothing; the Maximize button is disabled; both panels
stay visible.

## 3. Top row — **SEEN** (live layout + live dropdown)

Strings seen: "Active preset:", the preset names "Automatic", "Full blast",
"Custom*", and gear-menu items "Save...", "Rename", "Delete", "Predefined
presets:", "Custom presets:", "Apply", "Available in PRO version",
"Preset - %1", "Discard (reset all fans to auto)", "New...".

Live: the label "Active preset:" sits at x 255-396, y 97 and the preset combo at
x 500-609 shows the current preset name — **"Custom*"** while any fan has a
custom mode, **"Automatic"** after every fan was put back on Auto. The
right-hand label "Temperature sensors:" starts at x 1133.

Live dropdown content (free/trial build):

```
Predefined presets:
    Automatic
    Full blast
Custom presets:
    Custom*
```

The gear button is an icon-only button just right of the combo. Our capture
found two small arrow-like glyph clusters (12 x 6) at x 625 and x 717, y 101;
clicking them did not open a menu in our capture, so the exact button is
**GUESSED** and its menu content is known only from the app's own dictionary
(SEEN strings).

Our version: same arrangement with our own wording.

Test: click the dropdown and the gear button; every listed action appears.

## 4-8. Fan table — **SEEN** (live, with live values)

Strings seen: columns "Fan", "Min/Current/Max RPM", "Control"; the control
cells are "Auto" (tooltip "Automatic (controlled by system)") and a
"Custom..." button (tooltip "Specify a custom controlling mode"); a right-click
menu offers "Change control..." and "Reset to automatic control"; a warning
message "No fans detected, please try to reset the SMC" and another for
machines with no fans.

Live on this machine (physical pixels inside the window):

| Row | Fan name | Min | Current | Max | Auto cell | Control cell |
|---|---|---|---|---|---|---|
| 1 | "Left side" (y 218) | 2160 (x 268) | 2365 … 6152 (x 362) | 6156 (x 469) | "Auto" (x 645) | x 852 |
| 2 | "Right side" (y 290) | 2000 | 2191 … 5698 | 5700 | "Auto" | x 852 |

The control cell shows the live mode: **"Custom..."** while the fan is on Auto,
**"Based on CPU Core (average)"** (or "Based on Airport Proximity") in the
sensor mode, and **"Constant value of 3000"** in the constant mode. The cell of
the fan that is under custom control is filled **blue** (two 210 x 43 blue
rectangles at x 795, y 204 and y 276 in the sensor-based capture).

Behind it: each fan is read from the SMC; the app knows the fan's minimum and
maximum so it can validate a custom value. A special dialog warning appears
when min and max are equal ("Something is wrong - min/max fan values are
equal (%1)"), which tells us the app compares the two values before offering
a custom range.

Our version: same columns and cell logic, our own drawing.

Test: two rows appear for this machine (left and right fan), the current RPM
is bold, the active control cell is blue, and rows alternate in shade.

## 9-10. Sensor table and icons — **SEEN** (live list and live values)

Strings seen in the program: icon resources `:/Resources/airport.png` and
`:/Resources/gpu.png`, the preference labels "eGPUs connected via Thunderbolt",
"Connected NVMe/SATA drives", "Including external drives", and code paths for
GPU temperature providers (AMD ADL and NVIDIA NvAPI) plus an SMC-side GPU
sensor ("Integrated GPU: {}, matching SMC - {}").

Live sensor list (the dropdown in the fan dialog lists them all):

```
Airport Proximity
Battery Max
Battery Sensor 1
Battery Sensor 2
CPU Core (average)
CPU Core 1
CPU Core 2
CPU Core 3
CPU Core 4
CPU PECI
CPU Proximity
GPU Intel(R) Iris(TM) Pro Graphics 5200
Memory Proximity
Memory Slot
Platform Controller Hub Die
```

The main-window sensor table shows the first entries without scrolling
(Airport Proximity, Battery Max, Battery Sensor 1, Battery Sensor 2,
CPU Core (average), CPU Core 1, CPU Core 2) and more when scrolled (GPU
Intel(R) Iris…, Memory Proximity, Memory Slot, Platform Controller Hub Die,
Trackpad, "Disk Drives: APPLE SSD SM…"). The table has two columns,
"Sensor" (x 1131) and "Value °C" (x 1303), with live values that moved during
our run: Airport Proximity 40 → 48 °C, Battery rows 35 → 39 °C, CPU Core
(average) 42 → 53 °C.

Behind it: the real app can show temperatures from more than the SMC: CPU and
GPU die sensors, battery, Wi-Fi (Airport) and disk drives (SMART).

Our version: our own icons (Wi-Fi, chip, graphics card, battery), our own names.

Test: every sensor this machine exposes is listed with a live value and a
type icon; the list scrolls.

## 11. Live updates — **SEEN** (live)

The values move on their own: in one capture the CPU average was 42 °C and the
left fan 2365 RPM; 30 s later they were 53 °C and 6152 RPM, with no user
action. The refresh happens in the background ("InitialLoadThread" strings in
the program) while the window stays responsive.

Our version: one background reader, the UI renders a cached snapshot.

Test: values change while the window stays responsive.

## 12-16. Fan-control dialog — **SEEN** (strings + live behaviour)

Exact strings of the real dialog:

- title: `Change fan control for the '%1' fan`
- radio: `Constant RPM value`
- radio: `Sensor-based value`
- `Temperature that the fan speed will start to increase from:` (default 50 °C)
- `Maximum temperature:` (default 85 °C)
- warning when min and max are equal
- optional checkbox `Save to the current preset ('%1')`
- buttons OK / Cancel

Live run (dialog window 1026 x 401 physical = 513 x 200 logical, title
`Change fan control for the 'Left side' fan`):

- the two radio buttons are at the left, the sensor combo below them;
- picking **Constant RPM value** shows an RPM spin box pre-filled with the
  fan's **current** speed (2365 when we opened it);
- picking **Sensor-based value** shows the sensor combo (default
  `CPU Core (average)`) plus the two temperature spin boxes (50 and 85);
- typing `3000` and pressing OK changed the fan table cell to
  `Constant value of 3000` and the SMC target key to exactly 3000 RPM;
- reopening the dialog kept the constant mode and the value 3000;
- switching back to the sensor radio restored the curve fields, which then
  showed 43 and 53 — **GUESSED**: they are re-seeded from the currently
  selected sensor's live temperature (Airport Proximity was 43 °C) and start+10;
- the free/trial build showed **no** "Save to the current preset" checkbox
  (Pro-only, **GUESSED**).

Behind it: the constant value is checked against the fan's own min/max before
being written; the sensor-based mode stores sensor + start temp + max temp.

Our version: same fields and rules, our own layout drawing.

Test: open for each fan, switch both radios, set values, press OK and Cancel,
and confirm the table updates only on OK.

## 17-19. Presets — **SEEN** (strings + decoded registry blob)

Strings seen: "Automatic", "Full blast", "Custom*", "Save...", "Rename",
"Delete", "New...", "Apply", "Discard (reset all fans to auto)", "Preset name:",
dialog titles "Save custom preset" / "Edit preset name" / "Create a new
preset", and the rule text "All of your fans are currently controlled by the
system. Please change the control to Custom for at least one of your fans to
be able to create a new preset."

**Decoded fact (important):** the real app stores the active preset in the
registry value `ActivePreset` of `HKCU\Software\CrystalIDEA Software\Macs Fan
Control`. On this machine it holds:

```
Unsaved:VU5TQVZFRHwyLGNwdWNvcmVhdmcsNTAsODV8MixjcHVjb3JlYXZnLDUwLDg1
```

which base64-decodes to:

```
UNSAVED|2,cpucoreavg,50,85|2,cpucoreavg,50,85
```

So the preset format is: `name|mode,sensorId,startTemp,maxTemp|...` with one
record per fan. The mode numbers are now **SEEN**: **1 = constant RPM** (the
record is `1,<rpm>`) and **2 = sensor-based** (`2,<sensorId>,<start>,<max>`);
mode `0` is Auto (Auto is stored as the preset reference instead of a record).
Two live blobs:

```
UNSAVED|2,cpucoreavg,50,85|2,cpucoreavg,50,85   (both fans on the CPU curve)
UNSAVED|1,3000|2,cpucoreavg,50,85                (left fan constant 3000)
```

The blob is rewritten whenever a fan's mode changes and it is **restored at
startup**: after a restart the app immediately put both fans back on their
stored sensor curve, so a custom setting survives a restart (SEEN).

The free version only offers Automatic, Full blast and the unsaved Custom
state; saving named presets is a Pro feature. Our app implements the full
preset set with our own file format.

**Live proof (registry after the live run):** with both fans on Auto the
combo showed `Automatic` and the registry value `ActivePreset` became the
plain string `Predefined:0` — predefined presets are referenced as
`Predefined:<index>` and the unsaved state as `Unsaved` plus the base64 blob.
`CustomPresets` and `WindowSplitterPosition` are empty `REG_MULTI_SZ`
values on this machine (no custom preset could be saved in the trial build).

Our version: our own JSON file under the user's application-data folder.

Test: save a preset, switch presets, rename, delete, and confirm the fans
follow the preset.

## 20-21. Tray — **SEEN** (strings + live start behaviour)

Tray menu strings: "Show Macs Fan Control", "Available fans:", "Fan presets:",
"More", "Website", "Check for updates...", "Create tech zip file...", "Rate on
MacUpdate", "Uninstall...", "Exit". The "Minimize" button on the main window
is labelled "Hide to menu bar" on macOS.

Live: the app starts **with its main window hidden** — the window existed but
sat at `-32000,-32000` with `IsWindowVisible = false`, and the process kept a
`QTrayIconMessageWindow` — so the app lives in the notification area from the
start and only shows its window when asked. The notification area itself did
not show the app's glyph in our session (we saw only the system icons), so
the tray icon's appearance stays **UNKNOWN**; the menu labels above are
**SEEN** from the app's own dictionary.

The **Minimize** button was measured directly: after the click
`IsWindowVisible` became **false** while the process kept running — so
minimize means *hide to the notification area*, not a taskbar button (SEEN).

Our version: "Show SmcFanRepare", fan list, preset list, Preferences, Exit.

Test: minimise to tray, restore from the tray, confirm readings keep updating.

## 22-23. Preferences — **SEEN** (strings + live tabs)

Real tabs: General, Tray icon (macOS: "Menu bar display"), Sensors,
Diagnostics. Real options: Language, "Autostart minimized when you log in
(recommended)", "Check for updates when the app starts", "Show icon in dock",
"Use Fahrenheit temperature scale", "Precise display of temperature when
possible (e.g. 45.4)", "Read temperatures of" (eGPUs via Thunderbolt,
connected NVMe/SATA drives, including external drives), per-sensor/per-fan
"Icon:" choice (Colored / Monochrome / None), "Display fan/sensor readings in
two lines to save some space", "(Celsius only)", "Enable log (restart
required)" and a Browse button for the log file.

Live (window title `Preferences: <tab name>`):

- the tab row contains **General, Sensors, Tray icon** — the dictionary's
  *Diagnostics* tab is **not** present on this Windows build;
- **General**: `Autostart minimized when you log in (recommended)` (checked),
  `Check for updates when the app starts` (checked), `Language: English` combo
  and a `Translate...` button;
- **Sensors**: `Read temperatures of` with `Connected NVMe/SATA drives`,
  `Including external drives (Thunderbolt/USB)`, `eGPUs connected via
  Thunderbolt`, then `Use Fahrenheit temperature scale` and `Precise display of
  temperature when possible (e.g. 45.4)`;
- **Tray icon**: our capture only caught `Sensor: None` and `(Celsius only)`
  (the window did not repaint in the grab), so the rest of that tab is still
  **GUESSED** from the dictionary.

Registry values that back these preferences on this machine: `Fahrenheit`,
`PreciseTemperature`, `ShowDrives`, `ShowDrivesExternal`, `ShowEGpuTemp`,
`InterfaceLanguage` (English.xml), `traySensor`, `WindowState2`,
`WindowSplitterPosition`, `UpdateChecker_Auto`, `UpdateChecker_NextCheck`,
`UpdateChecker_SkipVersion`, `RateOnMacupdateSkip`, `RateOnMacupdateNextDate`,
`AppFirstRun`, `License`, `CustomPresets`, `NoVmWarning`.

Our version: same option set, stored in our own settings file.

Test: change every option, restart, confirm the values persisted and took
effect.

## 24. About — **SEEN** (strings + live dialog)

Real About shows the version, "Free version" / "Pro version, %1 computer(s)
license", links to the forum and online help, and a long safety warning that
the program is for advanced users.

Live dialog (title `About Macs Fan Control`, window 1030 x 639 physical):
`Macs Fan Control 1.5.23 Build 725`, `Copyright © 2013-2026 CrystalIdea
Software`, `Trial version`, `Online help`, the full safety warning and a
`Close` button.

Our version: our own text, our own name, a plain statement of what the app
does and that it is an independent learning project.

Test: open About and confirm no other company's name or logo appears.

## 25-33. The engine (the important part) — **SEEN** (protocol level)

### How the real app reaches the fan chip on Windows — **SEEN**

- The app's own strings name two transports:
  `SMC::PlatformWinProviderAppleSmc` (a kernel driver) and
  `SMC::PlatformWinProviderInpOut32` (direct I/O ports through the third-party
  `inpout32.dll`, used as a fallback; on this computer that fallback cannot
  work because no `inpout32`/`inpoutx64` driver service is installed).
- The driver transport opens the device `\\.\APPLESMC`, enumerates it through
  **SetupAPI** (`SetupDiGetClassDevsW`, `SetupDiEnumDeviceInterfaces`,
  `SetupDiGetDeviceInterfaceDetailW`) and talks to it with **DeviceIoControl**.
- The driver is `applesmc.sys` (x64, 32 KB, KMDF/WDF). It is installed as the
  Windows service `applesmc` (kernel driver, demand start) with the binary
  path `\??\C:\Program Files (x86)\Macs Fan Control\applesmc.sys`, and it
  binds to the ACPI device `ACPI\APP0001` (Apple's SMC ACPI node) using
  `MmMapIoSpaceEx`. Internal device names: `\Device\APPLESMC` and
  `\DosDevices\APPLESMC`.
- The service is **demand-started**: it was stopped when we began, and the
  device cannot be opened by an unprivileged process
  (`Could not find file '\\.\APPLESMC'`). Starting it needs administrator
  rights — the real app is elevated for exactly this reason, and after we
  started the service ourselves the app's fan table filled in with two fans.
  Our app therefore starts the already-installed `applesmc` service if it is
  present (never installing or replacing it), and otherwise falls back to
  monitoring-only mode.

### The SMC protocol and the driver's IOCTLs — **SEEN** (Ghidra on the driver)

The driver speaks Apple's SMC protocol over the two legacy I/O ports
`0x300` (data) and `0x304` (command/status), using these SMC commands:

| SMC command | Meaning |
|---|---|
| `0x10` | read key |
| `0x11` | write key |
| `0x12` | get key info |
| `0x13` | get key by index |

The driver exposes five control codes (all `METHOD_BUFFERED`, device type
`FILE_DEVICE_UNKNOWN` = `0x22`):

| IOCTL | Direction | Input buffer | Output buffer |
|---|---|---|---|
| `0x220000` | read key | 4 bytes: key code | 32 bytes: key data |
| `0x220004` | write key | 4 bytes key code + 1 byte length + data (1..32 bytes) | none |
| `0x220008` | get key info | 4 bytes: key code (driver byte-swaps it) | 4 bytes: type + size |
| `0x22000c` | get key by index | 4 bytes: index | 6+ bytes: key name (4 chars) + type + size |
| `0x220020` | capability | none | 1 byte: boolean flag |

Buffer-size rules taken from the driver's own validation routine: the read
call needs input >= 4 bytes and output >= 32 bytes; the write call needs
input >= 5 bytes; the key-info call needs output >= 4 bytes; the index call
needs output >= 6 bytes; the capability call needs output == 1 byte.

Because key enumeration (`0x22000c`) is available, a client can discover every
SMC key on the machine by name, type and size, then read each value — this is
how our app will find the fans and the temperature sensors without any
hard-coded key list.

### What we can and cannot use on this computer — **SEEN**

- Windows itself exposes **no** fan data here: `Win32_Fan` has no instances
  and `MSAcpi_ThermalZoneTemperature` has no instances on this Boot Camp
  machine. Boot Camp's own drivers contain no SMC driver (`AppleSPIDevice.sys`
  is the keyboard/trackpad driver; `AppleOSSMgr` is the OS switch manager).
- The only working SMC path on this machine is the installed `applesmc`
  kernel driver (the one Macs Fan Control installed) — it is already present
  on this computer, so using it does not add or copy any component.
  Our app will talk to it as a client (`\\.\APPLESMC` + DeviceIoControl) and
  will never modify or replace the driver, the service or its folder.
- Our app must therefore also start as administrator (or the user starts it
  once as administrator) and must degrade gracefully to "monitoring only"
  when the device is unavailable, exactly like the real app does with its
  "Fan control not available" message.

### Fan and sensor keys — **SEEN** (live, from our own IOCTL reads)

- The `applesmc` service was **stopped** when we started, and the real app
  showed an empty fan table. After we started the service
  (`Start-Service applesmc`, elevated) the app's table filled in with two
  fans — that is the proof that the driver is the data source and that the
  app must run elevated.
- Key enumeration (`0x22000c`) returned **0 keys** on this chip, so the app
  cannot discover keys and must use its own built-in key table (which matches
  the binary key table inside the program).
- Fan keys: `F0Ac` (actual), `F0Mn` (min), `F0Mx` (max), `F0Tg` (target) for
  fan 0 and `F1Ac/F1Mn/F1Mx/F1Tg` for fan 1 — fan 0 is the "Left side" row and
  fan 1 the "Right side" row, in the order the app lists them.
- Fan values are 2-byte fixed point with two fractional bits: **RPM = raw / 4**.
  Live proof: `F0Mn` = 0x21C0 = 8640 / 4 = **2160** (the app shows 2160),
  `F0Mx` = 0x6030 = 24624 / 4 = **6156** (app shows 6156), `F1Mn` = 0x1F40 =
  8000 / 4 = **2000** (app shows 2000).
- Temperature keys (`TC0C`, `TC1C`, `TC2C`, `TC3C`, `TB0T`, …) use the signed
  8.8 fixed point format: **°C = raw / 256**. Live proof: `TC1C` = 0x3800 =
  14336 / 256 = **56.0 °C** while the app showed CPU Core 1 ≈ 55 °C, `TC2C` =
  0x3700 = 55.0 °C, `TC3C` = 0x3400 = 52.0 °C, `TB0T` = 0x2580 = 37.5 °C (the
  app's battery row read ≈ 39 °C).
- GPU and ambient keys (`TA0P`, `TG0P`, `TG0D`, `TC0P`) are **absent** on this
  model, so the "GPU Intel(R) Iris(TM) Pro Graphics 5200" row must come from
  the graphics driver's own API, not from the SMC.
- **Auto** = write the target key with the fan's maximum: after clicking
  "Auto" the app had written `F0Tg` = 0x6030 (= `F0Mx` = 6156) and `F1Tg` =
  0x5910 (= `F1Mx`). That is how it hands the fan back to the firmware/OS.
- **Constant RPM** = write the target key with the requested value: with
  3000 RPM selected, `F0Tg` became 0x2EE0 = 12000 / 4 = **3000** — exactly the
  requested speed, and the fan table cell read "Constant value of 3000".

### Modes and the curve — **SEEN** for the modes, **GUESSED** for the exact curve shape

Mode values seen in the decoded preset blob: `2` = sensor-based. Live
confirmation of the other two modes: the control cell shows "Custom..." plus a
tooltip-style label for Auto, and "Constant value of <n>" for the constant
mode; the target key proves both writes.

In sensor-based mode the app writes the target key continuously (we watched
`F0Tg` move 0x291C → 0x2844 → 0x260C → 0x2540 while the CPU temperature
rose), which means it computes the wanted RPM from the chosen sensor and
writes it to the target key. Two live data points:

- with CPU Core (average) at **49 °C** — below the 50 °C start temperature —
  the right fan's target was `F1Tg` = 0x1F40 = **2000 RPM = exactly its
  minimum**, so the curve is clamped at the bottom (SEEN);
- with the CPU average around 53 °C a straight line from 2160 to 6156 RPM
  predicts ≈ 2500 RPM and we observed ≈ 2400-2600 RPM, so the linear shape
  between the two temperatures is **GUESSED** (consistent, not measured
  precisely).

Our app: our own key table in our own words, the same safety rules, and our
own curve maths.

### Safety — **GUESSED** from the real app's own behaviour

The real app refuses a custom range when min and max are equal, and it has a
"hardware disabled the fans" notice for models that lock fans at low
temperature. Our app adds the stricter rules from the brief: never write
outside min/max, Auto on sensor failure, Auto on exit/crash, full speed and a
warning at very high temperature.

## 34. Performance — **GUESSED**

The real app's release notes mention an immediate window and faster startup.
Our app: window under 2 s, readings every 1–2 s, helper started once.

Test: measure cold start and confirm the UI stays responsive during a scan.

## 35. Settings storage — **SEEN**

The real app stores everything in the registry under
`HKCU\Software\CrystalIDEA Software\Macs Fan Control` (there are no files in
AppData/ProgramData for it). Our app stores its settings and presets in the
user's application-data folder, outside the project folder.

Test: change a setting, restart, confirm it is remembered.

## 36-37. Startup, install, shortcut — **SEEN** (installer manifest)

The installer (Inno Setup) creates a Start-menu folder
`Macs Fan Control`, shortcuts (Start menu, "on the Web", optional desktop
shortcut), and an uninstall entry under
`Software\Microsoft\Windows\CurrentVersion\Uninstall\Macs Fan Control_is1`.
The installed app uses a global single-instance mutex
`Global\BOOCAMPFANCONTROL_MUTEX`. The installed file version is 1.5.23.725.

Our app: our own installer/shortcut, our own icon, our own mutex name.

## 38. Self-check with a simulator — **SEEN** (requirement)

The brief requires a pretend fan chip that needs no hardware, driving the real
app end to end, saving a screenshot of every error plus start time and memory
use into `checks/`, then closing. Real hardware is only tested afterwards.

---

## Build plan

### Part 1 — The engine and a basic window

1. Our own SMC client (Node/Electron main process, using only built-in
   Windows facilities): start the already-installed `applesmc` service if it
   is there, open `\\.\APPLESMC`, call the five control codes, read and write
   values. No third-party code. Fan keys decode as **RPM = raw / 4**, the
   temperature keys as **°C = raw / 256**.
2. Simulator first: a pretend fan chip module that produces the same
   snapshots (two fans, a list of temperature sensors) so the whole app can be
   developed and tested with no hardware and no elevation.
3. Safety layer: min/max clamp, stale-reading refusal, Auto on error
   (Auto = write the target key with the fan's maximum), Auto-on-exit
   watchdog, monitoring-only mode when the device is unavailable.
4. Basic window: fan table and sensor list with live updates, our own icon and
   title, fixed size, Windows 10 styling.
5. Self-check harness in `checks/` (start time, memory, error screenshots).

### Part 2 — Control modes, dialog, presets, settings

1. Auto / Constant RPM / Sensor-based modes, with the curve and the safety
   rules.
2. Fan-control dialog with both radios, the sensor dropdown with icons, both
   spinners, OK/Cancel and save-to-preset.
3. Presets: save, new, switch, rename, delete, edit, discard; "Custom*" when
   there are unsaved changes.
4. Settings file outside the project folder, restored at startup.

### Part 3 — Everything else

1. Tray icon and tray menu, minimise to tray, start with Windows.
2. Preferences window with all the options from section 22-23.
3. About dialog with our own text.
4. Installed desktop app with our own icon and a desktop shortcut.
5. Side-by-side screenshot comparison with the real app (our own screenshots
   only, never theirs), then fix the biggest visual differences until the
   windows look at least 90 % alike.
6. Full end-to-end test of every feature, `CHECKLIST.md` with a tick or a
   cross for each item, and every cross fixed.

---

## Study log (what has been done)

| Source | What it gave us |
|---|---|
| Official site pages (overview, support, FAQ, fan presets, temperature sensors, release notes) | feature list, free-vs-Pro limits, sensor list, version history |
| Installed `languages\English.xml` | every UI label of the real app |
| `MacsFanControl.exe` manifest and version info | requires administrator, DPI-aware, Qt 6 + Windows 10 style plugin, version 1.5.23.725 |
| REA PE import analysis | uses SetupAPI + DeviceIoControl + service control + registry + ADVAPI32 service APIs; no direct SMC import |
| REA PE resource analysis | icons, version info, manifest resources |
| Driver strings | `\Device\APPLESMC`, `\DosDevices\APPLESMC`, ACPI node `APP0001`, KMDF driver, PDB name |
| Ghidra decompilation of `applesmc.sys` | the five IOCTLs, their buffer layouts and size rules, SMC commands 0x10-0x13, ports 0x300/0x304 |
| `inpout32.dll` strings | the fallback needs its own `inpout32`/`inpoutx64` driver, which is **not** installed here |
| Registry `HKCU\...\Macs Fan Control` | every settings value, the decoded preset blob and its format |
| Uninstall manifest | shortcuts, Start-menu folder, uninstall key, global mutex |
| Windows WMI/ACPI probe | no fan or thermal-zone data is available without the SMC driver |
| **Live run of the real app** (elevated worker, screen captures + Windows OCR in `study/shots/`) | every screen: trial dialog, main window, fan-control dialog, a safe Constant-RPM test (3000), the preset dropdown, all three Preferences tabs, the About dialog, the Auto restore, and a measured minimise-to-tray |
| **Live SMC reads** through `\\.\APPLESMC` with our own IOCTL client (`study/tools/smc-dump.ps1`) | the fan keys and their fixed-point encoding, Auto = target = max, Constant = target = requested RPM, and the temperature keys of this model |
| **Live registry read** of `HKCU\...\Macs Fan Control` | how the app persists the active preset (`Predefined:0`), the window state blob and the empty multi-string lists |

---

## Appendix — live-run evidence (files in `study/shots/`)

| File | What it shows |
|---|---|
| `70-trial-dialog.png` | the trial dialog on start ("Thank you for trying…", 12 days remaining, Continue Trial / Activate License / Buy Now) |
| `71-main-window.png` | the main window with both fans and the sensor list |
| `72-preferences-general.png` | Preferences, General tab |
| `73-preferences-Sensors.png` | Preferences, Sensors tab |
| `73-preferences-Tray.png` | Preferences, Tray icon tab |
| `43-dialog-constant-radio.png`, `44-dialog-constant-typed.png` | the fan dialog switched to Constant RPM, then 3000 typed in |
| `45-main-after-constant.png` | the fan row reading "Constant value of 3000" |
| `47-dialog-sensor-radio.png` | the dialog switched back to the sensor curve |
| `49-preset-dropdown-full.png` | the preset dropdown (Predefined: Automatic, Full blast) |
| `56-about.png` | the About dialog |
| `58-main-after-auto.png` | after the Auto restore: preset "Automatic", both cells "Auto" |
| `74-main-before-minimize.png`, `75-full-screen-after-minimize.png` | the minimise button and the desktop after it |
| `81-main-start.png` | the app after a restart, with the stored custom control applied again |
| `83-dialog-constant.png`, `84-dialog-constant-typed.png` | the fan dialog in constant mode with 3000 typed in |
| `85-main-constant.png` | the fan row reading "Constant value of 3000" |
| `87-main-after-auto.png` | after the Auto restore: preset "Automatic", both cells "Auto" |
| `88-main-before-minimize.png` | the Minimize button before the final click |
| `study/smc/registry-constant.json`, `study/smc/registry-auto.json` | the app's own settings while a fan is in constant mode and after the Auto restore |
| `journey6-notes.txt`, `journey6-report.json` | the OCR text and coordinates of every capture in the final pass |
| `journey7-notes.txt`, `journey7-report.json` | the last pass: the constant-mode blob, the Auto restore and the minimise measurement |
