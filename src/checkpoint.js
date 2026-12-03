import { readFileSync } from 'node:fs';

import { listSnapshots, saveSnapshot } from './snapshot.js';
import {
  isPackageDisabled,
  readCommandState,
  readSetting,
  valuesMatch,
  writeSetting,
} from './ops.js';
import { runShell } from './root.js';

/**
 * A checkpoint is a full picture of the current state, not a change plan.
 * That is what makes "go back to that moment" possible later, even if several
 * applies happened in between.
 */
export async function createCheckpoint({ device, rules, ctx, label, onProgress }) {
  const entries = [];
  const total = rules.length;

  for (const [index, rule] of rules.entries()) {
    onProgress?.(index + 1, total, rule);

    if (rule.type === 'package') {
      if (!ctx.packages.installed.has(rule.package)) continue;
      entries.push({
        type: 'package',
        ruleId: rule.id,
        package: rule.package,
        state: ctx.packages.disabled.has(rule.package) ? 'disabled' : 'enabled',
      });
      continue;
    }

    if (rule.type === 'setting') {
      const read = await readSetting(device.serial, rule.namespace, rule.key, rule.rootOnly ? ctx.root : null);
      if (!read.ok) continue;
      entries.push({
        type: 'setting',
        ruleId: rule.id,
        namespace: rule.namespace,
        key: rule.key,
        value: read.value,
      });
      continue;
    }

    const read = await readCommandState(device.serial, rule, rule.rootOnly ? ctx.root : null);
    if (!read.ok) continue;
    entries.push({
      type: 'command',
      ruleId: rule.id,
      read: rule.read,
      revert: rule.revert,
      parser: rule.parser,
      state: read.value,
    });
  }

  return saveSnapshot(device, entries, { kind: 'checkpoint', label: label || 'manual checkpoint' });
}

export function snapshotKind(snapshot) {
  return snapshot?.kind === 'checkpoint' ? 'checkpoint' : 'apply';
}

/**
 * Restore every recorded value. Settings are written back, packages are
 * switched back on or off, command rules replay their revert form.
 */
export async function restoreCheckpoint(serial, snapshot, { root = null, onProgress } = {}) {
  const results = [];
  const entries = snapshot.entries || [];

  for (const [index, entry] of entries.entries()) {
    onProgress?.(index + 1, entries.length, entry);
    const ruleRoot = root?.available ? root : null;

    if (entry.type === 'setting') {
      const current = await readSetting(serial, entry.namespace, entry.key, ruleRoot);
      if (!current.ok) {
        results.push({ entry, ok: false, message: current.message });
        continue;
      }
      if (valuesMatch(current.value, entry.value)) {
        results.push({ entry, ok: true, skipped: 'already at this value' });
        continue;
      }
      const write = await writeSetting(serial, entry.namespace, entry.key, entry.value, ruleRoot);
      results.push({ entry, ...write });
      continue;
    }

    if (entry.type === 'package') {
      const disabled = await isPackageDisabled(serial, entry.package, ruleRoot);
      if (!disabled.ok) {
        results.push({ entry, ok: false, message: disabled.message });
        continue;
      }
      if (entry.state === 'disabled' && !disabled.value) {
        const result = await runShell(serial, ['pm', 'disable-user', '--user', '0', entry.package], ruleRoot);
        results.push({ entry, ok: result.ok, message: result.message });
      } else if (entry.state === 'enabled' && disabled.value) {
        const result = await runShell(serial, ['pm', 'enable', '--user', '0', entry.package], ruleRoot);
        results.push({ entry, ok: result.ok, message: result.message });
      } else {
        results.push({ entry, ok: true, skipped: 'already in this state' });
      }
      continue;
    }

    const current = await readCommandState(serial, entry, ruleRoot);
    if (current.ok && current.value === entry.state) {
      results.push({ entry, ok: true, skipped: 'already in this state' });
      continue;
    }
    const command = entry.revert.map((part) => (part === '{state}' ? entry.state : part));
    const result = await runShell(serial, command, ruleRoot);
    results.push({ entry, ok: result.ok, message: result.message });
  }

  return results;
}

/**
 * The newest recorded "before" value for a rule. Used when the UI turns a
 * feature off: without a baseline there is nothing honest to restore to.
 */
export function findBaseline(ruleId) {
  for (const meta of listSnapshots()) {
    let data;
    try {
      data = JSON.parse(readFileSync(meta.file, 'utf8'));
    } catch {
      continue;
    }

    for (const entry of data.entries || []) {
      if (entry.ruleId !== ruleId) continue;

      if (entry.type === 'setting') {
        return { type: 'setting', namespace: entry.namespace, key: entry.key, value: entry.value };
      }
      if (entry.type === 'package') {
        return { type: 'package', state: entry.state };
      }
      if (entry.type === 'command') {
        return { type: 'command', read: entry.read, revert: entry.revert, parser: entry.parser, state: entry.state };
      }

      if (entry.kind === 'setting') {
        return { type: 'setting', namespace: entry.namespace, key: entry.key, value: entry.before };
      }
      if (entry.kind === 'package') {
        return { type: 'package', state: entry.before };
      }
      if (entry.kind === 'command' && entry.before !== undefined) {
        return { type: 'command', read: entry.read, revert: entry.revert, parser: entry.parser, state: entry.before };
      }
    }
  }
  return null;
}
