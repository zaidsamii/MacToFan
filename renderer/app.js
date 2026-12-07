'use strict';

const els = {
  notice: document.getElementById('notice'),
  fanRows: document.getElementById('fanRows'),
  sensorRows: document.getElementById('sensorRows'),
  fanEmpty: document.getElementById('fanEmpty'),
  sensorEmpty: document.getElementById('sensorEmpty'),
  sensorValueHeader: document.getElementById('sensorValueHeader'),
  btnMinimize: document.getElementById('btnMinimize'),
  btnTitleMinimize: document.getElementById('btnTitleMinimize'),
  btnTitleClose: document.getElementById('btnTitleClose'),
  btnSettings: document.getElementById('btnSettings'),
  btnAbout: document.getElementById('btnAbout'),
  settingsDialog: document.getElementById('settingsDialog'),
  optStartWithWindows: document.getElementById('optStartWithWindows'),
  optMinimizeToTray: document.getElementById('optMinimizeToTray'),
  optFahrenheit: document.getElementById('optFahrenheit'),
  optPrecise: document.getElementById('optPrecise'),
  aboutDialog: document.getElementById('aboutDialog'),
  aboutVersion: document.getElementById('aboutVersion'),
  aboutMode: document.getElementById('aboutMode'),
  fanDialog: document.getElementById('fanDialog'),
  fanForm: document.getElementById('fanForm'),
  dialogFan: document.getElementById('dialogFan'),
  dialogError: document.getElementById('dialogError'),
  dialogCancel: document.getElementById('dialogCancel'),
  modeAuto: document.getElementById('modeAuto'),
  modeCustom: document.getElementById('modeCustom'),
  customFields: document.getElementById('customFields'),
  kindConstant: document.getElementById('kindConstant'),
  kindSensor: document.getElementById('kindSensor'),
  constantFields: document.getElementById('constantFields'),
  sensorFields: document.getElementById('sensorFields'),
  rpmInput: document.getElementById('rpmInput'),
  rpmSlider: document.getElementById('rpmSlider'),
  rpmMinLabel: document.getElementById('rpmMinLabel'),
  rpmMaxLabel: document.getElementById('rpmMaxLabel'),
  sensorPicker: document.getElementById('sensorPicker'),
  sensorButton: document.getElementById('sensorButton'),
  sensorValue: document.getElementById('sensorValue'),
  sensorList: document.getElementById('sensorList'),
  startTemp: document.getElementById('startTemp'),
  maxTemp: document.getElementById('maxTemp'),
  startTempUnit: document.getElementById('startTempUnit'),
  maxTempUnit: document.getElementById('maxTempUnit'),
  curvePreview: document.getElementById('curvePreview'),
  presetSelect: document.getElementById('presetSelect'),
  btnGear: document.getElementById('btnGear'),
  gearWrap: document.querySelector('.gear-wrap'),
  gearMenu: document.getElementById('gearMenu'),
  nameDialog: document.getElementById('nameDialog'),
  nameForm: document.getElementById('nameForm'),
  nameTitle: document.getElementById('nameTitle'),
  nameInput: document.getElementById('nameInput'),
  nameHint: document.getElementById('nameHint'),
  nameError: document.getElementById('nameError'),
  nameCancel: document.getElementById('nameCancel'),
  nameOk: document.getElementById('nameOk'),
  confirmDialog: document.getElementById('confirmDialog'),
  confirmTitle: document.getElementById('confirmTitle'),
  confirmText: document.getElementById('confirmText'),
  confirmCancel: document.getElementById('confirmCancel'),
  confirmOk: document.getElementById('confirmOk'),
};

const MODE_TEXT = {
  hardware: 'Reading the fan chip directly.',
  simulator: 'Running on the simulated fan chip.',
  monitor: 'Monitoring only.',
};

const SVG_NS = 'http://www.w3.org/2000/svg';

function useIcon(symbolId, className) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.append(use);
  return svg;
}

function fanIcon() {
  return useIcon('icon-fan', 'icon');
}

function sensorKind(name) {
  const text = String(name || '');
  if (/^gpu/i.test(text)) return 'gpu';
  if (/^battery/i.test(text)) return 'battery';
  if (/^cpu/i.test(text)) return 'cpu';
  return 'thermometer';
}

function sensorIcon(name) {
  return useIcon(`icon-${sensorKind(name)}`, 'sensor-icon');
}

let fanSignature = '';
let sensorSignature = '';
let appInfo = { version: '', mode: '' };
let lastSnapshot = null;
let currentSettings = { sensors: { fahrenheit: false, precise: false } };

