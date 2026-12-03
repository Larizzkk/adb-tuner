import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stdin, stdout } from 'node:process';
import readline from 'node:readline/promises';

import { AdbError, getAdbBinary, listDevices, resolveDevice, setAdbBinary, shell } from './adb.js';
import { bundledAdbPath, resolveAdb } from './adbLocate.js';
import { adbVersion } from './adbInstall.js';
import { scanDevice, formatDevice } from './device.js';
import { readBattery, renderFetch } from './fastfetch.js';
import {
  incompatibility,
  loadProfiles,
  loadRules,
  matchesType,
  parseIdList,
  riskRank,
} from './rules.js';
import {
  applyRule,
  evaluateRule,
  readPackageState,
  revertEntry,
} from './ops.js';
import {
  connect,
  disconnect,
  installApk,
  logcat,
  pullFile,
  pushFile,
  rawAdb,
  reboot,
  REBOOT_MODES,
  screenshot,
  sendKey,
  tcpip,
  uninstallPackage,
  usb,
} from './adbTools.js';
import { detectLang, languageName, setLang, t } from './i18n.js';
import { listSnapshots, loadSnapshot, saveSnapshot, snapshotDir } from './snapshot.js';
import { createCheckpoint, restoreCheckpoint, snapshotKind } from './checkpoint.js';
import { startUi } from './tui.js';
import {
  bullet,
  c,
  heading,
  setColorEnabled,
  table,
} from './format.js';

// Localized labels for the terminal output. Rules themselves carry localized
// names, but these are the short state words used in tables.
const RISK_ORDER = ['low', 'medium', 'high'];

const statusPainters = {
  applied: c.green,
  pending: c.yellow,
  'not-installed': c.dim,
  'needs-root': c.magenta,
  unsupported: c.dim,
  unavailable: c.red,
  denied: c.red,
  skipped: c.dim,
  failed: c.red,
};

function statusText(status) {
  const paint = statusPainters[status] || ((text) => text);
  return paint(t(`status.${status}`));
}

function riskText(risk) {
  const paint = risk === 'high' ? c.red : risk === 'medium' ? c.yellow : c.green;
  return paint(t(`risk.${risk}`));
}

function ruleTarget(rule) {
  if (rule.type === 'setting') return `${rule.namespace}/${rule.key}`;
  if (rule.type === 'package') return rule.package;
  return rule.read.join(' ');
}

function ruleWanted(rule) {
  if (rule.type === 'setting') return String(rule.value);
  if (rule.type === 'package') return 'disabled';
  return String(rule.expect);
}

function guard(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (error) {
      if (error instanceof AdbError) {
        console.error(c.red(error.message));
      } else {
        console.error(c.red(error.message || String(error)));
        if (process.env.ADBTUNE_DEBUG) console.error(error.stack);
      }
      process.exitCode = 1;
    }
  };
}

function addDeviceOption(command) {
  return command.option('-s, --serial <serial>', 'target device serial (needed when several are attached)');
}

const serialOf = (command) => command.opts().serial || program.opts().serial;

async function deviceFor(command) {
  const device = await resolveDevice(serialOf(command));
  return scanDevice(device.serial, { probeSu: Boolean(program.opts().root) });
}

async function packageContext(serial, rules) {
  const needsPackages = rules.some((rule) => rule.type === 'package');
  if (!needsPackages) return { installed: new Set(), disabled: new Set() };

  const packages = await readPackageState(serial);
  if (!packages.ok) {
    throw new Error(`Could not read the package list: ${packages.message}`);
  }
  return packages;
}

function riskCeilingOf(value) {
  const levels = value.split(',').map((risk) => risk.trim()).filter(Boolean);
  for (const level of levels) {
    if (!RISK_ORDER.includes(level)) {
      throw new Error(`Unknown risk "${level}". Use low, medium or high.`);
    }
  }
  return Math.max(...levels.map(riskRank));
}

function selectRules(rules, device, options) {
  const warnings = [];
  const only = parseIdList(options.only);
  const skip = parseIdList(options.skip);
  const riskCeiling = options.risk ? riskCeilingOf(options.risk) : null;

  const selected = [];
  for (const rule of rules) {
    if (only && !only.has(rule.id)) continue;
    if (skip?.has(rule.id)) continue;
    if (options.group && rule.group !== options.group) continue;
    if (!matchesType(rule, options.type)) continue;
    if (riskCeiling !== null && riskRank(rule.risk) > riskCeiling) continue;

    const reason = incompatibility(rule, device);
    if (reason) {
      warnings.push({ rule, reason });
      continue;
    }
    if (rule.rootOnly && !device.root?.available) {
      warnings.push({ rule, reason: 'needs root (run with --root, or in the UI press p)' });
      continue;
    }
    selected.push(rule);
  }

  if (only) {
    const known = new Set([...selected, ...warnings.map(({ rule }) => rule)].map((rule) => rule.id));
    const missing = [...only].filter((id) => !known.has(id));
    if (missing.length) {
      throw new Error(`Unknown rule id(s): ${missing.join(', ')}. Run \`adbtune list\` to see them.`);
    }
  }

  return { selected, warnings };
}

