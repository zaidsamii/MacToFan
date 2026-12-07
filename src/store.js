'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

// Settings live in the user's application-data folder, never in the project.
// Nothing personal is written here: only our own settings and presets.

const DEFAULTS = {
  version: 3,
  activePresetId: 'auto',
  // The controls that were in force when the app last ran. A preset that was
  // switched away from is not stored here: the preset itself already has it.
  custom: null,
  presets: [],
  general: {
    // The app is started by the user, never on its own at login. It can be
    // switched on in Settings when someone wants that.
    startWithWindows: false,
  },
  sensors: {
    fahrenheit: false,
    precise: false,
  },
  tray: {
    minimizeToTray: false,
  },
  smartAuto: {
    version: 1,
    profile: 'balanced',
    overrides: {},
  },
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only known settings keys are kept when loading so removed options never linger.
function mergeWithDefaults(parsed) {
  const safe = isPlainObject(parsed) ? parsed : {};
  const merged = {
    version: DEFAULTS.version,
    activePresetId: typeof safe.activePresetId === 'string' ? safe.activePresetId : DEFAULTS.activePresetId,
    custom: safe.custom !== undefined ? safe.custom : DEFAULTS.custom,
    presets: Array.isArray(safe.presets) ? safe.presets : [],
    smartAuto: isPlainObject(safe.smartAuto) ? safe.smartAuto : { ...DEFAULTS.smartAuto },
  };
  for (const group of ['general', 'sensors', 'tray']) {
    const groupValue = isPlainObject(safe[group]) ? safe[group] : {};
    const nextGroup = {};
    for (const key of Object.keys(DEFAULTS[group])) {
      nextGroup[key] = Object.prototype.hasOwnProperty.call(groupValue, key)
        ? groupValue[key]
        : DEFAULTS[group][key];
    }
    merged[group] = nextGroup;
  }
  return merged;
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function load() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return mergeWithDefaults(parsed);
  } catch {
    return mergeWithDefaults({});
  }
}

function save(settings) {
  const target = settingsPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(temp, target);
  return target;
}

module.exports = { settingsPath, load, save, DEFAULTS };