// Dialog state --------------------------------------------------------------
let dialogFan = null;
let dialogMode = 'auto';
let dialogKind = 'constant';
let dialogSensorKey = null;
let pickerOpen = false;

// Preset state --------------------------------------------------------------
let presetState = { presets: [], activeId: 'custom', activeName: 'Custom', dirty: true };
let presetSignature = '';
let nameMode = 'save-as';
let nameTargetId = null;
let confirmTargetId = null;

function formatRpm(value) {
  return Number.isFinite(value) ? String(Math.round(value)) : '—';
}

function formatTemp(value) {
  if (!Number.isFinite(value)) return '—';
  const sensorSettings = (currentSettings && currentSettings.sensors) || {};
  const converted = sensorSettings.fahrenheit ? (value * 9) / 5 + 32 : value;
  const text = sensorSettings.precise ? converted.toFixed(1) : String(Math.round(converted));
  return `${text} ${sensorSettings.fahrenheit ? '°F' : '°C'}`;
}

function syncSettingsDialog(data) {
  if (!data) return;
  const general = data.general || {};
  const tray = data.tray || {};
  const sensors = data.sensors || {};
  if (els.optStartWithWindows) els.optStartWithWindows.checked = !!general.startWithWindows;
  if (els.optMinimizeToTray) els.optMinimizeToTray.checked = !!tray.minimizeToTray;
  if (els.optFahrenheit) els.optFahrenheit.checked = !!sensors.fahrenheit;
  if (els.optPrecise) els.optPrecise.checked = !!sensors.precise;
}

function applySettings(next) {
  if (!next) return;
  currentSettings = next;
  syncSettingsDialog(next);
  const fahrenheit = !!(next.sensors && next.sensors.fahrenheit);
  if (els.sensorValueHeader) {
    els.sensorValueHeader.textContent = fahrenheit ? 'Value °F' : 'Value °C';
  }
  if (lastSnapshot) render(lastSnapshot);
}

function sensorByKey(key) {
  if (!lastSnapshot || !Array.isArray(lastSnapshot.sensors)) return null;
  return lastSnapshot.sensors.find((sensor) => sensor.key === key) || null;
}

// Fans ---------------------------------------------------------------------
function buildFanRows(fans) {
  els.fanRows.textContent = '';
  for (const fan of fans) {
    const row = document.createElement('tr');
    row.dataset.index = String(fan.index);

    const name = document.createElement('td');
    name.className = 'cell-name';
    const nameBox = document.createElement('span');
    nameBox.className = 'cell-fan-name';
    const label = document.createElement('span');
    label.textContent = fan.name;
    nameBox.append(fanIcon(), label);
    name.append(nameBox);

    const rpm = document.createElement('td');
    rpm.className = 'cell-rpm';
    const speed = document.createElement('div');
    speed.className = 'speed';
    const readings = document.createElement('div');
    readings.className = 'readings';
    const min = document.createElement('span');
    min.className = 'rpm-min';
    const current = document.createElement('strong');
    current.className = 'rpm-cur';
    const max = document.createElement('span');
    max.className = 'rpm-max';
    readings.append(min, current, max);

    const track = document.createElement('div');
    track.className = 'rpm-track';
    track.setAttribute('aria-hidden', 'true');
    const fill = document.createElement('span');
    track.append(fill);
    speed.append(readings, track);
    rpm.append(speed);

    const control = document.createElement('td');
    control.className = 'cell-control';
    const group = document.createElement('div');
    group.className = 'control-group';
    const autoButton = document.createElement('button');
    autoButton.type = 'button';
    autoButton.className = 'ctl-auto';
    autoButton.textContent = 'Auto';
    autoButton.title = 'Return this fan to automatic control';
    autoButton.addEventListener('click', () => applyAuto(fan.index));

    const customButton = document.createElement('button');
    customButton.type = 'button';
    customButton.className = 'ctl-custom control-chip';
    const chipLabel = document.createElement('span');
    chipLabel.className = 'chip-label';
    chipLabel.textContent = 'Auto';
    customButton.append(chipLabel, useIcon('icon-chevron', 'icon'));
    customButton.addEventListener('click', () => openFanDialog(fan.index));
    group.append(autoButton, customButton);
    control.append(group);

    row.append(name, rpm, control);
    els.fanRows.append(row);
  }
}

