'use strict';

function buildTrayTemplate({ state, snapshot, onShow, onPresetClick, onDiagnose, onQuit }) {
  const fans = (snapshot && Array.isArray(snapshot.fans) ? snapshot.fans : []);
  const presets = (state && Array.isArray(state.presets) ? state.presets : []);
  const activeId = state ? state.activeId : 'auto';

  const fanItems = fans.map((fan) => {
    const modeLabel =
      fan.control.mode === 'constant'
        ? `${fan.control.rpm} RPM`
        : fan.control.mode === 'sensor'
          ? 'Sensor'
          : 'Auto';
    return {
      label: `${fan.name}: ${fan.actual ?? '—'} RPM (${modeLabel})`,
      enabled: false,
    };
  });

  const presetItems = presets.map((preset) => ({
    label: preset.name,
    type: 'radio',
    checked: preset.id === activeId,
    click: () => onPresetClick && onPresetClick(preset.id),
  }));

  return [
    { label: 'Show MacToFan', click: onShow },
    ...(fanItems.length ? [{ type: 'separator' }, { label: 'Available fans:', enabled: false }, ...fanItems] : []),
    { type: 'separator' },
    { label: 'Fan presets:', enabled: false },
    ...presetItems,
    { type: 'separator' },
    { label: 'Copy Diagnose Report', click: onDiagnose },
    { label: 'Quit', click: onQuit },
  ];
}

module.exports = { buildTrayTemplate };
