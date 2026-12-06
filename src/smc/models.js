'use strict';

const models = require('./models.json');
const { encodeFanByType, normalizeType } = require('./keys');

const T2_PATTERNS = [
  /^MacBookPro15,[1-4]$/,
  /^MacBookPro16,[1-4]$/,
  /^MacBookAir8,[1-2]$/,
  /^MacBookAir9,1$/,
  /^Macmini8,1$/,
  /^iMac20,[1-2]$/,
  /^iMacPro1,1$/,
  /^MacPro7,1$/,
];

function isT2Model(model) {
  if (typeof model !== 'string') return false;
  const trimmed = model.trim();
  return T2_PATTERNS.some((re) => re.test(trimmed));
}

function getModelProfile(model) {
  const key = typeof model === 'string' ? model.trim() : '';
  if (key && models[key]) {
    return { model: key, ...models[key] };
  }
  if (isT2Model(key)) {
    return {
      model: key,
      status: 'untested',
      years: '2018+',
      notes: 'T2-era Intel Mac: fan control is not implemented or tested; runs in read-only monitoring mode.',
      quirks: null,
      testedDriver: null,
      testedBy: null,
    };
  }
  return {
    model: key || 'Unknown',
    status: 'untested',
    years: null,
    notes: 'Untested Mac model; monitoring is safe, and fan control requires explicit user verification.',
    quirks: null,
    testedDriver: null,
    testedBy: null,
  };
}

function computeCapabilityTier({ backend, fans = [], strategy = 'none', model = null } = {}) {
  if (!backend) {
    return { tier: 'unsupported', reasons: ['No supported SMC backend was found.'] };
  }

  const reasons = [];
  if (isT2Model(model)) {
    reasons.push(`T2-era model (${model}) is not implemented or tested for fan control.`);
  }
  if (!fans || fans.length === 0) {
    reasons.push('No fans with valid min/max/target keys were discovered.');
  } else {
    for (const fan of fans) {
      const targetType = normalizeType(fan.targetType || (fan.types && fan.types.target) || 'fpe2');
      if (!encodeFanByType(2500, targetType)) {
        reasons.push(`Fan ${fan.index} target key type "${targetType || 'unknown'}" cannot be safely encoded.`);
      }
      if (!fan.writable) {
        reasons.push(`Fan ${fan.index} is missing required min/max/target keys.`);
      }
    }
  }
  if (strategy === 'none') {
    reasons.push('No supported fan mode strategy (F<n>Md or FS!) was found.');
  }

  return {
    tier: reasons.length === 0 ? 'control-capable' : 'monitoring-only',
    reasons,
  };
}

module.exports = {
  isT2Model,
  getModelProfile,
  computeCapabilityTier,
};