function updateFanRows(fans) {
  for (const fan of fans) {
    const row = els.fanRows.querySelector(`tr[data-index="${fan.index}"]`);
    if (!row) continue;
    row.querySelector('.rpm-min').textContent = formatRpm(fan.min);
    row.querySelector('.rpm-cur').textContent = formatRpm(fan.actual);
    row.querySelector('.rpm-max').textContent = formatRpm(fan.max);

    const iconEl = row.querySelector('.cell-fan-name .icon');
    if (iconEl) iconEl.classList.toggle('running', Number.isFinite(fan.actual) && fan.actual > 0);

    const trackFill = row.querySelector('.rpm-track span');
    if (trackFill) {
      const span = fan.max - fan.min;
      const pct = span > 0 && Number.isFinite(fan.actual)
        ? Math.max(0, Math.min(100, ((fan.actual - fan.min) / span) * 100))
        : 0;
      trackFill.style.setProperty('--level', `${pct.toFixed(1)}%`);
    }

    const autoButton = row.querySelector('.ctl-auto');
    const customButton = row.querySelector('.ctl-custom');
    const chipLabel = customButton.querySelector('.chip-label');
    const mode = fan.control.mode;
    const isCustom = mode !== 'auto';

    autoButton.classList.toggle('active', mode === 'auto');
    autoButton.hidden = !isCustom;
    autoButton.disabled = !fan.writable || mode === 'auto';
    customButton.classList.toggle('active', isCustom);
    customButton.classList.toggle('has-auto', isCustom);
    customButton.disabled = !fan.writable;

    let text = 'Auto';
    if (mode === 'constant') {
      text = `${formatRpm(fan.control.rpm)} RPM`;
    } else if (mode === 'sensor') {
      const sensor = sensorByKey(fan.control.sensor);
      text = `Based on ${sensor ? sensor.name : 'a sensor'}`;
    }
    if (chipLabel) chipLabel.textContent = text;
    customButton.title = text;
  }
}

async function applyAuto(index) {
  const result = await window.smr.setAuto(index);
  if (result && result.ok === false) {
    showNotice(result.error);
  }
}

function sensorStateClass(value) {
  if (!Number.isFinite(value)) return 'safe';
  if (value > 90) return 'hot';
  if (value > 60) return 'warm';
  return 'safe';
}

// Sensors ------------------------------------------------------------------
function buildSensorRows(sensors) {
  els.sensorRows.textContent = '';
  for (const sensor of sensors) {
    const row = document.createElement('tr');
    row.dataset.key = sensor.key;
    row.className = sensorStateClass(sensor.value);

    const name = document.createElement('td');
    name.className = 'cell-name';
    const nameBox = document.createElement('span');
    nameBox.className = 'cell-sensor-name';
    const label = document.createElement('span');
    label.textContent = sensor.name;
    nameBox.append(sensorIcon(sensor.name), label);
    name.append(nameBox);

    const value = document.createElement('td');
    value.className = 'cell-value';
    value.textContent = formatTemp(sensor.value);
    row.append(name, value);
    els.sensorRows.append(row);
  }
}

function updateSensorRows(sensors) {
  for (const sensor of sensors) {
    const row = els.sensorRows.querySelector(`tr[data-key="${sensor.key}"]`);
    if (!row) continue;
    row.className = sensorStateClass(sensor.value);
    row.querySelector('.cell-value').textContent = formatTemp(sensor.value);
  }
}

// Whole window -------------------------------------------------------------
function render(snapshot) {
  if (!snapshot) return;
  lastSnapshot = snapshot;
  const fans = Array.isArray(snapshot.fans) ? snapshot.fans : [];
  const sensors = Array.isArray(snapshot.sensors) ? snapshot.sensors : [];

  els.notice.hidden = !snapshot.notice;
  els.notice.textContent = snapshot.notice || '';

  const smartAutoBar = document.getElementById('smartAutoBar');
  const smartAutoStatus = document.getElementById('smartAutoStatus');
  const smartAutoProfile = document.getElementById('smartAutoProfile');
  if (smartAutoBar && snapshot.smartAuto) {
    smartAutoBar.hidden = !snapshot.smartAuto.active;
    if (snapshot.smartAuto.active) {
      if (smartAutoStatus) smartAutoStatus.textContent = snapshot.smartAuto.status || 'Smart Auto active';
      if (smartAutoProfile && snapshot.smartAuto.config && document.activeElement !== smartAutoProfile) {
        smartAutoProfile.value = snapshot.smartAuto.config.profile || 'balanced';
      }
    }
  }

  const nextFanSignature = fans.map((fan) => `${fan.index}:${fan.writable}`).join('|');
  if (nextFanSignature !== fanSignature) {
    fanSignature = nextFanSignature;
    buildFanRows(fans);
  }
  updateFanRows(fans);
  // Before the first reading the table is not empty, it is still being filled.
  const starting = snapshot.ready === false;
  const fanGrid = els.fanRows.closest('table');
  if (fanGrid) fanGrid.hidden = !starting && fans.length === 0;
  els.fanEmpty.textContent = starting
    ? 'Opening the fan chip…'
    : 'No controllable fans detected, monitoring only';
  els.fanEmpty.hidden = fans.length > 0;

  const nextSensorSignature = sensors.map((sensor) => sensor.key).join('|');
  if (nextSensorSignature !== sensorSignature) {
    sensorSignature = nextSensorSignature;
    buildSensorRows(sensors);
  }
  updateSensorRows(sensors);
  const sensorGrid = els.sensorRows.closest('table');
  if (sensorGrid) sensorGrid.hidden = !starting && sensors.length === 0;
  els.sensorEmpty.textContent = starting
    ? 'Waiting for the first reading…'
    : 'No temperature sensors answered.';
  els.sensorEmpty.hidden = sensors.length > 0;

  // A live curve preview keeps the dialog honest while it is open.
  if (els.fanDialog.open && dialogKind === 'sensor') updatePreview();
}

