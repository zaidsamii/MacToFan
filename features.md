# SmcFanRepare — Feature Specification

SmcFanRepare is our own Windows fan-control app for a MacBookPro11,4 booted with
Boot Camp. It is a learning reimplementation of the behaviour of Macs Fan
Control, but it uses its own name, icon, text and code. It must never contain
Macs Fan Control, Crystal Idea or Apple branding.

Target platform: Windows 10/11 x64 on Apple MacBookPro11,4 hardware.

---

## 1. Live fan and temperature monitoring

### 1.1 Fans
- Detect every fan the machine exposes (this model has a left and a right fan).
- For each fan read and show:
  - fan name / side ("Left side", "Right side"),
  - minimum RPM,
  - current RPM,
  - maximum RPM.
- Refresh all values live every 1–2 seconds without freezing the window.
- Show the real current RPM even when it briefly rises above the nominal
  maximum; do not clamp the displayed reading.
- A fan that cannot be read must show a clear unavailable state instead of a
  fake number, and must not stop the other fans from updating.

### 1.2 Temperature sensors
- Detect and show every temperature sensor the machine exposes, including at
  least:
  - Airport Proximity,
  - Battery Max,
  - Battery Sensor 1,
  - Battery Sensor 2,
  - CPU Core (average),
  - CPU Core 1 … CPU Core 4,
  - CPU PECI,
  - CPU Proximity,
  - GPU,
  - any additional sensor reported by this Mac.
- Each row shows a sensor-type icon and the value in °C:
  - Wi-Fi icon for Airport sensors,
  - chip icon for CPU sensors,
  - graphics-card icon for GPU sensors,
  - no icon for Battery sensors,
  - a sensible generic icon for any other type.
- The sensor list has a vertical scrollbar and updates live with the fan list.
- Unreadable or missing sensors are marked clearly, never invented.

### 1.3 Reading model
- Values come from the Mac's SMC through a helper that is started and stopped
  with the app. The helper is implemented with tools already present on
  Windows (PowerShell / built-in .NET) or with components that REA shows are
  already installed on this computer.
- Reads must be non-blocking for the UI: one background reader updates a cached
  snapshot, and the window renders that snapshot.

---

## 2. Fan control modes

Each fan can be in one of these states:

1. **Auto** — the Mac's own SMC curve controls the fan. The real app hands
   control back by writing the fan's target key with that fan's own maximum
   (observed live: target = 0x6030 = 6156 RPM for the left fan), because that
   is what the firmware watches; our app does the same.
2. **Custom — Constant RPM** — the fan is held at one requested speed.
3. **Custom — Sensor-based** — the fan speed follows a chosen temperature
   sensor between two temperatures.

### 2.1 Constant RPM
- The requested value must always stay inside the fan's own minimum and maximum.
- The UI accepts a value in RPM; out-of-range input is corrected or rejected
  before anything is written.

### 2.2 Sensor-based
- The user picks one sensor from a dropdown that shows the same names and icons
  as the sensor table.
- Two temperatures control the curve:
  - **start temperature** (default 50 °C): at or below it the fan runs at its
    minimum RPM,
  - **maximum temperature** (default 85 °C): at or above it the fan runs at its
    maximum RPM.
- Between the two temperatures the target RPM rises smoothly (linear
  interpolation) from minimum to maximum.
- The curve is recalculated on every sensor update.
- Invalid combinations (start ≥ maximum, out-of-range values) are refused with
  a clear message.

### 2.3 Writing values safely
- No fan value is ever written to hardware before the safety layer (section 9)
  has passed.
- Writes are rate-limited and only sent when the target actually changes.

---

## 3. Main window (exact layout)

- Fixed-size window; resizing is disabled and the Maximize button is greyed out.
- Minimize and Close work normally.
- Windows 10 visual style.

### 3.1 Title bar
- Our app icon.
- Title text: `SmcFanRepare 2 (MacBookPro11,4)` — no "Trial", no other brand.

### 3.2 Top row
- Left: label `Active preset:`.
- Next: preset dropdown.
  - Shows the active preset name.
  - Shows `Custom*` when the current settings were changed and not saved.
- Next: a gear button with its own dropdown menu.
- Right side: label `Temperature sensors:`.

### 3.3 Left panel — fan table
- Columns: `Fan`, `Min/Current/Max RPM`, `Control`.
- One row per fan with:
  - a fan icon,
  - the fan name (Left side / Right side),
  - three RPM numbers; the current value is bold,
  - two cells in the Control column: `Auto` and a custom button.
- The active control is highlighted blue.
- The custom button label:
  - `Custom...` when nothing is configured,
  - `Based on <sensor>` for sensor-based control,
  - the RPM value for constant control.
- Clicking the custom button opens the fan-control dialog.
- Rows use alternating background shades.

### 3.4 Right panel — sensor table
- Columns: `Sensor`, `Value °C`.
- Vertical scrollbar.
- One type icon per sensor (see 1.2).
- All sensors listed and updated live.

