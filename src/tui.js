import { resolveDevice, shell } from './adb.js';
import { scanDevice } from './device.js';
import { loadRules, incompatibility } from './rules.js';
import {
  applyRule,
  evaluateRule,
  isPackageDisabled,
  readCommandState,
  readPackageState,
  writeSetting,
} from './ops.js';
import { runShell } from './root.js';
import {
  createCheckpoint,
  findBaseline,
  restoreCheckpoint,
} from './checkpoint.js';
import { listSnapshots, loadSnapshot, saveSnapshot } from './snapshot.js';
import { buildScreen } from './tuiRender.js';
import { getLang, languageName, setLang, t } from './i18n.js';

const TABS = [
  { id: 'features', label: 'Features' },
  { id: 'debloat', label: 'Debloat' },
  { id: 'root', label: 'Root' },
  { id: 'checkpoints', label: 'Checkpoints' },
  { id: 'device', label: 'Device' },
];

const FOOTER_KEYS = {
  features: [['space', 'footer.toggle'], ['a', 'footer.apply'], ['c', 'footer.checkpoint'], ['/', 'footer.filter'], ['i', 'footer.info'], ['v', 'footer.verify'], ['1-5', 'footer.tabs'], ['q', 'footer.quit'], ['mouse', 'footer.click']],
  debloat: [['space', 'footer.toggle'], ['a', 'footer.apply'], ['c', 'footer.checkpoint'], ['/', 'footer.filter'], ['i', 'footer.info'], ['1-5', 'footer.tabs'], ['q', 'footer.quit'], ['mouse', 'footer.click']],
  root: [['space', 'footer.toggle'], ['p', 'footer.root'], ['a', 'footer.apply'], ['i', 'footer.info'], ['v', 'footer.verify'], ['1-5', 'footer.tabs'], ['q', 'footer.quit'], ['mouse', 'footer.click']],
  checkpoints: [['enter', 'footer.restore'], ['n', 'footer.new'], ['r', 'footer.refresh'], ['l', 'footer.lang'], ['1-5', 'footer.tabs'], ['q', 'footer.quit'], ['mouse', 'footer.clickTwice']],
  device: [['p', 'footer.root'], ['r', 'footer.rescan'], ['v', 'footer.verify'], ['l', 'footer.lang'], ['1-5', 'footer.tabs'], ['q', 'footer.quit'], ['mouse', 'footer.clickWheel']],
};

function footerFor(tabId) {
  return (FOOTER_KEYS[tabId] || []).map(([key, label]) => [key, t(label)]);
}

const SPINNER = ['|', '/', '-', '\\'];

function mouseEvent(code, x, y, final) {
  const wheel = code & 64;
  const button = code & 3;
  let action = final === 'm' || code === 3 ? 'release' : code & 32 ? 'move' : 'press';
  if (wheel) action = button === 0 ? 'wheel-up' : 'wheel-down';
  // Terminal coordinates are 1-based; the renderer counts from 0.
  return { type: 'mouse', button, x: x - 1, y: y - 1, action };
}

function parseKeys(chunk) {
  const text = chunk.toString('utf8');
  const keys = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '\u001b') {
      const rest = text.slice(i);

      // SGR mouse report: ESC [ < b ; x ; y M|m
      const sgr = rest.match(/^\u001b\[<(\d+);(\d+);(\d+)([Mm])/);
      if (sgr) {
        keys.push(mouseEvent(Number(sgr[1]), Number(sgr[2]), Number(sgr[3]), sgr[4]));
        i += sgr[0].length - 1;
        continue;
      }

      // Legacy X10 report: ESC [ M plus three offset bytes.
      if (rest.startsWith('\u001b[M') && rest.length >= 6) {
        const code = rest.charCodeAt(3) - 32;
        const x = rest.charCodeAt(4) - 32;
        const y = rest.charCodeAt(5) - 32;
        keys.push(mouseEvent(code, x, y, code === 3 ? 'm' : 'M'));
        i += 5;
        continue;
      }

      if (rest.startsWith('\u001b[A')) keys.push('up');
      else if (rest.startsWith('\u001b[B')) keys.push('down');
      else if (rest.startsWith('\u001b[C')) keys.push('right');
      else if (rest.startsWith('\u001b[D')) keys.push('left');
      else if (rest.startsWith('\u001b[Z')) keys.push('shift-tab');
      else if (rest.startsWith('\u001b[5~')) keys.push('page-up');
      else if (rest.startsWith('\u001b[6~')) keys.push('page-down');
      else keys.push('escape');

      if (rest.startsWith('\u001b[') && rest.length >= 3) {
        i += rest.startsWith('\u001b[5~') || rest.startsWith('\u001b[6~') ? 3 : 2;
      }
      continue;
    }
    if (char === '\r' || char === '\n') keys.push('enter');
    else if (char === '\t') keys.push('tab');
    else if (char === '\u007f' || char === '\b') keys.push('backspace');
    else if (char === '\u0003') keys.push('quit');
    else keys.push(char);
  }
  return keys;
}