function showNotice(text) {
  els.notice.hidden = false;
  els.notice.textContent = text;
}

// Presets ------------------------------------------------------------------
function isUserPreset(id) {
  const preset = presetState.presets.find((item) => item.id === id);
  return !!preset && !preset.builtin;
}

function renderPresets(state) {
  if (!state) return;
  presetState = state;

  const signature = state.presets.map((preset) => `${preset.id}:${preset.name}:${preset.builtin}`).join('|');
  if (signature !== presetSignature) {
    presetSignature = signature;
    els.presetSelect.textContent = '';
    for (const preset of state.presets) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      els.presetSelect.append(option);
    }
    const custom = document.createElement('option');
    custom.value = 'custom';
    custom.textContent = 'Custom*';
    els.presetSelect.append(custom);
  }

  els.presetSelect.value = state.dirty ? 'custom' : state.activeId;
  els.presetSelect.title = state.dirty
    ? `Changed since "${state.activeName}" was applied`
    : state.activeName;
  paintGearMenu();
}

function paintGearMenu() {
  const userPreset = isUserPreset(presetState.activeId);
  for (const item of els.gearMenu.querySelectorAll('[data-action]')) {
    const action = item.dataset.action;
    if (action === 'save') item.disabled = !presetState.dirty;
    else if (action === 'rename' || action === 'delete') item.disabled = !userPreset;
    else if (action === 'discard') item.disabled = !presetState.dirty;
  }
  const save = els.gearMenu.querySelector('[data-action="save"]');
  if (save) {
    save.title = userPreset ? 'Store the current fan settings in this preset' : 'Saves as a new preset';
  }
}

async function applyPreset(id) {
  if (!id) return;
  const result = await window.smr.applyPreset(id);
  if (result && result.state) renderPresets(result.state);
  if (result && result.ok === false) {
    const text = result.notes && result.notes.length ? result.notes.join(' ') : result.error;
    if (text) showNotice(text);
  }
}

function openGearMenu() {
  paintGearMenu();
  els.gearMenu.hidden = false;
  els.btnGear.setAttribute('aria-expanded', 'true');
  const first = els.gearMenu.querySelector('button:not(:disabled)');
  if (first) first.focus();
}

function closeGearMenu() {
  els.gearMenu.hidden = true;
  els.btnGear.setAttribute('aria-expanded', 'false');
}

function openNameDialog(mode, value, id, hint) {
  nameMode = mode;
  nameTargetId = id || null;
  const renaming = mode === 'rename';
  els.nameTitle.textContent = renaming ? 'Rename preset' : 'Save preset';
  els.nameOk.textContent = renaming ? 'Rename' : 'Save';
  els.nameInput.value = value || '';
  els.nameHint.textContent = hint || (renaming
    ? 'Choose a new name for this preset.'
    : 'The fan settings you see now are stored under this name.');
  els.nameError.hidden = true;
  els.nameDialog.showModal();
  els.nameInput.focus();
  els.nameInput.select();
}

function openConfirm(text) {
  els.confirmTitle.textContent = 'Delete preset';
  els.confirmText.textContent = text;
  els.confirmDialog.showModal();
  els.confirmCancel.focus();
}

els.presetSelect.addEventListener('change', async () => {
  await applyPreset(els.presetSelect.value);
});

els.btnGear.addEventListener('click', () => {
  if (els.gearMenu.hidden) openGearMenu();
  else closeGearMenu();
});

els.btnGear.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' && els.gearMenu.hidden) {
    event.preventDefault();
    openGearMenu();
  }
});

els.gearMenu.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeGearMenu();
    els.btnGear.focus();
  }
});

document.addEventListener('pointerdown', (event) => {
  if (!els.gearMenu.hidden && !els.gearWrap.contains(event.target)) closeGearMenu();
});

