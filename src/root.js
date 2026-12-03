import { shell } from './adb.js';

/**
 * Root is never assumed. On a normal phone `adb shell` runs as uid 2000 and the
 * only way to get uid 0 is either an already-rooted adbd (`adb root` on
 * userdebug builds) or an `su` binary the user has approved (Magisk, KernelSU).
 */
export async function detectRoot(serial, { probe = false } = {}) {
  const id = await shell(serial, ['id']);
  if (id.ok && /uid=0/.test(id.out)) {
    return { available: true, mode: 'shell', su: null, detail: 'adb shell is already root' };
  }

  // `command -v` is a shell builtin, so this works on toybox and mksh alike.
  const which = await shell(serial, ['command', '-v', 'su']);
  const suPath = which.ok ? which.out.trim() : '';

  if (!suPath) {
    return { available: false, mode: 'none', su: null, detail: 'adb shell is not root and no su binary was found' };
  }
  if (!probe) {
    return {
      available: false,
      mode: 'unprobed',
      su: suPath,
      detail: `su found at ${suPath}; press p to request root`,
    };
  }

  const test = await shell(serial, [`su -c 'id'`]);
  if (test.ok && /uid=0/.test(test.out)) {
    return { available: true, mode: 'su', su: suPath, detail: `su at ${suPath}` };
  }
  return {
    available: false,
    mode: 'denied',
    su: suPath,
    detail: test.message || 'su did not return uid 0 (request was denied?)',
  };
}

function quoteArg(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Run one remote command as root. `adb shell` joins its arguments with spaces,
 * so `su -c` has to receive a single string. Each argument is single-quoted
 * first, then the whole command is wrapped in double quotes, which keeps values
 * that contain spaces intact.
 */
export function rootShell(serial, args, timeout) {
  const inner = args.map(quoteArg).join(' ');
  const escaped = inner.replace(/(["\\$`])/g, '\\$1');
  return shell(serial, [`su -c "${escaped}"`], timeout ? { timeout } : {});
}

/** Use the root path only when root is actually available; otherwise stay shell. */
export function runShell(serial, args, root, options = {}) {
  if (root?.available) {
    if (root.mode === 'shell') return shell(serial, args, options);
    return rootShell(serial, args, options.timeout);
  }
  return shell(serial, args, options);
}
