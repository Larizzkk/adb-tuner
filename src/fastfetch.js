import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { shell } from './adb.js';
import { c } from './format.js';
import { t } from './i18n.js';

const LOGO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'logos');

// Several brands ship under more than one name; each points at one wordmark.
const BRAND_ALIASES = {
  redmi: 'xiaomi',
  poco: 'xiaomi',
  blackshark: 'xiaomi',
  iqoo: 'vivo',
  hmd: 'nokia',
  hmdglobal: 'nokia',
};

// Tints roughly matching each brand's own colour.
const LOGO_COLORS = {
  android: 'green',
  xiaomi: 'yellow',
  samsung: 'blue',
  huawei: 'red',
  honor: 'red',
  oppo: 'green',
  realme: 'yellow',
  oneplus: 'red',
  vivo: 'blue',
  nothing: 'gray',
  google: 'blue',
  sony: 'gray',
  motorola: 'blue',
  meizu: 'cyan',
  lenovo: 'red',
  asus: 'blue',
  nokia: 'blue',
  zte: 'blue',
  tecno: 'blue',
  infinix: 'magenta',
};

const logoCache = new Map();

function normalize(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Brand first, manufacturer second, android when neither has art on disk. */
export function logoKeyFor(device) {
  for (const raw of [device.brand, device.manufacturer]) {
    const key = normalize(raw);
    if (!key) continue;
    const target = BRAND_ALIASES[key] || key;
    if (existsSync(join(LOGO_DIR, `${target}.txt`))) return target;
    if (existsSync(join(LOGO_DIR, `${key}.txt`))) return key;
  }
  return 'android';
}

export function loadLogo(key) {
  if (logoCache.has(key)) return logoCache.get(key);

  let lines = [];
  try {
    lines = readFileSync(join(LOGO_DIR, `${key}.txt`), 'utf8')
      // fastfetch art marks colours with $1..$9; there is no palette here.
      .replace(/\$\d/g, '')
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+$/, ''));
    while (lines.length && !lines[0]) lines.shift();
    while (lines.length && !lines[lines.length - 1]) lines.pop();
  } catch {
    lines = [];
  }

  logoCache.set(key, lines);
  return lines;
}

/** One dumpsys call: level in percent, temperature in tenths of a degree. */
export async function readBattery(serial) {
  const result = await shell(serial, ['dumpsys', 'battery']);
  if (!result.ok) return null;
  const level = result.out.match(/level:\s*(\d+)/);
  if (!level) return null;
  const temp = result.out.match(/temperature:\s*(\d+)/);
  return {
    level: Number(level[1]),
    temp: temp ? Number(temp[1]) / 10 : null,
  };
}

function rootLabel(device) {
  if (device.rootShell) return t('fetch.rootAdb');
  if (device.root?.available) return t('fetch.rootSu');
  return t('fetch.rootNone');
}

function batteryLabel(battery) {
  const temp = battery.temp === null || battery.temp === undefined ? '' : ` (${Math.round(battery.temp)}\u00b0C)`;
  return `${battery.level}%${temp}`;
}

/**
 * fastfetch-style summary: logo on the left, device facts on the right.
 * When the terminal is too narrow for both columns the logo stacks on top.
 */
export function renderFetch(device, { battery = null, columns } = {}) {
  const width = Math.max(40, columns || process.stdout.columns || 80);
  const key = logoKeyFor(device);
  const logo = loadLogo(key);
  const tint = LOGO_COLORS[key];
  const paint = tint && typeof c[tint] === 'function' ? c[tint] : (text) => text;

  const info = [
    [t('fetch.os'), `Android ${device.release} (SDK ${device.sdk ?? '?'})`],
    [
      t('fetch.device'),
      device.device
        ? `${device.manufacturer} ${device.model} (${device.device})`
        : `${device.manufacturer} ${device.model}`,
    ],
    [t('fetch.brand'), device.brand],
    [t('fetch.rom'), device.rom.label],
    [t('fetch.root'), rootLabel(device)],
    [t('fetch.shell'), `${device.shellUser} (uid ${device.shellUid ?? '?'})`],
  ];
  if (battery) info.push([t('fetch.battery'), batteryLabel(battery)]);
  info.push([t('fetch.serial'), device.serial]);

  const labelWidth = Math.max(...info.map(([label]) => label.length));
  const title = `${device.shellUser}@${device.device || device.serial}`;
  const rightLines = [
    c.bold(c.cyan(title)),
    ...info.map(([label, value]) => `${c.dim(label.padEnd(labelWidth))}  ${value}`),
  ];

  const logoWidth = Math.max(0, ...logo.map((line) => line.length));
  const rightWidth = Math.max(
    title.length,
    ...info.map(([, value]) => labelWidth + 2 + value.length),
  );

  const out = [];
  if (logoWidth && logoWidth + 2 + rightWidth <= width) {
    const rows = Math.max(logo.length, rightLines.length);
    for (let i = 0; i < rows; i += 1) {
      const left = i < logo.length ? paint(logo[i].padEnd(logoWidth)) : ' '.repeat(logoWidth);
      out.push(`${left}  ${rightLines[i] ?? ''}`.trimEnd());
    }
    return out.join('\n');
  }

  out.push(...logo.map((line) => paint(line)));
  if (logo.length) out.push('');
  out.push(...rightLines);
  return out.join('\n');
}