els.gearMenu.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  closeGearMenu();

  if (action === 'save') {
    const result = await window.smr.savePreset();
    if (result && result.needName) {
      openNameDialog(
        'save-as',
        presetState.activeName === 'Custom' ? '' : `${presetState.activeName} 2`,
        null,
        result.error || null
      );
      return;
    }
    if (result && result.state) renderPresets(result.state);
    if (result && result.ok === false && result.error) showNotice(result.error);
    return;
  }

  if (action === 'save-as') {
    openNameDialog('save-as', '');
    return;
  }

  if (action === 'rename') {
    if (!isUserPreset(presetState.activeId)) return;
    openNameDialog('rename', presetState.activeName, presetState.activeId);
    return;
  }

  if (action === 'delete') {
    if (!isUserPreset(presetState.activeId)) return;
    confirmTargetId = presetState.activeId;
    openConfirm(`Delete the preset "${presetState.activeName}"? The fans stay as they are.`);
    return;
  }

  if (action === 'discard') {
    const result = await window.smr.discardPreset();
    if (result && result.state) renderPresets(result.state);
    if (result && result.ok === false) {
      const text = result.notes && result.notes.length ? result.notes.join(' ') : result.error;
      if (text) showNotice(text);
    }
  }
});

els.nameForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = els.nameInput.value.trim();
  if (!name) {
    els.nameError.textContent = 'Enter a preset name.';
    els.nameError.hidden = false;
    return;
  }
  const result = nameMode === 'rename'
    ? await window.smr.renamePreset(nameTargetId, name)
    : await window.smr.savePresetAs(name);
  if (!result || !result.ok) {
    els.nameError.textContent = (result && result.error) || 'The preset could not be saved.';
    els.nameError.hidden = false;
    return;
  }
  els.nameDialog.close();
  if (result.state) renderPresets(result.state);
});

els.nameCancel.addEventListener('click', () => els.nameDialog.close());

els.confirmCancel.addEventListener('click', () => els.confirmDialog.close());

els.confirmOk.addEventListener('click', async () => {
  els.confirmDialog.close();
  if (!confirmTargetId) return;
  const result = await window.smr.deletePreset(confirmTargetId);
  confirmTargetId = null;
  if (result && result.state) renderPresets(result.state);
  if (result && result.ok === false && result.error) showNotice(result.error);
});

// Fan dialog ---------------------------------------------------------------
function setDialogMode(mode) {
  dialogMode = mode === 'custom' ? 'custom' : 'auto';
  els.modeAuto.checked = dialogMode === 'auto';
  els.modeCustom.checked = dialogMode === 'custom';
  els.customFields.disabled = dialogMode !== 'custom';
}

function setDialogKind(kind) {
  dialogKind = kind === 'sensor' ? 'sensor' : 'constant';
  els.kindConstant.checked = dialogKind === 'constant';
  els.kindSensor.checked = dialogKind === 'sensor';
  els.constantFields.hidden = dialogKind !== 'constant';
  els.sensorFields.hidden = dialogKind !== 'sensor';
  if (dialogKind === 'sensor') updatePreview();
}

function setRpm(value) {
  const rpm = Math.round(Number(value));
  if (!dialogFan || !Number.isFinite(rpm)) return;
  const clamped = Math.max(dialogFan.min, Math.min(dialogFan.max, rpm));
  els.rpmInput.value = String(clamped);
  els.rpmSlider.value = String(clamped);
}

// The same straight line the engine uses: minimum at the start temperature,
// maximum at the full-speed temperature.
function curveRpm(fan, temperature, startTemp, maxTemp) {
  const span = maxTemp - startTemp;
  if (!(span > 0)) return null;
  const ratio = Math.max(0, Math.min(1, (temperature - startTemp) / span));
  return Math.round(fan.min + (fan.max - fan.min) * ratio);
}

function isFahrenheit() {
  return !!(currentSettings && currentSettings.sensors && currentSettings.sensors.fahrenheit);
}

function toDisplayTemp(celsius) {
  return isFahrenheit() ? Math.round((celsius * 9) / 5 + 32) : celsius;
}

function toCelsius(displayTemp) {
  return isFahrenheit() ? ((displayTemp - 32) * 5) / 9 : displayTemp;
}

function updatePreview() {
  if (!dialogFan) return;
  const sensor = sensorByKey(dialogSensorKey);
  const start = toCelsius(Number(els.startTemp.value));
  const max = toCelsius(Number(els.maxTemp.value));
  if (!sensor) {
    els.curvePreview.textContent = 'No sensor is chosen yet.';
    return;
  }
  if (!Number.isFinite(sensor.value)) {
    els.curvePreview.textContent = `${sensor.name} is not answering right now.`;
    return;
  }
  if (!(max > start)) {
    els.curvePreview.textContent = 'The full-speed temperature must be above the start temperature.';
    return;
  }
  const rpm = curveRpm(dialogFan, sensor.value, start, max);
  els.curvePreview.textContent =
    `${sensor.name}: ${formatTemp(sensor.value)} → about ${formatRpm(rpm)} RPM`;
}

