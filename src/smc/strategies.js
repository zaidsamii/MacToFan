'use strict';

const { encodeValue, normalizeType } = require('./keys');

function selectModeStrategy(table) {
  if (!table || !Array.isArray(table.fans)) return 'none';
  const hasPerFanMode = table.fans.length > 0 && table.fans.every((f) => f.present && f.present.mode);
  if (hasPerFanMode) return 'fan-mode-key';
  if (table.hasForceMask) return 'force-mask';
  return 'none';
}

function buildHoldWrite(strategy, fanIndex, currentMask = 0, modeType = 'ui8') {
  if (strategy === 'fan-mode-key') {
    const t = normalizeType(modeType) || 'ui8';
    const hex = encodeValue(1, t);
    return hex ? { key: `F${fanIndex}Md`, hex } : null;
  }
  if (strategy === 'force-mask') {
    const next = (currentMask | (1 << fanIndex)) & 0xffff;
    return { key: 'FS! ', hex: next.toString(16).padStart(4, '0'), nextMask: next };
  }
  return null;
}

function buildReleaseWrite(strategy, fanIndex, currentMask = 0, initialMask = 0, modeType = 'ui8') {
  if (strategy === 'fan-mode-key') {
    const t = normalizeType(modeType) || 'ui8';
    const hex = encodeValue(0, t);
    return hex ? { key: `F${fanIndex}Md`, hex } : null;
  }
  if (strategy === 'force-mask') {
    const bit = 1 << fanIndex;
    const origBit = initialMask & bit;
    const next = ((currentMask & ~bit) | origBit) & 0xffff;
    return { key: 'FS! ', hex: next.toString(16).padStart(4, '0'), nextMask: next };
  }
  return null;
}

module.exports = {
  selectModeStrategy,
  buildHoldWrite,
  buildReleaseWrite,
};
