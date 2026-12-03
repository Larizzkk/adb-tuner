import { shell, AdbError } from './adb.js';
import { detectRoot } from './root.js';

// Property names OEMs actually publish. Order matters: HyperOS phones still
// carry the MIUI property, so the more specific key has to win.
const ROM_PROPS = [
  { prop: 'ro.mi.os.version.name', rom: 'hyperos' },
  { prop: 'ro.miui.ui.version.name', rom: 'miui' },
  { prop: 'ro.build.version.oneui', rom: 'oneui' },
  { prop: 'ro.build.version.magic', rom: 'magicui' },
  { prop: 'ro.build.version.emui', rom: 'emui' },
  { prop: 'hw_sc.build.platform.version', rom: 'harmonyos' },
  { prop: 'ro.build.version.opporom', rom: 'coloros' },
  { prop: 'ro.build.version.oplusrom', rom: 'oplus' },
  { prop: 'ro.vivo.os.version', rom: 'originos' },
  { prop: 'ro.nothing.version.id', rom: 'nothingos' },
  { prop: 'ro.build.version.flyme', rom: 'flyme' },
  { prop: 'ro.smartisan.version', rom: 'smartisan' },
  // Custom ROMs publish their own version props; these beat the fingerprint guess.
  { prop: 'ro.lineage.version', rom: 'lineageos' },
  { prop: 'ro.cm.version', rom: 'lineageos' },
  { prop: 'ro.havoc.version', rom: 'havoc' },
  { prop: 'ro.modversion', rom: 'custom' },
];

// oplusrom is shared by three brands; the brand decides what to call it.
const OPLUS_NAMES = { oppo: 'coloros', realme: 'realmeui', oneplus: 'oxygenos' };

const ROM_NAMES = {
  hyperos: 'HyperOS',
  miui: 'MIUI',
  oneui: 'One UI',
  magicui: 'Magic UI',
  emui: 'EMUI',
  harmonyos: 'HarmonyOS',
  coloros: 'ColorOS',
  realmeui: 'realme UI',
  oxygenos: 'OxygenOS',
  originos: 'OriginOS',
  nothingos: 'Nothing OS',
  flyme: 'Flyme',
  smartisan: 'Smartisan OS',
  lineageos: 'LineageOS',
  havoc: 'Havoc OS',
  custom: 'Custom ROM',
  aosp: 'AOSP',
  oplus: 'Oplus',
  unknown: 'unknown',
};

export function parseGetprop(text) {
  const props = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\[([^\]]+)\]: \[(.*)\]$/);
    if (match) props[match[1]] = match[2];
  }
  return props;
}

function detectRom(props) {
  const brand = (props['ro.product.brand'] || '').toLowerCase();
  for (const entry of ROM_PROPS) {
    const version = props[entry.prop];
    if (!version) continue;
    if (entry.rom === 'oplus') {
      const name = OPLUS_NAMES[brand] || 'oplus';
      return { name, version, prop: entry.prop };
    }
    return { name: entry.rom, version, prop: entry.prop };
  }

  const fingerprint = `${props['ro.build.display.id'] || ''} ${props['ro.build.fingerprint'] || ''}`;
  if (/aosp|lineage|pixel/i.test(fingerprint)) {
    return { name: /lineage/i.test(fingerprint) ? 'lineageos' : 'aosp', version: '', prop: 'ro.build.display.id' };
  }
  return { name: 'unknown', version: '', prop: null };
}

const OEM_ROMS = new Set([
  'miui',
  'hyperos',
  'oneui',
  'magicui',
  'emui',
  'harmonyos',
  'coloros',
  'realmeui',
  'oxygenos',
  'originos',
  'nothingos',
  'flyme',
  'smartisan',
]);

export async function scanDevice(serial, { probeSu = false } = {}) {
  const propResult = await shell(serial, ['getprop']);
  if (!propResult.ok) {
    throw new AdbError(propResult.message || 'Could not read device properties.');
  }

  const props = parseGetprop(propResult.out);
  const sdk = Number.parseInt(props['ro.build.version.sdk'], 10);

  // Knowing whether the shell is root explains most "permission denied" reports
  // later, so capture it up front instead of guessing.
  const idResult = await shell(serial, ['id']);
  const idLine = idResult.ok ? idResult.out.trim() : '';
  const rootShell = /uid=0/.test(idLine);
  const idMatch = idLine.match(/uid=(\d+)\(([^)]+)\)/);
  const shellUid = idMatch ? Number(idMatch[1]) : null;
  const shellUser = idMatch ? idMatch[2] : 'unknown';

  const rom = detectRom(props);
  const root = await detectRoot(serial, { probe: probeSu });

  return {
    serial,
    sdk: Number.isFinite(sdk) ? sdk : null,
    release: props['ro.build.version.release'] || 'unknown',
    manufacturer: props['ro.product.manufacturer'] || 'unknown',
    brand: props['ro.product.brand'] || 'unknown',
    model: props['ro.product.model'] || 'unknown',
    device: props['ro.product.device'] || '',
    rom: { ...rom, label: rom.version ? `${ROM_NAMES[rom.name] || rom.name} ${rom.version}` : ROM_NAMES[rom.name] || rom.name },
    // Anything that is not a shipped OEM skin is treated as a custom ROM.
    customRom: !OEM_ROMS.has(rom.name),
    root,
    shellUser,
    shellUid,
    rootShell,
    emulator: props['ro.kernel.qemu'] === '1' || /^generic/i.test(props['ro.product.device'] || ''),
    props,
  };
}

export function formatDevice(device) {
  return [
    `${device.manufacturer} ${device.model}`,
    `Android ${device.release} (SDK ${device.sdk ?? '?'})`,
    `brand ${device.brand}`,
    `ROM ${device.rom.label}`,
    device.rootShell ? 'adb shell is root' : `adb shell uid ${device.shellUid ?? '?'} (${device.shellUser})`,
    device.root?.available ? 'root available' : 'no root',
  ].join(' | ');
}
