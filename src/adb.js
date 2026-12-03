import { execFile } from 'node:child_process';
import { AdbError } from './errors.js';

export { AdbError };

// Set once per run by the CLI after auto-discovery, so every call goes to the
// same binary even if PATH or the cache changes mid-run.
let adbBinary = null;
const DEFAULT_TIMEOUT = 25_000;

export function setAdbBinary(path) {
  adbBinary = path;
}

export function getAdbBinary() {
  return adbBinary;
}

// `adb shell` runs the remote command and then reports its own exit status.
// A denied settings write or an unknown subcommand can therefore come back with
// code 0 and the explanation on stdout, so exit status alone is not proof of success.
const FAILURE_TEXT = [
  /java\.lang\.SecurityException/,
  /^Security exception/im,
  /Permission denial/im,
  /Exception occurred/im,
  /^Error:\s/m,
  /^Failure \[/m,
  /\bnot allowed\b/i,
  /Unknown (command|option)/i,
  /no devices\/emulators found/i,
  /device (offline|unauthorized)/i,
];

function firstFailure(text) {
  for (const line of text.split(/\r?\n/)) {
    for (const pattern of FAILURE_TEXT) {
      if (pattern.test(line)) return line.trim();
    }
  }
  return null;
}

function firstLine(text) {
  return text.trim().split('\n').map((line) => line.trim()).filter(Boolean)[0] || null;
}

/**
 * Run adb and never throw. Callers decide what a failure means, because the
 * right reaction differs (a missing prop is fine, a denied write is not).
 */
export function adb(args, { serial, timeout = DEFAULT_TIMEOUT } = {}) {
  const argv = serial ? ['-s', serial, ...args] : args;

  if (!adbBinary) {
    return Promise.resolve({
      ok: false,
      out: '',
      err: '',
      message: 'adb is not configured. Run `adbtune setup` to locate or download it.',
    });
  }

  return new Promise((resolve) => {
    execFile(
      adbBinary,
      argv,
      { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '');
        const errOut = String(stderr ?? '');

        if (error?.code === 'ENOENT') {
          return resolve({
            ok: false,
            out,
            err: errOut,
            message:
              `The resolved adb ("${adbBinary}") is gone or not executable. ` +
              'Run `adbtune setup` to find or download it again.',
          });
        }
        if (error?.killed) {
          return resolve({
            ok: false,
            out,
            err: errOut,
            message: `adb did not answer within ${Math.round(timeout / 1000)}s`,
          });
        }

        if (error) {
          return resolve({
            ok: false,
            out,
            err: errOut,
            message: firstLine(errOut) || firstLine(out) || `adb exited with code ${error.code}`,
          });
        }

        const failure = firstFailure(`${out}\n${errOut}`);
        if (failure) {
          return resolve({ ok: false, out, err: errOut, message: failure });
        }

        resolve({ ok: true, out, err: errOut, message: null });
      },
    );
  });
}

export function shell(serial, command, options = {}) {
  return adb(['shell', ...command], { serial, ...options });
}

/**
 * Binary-safe variant for `exec-out` streams such as screencap. The normal
 * helper decodes stdout as UTF-8, which corrupts PNG bytes.
 */
export function adbBuffer(args, { serial, timeout = DEFAULT_TIMEOUT } = {}) {
  const argv = serial ? ['-s', serial, ...args] : args;

  if (!adbBinary) {
    return Promise.resolve({ ok: false, buffer: Buffer.alloc(0), message: 'adb is not configured.' });
  }

  return new Promise((resolve) => {
    execFile(adbBinary, argv, { timeout, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', windowsHide: true }, (error, stdout, stderr) => {
      const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0);
      const errText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');

      if (error) {
        return resolve({
          ok: false,
          buffer,
          message: firstLine(errText) || firstLine(buffer.toString('utf8')) || `adb exited with code ${error.code}`,
        });
      }

      resolve({ ok: true, buffer, message: null });
    });
  });
}

export async function listDevices() {
  const result = await adb(['devices', '-l']);
  if (!result.ok) {
    throw new AdbError(result.message || 'Could not list devices.');
  }

  const devices = [];
  for (const rawLine of result.out.split(/\r?\n/).slice(1)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [serial, state, ...rest] = line.split(/\s+/);
    const details = {};
    for (const token of rest) {
      const [key, value] = token.split(':');
      if (key && value) details[key] = value;
    }
    devices.push({ serial, state, model: details.model || '', product: details.product || '' });
  }
  return devices;
}

export async function resolveDevice(explicitSerial) {
  const devices = await listDevices();
  const usable = devices.filter((device) => device.state === 'device');

  const wanted = explicitSerial || process.env.ANDROID_SERIAL;
  if (wanted) {
    const match = devices.find((device) => device.serial === wanted);
    if (!match) {
      throw new AdbError(
        `Device "${wanted}" is not attached. Attached: ${devices.map((d) => d.serial).join(', ') || 'none'}.`,
      );
    }
    if (match.state !== 'device') {
      throw new AdbError(
        `Device "${wanted}" is in state "${match.state}". ` +
          (match.state === 'unauthorized'
            ? 'Unlock the phone and accept the USB debugging prompt.'
            : 'Reconnect it and check `adb devices`.'),
      );
    }
    return match;
  }

  if (usable.length === 1) return usable[0];

  if (usable.length === 0) {
    const broken = devices.filter((device) => device.state !== 'device');
    if (broken.length) {
      throw new AdbError(
        `No usable device. ${broken.map((d) => `${d.serial} is ${d.state}`).join(', ')}.`,
      );
    }
    throw new AdbError('No device found. Connect a phone with USB debugging enabled and run `adb devices`.');
  }

  throw new AdbError(
    `Several devices are attached (${usable.map((d) => d.serial).join(', ')}). ` +
      'Pick one with --serial <serial>.',
  );
}
