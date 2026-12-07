'use strict';

const { heldMaxRpm } = require('./safety');
const { ALGORITHM_VERSION, profiles, mergeConfig, defaultConfig } = require('./smart-auto-config');

// Presets are a stored control choice for every fan. The built-in presets
// are made here, never stored, so they can never be renamed or deleted by
// accident. A user preset keeps the control of each fan at the moment it was
// saved.

const BUILTINS = [
  { id: 'auto', name: 'Default Mac', builtin: true },
  {
    id: 'automatic',
    name: 'Automatic',
    builtin: true,
    smartAuto: { version: ALGORITHM_VERSION, profile: 'balanced', overrides: {} },
  },
  { id: 'full', name: 'Full blast', builtin: true },
];

function normalizeSmartAuto(raw) {
  const safe = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const profile = typeof safe.profile === 'string' && profiles[safe.profile] ? safe.profile : 'balanced';
  const overrides = safe.overrides && typeof safe.overrides === 'object' && !Array.isArray(safe.overrides)
    ? safe.overrides
    : {};
  return {
    version: ALGORITHM_VERSION,
    profile,
    overrides,
    resolved: mergeConfig(mergeConfig(defaultConfig, profiles[profile]), overrides),
  };
}

const MODES = ['auto', 'constant', 'sensor'];
const MAX_NAME = 40;

function cleanName(value) {
  const text = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
  return text;
}

function isBuiltinId(id) {
  return BUILTINS.some((preset) => preset.id === id);
}

function normalizeFan(fan) {
  const control = (fan && fan.control) || {};
  const mode = MODES.includes(control.mode) ? control.mode : 'auto';
  const sensorMode = mode === 'sensor';
  return {
    index: fan.index,
    mode,
    rpm: mode === 'constant' && Number.isFinite(control.rpm) ? Math.round(control.rpm) : null,
    sensor: sensorMode && control.sensor ? control.sensor : null,
    start: sensorMode && Number.isFinite(control.start) ? Math.round(control.start) : null,
    maxTemp: sensorMode && Number.isFinite(control.maxTemp) ? Math.round(control.maxTemp) : null,
  };
}

// The control of every fan, in the shape a preset stores.
function capture(snapshot) {
  const fans = (snapshot && snapshot.fans) || [];
  return fans.map(normalizeFan);
}

function sameFan(a, b) {
  return (
    a.index === b.index &&
    a.mode === b.mode &&
    a.rpm === b.rpm &&
    a.sensor === b.sensor &&
    a.start === b.start &&
    a.maxTemp === b.maxTemp
  );
}

function sameControls(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((fan, position) => sameFan(fan, b[position]));
}

function defaultSensorKey(sensors) {
  if (!Array.isArray(sensors) || sensors.length === 0) return null;
  const byPref =
    sensors.find((s) => s.key === 'TC0P') ||
    sensors.find((s) => s.key === 'cpu-average') ||
    sensors
      .filter((s) => typeof s.key === 'string' && s.key.startsWith('TC') && Number.isFinite(s.value))
      .sort((a, b) => b.value - a.value)[0] ||
    sensors[0];
  return byPref ? byPref.key : null;
}

// What a preset means for the fans that are on this machine right now. The
// built-in presets are worked out from the fan ranges, so they stay right on
// any model.
function planFor(preset, snapshot) {
  const fans = (snapshot && snapshot.fans) || [];
  const sensors = (snapshot && snapshot.sensors) || [];
  if (preset.id === 'auto' || preset.id === 'automatic') {
    return fans.map((fan) => ({ index: fan.index, mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null }));
  }
  if (preset.id === 'full') {
    return fans.map((fan) => ({
      index: fan.index,
      mode: 'constant',
      rpm: heldMaxRpm(fan) ?? fan.max,
      sensor: null,
      start: null,
      maxTemp: null,
    }));
  }
  const savedByIndex = new Map((preset.fans || []).map((f) => [f.index, f]));
  const availableSensors = new Set(sensors.map((s) => s.key));
  return fans.map((fan) => {
    const saved = savedByIndex.get(fan.index);
    if (!saved) {
      return { index: fan.index, mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null };
    }
    const normalized = normalizeFan({ index: fan.index, control: saved });
    if (normalized.mode === 'sensor' && sensors.length > 0 && !availableSensors.has(normalized.sensor)) {
      const fallback = defaultSensorKey(sensors);
      if (fallback) {
        return { ...normalized, sensor: fallback, fallbackFrom: normalized.sensor };
      }
      return { index: fan.index, mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null };
    }
    return normalized;
  });
}

function matches(preset, controls, snapshot) {
  return sameControls(planFor(preset, snapshot), controls);
}

function newId() {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function makePreset(name, controls) {
  return {
    id: newId(),
    name: cleanName(name),
    builtin: false,
    fans: controls.map((fan) => ({ ...fan })),
  };
}

function nameTaken(list, name, exceptId) {
  const wanted = cleanName(name).toLowerCase();
  return list.some(
    (preset) => preset.id !== exceptId && cleanName(preset.name).toLowerCase() === wanted
  );
}

module.exports = {
  BUILTINS,
  MODES,
  MAX_NAME,
  cleanName,
  isBuiltinId,
  normalizeFan,
  normalizeSmartAuto,
  capture,
  sameControls,
  planFor,
  matches,
  makePreset,
  nameTaken,
};