function renderSensorPicker() {
  const sensors = (lastSnapshot && lastSnapshot.sensors) || [];
  els.sensorList.textContent = '';
  for (const sensor of sensors) {
    const option = document.createElement('div');
    option.className = 'picker-option';
    option.setAttribute('role', 'option');
    option.setAttribute('data-key', sensor.key);
    option.setAttribute('aria-selected', String(sensor.key === dialogSensorKey));
    const label = document.createElement('span');
    label.textContent = sensor.name;
    option.append(sensorIcon(sensor.name), label);
    option.addEventListener('click', () => chooseSensor(sensor.key));
    els.sensorList.append(option);
  }
}

function paintSensorButton() {
  const sensor = sensorByKey(dialogSensorKey);
  els.sensorValue.textContent = '';
  if (!sensor) {
    els.sensorValue.textContent = 'No sensor available';
    return;
  }
  const label = document.createElement('span');
  label.textContent = sensor.name;
  els.sensorValue.append(sensorIcon(sensor.name), label);
}

function chooseSensor(key) {
  dialogSensorKey = key;
  paintSensorButton();
  for (const option of els.sensorList.querySelectorAll('.picker-option')) {
    option.setAttribute('aria-selected', String(option.dataset.key === key));
  }
  closePicker();
  updatePreview();
}

function openPicker() {
  pickerOpen = true;
  els.sensorList.hidden = false;
  els.sensorButton.setAttribute('aria-expanded', 'true');
  const selected = els.sensorList.querySelector('[aria-selected="true"]');
  const first = selected || els.sensorList.querySelector('.picker-option');
  if (first) first.classList.add('focused');
  els.sensorList.focus();
  if (first) first.scrollIntoView({ block: 'nearest' });
}

function closePicker() {
  pickerOpen = false;
  els.sensorList.hidden = true;
  els.sensorButton.setAttribute('aria-expanded', 'false');
  for (const option of els.sensorList.querySelectorAll('.focused')) {
    option.classList.remove('focused');
  }
}

function movePickerFocus(direction) {
  const options = [...els.sensorList.querySelectorAll('.picker-option')];
  if (options.length === 0) return;
  const current = options.findIndex((option) => option.classList.contains('focused'));
  const next = Math.max(0, Math.min(options.length - 1, (current < 0 ? 0 : current) + direction));
  options.forEach((option, index) => option.classList.toggle('focused', index === next));
  options[next].scrollIntoView({ block: 'nearest' });
}

function openFanDialog(index) {
  const fan = lastSnapshot && lastSnapshot.fans.find((item) => item.index === index);
  if (!fan || !fan.writable) return;

  dialogFan = fan;
  els.dialogFan.textContent = `${fan.name} — ${formatRpm(fan.min)} to ${formatRpm(fan.max)} RPM`;
  els.rpmInput.min = String(fan.min);
  els.rpmInput.max = String(fan.max);
  els.rpmSlider.min = String(fan.min);
  els.rpmSlider.max = String(fan.max);
  els.rpmMinLabel.textContent = `${formatRpm(fan.min)} RPM`;
  els.rpmMaxLabel.textContent = `${formatRpm(fan.max)} RPM`;

  const control = fan.control || { mode: 'auto' };
  setDialogMode(control.mode === 'auto' ? 'auto' : 'custom');
  setDialogKind(control.mode === 'sensor' ? 'sensor' : 'constant');

  setRpm(control.mode === 'constant' && Number.isFinite(control.rpm)
    ? control.rpm
    : Math.round((fan.min + fan.max) / 2));

  const unit = isFahrenheit() ? '°F' : '°C';
  if (els.startTempUnit) els.startTempUnit.textContent = unit;
  if (els.maxTempUnit) els.maxTempUnit.textContent = unit;
  els.startTemp.value = String(toDisplayTemp(Number.isFinite(control.start) ? control.start : 50));
  els.maxTemp.value = String(toDisplayTemp(Number.isFinite(control.maxTemp) ? control.maxTemp : 85));

  const sensors = (lastSnapshot && lastSnapshot.sensors) || [];
  const savedExists = control.sensor && sensors.some((item) => item.key === control.sensor);
  const fallback =
    sensors.find((item) => item.key === 'TC0P') ||
    sensors.find((item) => item.key === 'cpu-average') ||
    sensors.filter((item) => item.key.startsWith('TC') && Number.isFinite(item.value)).sort((a, b) => b.value - a.value)[0] ||
    sensors[0] ||
    null;
  dialogSensorKey = savedExists ? control.sensor : (fallback ? fallback.key : null);
  renderSensorPicker();
  paintSensorButton();
  updatePreview();
  if (control.mode === 'sensor' && control.sensor && !savedExists && fallback) {
    els.curvePreview.textContent = `Saved sensor "${control.sensor}" is missing; using ${fallback.name}.`;
  }

  els.dialogError.hidden = true;
  els.fanDialog.showModal();
  if (dialogMode === 'custom' && dialogKind === 'constant') els.rpmInput.select();
}