function stageSnapshotEntry(rule, state) {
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
}

async function restoreBaseline(serial, rule, root) {
  const baseline = findBaseline(rule.id);
  if (!baseline) {
    return { ok: false, message: 'no recorded baseline; create a checkpoint first' };
  }

  if (baseline.type === 'setting') {
    const write = await writeSetting(serial, baseline.namespace, baseline.key, baseline.value, rule.rootOnly ? root : null);
    return write.ok ? { ok: true } : { ok: false, message: write.message };
  }

  if (baseline.type === 'package') {
    const result = await runShell(serial, ['pm', 'enable', '--user', '0', rule.package], rule.rootOnly ? root : null);
    if (!result.ok) return { ok: false, message: result.message };
    const check = await isPackageDisabled(serial, rule.package, null);
    if (check.ok && check.value) return { ok: false, message: 'package is still disabled' };
    return { ok: true };
  }

  if (baseline.state === null || baseline.state === undefined) {
    return { ok: false, message: 'baseline has no command state' };
  }
  const command = baseline.revert.map((part) => (part === '{state}' ? baseline.state : part));
  const result = await runShell(serial, command, rule.rootOnly ? root : null);
  return result.ok ? { ok: true } : { ok: false, message: result.message };
}

export async function startUi({ input = process.stdin, output = process.stdout, serial, probeSu = false } = {}) {
  const attached = await resolveDevice(serial);

  let device = await scanDevice(attached.serial, { probeSu });
  let rules = loadRules();
  const ctx = { root: device.root, packages: { installed: new Set(), disabled: new Set() } };

  const packageState = await readPackageState(device.serial);
  if (!packageState.ok) throw new Error(`Could not read the package list: ${packageState.message}`);
  ctx.packages = packageState;

  const systemFeatures = async () => {
    const result = await shell(device.serial, ['pm', 'list', 'features']);
    if (!result.ok) return [];
    return result.out
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^feature:/, ''))
      .filter(Boolean)
      .sort();
  };

  const ui = {
    tab: 0,
    cursors: [0, 0, 0, 0, 0],
    staged: new Map(),
    filter: '',
    filterEditing: false,
    message: t('msg.initial'),
    messageTone: 'info',
    modal: null,
    busy: null,
    showUnsupported: false,
    spin: 0,
  };

  let states = new Map();
  let checkpoints = listSnapshots();
  let features = await systemFeatures();

  const applicable = (rule) => !incompatibility(rule, device);

  async function refresh({ rescan = false } = {}) {
    if (rescan) {
      device = await scanDevice(attached.serial, { probeSu });
      ctx.root = device.root;
      features = await systemFeatures();
    }

    const packages = await readPackageState(device.serial);
    if (packages.ok) ctx.packages = packages;

    const readable = rules.filter((rule) => applicable(rule) && rule.type !== 'package');
    const results = await Promise.all(
      readable.map(async (rule) => [rule.id, await evaluateRule(device.serial, ctx, rule)]),
    );
    const packageResults = rules
      .filter((rule) => rule.type === 'package' && applicable(rule))
      .map((rule) => [
        rule.id,
        {
          key: rule.package,
          status: !ctx.packages.installed.has(rule.package)
            ? 'not-installed'
            : ctx.packages.disabled.has(rule.package)
              ? 'applied'
              : 'pending',
          current: !ctx.packages.installed.has(rule.package)
            ? 'absent'
            : ctx.packages.disabled.has(rule.package)
              ? 'disabled'
              : 'enabled',
        },
      ]);

    states = new Map([...results, ...packageResults]);
    checkpoints = listSnapshots();
  }

  function belongs(rule, tabId) {
    if (tabId === 'features') return rule.source === 'features' && !rule.rootOnly;
    if (tabId === 'debloat') return rule.type === 'package';
    if (tabId === 'root') return Boolean(rule.rootOnly);
    return false;
  }

  function entriesFor(tabId) {
    const filter = ui.filter.toLowerCase();
    const list = [];

    for (const rule of rules) {
      if (!belongs(rule, tabId)) continue;

      const reason = incompatibility(rule, device);
      if (reason && !ui.showUnsupported) continue;

      if (filter) {
        const haystack = `${rule.id} ${rule.name} ${rule.package || ''} ${rule.namespace || ''} ${rule.key || ''} ${rule.group || ''}`.toLowerCase();
        if (!haystack.includes(filter)) continue;
      }

      list.push({
        rule,
        state: reason ? { status: 'unsupported', current: null, reason } : states.get(rule.id) || { status: 'pending' },
        applicable: !reason,
      });
    }
    return list;
  }

  function visibleCheckpoints() {
    const filter = ui.filter.toLowerCase();
    if (!filter) return checkpoints;
    return checkpoints.filter((snap) => `${snap.id} ${snap.label} ${snap.kind}`.toLowerCase().includes(filter));
  }

  function currentBody() {
    const tab = TABS[ui.tab];
    const cursor = ui.cursors[ui.tab];

    if (tab.id === 'checkpoints') {
      const snapshots = visibleCheckpoints();
      return {
        rows: snapshots.map((snap, index) => ({
          type: 'checkpoint',
          index: index + 1,
          when: snap.createdAt ? new Date(snap.createdAt).toLocaleTimeString() : '--:--:--',
          snapshotKind: snap.kind,
          label: snap.label || snap.id,
          entries: snap.entries,
          selected: index === cursor,
        })),
        count: snapshots.length,
      };
    }

    if (tab.id === 'device') {
      const rows = [
        ...deviceRowsList().map(([label, value]) => ({ type: 'field', label, value })),
        { type: 'section', text: t('device.capabilities', { count: features.length }) },
        ...features.map((text) => ({ type: 'text', text })),
      ];
      return { rows, count: rows.length };
    }

    const entries = entriesFor(tab.id);
    return { rows: entries, count: entries.length };
  }

  function deviceRowsList() {
    return [
      ['serial', device.serial],
      ['model', `${device.manufacturer} ${device.model}`],
      ['android', `${device.release} (SDK ${device.sdk ?? '?'})`],
      ['brand', device.brand],
      ['rom', `${device.rom.label}${device.customRom ? '  (custom ROM)' : ''}`],
      ['shell', device.rootShell ? 'root' : `uid ${device.shellUid ?? '?'} (${device.shellUser})`],
      ['root', device.root?.detail || 'not detected'],
      ['adb', attached.serial],
    ];
  }

  function view() {
    const tab = TABS[ui.tab];
    const body = currentBody();
    const cursor = ui.cursors[ui.tab];

    const formatted = body.rows.map((row, index) => {
      const selected = index === cursor;
      if (row.type === 'text') return { type: 'text', text: row.text, selected };
      if (row.type === 'field') return { type: 'field', label: row.label, value: row.value, selected };
      if (row.type === 'section') return { type: 'section', text: row.text, selected };
      if (row.type === 'checkpoint') {
        return {
          type: 'checkpoint',
          index: row.index,
          when: row.when,
          snapshotKind: row.snapshotKind,
          label: row.label,
          entries: row.entries,
          selected,
        };
      }
      return {
        type: 'rule',
        id: row.rule.id,
        risk: row.rule.risk,
        target:
          row.rule.type === 'package'
            ? row.rule.package
            : row.rule.type === 'setting'
              ? `${row.rule.namespace}/${row.rule.key}`
              : row.rule.read.join(' '),
        status: row.state.status,
        applied: row.state.status === 'applied',
        staged: ui.staged.get(row.rule.id) || null,
        selected,
      };
    });

    const deviceLine = `${device.brand} ${device.model}  |  Android ${device.release} (SDK ${device.sdk ?? '?'})  |  ${device.rom.label}  |  root: ${device.root?.available ? device.root.detail : 'no'}`;

    return {
      columns: output.columns || 100,
      rows: output.rows || 30,
      deviceLine,
      tabs: TABS.map((entry) => ({ ...entry, label: t(`tab.${entry.id}`) })),
      activeTab: ui.tab,
      listKind: tab.id === 'checkpoints' ? 'checkpoints' : tab.id === 'device' ? 'device' : 'rules',
      listTitle: t(`tab.${tab.id}`),
      listCount: body.count,
      listUnit: t(`unit.${tab.id === 'checkpoints' ? 'saved' : tab.id === 'device' ? 'rows' : 'rules'}`),
      bodyRows: formatted,
      cursor,
      footer: footerFor(tab.id),
      message: ui.busy || ui.message,
      messageTone: ui.busy ? 'busy' : ui.messageTone,
      spinner: SPINNER[ui.spin % SPINNER.length],
      filter: ui.filter,
      filterEditing: ui.filterEditing,
      modal: ui.modal,
    };
  }

  let lastHits = null;
  let needsClear = true;

  // Every line is written at its absolute row instead of relying on CR/LF, and
  // any leftover rows below the frame are erased. That keeps the screen correct
  // even when a previous tab had more rows or the terminal wraps a long line.
  function draw() {
    const screen = buildScreen(view());
    lastHits = screen.hits;
    ui.spin += 1;

    let out = needsClear ? '\u001b[2J' : '';
    needsClear = false;
    screen.lines.forEach((line, index) => {
      out += `\u001b[${index + 1};1H${line}\u001b[K`;
    });
    out += `\u001b[${screen.lines.length + 1};1H\u001b[0J`;
    output.write(out);
  }

  function toneFor(message) {
    if (/fail|could not|cannot|denied|error|not installed|no root/i.test(message)) return 'error';
    if (/staged|nothing|no change|no baseline|needs root|hiding|showing/i.test(message)) return 'warn';
    if (/applied|saved|restored|available/i.test(message)) return 'ok';
    return 'info';
  }

  const say = (message, tone) => {
    ui.message = message;
    ui.messageTone = tone || toneFor(message);
  };

  function selectedRuleEntry() {
    const tabId = TABS[ui.tab].id;
    if (tabId === 'checkpoints' || tabId === 'device') return null;
    const entries = entriesFor(tabId);
    return entries[ui.cursors[ui.tab]] || null;
  }

  function move(delta) {
    const tabId = TABS[ui.tab].id;
    const body = currentBody();
    const max = Math.max(0, body.count - 1);
    ui.cursors[ui.tab] = Math.max(0, Math.min(max, ui.cursors[ui.tab] + delta));
    draw();
  }

  function toggleSelected() {
    const entry = selectedRuleEntry();
    if (!entry) return;
    const { rule, state, applicable: fits } = entry;

    if (!fits) {
      say(t('msg.unreadable', { id: rule.id, detail: state.reason }), 'warn');
      return draw();
    }
    if (state.status === 'needs-root') {
      say(t('msg.needsRoot', { id: rule.id }), 'warn');
      return draw();
    }
    if (state.status === 'not-installed') {
      say(t('msg.notInstalled', { id: rule.id, package: rule.package }), 'warn');
      return draw();
    }
    if (state.status === 'unavailable') {
      say(t('msg.unreadable', { id: rule.id, detail: state.detail || t('msg.unreadableFallback') }), 'error');
      return draw();
    }

    const current = ui.staged.get(rule.id);
    const desired = current ? (current === 'on' ? 'off' : 'on') : state.status === 'applied' ? 'off' : 'on';
    const changes = desired === 'on' ? state.status !== 'applied' : state.status === 'applied';

    if (!changes) {
      ui.staged.delete(rule.id);
      say(t('msg.noChange', { id: rule.id }), 'info');
      return draw();
    }

    if (desired === 'off' && rule.type !== 'package' && !findBaseline(rule.id)) {
      say(t('msg.noBaseline', { id: rule.id }), 'warn');
      return draw();
    }

    ui.staged.set(rule.id, desired);
    say(t('msg.staged', { id: rule.id, state: t(desired === 'on' ? 'staged.on' : 'staged.off') }), 'warn');
    draw();
  }

  async function applyStaged() {
    if (!ui.staged.size) {
      say(t('msg.nothingStaged'), 'info');
      return draw();
    }

    const changes = [];
    for (const [id, direction] of ui.staged) {
      const rule = rules.find((item) => item.id === id);
      const state = states.get(id);
      if (!rule || !state) continue;
      changes.push({ rule, state, direction });
    }
    if (!changes.length) {
      ui.staged.clear();
      return draw();
    }

    ui.modal = null;
    saveSnapshot(device, changes.map(({ rule, state }) => stageSnapshotEntry(rule, state)), {
      kind: 'apply',
      label: t('checkpoint.applyLabel', { count: changes.length }),
    });

    let ok = 0;
    const failures = [];
    for (const [index, change] of changes.entries()) {
      ui.busy = t('msg.applying', { index: index + 1, total: changes.length, id: change.rule.id });
      draw();

      const result =
        change.direction === 'on'
          ? await applyRule(device.serial, ctx, change.rule)
          : await restoreBaseline(device.serial, change.rule, ctx.root);

      if (result.ok) ok += 1;
      else failures.push(`${change.rule.id}: ${result.message}`);
    }

    ui.staged.clear();
    ui.busy = null;
    await refresh();

    // Read the result back from the device instead of trusting the write.
    let verified = 0;
    for (const change of changes) {
      const state = states.get(change.rule.id);
      if (change.direction === 'on' ? state?.status === 'applied' : state?.status !== 'applied') {
        verified += 1;
      }
    }
    const summary = failures.length
      ? t('msg.applyFailed', { ok, failed: failures.length, first: failures[0] })
      : t('msg.applied', { ok });
    say(
      `${summary} - ${t('apply.verified', { verified, total: changes.length })}`,
      failures.length ? 'error' : 'ok',
    );
    draw();
  }

  async function makeCheckpoint() {
    ui.busy = t('msg.savingCheckpoint');
    draw();

    const targetRules = rules.filter((rule) => applicable(rule));
    const saved = await createCheckpoint({
      device,
      rules: targetRules,
      ctx,
      label: `${t('checkpoint.uiLabel')} ${new Date().toLocaleTimeString()}`,
      onProgress: (index, total) => {
        ui.busy = t('msg.checkpointProgress', { index, total });
        draw();
      },
    });

    ui.busy = null;
    checkpoints = listSnapshots();
    say(t('msg.checkpointSaved', { values: saved.snapshot.entries.length }), 'ok');
    draw();
  }

  async function restoreSelected() {
    const snapshot = visibleCheckpoints()[ui.cursors[ui.tab]];
    ui.modal = null;
    if (!snapshot) return draw();

    const data = loadSnapshot(snapshot.id);
    const results = await restoreCheckpoint(device.serial, data, {
      root: ctx.root,
      onProgress: (index, total, entry) => {
        ui.busy = t('msg.restoring', { index, total, label: entry.ruleId || entry.type });
        draw();
      },
    });

    const failures = results.filter((result) => !result.ok);
    ui.busy = null;
    await refresh();
    say(
      failures.length
        ? t('msg.restoreFailed', {
            ok: results.length - failures.length,
            failed: failures.length,
            first: `${failures[0].entry.ruleId}: ${failures[0].message}`,
          })
        : t('msg.restored', { values: results.length }),
      failures.length ? 'error' : 'ok',
    );
    draw();
  }

  async function probeRoot() {
    ui.busy = t('msg.requestingRoot');
    draw();
    device = await scanDevice(attached.serial, { probeSu: true });
    ctx.root = device.root;
    await refresh();
    ui.busy = null;
    say(
      device.root.available
        ? t('msg.rootAvailable', { detail: device.root.detail })
        : t('msg.noRoot', { detail: device.root.detail }),
      device.root.available ? 'ok' : 'warn',
    );
    draw();
  }

  function openApplyConfirm() {
    if (!ui.staged.size) {
      say(t('msg.nothingStaged'), 'info');
      return draw();
    }
    ui.modal = {
      lines: [
        t('modal.applyTitle', {
          count: ui.staged.size,
          device: `${device.manufacturer} ${device.model}`,
        }),
        '',
        t('modal.applyBody'),
      ],
      hint: t('modal.applyHint'),
      onYes: applyStaged,
    };
    draw();
  }

  function openRestoreConfirm() {
    const snapshot = visibleCheckpoints()[ui.cursors[ui.tab]];
    if (!snapshot) return draw();
    ui.modal = {
      lines: [
        t('modal.restoreTitle', { kind: snapshot.kind, id: snapshot.id }),
        t('modal.restoreBody', { values: snapshot.entries }),
      ],
      hint: t('modal.restoreHint'),
      onYes: restoreSelected,
    };
    draw();
  }

  function selectTab(index) {
    if (index === ui.tab) return;
    ui.tab = index;
    ui.filterEditing = false;
    ui.filter = '';
    needsClear = true;
    ui.message = t(
      TABS[ui.tab].id === 'checkpoints'
        ? 'msg.tab.checkpoints'
        : TABS[ui.tab].id === 'root'
          ? 'msg.tab.root'
          : 'msg.tab.default',
    );
    ui.messageTone = 'info';
    draw();
  }

  function wrapWords(text, width) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const out = [];
    let line = '';
    for (const word of words) {
      if (!line) line = word;
      else if (`${line} ${word}`.length <= width) line += ` ${word}`;
      else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
    return out.length ? out : [''];
  }

  function openInfo() {
    const entry = selectedRuleEntry();
    if (!entry) return draw();
    const { rule, state } = entry;
    const width = Math.max(30, Math.min(78, (output.columns || 100) - 14));
    const target =
      rule.type === 'setting'
        ? `${rule.namespace}/${rule.key}`
        : rule.type === 'package'
          ? rule.package
          : rule.read.join(' ');
    const wanted =
      rule.type === 'setting'
        ? String(rule.value)
        : rule.type === 'package'
          ? 'disabled'
          : String(rule.expect);

    ui.modal = {
      lines: [
        rule.name || rule.id,
        '',
        `${t('info.target')}: ${target}`,
        `${t('info.value')}: ${wanted}`,
        `${t('info.current')}: ${state.current ?? 'null'}  (${t(`status.${state.status}`)})`,
        `${t('info.group')}: ${rule.groupLabel || rule.group || '-'}   ${t('info.risk')}: ${t(`risk.${rule.risk}`)}`,
        '',
        `${t('info.why')}:`,
        ...wrapWords(rule.why || '', width),
      ],
      hint: t('modal.infoHint'),
    };
    draw();
  }

  async function verifyDevice() {
    ui.busy = t('msg.scanning');
    draw();
    await refresh();
    ui.busy = null;

    const counts = { on: 0, off: 0, missing: 0, unreadable: 0 };
    for (const rule of rules) {
      if (incompatibility(rule, device)) continue;
      const state = states.get(rule.id) || { status: 'unavailable' };
      if (state.status === 'applied') counts.on += 1;
      else if (state.status === 'pending') counts.off += 1;
      else if (state.status === 'not-installed') counts.missing += 1;
      else counts.unreadable += 1;
    }
    const problems = counts.off + counts.missing + counts.unreadable;
    say(
      t(counts.missing ? 'msg.verifiedMissing' : 'msg.verified', counts),
      problems ? 'warn' : 'ok',
    );
    draw();
  }

  function toggleLanguage() {
    const next = getLang() === 'ru' ? 'en' : 'ru';
    setLang(next, { persist: true });
    rules = loadRules();
    ui.message = t('msg.lang', { language: languageName() });
    ui.messageTone = 'ok';
    needsClear = true;
    draw();
  }

  function switchTab(delta) {
    selectTab((ui.tab + delta + TABS.length) % TABS.length);
  }

  function handleMouse(event) {
    if (ui.modal) return;
    if (event.action === 'wheel-up') return move(-3);
    if (event.action === 'wheel-down') return move(3);
    if (event.action !== 'press' || event.button !== 0) return;
    if (!lastHits) return;

    if (event.y === 1) {
      const tab = lastHits.tabs.find((span) => event.x >= span.start && event.x <= span.end);
      if (tab) selectTab(tab.index);
      return;
    }

    const offset = event.y - lastHits.bodyTop;
    if (offset < 0 || offset >= lastHits.bodyVisible) return;

    const index = lastHits.bodyStart + offset;
    if (index >= lastHits.bodyCount) return;

    const tabId = TABS[ui.tab].id;
    const wasSelected = ui.cursors[ui.tab] === index;
    ui.cursors[ui.tab] = index;

    if (!wasSelected) return draw();

    // Second click on the same row is the mouse equivalent of Enter/space.
    if (tabId === 'checkpoints') return openRestoreConfirm();
    if (tabId === 'device') return draw();
    return toggleSelected();
  }

  function handleKey(key, done) {
    if (ui.modal) {
      if (ui.modal.onYes) {
        if (key === 'y') {
          const action = ui.modal.onYes;
          ui.modal = null;
          Promise.resolve(action()).catch((error) => {
            ui.busy = null;
            say(error.message, 'error');
            draw();
          });
        } else if (key === 'n' || key === 'escape' || key === 'quit' || key === 'enter') {
          ui.modal = null;
          say(t('msg.cancelled'), 'info');
          draw();
        }
      } else if (key === 'escape' || key === 'enter' || key === 'quit' || key === 'q') {
        // Read-only info panel: closing it must not toggle or quit anything.
        ui.modal = null;
        draw();
      }
      return;
    }

    if (ui.busy) return;

    if (ui.filterEditing) {
      if (key === 'enter') {
        ui.filterEditing = false;
        ui.cursors[ui.tab] = 0;
        draw();
        return;
      }
      if (key === 'escape') {
        ui.filterEditing = false;
        ui.filter = '';
        ui.cursors[ui.tab] = 0;
        draw();
        return;
      }
      if (key === 'backspace') {
        ui.filter = ui.filter.slice(0, -1);
        draw();
        return;
      }
      if (key.length === 1 && key >= ' ') {
        ui.filter += key;
        draw();
      }
      return;
    }

    if (key === 'q' || key === 'quit') {
      done();
      return;
    }
    if (key >= '1' && key <= String(TABS.length)) return selectTab(Number(key) - 1);
    if (key === 'tab' || key === 'right') return switchTab(1);
    if (key === 'shift-tab' || key === 'left') return switchTab(-1);
    if (key === 'up' || key === 'k') return move(-1);
    if (key === 'down' || key === 'j') return move(1);
    if (key === 'page-up') return move(-10);
    if (key === 'page-down') return move(10);

    const tabId = TABS[ui.tab].id;
    if (key === '/') {
      ui.filterEditing = true;
      return draw();
    }
    if (key === 'c') return makeCheckpoint().catch(fail);
    if (key === 'u' && tabId !== 'checkpoints') {
      ui.showUnsupported = !ui.showUnsupported;
      say(
        ui.showUnsupported ? t('msg.showUnsupported') : t('msg.hideUnsupported'),
        'info',
      );
      return draw();
    }
    if (key === 'i') return openInfo();
    if (key === 'v') return verifyDevice().catch(fail);
    if (key === 'l') return toggleLanguage();
    if (key === 'p') return probeRoot().catch(fail);
    if (key === 'r') return refresh({ rescan: true }).then(draw).catch(fail);

    if (tabId === 'checkpoints') {
      if (key === 'n') return makeCheckpoint().catch(fail);
      if (key === 'enter') return openRestoreConfirm();
      return;
    }
    if (tabId === 'device') return;

    if (key === ' ' || key === 'enter') return toggleSelected();
    if (key === 'a') return openApplyConfirm();
  }

  function fail(error) {
    ui.busy = null;
    ui.modal = null;
    say(error.message || String(error), 'error');
    draw();
  }

  // Read every rule once before the first frame, otherwise the list looks like
  // everything is still pending for a second.
  say(t('msg.scanning'));
  await refresh();
  say(t('msg.initial'));

  return new Promise((resolve) => {
    let finished = false;
    const wasRaw = input.isTTY && typeof input.setRawMode === 'function';
    // SGR mode is what Windows Terminal, iTerm and modern terminals speak;
    // plain xterm tracking is the fallback most others also understand.
    const mouseEnabled = Boolean(output.isTTY && input.isTTY);

    const finish = () => {
      if (finished) return;
      finished = true;
      input.off?.('data', onData);
      output.off?.('resize', onResize);
      if (wasRaw) input.setRawMode(false);
      input.pause?.();
      if (mouseEnabled) output.write('\u001b[?1000l\u001b[?1006l');
      if (output.isTTY) output.write('\u001b[?25h\u001b[?1049l');
      resolve({ ok: true });
    };

    const onData = (chunk) => {
      for (const key of parseKeys(chunk)) {
        if (finished) break;
        if (key?.type === 'mouse') handleMouse(key);
        else handleKey(key, finish);
      }
    };

    const onResize = () => {
      needsClear = true;
      draw();
    };

    if (output.isTTY) output.write('\u001b[?1049h\u001b[?25l');
    if (mouseEnabled) output.write('\u001b[?1000h\u001b[?1006h');
    if (wasRaw) input.setRawMode(true);
    input.on('data', onData);
    output.on?.('resize', onResize);
    input.resume?.();

    draw();
  });
}