### 3.5 Bottom row
- Bottom of the fan panel: `Minimize` button (live position in the real app:
  about two thirds across the fan panel, on the window's bottom edge).
- Bottom of the sensor panel: `Preferences...` and `About...` buttons.

### 3.6 Visual fidelity
- At least 90 % visual similarity to the real Macs Fan Control window:
  same arrangement, panel proportions, spacing, fonts, colours, icons and
  interaction flow, adapted to our own branding.

---

## 4. Fan-control dialog

Title: `Change fan control for the '<fan>' fan`.

Contents:
- Radio button **Constant RPM value**, with an RPM input field.
- Radio button **Sensor-based value**, with a sensor dropdown that includes
  icons (for example `CPU Core (average)`).
- Spinner: **Temperature that the fan speed will start to increase from:**
  default 50 °C.
- Spinner: **Maximum temperature:** default 85 °C.
- Buttons **OK** and **Cancel**.

Behaviour:
- Selecting a radio enables only its own fields.
- OK applies the choice to that fan; Cancel changes nothing.
- Values are validated against the fan's real min/max before applying.

---

## 5. Presets

- A preset stores the control mode and settings of every fan, plus the two
  temperatures where relevant.
- Operations: save, switch, rename, delete, edit/overwrite.
- Reachable from the preset dropdown and the gear menu.
- Unsaved changes show `Custom*` in the dropdown.
- Switching presets applies the stored settings immediately.
- Presets are stored on this computer, outside this project folder.

---

## 6. Tray, startup and background running

- Minimize-to-tray keeps the app running and monitoring.
- Tray icon has a menu to restore the window, switch presets and quit.
- Optional "start with Windows" setting that the user can enable or disable.
- Closing the window follows the chosen preference (tray or exit), and an exit
  always restores Auto first (section 9).

---

## 7. Preferences window

A separate window with a tab bar; the window title carries the active tab
(`Preferences: <tab>`). Tabs in our app: **General**, **Sensors**,
**Tray icon**.

### 7.1 General
- Start with Windows: start the app minimised to the tray when the user logs
  in (on by default).
- Check for app updates when the app starts.
- Interface language choice.
- A button that opens the translation folder.

### 7.2 Sensors
- Choose which extra temperature sources are read:
  - connected NVMe/SATA drives,
  - including external drives (Thunderbolt/USB),
  - eGPUs connected via Thunderbolt.
- Show temperatures in Fahrenheit instead of Celsius.
- Show precise values (one decimal) when the sensor can provide them.

### 7.3 Tray icon
- Choose the tray icon look: coloured, monochrome or none.
- Show the readings in two lines to save space.
- Show a symbol for the current fan/sensor.
- Enable a local log (needs a restart) and a button that opens the log file.

## 8. About dialog

- Our own title, our own icon and our own version number.
- One line saying what the app does and that it is an independent learning
  project.
- A short safety note of our own wording.
- A `Close` button.

---

## 9. Safety rules

- Never request a fan speed below its minimum or above its maximum.
- If a sensor needed by a sensor-based rule cannot be read, that fan returns to
  Auto and the UI says why.
- If the app closes, is killed, or crashes, the helper must restore every fan to
  Auto (watchdog / cleanup path).
- At very high temperatures the app shows a warning and switches fans to full
  speed within their allowed maximum.
- A fan write is refused if the last valid reading is stale.
- All safety decisions are logged locally (without personal data) so failures
  can be diagnosed.

---

## 10. Performance

- Main window visible in under 2 seconds on this machine.
- Live readings refresh every 1–2 seconds.
- The UI never blocks while reading or writing the SMC.
- Independent work runs in parallel; expensive parts load only when needed.
- The helper process is started once and reused, not restarted per reading.

---

## 11. Branding

- App name: **SmcFanRepare**.
- Our own icon and About text.
- No Macs Fan Control, Crystal Idea or Apple name, logo, icon, text, code,
  driver or image is copied into the app.

---

## 12. Settings and storage

- Settings, presets and window state are saved on this computer outside this
  project folder (for example under the user's application-data folder).
- Settings survive restart.
- Corrupt or missing settings fall back to safe defaults (all fans Auto).

---

## 13. Simulator and self-check

- The app includes a **pretend fan chip (simulator)** that needs no hardware.
- The simulator drives the real app end to end: fans, sensors, control modes,
  dialog, presets, settings, tray.
- The self-check:
  - starts the app against the simulator,
  - exercises the main flows,
  - saves a screenshot of every error,
  - records the start time and memory use,
  - writes results into the `checks` folder,
  - closes the app cleanly.
- The self-check runs after every change, and every error is fixed.
- Real hardware is tested only after the simulator passes.

---

## 14. Packaging

- An installed desktop app with its own icon.
- A shortcut on the user's desktop.
- No build tools or compiled native packages: Electron with plain HTML, CSS and
  JavaScript.
