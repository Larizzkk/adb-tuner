import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { localizeRule } from './i18n.js';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

const RISK_ORDER = { low: 0, medium: 1, high: 2 };
const SETTING_NAMESPACES = new Set(['system', 'secure', 'global']);

function readJson(name) {
  try {
    return JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read data/${name}: ${error.message}`);
  }
}

export function loadRules() {
  const features = readJson('features.json');
  const bloatware = readJson('bloatware.json');

  const rules = [
    ...features.map((rule) => ({ ...rule, source: 'features' })),
    ...bloatware.map((rule) => ({ ...rule, source: 'bloatware' })),
  ];

  const seen = new Set();
  for (const rule of rules) {
    if (!rule.id || seen.has(rule.id)) {
      throw new Error(`Rule ids must be unique and non-empty (offender: "${rule.id}").`);
    }
    seen.add(rule.id);
    if (!RISK_ORDER[rule.risk] && rule.risk !== 'low') {
      throw new Error(`Rule "${rule.id}" has an unknown risk "${rule.risk}".`);
    }
    if (rule.type === 'setting') {
      if (!SETTING_NAMESPACES.has(rule.namespace)) {
        throw new Error(`Rule "${rule.id}" writes to an unknown settings namespace.`);
      }
      if (!rule.key || rule.value === undefined) {
        throw new Error(`Rule "${rule.id}" needs both key and value.`);
      }
    }
    if (rule.type === 'package' && !rule.package) {
      throw new Error(`Rule "${rule.id}" has no package name.`);
    }
    if (rule.type === 'command' && !(rule.read && rule.apply && rule.revert)) {
      throw new Error(`Rule "${rule.id}" needs read, apply and revert commands.`);
    }
  }

  // Names and rationales follow the interface language; ids and targets do not.
  return rules.map(localizeRule);
}

export function loadProfiles() {
  return readJson('profiles.json');
}

export function riskRank(risk) {
  return RISK_ORDER[risk] ?? 0;
}

/** Rules target either Android features or OEM app packages; keep filtering honest. */
export function matchesType(rule, type) {
  if (!type || type === 'all') return true;
  if (type === 'packages') return rule.type === 'package';
  if (type === 'settings') return rule.type !== 'package';
  return rule.type === type;
}

/**
 * Returns why a rule cannot run on this device, or null when it can.
 * Vendor filtering is by brand *and* manufacturer because they disagree on some
 * phones (brand "Redmi", manufacturer "Xiaomi").
 */
export function incompatibility(rule, device) {
  if (rule.minSdk && (device.sdk ?? 0) < rule.minSdk) {
    return `needs Android SDK ${rule.minSdk}+ (device has ${device.sdk ?? 'unknown'})`;
  }
  if (rule.maxSdk && (device.sdk ?? 999) > rule.maxSdk) {
    return `only up to Android SDK ${rule.maxSdk} (device has ${device.sdk ?? 'unknown'})`;
  }
  if (rule.brands?.length) {
    const haystack = `${device.brand} ${device.manufacturer}`.toLowerCase();
    const hit = rule.brands.some((brand) => haystack.includes(brand.toLowerCase()));
    if (!hit) return `only for ${rule.brands.join('/')} devices`;
  }
  if (rule.roms?.length && !rule.roms.includes(device.rom.name)) {
    return `only for ${rule.roms.join('/')} ROMs`;
  }
  return null;
}

export function parseIdList(value) {
  if (!value) return null;
  const ids = value
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length ? new Set(ids) : null;
}
