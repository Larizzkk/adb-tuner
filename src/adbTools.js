import { writeFileSync } from 'node:fs';
import { adb, adbBuffer } from './adb.js';

// Modes `adb reboot` actually accepts. `system` is just a plain reboot.
export const REBOOT_MODES = ['system', 'recovery', 'bootloader', 'sideload', 'sideload-auto-reboot'];

export function rebootArgs(mode) {
  const wanted = (mode || 'system').toLowerCase();
  if (!REBOOT_MODES.includes(wanted)) {
    throw new Error(`Unknown reboot mode "${mode}". Use ${REBOOT_MODES.join(', ')}.`);
  }
  return wanted === 'system' ? ['reboot'] : ['reboot', wanted];
}

export function installArgs(apk, { replace = true, grant = false, downgrade = false, test = false } = {}) {
  const args = ['install'];
  if (replace) args.push('-r');
  if (grant) args.push('-g');
  if (downgrade) args.push('-d');
  if (test) args.push('-t');
  args.push(apk);
  return args;
}

export function uninstallArgs(packageName, { keepData = false, user = null } = {}) {
  const args = ['uninstall'];
  if (keepData) args.push('-k');
  if (user !== null && user !== undefined) args.push('--user', String(user));
  args.push(packageName);
  return args;
}

export function logcatArgs({ lines = 200, filters = [] } = {}) {
  const count = Math.max(1, Math.min(20_000, Number(lines) || 200));
  return ['logcat', '-d', '-t', String(count), ...filters];
}

export function keyeventArgs(key) {
  const value = String(key ?? '').trim();
  if (!value) throw new Error('Pass a key code, for example 3 or KEYCODE_HOME.');
  if (!/^KEYCODE_[A-Z0-9_]+$/.test(value) && !/^\d{1,3}$/.test(value)) {
    throw new Error(`"${value}" is not a key code or KEYCODE_* name.`);
  }
  return ['shell', 'input', 'keyevent', value];
}

export function tcpipArgs(port = 5555) {
  const value = Number(port);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`"${port}" is not a TCP port.`);
  }
  return ['tcpip', String(value)];
}

export const reboot = (serial, mode) => adb(rebootArgs(mode), { serial });
export const installApk = (serial, apk, options) => adb(installArgs(apk, options), { serial, timeout: 10 * 60_000 });
export const uninstallPackage = (serial, packageName, options) =>
  adb(uninstallArgs(packageName, options), { serial });

export const pushFile = (serial, local, remote) => adb(['push', local, remote], { serial, timeout: 10 * 60_000 });
export const pullFile = (serial, remote, local) => adb(['pull', remote, local], { serial, timeout: 10 * 60_000 });

export const logcat = (serial, options) => adb(logcatArgs(options), { serial, timeout: 60_000 });
export const sendKey = (serial, key) => adb(keyeventArgs(key), { serial });

export const tcpip = (serial, port) => adb(tcpipArgs(port), { serial });
export const usb = (serial) => adb(['usb'], { serial });
export const connect = (target) => adb(['connect', target], { timeout: 30_000 });
export const disconnect = (target) => adb(target ? ['disconnect', target] : ['disconnect'], { timeout: 30_000 });

/**
 * `exec-out screencap -p` streams a PNG. Some Android 4.x builds insert CRLF
 * into binary data; the PNG signature check below catches a broken stream
 * instead of writing a corrupt file.
 */
export async function screenshot(serial, file) {
  const result = await adbBuffer(['exec-out', 'screencap', '-p'], { serial });
  if (!result.ok) return { ok: false, message: result.message };
  const png = result.buffer;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  if (png.length < 8 || !png.subarray(0, 4).equals(signature)) {
    return { ok: false, message: 'screencap did not return PNG data' };
  }
  writeFileSync(file, png);
  return { ok: true, bytes: png.length };
}

export async function rawAdb(args) {
  return adb(args, { timeout: 10 * 60_000 });
}