function dialogError(text) {
  els.dialogError.textContent = text;
  els.dialogError.hidden = false;
}

els.modeAuto.addEventListener('change', () => setDialogMode('auto'));
els.modeCustom.addEventListener('change', () => setDialogMode('custom'));
els.kindConstant.addEventListener('change', () => setDialogKind('constant'));
els.kindSensor.addEventListener('change', () => setDialogKind('sensor'));

els.rpmInput.addEventListener('input', () => {
  const rpm = Number(els.rpmInput.value);
  if (Number.isFinite(rpm)) els.rpmSlider.value = String(rpm);
});
els.rpmInput.addEventListener('change', () => setRpm(els.rpmInput.value));
els.rpmSlider.addEventListener('input', () => setRpm(els.rpmSlider.value));

els.sensorButton.addEventListener('click', () => {
  if (pickerOpen) closePicker();
  else openPicker();
});
els.sensorButton.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' && !pickerOpen) {
    event.preventDefault();
    openPicker();
  }
});
els.sensorList.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    movePickerFocus(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    movePickerFocus(-1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const focused = els.sensorList.querySelector('.picker-option.focused');
    if (focused) chooseSensor(focused.dataset.key);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closePicker();
    els.sensorButton.focus();
  }
});
document.addEventListener('pointerdown', (event) => {
  if (pickerOpen && !els.sensorPicker.contains(event.target)) closePicker();
});

els.startTemp.addEventListener('input', updatePreview);
els.maxTemp.addEventListener('input', updatePreview);

els.fanForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!dialogFan) return;

  if (dialogMode === 'auto') {
    const result = await window.smr.setAuto(dialogFan.index);
    if (!result || !result.ok) {
      dialogError(result && result.error ? result.error : 'The fan did not go back to Auto.');
      return;
    }
    els.fanDialog.close();
    return;
  }

  if (dialogKind === 'constant') {
    const rpm = Number(els.rpmInput.value);
    if (!Number.isFinite(rpm) || rpm <= 0) {
      dialogError('Enter a speed in RPM.');
      return;
    }
    const result = await window.smr.setConstant(dialogFan.index, rpm);
    if (!result || !result.ok) {
      dialogError(result && result.error ? result.error : 'The fan did not accept this speed.');
      return;
    }
    els.fanDialog.close();
    if (result.note) showNotice(result.note);
    return;
  }

  const startRaw = Number(els.startTemp.value);
  const maxRaw = Number(els.maxTemp.value);
  if (!Number.isFinite(startRaw) || !Number.isFinite(maxRaw)) {
    dialogError(`Enter both temperatures in ${isFahrenheit() ? '°F' : '°C'}.`);
    return;
  }
  const start = Math.round(toCelsius(startRaw) * 10) / 10;
  const max = Math.round(toCelsius(maxRaw) * 10) / 10;
  if (!(max > start)) {
    dialogError('The full-speed temperature must be above the start temperature.');
    return;
  }
  if (!dialogSensorKey) {
    dialogError('Choose a temperature sensor first.');
    return;
  }
  const result = await window.smr.setSensor(dialogFan.index, dialogSensorKey, start, max);
  if (!result || !result.ok) {
    dialogError(result && result.error ? result.error : 'The fan did not accept this curve.');
    return;
  }
  els.fanDialog.close();
});

els.dialogCancel.addEventListener('click', () => {
  closePicker();
  els.fanDialog.close();
});
els.fanDialog.addEventListener('close', closePicker);

// Draggable pane splitter --------------------------------------------------
(() => {
  const splitter = document.querySelector('.splitter');
  const panes = document.querySelector('.panes');
  const fanPane = document.querySelector('.pane-fans');
  if (!splitter || !panes || !fanPane) return;
  let dragging = false;
  splitter.addEventListener('pointerdown', (event) => {
    dragging = true;
    splitter.setPointerCapture(event.pointerId);
  });
  splitter.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const rect = panes.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(40, Math.min(80, ((event.clientX - rect.left) / rect.width) * 100));
    fanPane.style.flex = `0 0 ${pct.toFixed(1)}%`;
  });
  const stopDrag = () => { dragging = false; };
  splitter.addEventListener('pointerup', stopDrag);
  splitter.addEventListener('pointercancel', stopDrag);
})();

