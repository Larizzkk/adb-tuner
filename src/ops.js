import { shell as plainShell } from './adb.js';
import { runShell } from './root.js';

function asNumber(value) {
  const text = String(value).trim();
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}

export function valuesMatch(current, wanted) {
  if (current === null && wanted === null) return true;
  if (current === null || wanted === null) return false;
  const a = asNumber(current);
  const b = asNumber(wanted);
  if (a !== null && b !== null) return a === b;
  return String(current).trim() === String(wanted).trim();
}

export async function readSetting(serial, namespace, key, root = null) {
  const result = await runShell(serial, ['settings', 'get', namespace, key], root);
  if (!result.ok) return { ok: false, message: result.message };
  const value = result.out.trim();
  return { ok: true, value: value === 'null' || value === '' ? null : value };
}

export async function writeSetting(serial, namespace, key, value, root = null) {
  const args =
    value === null
      ? ['settings', 'delete', namespace, key]
      : ['settings', 'put', namespace, key, String(value)];

  const result = await runShell(serial, args, root);
  if (!result.ok) return { ok: false, message: result.message };

  // Some OEM builds accept `settings put` and then ignore it. Read back so a
  // green tick in the summary means the device actually holds the value.
  const check = await readSetting(serial, namespace, key, root);
  if (!check.ok) return { ok: false, message: check.message };
  if (!valuesMatch(check.value, value)) {
    return { ok: false, message: `write accepted but the device still reports "${check.value ?? 'null'}"` };
  }
  return { ok: true, value: check.value };
}

const PARSERS = {
  'uimode-night'(output) {
    const match = output.match(/Night mode:\s*(\S+)/i);
    return match ? match[1].toLowerCase() : null;
  },
};

export function parseCommandState(rule, output) {
  const parser = PARSERS[rule.parser];
  return parser ? parser(output) : output.trim();
}

export async function readCommandState(serial, rule, root = null) {
  const result = await runShell(serial, rule.read, root);
  if (!result.ok) return { ok: false, message: result.message };
  const state = parseCommandState(rule, result.out);
  if (state === null) {
    return { ok: false, message: `could not read current state from "${rule.read.join(' ')}"` };
  }
  return { ok: true, value: state };
}

function parsePackageList(output, filter) {
  const names = new Set();
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('package:')) continue;
    const name = trimmed.slice('package:'.length);
    // `pm list packages <filter>` matches substrings; exact-match here so
    // com.facebook.katana does not drag in com.facebook.katana.something.
    if (!filter || name === filter) names.add(name);
  }
  return names;
}

/**
 * Package lists are read as the shell user; that always works and disabling is
 * per user anyway, so there is no reason to pay for a root round trip here.
 */
export async function readPackageState(serial) {
  let installed = await plainShell(serial, ['pm', 'list', 'packages', '--user', '0']);
  if (!installed.ok) {
    installed = await plainShell(serial, ['pm', 'list', 'packages']);
  }
  if (!installed.ok) {
    return { ok: false, message: installed.message };
  }

  let disabled = await plainShell(serial, ['pm', 'list', 'packages', '-d', '--user', '0']);
  if (!disabled.ok) {
    disabled = await plainShell(serial, ['pm', 'list', 'packages', '-d']);
  }
  if (!disabled.ok) {
    return { ok: false, message: disabled.message };
  }

  return {
    ok: true,
    installed: parsePackageList(installed.out),
    disabled: parsePackageList(disabled.out),
  };
}

export async function isPackageDisabled(serial, pkg, root = null) {
  const result = await runShell(serial, ['pm', 'list', 'packages', '-d', '--user', '0', pkg], root);
  if (!result.ok) return { ok: false, message: result.message };
  return { ok: true, value: parsePackageList(result.out, pkg).has(pkg) };
}

/**
 * Compare a rule against the device. Everything that can be known without
 * mutating anything lives here, which is what makes --dry-run trustworthy.
 */