function describeValue(value) {
  return value === null || value === undefined ? c.dim('(unset)') : String(value);
}

function printUnsupported(warnings) {
  if (!warnings.length) return;
  console.log(heading(`Not applicable to this device (${warnings.length})`));
  for (const { rule, reason } of warnings) {
    console.log(bullet(`${c.dim(rule.id)} ${c.dim('-')} ${reason}`));
  }
}

function progressReporter(label) {
  if (!stdout.isTTY) return null;
  let last = -1;
  return (received, total) => {
    if (!total) return;
    const percent = Math.min(100, Math.floor((received / total) * 100));
    if (percent === last) return;
    last = percent;
    stdout.write(`\r${label} ${String(percent).padStart(3)}% of ${(total / 1024 / 1024).toFixed(1)} MB`);
    if (percent === 100) stdout.write('\n');
  };
}

async function askYesNo(question) {
  if (!stdin.isTTY) {
    throw new Error(
      'Refusing to change the device without confirmation. Re-run with --yes, or preview with --dry-run.',
    );
  }
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function snapshotEntries(evaluations) {
  return evaluations.map(({ rule, state }) => {
    if (rule.type === 'setting') {
      return {
        kind: 'setting',
        ruleId: rule.id,
        namespace: rule.namespace,
        key: rule.key,
        before: state.current,
        after: rule.value,
      };
    }
    if (rule.type === 'package') {
      return {
        kind: 'package',
        ruleId: rule.id,
        package: rule.package,
        before: state.current,
        after: 'disabled',
      };
    }
    return {
      kind: 'command',
      ruleId: rule.id,
      before: state.current,
      after: rule.expect,
      read: rule.read,
      revert: rule.revert,
      parser: rule.parser,
    };
  });
}

async function confirmDownload() {
  if (program.opts().yes) return true;
  if (!stdin.isTTY) {
    throw new AdbError(
      'adb was not found and there is no terminal to confirm a download. ' +
        'Re-run with --yes to allow it, or install platform-tools yourself.',
    );
  }
  return askYesNo(
    'adb was not found. Download official platform-tools from dl.google.com into .adbtune/tools? [y/N] ',
  );
}

// `profiles` and `snapshots` only read local files; don't make them depend on adb.
const NEEDS_ADB = new Set([
  'ui',
  'devices',
  'scan',
  'list',
  'status',
  'fastfetch',
  'verify',
  'info',
  'apply',
  'checkpoint',
  'rollback',
  'shell',
  'install',
  'uninstall',
  'push',
  'pull',
  'screenshot',
  'logcat',
  'keyevent',
  'reboot',
  'tcpip',
  'usb',
  'connect',
  'disconnect',
  'adb',
]);

async function configureAdb({ allowInstall, forceInstall = false } = {}) {
  const opts = program.opts();
  const resolved = await resolveAdb({
    explicit: opts.adb,
    allowInstall: allowInstall ?? Boolean(opts.autoInstall),
    forceInstall,
    confirmInstall: confirmDownload,
    onStatus: (message) => console.log(c.dim(message)),
    onProgress: progressReporter('  downloading'),
  });
  setAdbBinary(resolved.path);
  return resolved;
}

// Descriptions are built when the module loads, so pick the language before
// the command tree is created. --lang in argv, ADBTUNE_LANG and the saved
// preference in .adbtune/config.json are all honoured here.
setLang(detectLang(process.argv));

const program = new Command();

program
  .name('adbtune')
  .description(t('app.description'))
  .version('1.2.0')
  .option('--no-color', 'plain text output')
  .option('--lang <lang>', 'interface language: en, ru')
  .option('--adb <path>', 'adb binary to use (overrides ADB and auto-discovery)')
  .option('--auto-install', 'download official platform-tools if adb is missing')
  .option('--yes', 'answer yes to download and apply prompts')
  .option('--root', 'request root through su and unlock root-only rules')
  .hook('preAction', async (thisCommand, actionCommand) => {
    setColorEnabled(program.opts().color !== false && !process.env.NO_COLOR);
    if (program.opts().lang) {
      if (!setLang(program.opts().lang)) {
        throw new Error(`Unknown language "${program.opts().lang}". Use en or ru.`);
      }
    }
    if (!NEEDS_ADB.has(actionCommand.name())) return;

    try {
      await configureAdb();
    } catch (error) {
      console.error(c.red(error.message));
      if (process.env.ADBTUNE_DEBUG) console.error(error.stack);
      process.exitCode = 1;
      // Already reported; stop the action without printing it twice.
      throw Object.assign(new Error('adb resolution failed'), { handled: true });
    }
  });

program
  .command('setup')
  .alias('install-adb')
  .description(t('cmd.setup'))
  .option('--force', 're-download even if a working adb is already present')
  .action(
    guard(async (options) => {
      const resolved = await configureAdb({ allowInstall: true, forceInstall: options.force });
      const version = await adbVersion(resolved.path);

      console.log(heading('adb'));
      console.log(bullet(`path     ${resolved.path}`));
      console.log(bullet(`source   ${resolved.source}`));
      console.log(bullet(`version  ${version || c.red('did not answer `adb version`')}`));

      if (resolved.path !== bundledAdbPath()) {
        console.log(
          c.dim(`\nRun \`adbtune setup --force\` to download a private copy into .adbtune/tools instead.`),
        );
      }
      if (!version) process.exitCode = 1;
    }),
  );

addDeviceOption(
  program
    .command('devices')
    .description(t('cmd.devices')),
).action(
  guard(async () => {
    const devices = await listDevices();
    if (!devices.length) {
      console.log('No devices attached. Enable USB debugging and run `adb devices`.');
      return;
    }
    console.log(
      table(
        ['Serial', 'State', 'Model'],
        devices.map((device) => [device.serial, device.state, device.model || c.dim('-')]),
      ),
    );
    const unusable = devices.filter((device) => device.state !== 'device');
    if (unusable.length) {
      console.log(c.yellow('\nOnly devices in state "device" can be targeted.'));
    }
  }),
);

addDeviceOption(
  program.command('scan').description(t('cmd.scan')),
).action(
  guard(async (options, command) => {
    const device = await deviceFor(command);
    console.log(heading('Device'));
    console.log(bullet(`serial      ${device.serial}`));
    console.log(bullet(`model       ${device.manufacturer} ${device.model}`));
    console.log(bullet(`android     ${device.release} (SDK ${device.sdk ?? 'unknown'})`));
    console.log(bullet(`brand       ${device.brand}`));
    console.log(bullet(`rom         ${device.rom.label}`));
    console.log(bullet(`shell user  ${device.rootShell ? 'root' : device.shellUser}`));
    if (device.emulator) console.log(bullet(c.dim('emulator build')));

    const { selected, warnings } = selectRules(loadRules(), device, { type: 'all' });
    const applicable = selected.length;
    console.log(
      heading(
        `${applicable} of ${applicable + warnings.length} rules are supported on this device`,
      ),
    );
    printUnsupported(warnings);
    if (!device.rootShell) {
      console.log(
        c.dim('\nShell runs without root, which is normal. Settings writes and package disables are allowed; protected keys are not.'),
      );
    }
  }),
);

addDeviceOption(
  program
    .command('list')
    .description(t('cmd.list'))
    .option('-t, --type <type>', 'settings | packages | all', 'all')
    .option('--group <group>', 'only rules in this group')
    .option('--all', 'include rules that do not fit this device')
    .option('-v, --verbose', 'print the rationale for each rule'),
).action(
  guard(async (options, command) => {
    const device = await deviceFor(command);
    console.log(c.dim(formatDevice(device)));

    const rules = loadRules();
    const { selected, warnings } = selectRules(rules, device, {
      type: options.type,
      group: options.group,
    });

    const rows = selected.map((rule) => [
      rule.id,
      riskText(rule.risk),
      rule.type === 'package' ? rule.package : rule.type === 'setting' ? `${rule.namespace}/${rule.key}` : rule.read.join(' '),
      rule.type === 'package' ? 'disable-user' : `-> ${rule.type === 'setting' ? rule.value : rule.expect}`,
    ]);
    console.log(heading(`Applicable rules (${rows.length})`));
    if (rows.length) console.log(table(['Id', 'Risk', 'Target', 'Change'], rows));

    if (options.verbose) {
      for (const rule of selected) console.log(bullet(`${c.bold(rule.id)}: ${rule.why}`));
    }

    if (options.all) printUnsupported(warnings);
    else if (warnings.length) {
      console.log(c.dim(`\n${warnings.length} rule(s) skipped as not applicable. Add --all to see why.`));
    }
  }),
);

addDeviceOption(
  program
    .command('status')
    .description(t('cmd.status'))
    .option('-t, --type <type>', 'settings | packages | all', 'all')
    .option('--group <group>', 'only rules in this group'),
).action(
  guard(async (options, command) => {
    const device = await deviceFor(command);
    console.log(c.dim(formatDevice(device)));

    const { selected, warnings } = selectRules(loadRules(), device, {
      type: options.type,
      group: options.group,
    });
    const ctx = { root: device.root, packages: await packageContext(device.serial, selected) };

    const rows = [];
    const counts = { applied: 0, pending: 0, 'not-installed': 0, unavailable: 0 };
    for (const rule of selected) {
      const state = await evaluateRule(device.serial, ctx, rule);
      counts[state.status] = (counts[state.status] || 0) + 1;
      rows.push([
        rule.id,
        riskText(rule.risk),
        statusText(state.status),
        describeValue(state.current),
        state.detail ? c.dim(state.detail) : '',
      ]);
    }
    console.log(heading(`Status (${rows.length} applicable rules)`));
    if (rows.length) console.log(table(['Id', 'Risk', 'State', 'Current', 'Note'], rows));

    const parts = [`${counts.applied} applied`, `${counts.pending} pending`];
    if (counts['not-installed']) parts.push(`${counts['not-installed']} not installed`);
    if (counts.unavailable) parts.push(c.red(`${counts.unavailable} unreadable`));
    console.log(`\n${parts.join(', ')}`);
    if (warnings.length) printUnsupported(warnings);
  }),
);

addDeviceOption(
  program
    .command('fastfetch')
    .alias('ff')
    .description(t('cmd.fastfetch')),
).action(
  guard(async (options, command) => {
    const device = await deviceFor(command);
    const battery = await readBattery(device.serial);
    process.stdout.write(`${renderFetch(device, { battery })}\n`);
  }),
);

addDeviceOption(
  program
    .command('apply [profile]')
    .description(t('cmd.apply'))
    .option('-n, --dry-run', 'show the plan without touching the device')
    .option('-y, --yes', 'skip the confirmation prompt')
    .option('--type <type>', 'settings | packages | all')
    .option('--group <group>', 'only rules in this group')
    .option('--only <ids>', 'comma separated rule ids to include')
    .option('--skip <ids>', 'comma separated rule ids to exclude')
    .option('--risk <levels>', 'override the profile risk ceiling, e.g. low,medium,high'),
).action(
  guard(async (profileName, options, command) => {
    const profiles = loadProfiles();
    const name = profileName || 'safe';
    const profile = profiles[name];
    if (!profile) {
      throw new Error(`Unknown profile "${name}". Available: ${Object.keys(profiles).join(', ')}.`);
    }

    const device = await deviceFor(command);
    console.log(c.dim(formatDevice(device)));

    const riskCeiling = options.risk ? riskCeilingOf(options.risk) : riskRank(profile.maxRisk);
    const { selected, warnings } = selectRules(loadRules(), device, {
      type: options.type || 'all',
      group: options.group,
      only: options.only,
      skip: options.skip,
      risk: options.risk,
    });

    // An explicit --type is the user's choice; otherwise stick to what the
    // profile is for, so `apply safe` never disables apps.
    const inProfile = selected.filter((rule) => {
      const typeOk = options.type ? true : profile.types.includes(rule.type);
      return typeOk && riskRank(rule.risk) <= riskCeiling;
    });
    if (!inProfile.length) {
      console.log(c.yellow(`Profile "${name}" has nothing to do here.`));
      if (warnings.length) printUnsupported(warnings);
      return;
    }

    const ctx = { root: device.root, packages: await packageContext(device.serial, inProfile) };
    const evaluations = [];
    const skipped = [];
    for (const rule of inProfile) {
      const state = await evaluateRule(device.serial, ctx, rule);
      if (state.status === 'pending') evaluations.push({ rule, state });
      else skipped.push({ rule, state });
    }

    console.log(heading(`Plan: ${name}`) + c.dim(` - ${profile.description}`));

    if (evaluations.length) {
      console.log(
        table(
          ['Id', 'Risk', 'Change'],
          evaluations.map(({ rule, state }) => [
            rule.id,
            riskText(rule.risk),
            `${describeValue(state.current)} ${c.dim('->')} ${rule.type === 'package' ? 'disabled' : describeValue(rule.type === 'setting' ? rule.value : rule.expect)}`,
          ]),
        ),
      );
    } else {
      console.log(c.green('Everything in this profile is already applied.'));
    }

    if (skipped.length) {
      console.log(
        c.dim(`\n${skipped.length} skipped: `) +
          skipped.map(({ rule, state }) => `${rule.id} (${state.status})`).join(', '),
      );
    }
    if (warnings.length) {
      console.log(c.dim(`\n${warnings.length} rule(s) do not fit this device. See \`adbtune list --all\`.`));
    }

    if (!evaluations.length) return;

    if (options.dryRun) {
      console.log(
        c.yellow(`\nDry run: ${evaluations.length} change(s) not applied. `) +
          c.dim('Re-run without --dry-run to apply; a snapshot is written first.'),
      );
      return;
    }

    // Both the command and the program define --yes; accept either placement.
    if (!options.yes && !program.opts().yes) {
      const ok = await askYesNo(
        `Apply ${evaluations.length} change(s) to ${device.manufacturer} ${device.model}? [y/N] `,
      );
      if (!ok) {
        console.log('Nothing changed.');
        return;
      }
    }

    const entries = snapshotEntries(evaluations);
    let saved;
    try {
      saved = saveSnapshot(device, entries);
    } catch (error) {
      throw new Error(`Could not write the snapshot, so nothing was applied: ${error.message}`);
    }
    console.log(`\nSnapshot: ${saved.file}`);
    console.log(c.dim(`Rollback with: adbtune rollback ${saved.snapshot.id}`));

    console.log(heading('Applying'));
    const failures = [];
    const succeeded = [];
    for (const { rule } of evaluations) {
      const result = await applyRule(device.serial, ctx, rule);
      if (result.ok) {
        succeeded.push(rule);
        console.log(`  ${c.green('ok')}   ${rule.id}`);
      } else {
        failures.push({ rule, message: result.message });
        console.log(`  ${c.red('fail')} ${rule.id} ${c.dim('-')} ${result.message}`);
      }
    }

    // Independent second pass: read every successful rule back from the device,
    // so the summary describes the phone rather than the adb exit code.
    console.log(heading(t('verify.header')));
    let verified = 0;
    for (const rule of succeeded) {
      const state = await evaluateRule(device.serial, ctx, rule);
      if (state.status === 'applied') {
        verified += 1;
      } else {
        failures.push({ rule, message: `device still reports "${state.current ?? 'null'}"` });
        console.log(
          `  ${c.red('fail')} ${rule.id} ${c.dim('-')} ${t('info.current')}: ${describeValue(state.current)}`,
        );
      }
    }
    console.log(`  ${t('apply.verified', { verified, total: succeeded.length })}`);

    const applied = evaluations.length - failures.length;
    console.log(
      `\n${applied} applied, ${failures.length} failed, ${skipped.length} skipped.`,
    );
    if (failures.length) {
      console.log(
        c.yellow(
          'A failed rule usually means the ROM blocks that key or package for the ADB shell. ' +
            'Nothing was faked; rollback restores what did change.',
        ),
      );
      process.exitCode = 1;
    }
  }),
);

program.command('profiles').description(t('cmd.profiles')).action(
  guard(async () => {
    const profiles = loadProfiles();
    console.log(
      table(
        ['Profile', 'Max risk', 'Types', 'Description'],
        Object.entries(profiles).map(([name, profile]) => [
          name,
          riskText(profile.maxRisk),
          profile.types.join(','),
          profile.description,
        ]),
      ),
    );
  }),
);

program
  .command('snapshots')
  .description(t('cmd.snapshots'))
  .action(
  guard(async () => {
    const snapshots = listSnapshots();
    if (!snapshots.length) {
      console.log(`No snapshots in ${snapshotDir()}.`);
      return;
    }
    console.log(
      table(
        ['Id', 'Created', 'Kind', 'Device', 'Values'],
        snapshots.map((snapshot) => [
          snapshot.id,
          snapshot.createdAt ? new Date(snapshot.createdAt).toLocaleString() : c.red('unreadable'),
          snapshot.kind === 'checkpoint' ? c.magenta('checkpoint') : c.blue('apply'),
          snapshot.device ? `${snapshot.device.manufacturer} ${snapshot.device.model}` : '-',
          String(snapshot.entries),
        ]),
      ),
    );
  }),
);

addDeviceOption(
  program
    .command('rollback [snapshot]')
    .description(t('cmd.rollback'))
    .option('-n, --dry-run', 'show what would be restored')
    .option('-y, --yes', 'skip the confirmation prompt')
    .option('--force', 'allow restoring a snapshot taken from another device')
).action(
  guard(async (reference, options, command) => {
    const snapshot = loadSnapshot(reference);
    const device = await deviceFor(command);

    if (snapshot.device?.serial !== device.serial && !options.force) {
      throw new Error(
        `Snapshot belongs to ${snapshot.device?.serial} (${snapshot.device?.model}), not ${device.serial}. ` +
          'Use --force if you really mean to restore it here.',
      );
    }

    console.log(c.dim(formatDevice(device)));
    console.log(heading(`Rollback ${snapshot.id}`) + c.dim(` from ${new Date(snapshot.createdAt).toLocaleString()}`));
    if (!snapshot.entries?.length) {
      console.log('Snapshot has no entries.');
      return;
    }

    if (snapshotKind(snapshot) === 'checkpoint') {
      console.log(
        table(
          ['Rule', 'Type', 'Recorded value'],
          snapshot.entries.map((entry) => [
            entry.ruleId || entry.type,
            entry.type,
            describeValue(entry.type === 'package' ? entry.state : entry.value ?? entry.state),
          ]),
        ),
      );

      if (options.dryRun) {
        console.log(c.yellow('\nDry run: nothing restored.'));
        return;
      }
      if (!options.yes && !program.opts().yes) {
        const ok = await askYesNo(`Restore this checkpoint (${snapshot.entries.length} values)? [y/N] `);
        if (!ok) {
          console.log('Nothing changed.');
          return;
        }
      }

      console.log(heading('Restoring checkpoint'));
      const results = await restoreCheckpoint(device.serial, snapshot, {
        root: program.opts().root ? device.root : null,
      });
      const failures = results.filter((result) => !result.ok);
      for (const result of results) {
        const label = result.entry.ruleId || result.entry.type;
        if (!result.ok) console.log(`  ${c.red('fail')} ${label} ${c.dim('-')} ${result.message}`);
        else if (result.skipped) console.log(`  ${c.dim('skip')} ${label} ${c.dim('-')} ${result.skipped}`);
        else console.log(`  ${c.green('ok')}   ${label}`);
      }
      console.log(`\n${results.length - failures.length} restored, ${failures.length} failed.`);
      if (failures.length) process.exitCode = 1;
      return;
    }

    const rows = snapshot.entries.map((entry) => [
      entry.ruleId,
      entry.kind,
      describeValue(entry.after),
      describeValue(entry.before),
    ]);
    console.log(table(['Rule', 'Kind', 'From', 'To (restore)'], rows));

    if (options.dryRun) {
      console.log(c.yellow('\nDry run: nothing restored.'));
      return;
    }
    if (!options.yes && !program.opts().yes) {
      const ok = await askYesNo(`Restore ${snapshot.entries.length} value(s)? [y/N] `);
      if (!ok) {
        console.log('Nothing changed.');
        return;
      }
    }

    console.log(heading('Restoring'));
    const failures = [];
    let changed = 0;
    for (const entry of snapshot.entries) {
      const result = await revertEntry(device.serial, entry);
      if (!result.ok) {
        failures.push({ entry, message: result.message });
        console.log(`  ${c.red('fail')} ${entry.ruleId} ${c.dim('-')} ${result.message}`);
      } else if (result.skipped) {
        console.log(`  ${c.dim('skip')} ${entry.ruleId} ${c.dim('-')} ${result.skipped}`);
      } else {
        changed += 1;
        console.log(`  ${c.green('ok')}   ${entry.ruleId}`);
      }
    }

    console.log(`\n${changed} restored, ${failures.length} failed.`);
    if (!changed && !failures.length) {
      console.log(
        c.dim('This snapshot already matches the device. Pass an older snapshot id to undo an earlier apply.'),
      );
    }
    if (failures.length) process.exitCode = 1;
  }),
);

addDeviceOption(
  program
    .command('ui')
    .alias('tui')
    .description(t('cmd.ui')),
).action(
  guard(async (options, command) => {
    await startUi({ serial: serialOf(command), probeSu: Boolean(program.opts().root) });
  }),
);

addDeviceOption(
  program
    .command('checkpoint')
    .description(t('cmd.checkpoint'))
    .option('--label <label>', 'note shown on the timeline'),
).action(
  guard(async (options, command) => {
    const device = await deviceFor(command);
    const { selected, warnings } = selectRules(loadRules(), device, { type: 'all' });
    const ctx = { root: device.root, packages: await packageContext(device.serial, selected) };

    console.log(c.dim(formatDevice(device)));
    const saved = await createCheckpoint({ device, rules: selected, ctx, label: options.label });

    console.log(`${c.green('checkpoint')} ${saved.snapshot.id}`);
    console.log(bullet(`${saved.snapshot.entries.length} values recorded in ${saved.file}`));
    console.log(c.dim(`Restore with: adbtune rollback ${saved.snapshot.id}`));
    if (warnings.length) {
      console.log(c.dim(`${warnings.length} rule(s) do not fit this device and were skipped.`));
    }
  }),
);

program
  .command('lang [value]')
  .description(t('cmd.lang'))
  .action(
    guard(async (value) => {
      if (!value) {
        console.log(heading(t('lang.header')));
        console.log(bullet(t('lang.current', { language: languageName() })));
        console.log(bullet(t('lang.available')));
        return;
      }
      if (!setLang(value, { persist: true })) {
        throw new Error(t('lang.unknown', { value }));
      }
      console.log(t('lang.saved', { language: languageName() }));
    }),
  );

addDeviceOption(
  program
    .command('verify')
    .description(t('cmd.verify'))
    .option('--type <type>', 'settings | packages | all', 'all')
    .option('--group <group>', 'only rules in this group')
    .option('--only <ids>', 'comma separated rule ids to include')
    .option('--strict', 'exit 1 when any rule is not in the requested state'),
).action(
  guard(async (options, command) => {
    const device = await deviceFor(command);
    console.log(c.dim(formatDevice(device)));

    const { selected, warnings } = selectRules(loadRules(), device, {
      type: options.type,
      group: options.group,
      only: options.only,
    });
    const ctx = { root: device.root, packages: await packageContext(device.serial, selected) };

    const counts = { match: 0, mismatch: 0, missing: 0, unreadable: 0 };
    const rows = [];
    for (const rule of selected) {
      const state = await evaluateRule(device.serial, ctx, rule);
      let result;
      if (state.status === 'applied') {
        counts.match += 1;
        result = c.green(t('verify.match'));
      } else if (state.status === 'pending') {
        counts.mismatch += 1;
        result = c.yellow(t('verify.mismatch'));
      } else if (state.status === 'not-installed') {
        counts.missing += 1;
        result = c.dim(t('verify.missing'));
      } else {
        counts.unreadable += 1;
        result = c.red(t('verify.unreadable'));
      }
      rows.push([rule.id, ruleWanted(rule), describeValue(state.current), result]);
    }

    console.log(heading(`${t('verify.header')} (${rows.length})`));
    if (rows.length) {
      console.log(
        table(
          [t('verify.col.rule'), t('verify.col.expected'), t('verify.col.device'), t('verify.col.result')],
          rows,
        ),
      );
    }
    console.log(`\n${t('verify.summary', counts)}`);
    // A rule whose app is not installed is neutral, not a failure: most
    // debloat rules simply do not exist on every ROM.
    const problems = counts.mismatch + counts.unreadable;
    if (!problems) console.log(c.green(t('verify.allGood')));
    if (warnings.length) printUnsupported(warnings);

    if (options.strict && problems) {
      console.log(c.red(t('verify.strict', { count: problems })));
      process.exitCode = 1;
    }
  }),
);

addDeviceOption(
  program.command('info <rule>').description(t('cmd.info')),
).action(
  guard(async (ruleId, options, command) => {
    const device = await deviceFor(command);
    const rule = loadRules().find((entry) => entry.id === ruleId);
    if (!rule) throw new Error(t('info.notFound', { id: ruleId }));

    const reason = incompatibility(rule, device);
    const ctx = { root: device.root, packages: await packageContext(device.serial, [rule]) };
    const state = reason
      ? { status: 'unsupported', current: null, detail: reason }
      : await evaluateRule(device.serial, ctx, rule);

    console.log(heading(t('info.header', { id: rule.id })));
    console.log(`  ${c.bold(rule.name || rule.id)}`);
    console.log(bullet(`${t('info.type')}: ${t(`type.${rule.type}`)}`));
    console.log(bullet(`${t('info.group')}: ${rule.groupLabel || rule.group || c.dim('-')}`));
    console.log(bullet(`${t('info.risk')}: ${riskText(rule.risk)}`));
    console.log(bullet(`${t('info.target')}: ${ruleTarget(rule)}`));
    console.log(bullet(`${t('info.value')}: ${ruleWanted(rule)}`));
    console.log(bullet(`${t('info.current')}: ${describeValue(state.current)}`));
    console.log(
      bullet(
        `${t('info.state')}: ${statusText(state.status)}${state.detail ? c.dim(` - ${state.detail}`) : ''}`,
      ),
    );
    console.log(heading(t('info.why')));
    console.log(`  ${rule.why || c.dim('-')}`);
    console.log(c.dim(t('info.device', { device: `${device.manufacturer} ${device.model} (${device.serial})` })));
  }),
);

addDeviceOption(
  program.command('shell <command...>').description(t('cmd.shell')),
).action(
  guard(async (words, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const result = await shell(device.serial, words);
    if (result.out.trim()) process.stdout.write(`${result.out.trimEnd()}\n`);
    if (result.err?.trim()) process.stderr.write(`${result.err.trimEnd()}\n`);
    if (!result.ok) {
      console.error(c.red(result.message || 'shell command failed'));
      process.exitCode = 1;
    }
  }),
);

addDeviceOption(
  program
    .command('install <apk>')
    .description(t('cmd.install'))
    .option('--no-replace', 'do not replace an existing installation')
    .option('-g, --grant', 'grant all runtime permissions')
    .option('-d, --downgrade', 'allow a version downgrade')
    .option('-t, --test', 'allow test packages'),
).action(
  guard(async (apk, options, command) => {
    if (!existsSync(apk)) throw new Error(`APK not found: ${apk}`);
    const device = await resolveDevice(serialOf(command));
    const result = await installApk(device.serial, apk, {
      replace: options.replace,
      grant: options.grant,
      downgrade: options.downgrade,
      test: options.test,
    });
    if (!result.ok) throw new Error(result.message);
    console.log(`${c.green('ok')} ${t('adb.installDone', { path: apk })}`);
  }),
);

addDeviceOption(
  program
    .command('uninstall <package>')
    .description(t('cmd.uninstall'))
    .option('-k, --keep-data', 'keep app data and cache')
    .option('--user <id>', 'uninstall for this user id')
    .option('-y, --yes', 'skip the confirmation prompt'),
).action(
  guard(async (packageName, options, command) => {
    const device = await resolveDevice(serialOf(command));
    if (!options.yes && !program.opts().yes) {
      const ok = await askYesNo(t('adb.uninstallConfirm', { package: packageName }));
      if (!ok) {
        console.log('Nothing changed.');
        return;
      }
    }
    const result = await uninstallPackage(device.serial, packageName, {
      keepData: options.keepData,
      user: options.user ?? null,
    });
    if (!result.ok) throw new Error(result.message);
    console.log(`${c.green('ok')} ${t('adb.uninstallDone', { package: packageName })}`);
  }),
);

addDeviceOption(
  program.command('push <local> <remote>').description(t('cmd.push')),
).action(
  guard(async (local, remote, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const result = await pushFile(device.serial, local, remote);
    if (!result.ok) throw new Error(result.message);
    console.log(c.green(t('adb.pushed', { local, remote })));
  }),
);

addDeviceOption(
  program.command('pull <remote> [local]').description(t('cmd.pull')),
).action(
  guard(async (remote, local, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const target = local || '.';
    const result = await pullFile(device.serial, remote, target);
    if (!result.ok) throw new Error(result.message);
    console.log(c.green(t('adb.pulled', { remote, local: target })));
  }),
);

addDeviceOption(
  program.command('screenshot [file]').description(t('cmd.screenshot')),
).action(
  guard(async (file, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const target =
      file ||
      join(
        process.cwd(),
        `screenshot-${device.serial}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`,
      );
    const result = await screenshot(device.serial, target);
    if (!result.ok) throw new Error(result.message || t('adb.screenshotEmpty'));
    console.log(
      `${c.green('ok')} ${t('adb.screenshotDone', {
        file: target,
        size: Math.max(1, Math.round(result.bytes / 1024)),
      })}`,
    );
  }),
);

addDeviceOption(
  program
    .command('logcat [filters...]')
    .description(t('cmd.logcat'))
    .option('-n, --lines <n>', 'how many recent lines to print', '200'),
).action(
  guard(async (filters, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const result = await logcat(device.serial, { lines: options.lines, filters });
    if (!result.ok) throw new Error(result.message);
    if (!result.out.trim()) {
      console.log(t('adb.logEmpty'));
      return;
    }
    process.stdout.write(`${result.out.trimEnd()}\n`);
  }),
);

addDeviceOption(
  program.command('keyevent <key>').description(t('cmd.keyevent')),
).action(
  guard(async (key, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const result = await sendKey(device.serial, key);
    if (!result.ok) throw new Error(result.message);
    console.log(c.green(t('adb.keySent', { key })));
  }),
);

addDeviceOption(
  program
    .command('reboot [mode]')
    .description(t('cmd.reboot'))
    .option('-y, --yes', 'skip the confirmation prompt'),
).action(
  guard(async (mode, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const wanted = (mode || 'system').toLowerCase();
    if (!REBOOT_MODES.includes(wanted)) {
      throw new Error(`Unknown reboot mode "${mode}". Use ${REBOOT_MODES.join(', ')}.`);
    }
    if (!options.yes && !program.opts().yes) {
      const ok = await askYesNo(
        t('adb.rebootConfirm', { device: `${device.model || device.serial}` }),
      );
      if (!ok) {
        console.log('Nothing changed.');
        return;
      }
    }
    const result = await reboot(device.serial, wanted);
    if (!result.ok) throw new Error(result.message);
    console.log(`${c.green('ok')} ${t('adb.rebootScheduled', { mode: wanted })}`);
  }),
);

addDeviceOption(
  program.command('tcpip [port]').description(t('cmd.tcpip')),
).action(
  guard(async (port, options, command) => {
    const device = await resolveDevice(serialOf(command));
    const result = await tcpip(device.serial, port || 5555);
    if (!result.ok) throw new Error(result.message);
    console.log(c.green(t('adb.tcpip', { port: port || 5555 })));
  }),
);

addDeviceOption(program.command('usb').description(t('cmd.usb'))).action(
  guard(async (options, command) => {
    const device = await resolveDevice(serialOf(command));
    const result = await usb(device.serial);
    if (!result.ok) throw new Error(result.message);
    console.log(c.green(t('adb.usb')));
  }),
);

program
  .command('connect <target>')
  .description(t('cmd.connect'))
  .action(
    guard(async (target) => {
      const result = await connect(target);
      if (!result.ok) throw new Error(result.message);
      console.log(c.green(t('adb.connected', { target })));
    }),
  );

program
  .command('disconnect [target]')
  .description(t('cmd.disconnect'))
  .action(
    guard(async (target) => {
      const result = await disconnect(target);
      if (!result.ok) throw new Error(result.message);
      console.log(c.green(t('adb.disconnected', { target: target || 'all' })));
    }),
  );

program
  .command('adb [args...]')
  .description(t('cmd.adb'))
  .helpOption(false)
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .action(
    guard(async (args, options, command) => {
      const result = await rawAdb(command.args);
      if (result.out) process.stdout.write(result.out);
      if (result.err) process.stderr.write(result.err);
      if (!result.ok) {
        console.error(c.red(result.message));
        process.exitCode = 1;
      }
    }),
  );

// No subcommand: open the UI, the way `codex` and `opencode` do.
program.action(
  guard(async () => {
    if (!getAdbBinary()) await configureAdb();
    await startUi({ probeSu: Boolean(program.opts().root) });
  }),
);

export async function run(argv) {
  await program.parseAsync(argv);
}
