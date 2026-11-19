'use strict';

const BUILTINS = [
  { id: 'auto', name: 'Default Mac', builtin: true },
  { id: 'automatic', name: 'Automatic', builtin: true },
  { id: 'full', name: 'Full blast', builtin: true },
];

const MODES = ['auto', 'constant', 'sensor'];
const MAX_NAME = 40;

function cleanName(value) {
  return String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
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

function planFor(preset, snapshot) {
  const fans = (snapshot && snapshot.fans) || [];
  if (preset.id === 'auto' || preset.id === 'automatic') {
    return fans.map((fan) => ({ index: fan.index, mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null }));
  }
  if (preset.id === 'full') {
    return fans.map((fan) => ({
      index: fan.index,
      mode: 'constant',
      rpm: fan.max,
      sensor: null,
      start: null,
      maxTemp: null,
    }));
  }
  return (preset.fans || []).map((fan) => ({ ...fan }));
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
  capture,
  sameControls,
  planFor,
  matches,
  makePreset,
  nameTaken,
};