export async function evaluateRule(serial, ctx, rule) {
  if (rule.type === 'package') {
    if (!ctx.packages.installed.has(rule.package)) {
      return { key: rule.package, status: 'not-installed', current: 'absent' };
    }
    const disabled = ctx.packages.disabled.has(rule.package);
    return {
      key: rule.package,
      status: disabled ? 'applied' : 'pending',
      current: disabled ? 'disabled' : 'enabled',
    };
  }

  if (rule.rootOnly && !ctx.root?.available) {
    return { key: ruleKey(rule), status: 'needs-root', current: null, detail: 'requires root' };
  }

  const root = rule.rootOnly ? ctx.root : null;

  if (rule.type === 'setting') {
    const read = await readSetting(serial, rule.namespace, rule.key, root);
    if (!read.ok) {
      return { key: ruleKey(rule), status: 'unavailable', current: null, detail: read.message };
    }
    return {
      key: ruleKey(rule),
      status: valuesMatch(read.value, rule.value) ? 'applied' : 'pending',
      current: read.value,
    };
  }

  const read = await readCommandState(serial, rule, root);
  if (!read.ok) {
    return { key: rule.apply.join(' '), status: 'unavailable', current: null, detail: read.message };
  }
  return {
    key: rule.read.join(' '),
    status: read.value === rule.expect ? 'applied' : 'pending',
    current: read.value,
  };
}

function ruleKey(rule) {
  if (rule.type === 'setting') return `${rule.namespace}/${rule.key}`;
  if (rule.type === 'package') return rule.package;
  return rule.read.join(' ');
}

export async function applyRule(serial, ctx, rule) {
  if (rule.type === 'setting') {
    const first = await writeSetting(serial, rule.namespace, rule.key, rule.value, rule.rootOnly ? ctx.root : null);
    if (first.ok) return { ok: true };

    // A denied secure write is exactly the case root fixes, so retry once.
    if (!rule.rootOnly && ctx.root?.available) {
      const escalated = await writeSetting(serial, rule.namespace, rule.key, rule.value, ctx.root);
      if (escalated.ok) return { ok: true, escalated: true };
      return { ok: false, message: escalated.message };
    }
    return { ok: false, message: first.message };
  }

  if (rule.type === 'package') {
    const root = rule.rootOnly ? ctx.root : null;
    const result = await runShell(serial, ['pm', 'disable-user', '--user', '0', rule.package], root);
    if (!result.ok) return { ok: false, message: result.message };

    const check = await isPackageDisabled(serial, rule.package, root);
    if (!check.ok) return { ok: false, message: check.message };
    if (!check.value) {
      return { ok: false, message: 'command reported success but the package is not in the disabled list' };
    }
    ctx.packages.disabled.add(rule.package);
    return { ok: true };
  }

  const root = rule.rootOnly ? ctx.root : null;
  const result = await runShell(serial, rule.apply, root);
  if (!result.ok) return { ok: false, message: result.message };

  const check = await readCommandState(serial, rule, root);
  if (!check.ok) return { ok: false, message: check.message };
  if (check.value !== rule.expect) {
    return { ok: false, message: `device reports "${check.value}" after applying` };
  }
  return { ok: true };
}

export async function revertEntry(serial, entry, root = null) {
  if (entry.kind === 'setting') {
    const current = await readSetting(serial, entry.namespace, entry.key, root);
    if (!current.ok) return { ok: false, message: current.message };
    if (valuesMatch(current.value, entry.before ?? null)) {
      return { ok: true, skipped: 'already at the snapshotted value' };
    }
    const write = await writeSetting(serial, entry.namespace, entry.key, entry.before ?? null, root);
    return write.ok ? { ok: true } : { ok: false, message: write.message };
  }

  if (entry.kind === 'package') {
    if (entry.before !== 'enabled') {
      return { ok: true, skipped: `was already ${entry.before} before the snapshot` };
    }
    const before = await isPackageDisabled(serial, entry.package, root);
    if (!before.ok) return { ok: false, message: before.message };
    if (!before.value) return { ok: true, skipped: 'already enabled' };

    const result = await runShell(serial, ['pm', 'enable', '--user', '0', entry.package], root);
    if (!result.ok) return { ok: false, message: result.message };

    const check = await isPackageDisabled(serial, entry.package, root);
    if (!check.ok) return { ok: false, message: check.message };
    if (check.value) return { ok: false, message: 'package is still disabled after pm enable' };
    return { ok: true };
  }

  if (entry.before === null || entry.before === undefined) {
    return { ok: false, message: 'snapshot did not capture a previous state for this command' };
  }
  if (entry.read) {
    const current = await readCommandState(serial, entry, root);
    if (current.ok && current.value === entry.before) {
      return { ok: true, skipped: 'already restored' };
    }
  }
  const command = entry.revert.map((part) => (part === '{state}' ? entry.before : part));
  const result = await runShell(serial, command, root);
  if (!result.ok) return { ok: false, message: result.message };

  if (entry.read) {
    const check = await readCommandState(serial, entry, root);
    if (check.ok && check.value !== entry.before) {
      return { ok: false, message: `command ran, but the device reports "${check.value}"` };
    }
  }
  return { ok: true };
}