// Chrome -------------------------------------------------------------------
els.btnMinimize.addEventListener('click', () => window.smr.minimize());
els.btnTitleMinimize.addEventListener('click', () => window.smr.minimize());
els.btnTitleClose.addEventListener('click', () => window.smr.closeWindow());
els.btnSettings.addEventListener('click', () => {
  syncSettingsDialog(currentSettings);
  els.settingsDialog.showModal();
});

async function updateSetting(group, key, value) {
  const updated = await window.smr.updateSettings({ [group]: { [key]: value } });
  applySettings(updated);
}

els.optStartWithWindows.addEventListener('change', (e) => updateSetting('general', 'startWithWindows', e.target.checked));
els.optMinimizeToTray.addEventListener('change', (e) => updateSetting('tray', 'minimizeToTray', e.target.checked));
els.optFahrenheit.addEventListener('change', (e) => updateSetting('sensors', 'fahrenheit', e.target.checked));
els.optPrecise.addEventListener('change', (e) => updateSetting('sensors', 'precise', e.target.checked));

els.btnAbout.addEventListener('click', async () => {
  els.aboutVersion.textContent = `Version ${appInfo.version || '0.1.0'}`;
  els.aboutMode.textContent = MODE_TEXT[appInfo.mode] || '';
  els.aboutDialog.showModal();
});

const btnSelfTest = document.getElementById('btnSelfTest');
if (btnSelfTest) {
  btnSelfTest.addEventListener('click', async () => {
    btnSelfTest.disabled = true;
    const prev = btnSelfTest.textContent;
    btnSelfTest.textContent = 'Testing...';
    try {
      const res = await window.smr.runSelfTest();
      if (res && !res.cancelled) {
        if (res.ok) {
          showNotice(`Self-test passed: ${res.tier} (Fan 0 reached ${Math.round(res.peakAc)} RPM and restored).`);
        } else {
          showNotice(`Self-test failed (${res.tier || 'monitoring-only'}): ${res.reason}`);
        }
      }
    } catch (err) {
      showNotice(`Self-test error: ${err.message}`);
    } finally {
      btnSelfTest.disabled = false;
      btnSelfTest.textContent = prev;
    }
  });
}

const smartAutoProfileEl = document.getElementById('smartAutoProfile');
if (smartAutoProfileEl) {
  smartAutoProfileEl.addEventListener('change', async () => {
    await window.smr.updateSmartAuto({ profile: smartAutoProfileEl.value });
  });
}

const saApplyAdv = document.getElementById('saApplyAdv');
if (saApplyAdv) {
  saApplyAdv.addEventListener('click', async () => {
    const overrides = {};
    const warnVal = Number(document.getElementById('saWarnC')?.value);
    const critVal = Number(document.getElementById('saCritC')?.value);
    if (Number.isFinite(warnVal) && warnVal > 0) overrides.warnC = warnVal;
    if (Number.isFinite(critVal) && critVal > 0) overrides.criticalC = critVal;
    const curveRaw = (document.getElementById('saCurve')?.value || '').trim();
    if (curveRaw) {
      const pts = curveRaw.split(',').map((pair) => pair.split(':').map(Number)).filter((p) => p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length >= 2) overrides.curve = pts;
    }
    const sensorsRaw = (document.getElementById('saSensors')?.value || '').trim();
    if (sensorsRaw) {
      overrides.chosenSensors = sensorsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    }
    await window.smr.updateSmartAuto({ overrides });
  });
}

async function boot() {
  window.smr.onUpdate((snapshot) => render(snapshot));
  window.smr.onPresets((state) => renderPresets(state));
  window.smr.onSettings((next) => applySettings(next));

  try {
    const loadedSettings = await window.smr.getSettings();
    applySettings(loadedSettings);
  } catch {
    // Keep defaults if settings cannot be read yet.
  }

  try {
    const state = await window.smr.presets();
    renderPresets(state);
  } catch {
    // The preset bar stays as it is when the state cannot be read.
  }

  try {
    appInfo = await window.smr.version();
    appInfo.mode = appInfo.mode || 'monitor';
  } catch {
    appInfo = { version: '', mode: '' };
  }

  try {
    const snapshot = await window.smr.getSnapshot();
    if (snapshot) render(snapshot);
  } catch (err) {
    showNotice(`The app could not read the engine state: ${err.message}`);
  }
}

boot();
