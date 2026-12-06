'use strict';

const { SENSOR_TABLE, normalizeType } = require('./keys');

const KNOWN_SENSOR_NAMES = new Map(SENSOR_TABLE.map((s) => [s.key, s.name]));

function discoverSmcTable(enumeratedKeys = [], fnumCount = null) {
  const byKey = new Map();
  for (const item of enumeratedKeys) {
    if (!item || typeof item.key !== 'string') continue;
    byKey.set(item.key, {
      key: item.key,
      size: Number.isFinite(item.size) ? item.size : 0,
      type: normalizeType(item.type),
      attr: Number.isFinite(item.attr) ? item.attr : 0,
    });
  }

  let highestFanIndex = -1;
  for (const key of byKey.keys()) {
    const m = /^F(\d)(Ac|Mn|Mx|Tg|Md|ID)$/.exec(key);
    if (m) highestFanIndex = Math.max(highestFanIndex, Number(m[1]));
  }

  const fanCount = Number.isFinite(fnumCount) && fnumCount >= 0
    ? fnumCount
    : highestFanIndex >= 0
      ? highestFanIndex + 1
      : 0;

  const fans = [];
  for (let i = 0; i < fanCount; i++) {
    const slots = {
      actual: `F${i}Ac`,
      min: `F${i}Mn`,
      max: `F${i}Mx`,
      target: `F${i}Tg`,
      mode: `F${i}Md`,
      id: `F${i}ID`,
    };
    const types = {};
    const present = {};
    for (const [role, k] of Object.entries(slots)) {
      const info = byKey.get(k);
      if (info) {
        present[role] = k;
        types[role] = info.type || null;
      }
    }
    if (present.actual || present.min || present.max || present.target) {
      fans.push({ index: i, keys: slots, present, types });
    }
  }

  const temperatures = [];
  for (const info of byKey.values()) {
    if (/^T[A-Za-z0-9]{3}$/.test(info.key) && (info.type === 'sp78' || info.type === 'flt')) {
      temperatures.push({
        key: info.key,
        name: KNOWN_SENSOR_NAMES.get(info.key) || info.key,
        type: info.type,
      });
    }
  }
  temperatures.sort((a, b) => a.key.localeCompare(b.key));

  return {
    byKey,
    fanCount,
    fans,
    temperatures,
    hasForceMask: byKey.has('FS! '),
    hasFtst: byKey.has('Ftst'),
  };
}

module.exports = { discoverSmcTable };
