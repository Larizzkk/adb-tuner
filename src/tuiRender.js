import { colorEnabled } from './format.js';
import { getLang, t } from './i18n.js';

const ANSI = /\u001b\[[0-9;]*m/g;
const widthOf = (text) => String(text).replace(ANSI, '').length;

const SGR = {
  boldOn: '\u001b[1m',
  boldOff: '\u001b[22m',
  dimOn: '\u001b[2m',
  dimOff: '\u001b[22m',
  fgOff: '\u001b[39m',
  bgOff: '\u001b[49m',
  white: '\u001b[97m',
  cyan: '\u001b[96m',
  green: '\u001b[92m',
  yellow: '\u001b[93m',
  red: '\u001b[91m',
  magenta: '\u001b[95m',
  muted: '\u001b[38;5;245m',
  faint: '\u001b[38;5;240m',
  barBg: '\u001b[48;5;24m',
  tabBg: '\u001b[48;5;33m',
  selBg: '\u001b[48;5;237m',
};

function style(open, close) {
  return (text) => (colorEnabled() ? `${open}${text}${close}` : String(text));
}

const bold = style(SGR.boldOn, SGR.boldOff);
const dim = style(SGR.dimOn, SGR.dimOff);
const white = style(SGR.white, SGR.fgOff);
const cyan = style(SGR.cyan, SGR.fgOff);
const green = style(SGR.green, SGR.fgOff);
const yellow = style(SGR.yellow, SGR.fgOff);
const red = style(SGR.red, SGR.fgOff);
const magenta = style(SGR.magenta, SGR.fgOff);
const muted = style(SGR.muted, SGR.fgOff);
const faint = style(SGR.faint, SGR.fgOff);

function cut(text, width) {
  if (width <= 0) return '';
  const plain = String(text).replace(ANSI, '');
  if (widthOf(text) <= width) return text;
  if (width <= 3) return plain.slice(0, width);
  return `${plain.slice(0, width - 3)}...`;
}

// Pads to an exact visible width. Colours are preserved, so callers pad the
// plain text first whenever they need cells to line up in a table.
function pad(text, width) {
  const visible = widthOf(text);
  if (visible > width) return cut(text, width);
  return text + ' '.repeat(width - visible);
}

function highlight(text, width) {
  if (!colorEnabled()) return pad(text, width);
  return `${SGR.selBg}${pad(text, width)}${SGR.bgOff}`;
}

function headerBar(deviceLine, width) {
  const title = ' adbtune ';
  const info = ` ${cut(deviceLine, Math.max(0, width - title.length - 1))}`;
  const plain = `${title}${info}`;
  if (!colorEnabled()) return pad(plain, width);
  return `${SGR.barBg}${SGR.boldOn}${SGR.white}${title}${SGR.boldOff}${SGR.muted}${info}${SGR.fgOff}${' '.repeat(Math.max(0, width - widthOf(plain)))}${SGR.bgOff}`;
}

function tabBar(tabs, active, width) {
  const parts = [];
  const spans = [];
  let x = 0;

  tabs.forEach((tab, index) => {
    const label = ` ${index + 1} ${tab.label} `;
    spans.push({ index, start: x, end: x + label.length - 1 });
    parts.push(
      index === active
        ? colorEnabled()
          ? `${SGR.tabBg}${SGR.boldOn}${SGR.white}${label}${SGR.boldOff}${SGR.fgOff}${SGR.bgOff}`
          : label
        : dim(label),
    );
    x += label.length + 1; // the separating space
  });

  return { line: cut(parts.join(' '), width), spans };
}

const ID_WIDTH = 25;
const RISK_WIDTH = 6;
const STATUS_WIDTH = 13;

function statusRisk(risk) {
  const label = t(`risk.${risk}`);
  if (risk === 'high') return red(label);
  if (risk === 'medium') return yellow(label);
  return green(label);
}

const STATUS_COLORS = {
  applied: green,
  pending: yellow,
  'not-installed': faint,
  'needs-root': magenta,
  unsupported: faint,
  unavailable: red,
  denied: red,
  skipped: faint,
  failed: red,
};

function ruleWidths(width) {
  const compact = width < 64;
  const id = compact ? Math.max(10, Math.floor(width * 0.28)) : ID_WIDTH;
  const risk = compact ? 5 : getLang() === 'ru' ? 7 : RISK_WIDTH;
  const status = compact ? 10 : STATUS_WIDTH;
  const target = Math.max(4, width - (id + risk + status + 9));
  return { id, risk, status, target, compact };
}

function ruleCaption(width) {
  const { id, risk, status, target } = ruleWidths(width);
  const cells = [
    pad(t('col.feature'), id),
    pad(t('col.risk'), risk),
    pad(t('col.target'), target),
    t('col.state').slice(0, status),
  ];
  return `     ${dim(bold(cells.join(' ')))}`;
}

function statusText(status) {
  const paint = STATUS_COLORS[status] || ((text) => text);
  return paint(t(`status.${status}`));
}

function ruleMarker(row) {
  if (row.staged === 'on') return cyan(bold('[+]'));
  if (row.staged === 'off') return yellow(bold('[-]'));
  if (row.applied) return green(bold('[x]'));
  return faint('[ ]');
}

function ruleLine(row, width) {
  const { id: idWidth, risk: riskWidth, status: statusWidth, target } = ruleWidths(width);
  const id = row.selected ? bold(pad(row.id, idWidth)) : pad(row.id, idWidth);
  const risk = pad(statusRisk(row.risk), riskWidth);
  const targetText = pad(cut(row.target, target), target);
  const state = row.staged
    ? pad(cyan(bold(t(row.staged === 'on' ? 'staged.on' : 'staged.off'))), statusWidth)
    : pad(statusText(row.status), statusWidth);

  const pointer = row.selected ? cyan(bold('>')) : ' ';
  const line = `${pointer} ${ruleMarker(row)} ${id} ${risk} ${row.selected ? targetText : dim(targetText)} ${state}`;
  return row.selected ? highlight(line, width) : line;
}

function checkpointCaption(width) {
  return `   ${dim(bold(`${pad('#', 2)}  ${pad(t('col.time'), 8)}  ${pad(t('col.kind'), 10)}  ${t('col.label')}`))}`;
}

function checkpointLine(row, width, columns) {
  const index = String(row.index).padStart(2, ' ');
  const when = pad(row.when, 8);
  const kindLabel = t(`kind.${row.snapshotKind === 'checkpoint' ? 'checkpoint' : 'apply'}`);
  const kind = row.snapshotKind === 'checkpoint' ? magenta(pad(kindLabel, 10)) : cyan(pad(kindLabel, 10));

  if (width < 46) {
    const narrow = Math.max(6, width - 19);
    const line = ` ${row.selected ? cyan(bold('>')) : ' '} ${faint(index)}  ${kind}  ${pad(cut(row.label, narrow), narrow)}`;
    return row.selected ? highlight(line, width) : line;
  }

  const labelWidth = Math.max(8, width - 36);
  const label = pad(cut(row.label, labelWidth), labelWidth);
  const entries = String(row.entries).padStart(3, ' ');

  const line =
    ` ${row.selected ? cyan(bold('>')) : ' '} ${faint(index)}  ${dim(when)}  ${kind}  ${row.selected ? bold(label) : label}  ${faint(entries)}`;
  return row.selected ? highlight(line, width) : line;
}

function fieldLine(row, width) {
  const label = pad(cut(row.label, 11), 11);
  const value = `${row.value ?? ''}`;
  const line = `${row.selected ? cyan(bold('>')) : ' '} ${dim(label)} ${bold(cut(value, Math.max(0, width - 14)))}`;
  return row.selected ? highlight(line, width) : line;
}

function sectionLine(row, width) {
  const line = `${row.selected ? cyan(bold('>')) : ' '} ${bold(cyan(cut(row.text.toUpperCase(), width - 4)))}`;
  return row.selected ? highlight(line, width) : line;
}

function noteLine(row, width) {
  const line = `${row.selected ? cyan(bold('>')) : ' '} ${faint('\u00b7')} ${dim(cut(row.text, Math.max(0, width - 4)))}`;
  return row.selected ? highlight(line, width) : line;
}

function formatRow(row, width, columns) {
  if (row.type === 'rule') return ruleLine(row, width);
  if (row.type === 'checkpoint') return checkpointLine(row, width, columns);
  if (row.type === 'field') return fieldLine(row, width);
  if (row.type === 'section') return sectionLine(row, width);
  return noteLine(row, width);
}

function windowRows(rows, cursor, height) {
  if (rows.length <= height) return { visible: rows, start: 0 };
  const half = Math.floor(height / 2);
  let start = Math.max(0, cursor - half);
  start = Math.min(start, rows.length - height);
  return { visible: rows.slice(start, start + height), start };
}

function box(lines, hint, columns) {
  const widest = Math.max(24, ...lines.map((line) => widthOf(line)), hint ? widthOf(hint) : 0);
  const inner = Math.min(columns - 6, widest + 2);
  const border = cyan(`+${'-'.repeat(inner)}+`);
  const row = (line) => `${cyan('|')} ${pad(line, inner - 1)}${cyan('|')}`;

  const out = [border, ...lines.map(row)];
  if (hint) {
    out.push(border);
    out.push(row(yellow(hint)));
  }
  out.push(border);

  const left = Math.max(0, Math.floor((columns - inner - 2) / 2));
  return out.map((line) => `${' '.repeat(left)}${line}`);
}

function titleLine(view, width) {
  const tab = view.tabs[view.activeTab] || { label: '' };
  const title = view.listTitle || tab.label;
  const count = `${view.listCount ?? view.bodyRows.length} ${view.listUnit || 'rows'}`;
  const left = ` ${bold(cyan(title))}  ${muted(count)}`;
  const right = view.filter
    ? `${muted(t('filter'))} ${white(view.filter.replace(/ /g, '\u00b7'))}${view.filterEditing ? cyan('|') : ''}`
    : view.filterEditing
      ? `${muted(t('filter'))} ${cyan('|')}`
      : '';
  const gap = Math.max(1, width - widthOf(left) - widthOf(right));
  return right ? `${left}${' '.repeat(gap)}${cut(right, width)}` : cut(left, width);
}

function captionLine(view, width) {
  if (view.listKind === 'checkpoints') return checkpointCaption(width);
  if (view.listKind === 'device')
    return `  ${dim(bold(pad(t('col.field'), 11)))} ${dim(bold(t('col.value')))}`;
  return ruleCaption(width);
}

const MESSAGE_COLORS = { ok: green, warn: yellow, error: red, busy: cyan, info: muted };
const MESSAGE_MARKS = { ok: '+', warn: '!', error: 'x', busy: '*', info: '-' };

function messageLine(view, width) {
  const text = view.message;
  if (!text) return '';
  const tone = MESSAGE_COLORS[view.messageTone] ? view.messageTone : 'info';
  const paint = MESSAGE_COLORS[tone];
  const mark = tone === 'busy' ? (view.spinner || '*') : MESSAGE_MARKS[tone];
  return ` ${paint(mark)} ${paint(cut(text, Math.max(0, width - 3)))}`;
}

// Two rows of hints keep every shortcut visible on an 80-column terminal;
// Russian labels are longer than the English ones.
function footerLines(segments, width) {
  if (!segments || !segments.length) return [];
  const parts = segments.map(([key, label]) => `${cyan(bold(key))} ${muted(label)}`);
  const lines = [];
  let line = '';

  for (const part of parts) {
    const candidate = line ? `${line}${dim('  ')}${part}` : ` ${part}`;
    if (line && widthOf(candidate) > width) {
      lines.push(line);
      line = ` ${part}`;
      if (lines.length === 2) break;
    } else {
      line = candidate;
    }
  }
  if (line && lines.length < 2) lines.push(line);
  return lines.map((text) => cut(text, width));
}

/**
 * Pure frame builder: takes a view model and returns both the lines to print
 * and a hit map, so mouse events can be mapped back to tabs and rows without
 * duplicating the layout maths in the input layer.
 *
 * Lines are never padded to the full terminal width: the drawing loop positions
 * every line absolutely, so a character in the last column cannot trigger a
 * line wrap and shift the rest of the frame.
 */
export function buildScreen(view) {
  const columns = Math.max(40, view.columns || 80);
  const width = columns - 1;
  const totals = Math.max(14, view.rows || 24);
  // Header (bar, tabs, title, captions) is 4 lines, two footer rows, one
  // message row and one optional scroll hint.
  const bodyTop = 4;
  const footerRows = 2;
  const bodyHeight = Math.max(3, totals - 8);

  const tabs = tabBar(view.tabs, view.activeTab, width);
  const lines = [
    headerBar(view.deviceLine, width),
    tabs.line,
    titleLine(view, width),
    captionLine(view, width),
  ];

  const hits = {
    tabs: view.modal ? [] : tabs.spans,
    bodyTop,
    bodyStart: 0,
    bodyVisible: 0,
    bodyCount: view.bodyRows.length,
  };

  if (view.modal) {
    const body = box(view.modal.lines, view.modal.hint, width);
    const padding = Math.max(0, Math.floor((bodyHeight - body.length) / 2));
    lines.push(...Array(padding).fill(''), ...body);
    while (lines.length < totals - 3) lines.push('');
  } else {
    const { visible, start } = windowRows(view.bodyRows, view.cursor, bodyHeight);
    lines.push(...visible.map((row) => formatRow(row, width, columns)));

    hits.bodyStart = start;
    hits.bodyVisible = visible.length;

    if (view.bodyRows.length > bodyHeight) {
      lines.push(
        dim(
          `  ${t('scroll', {
            from: start + 1,
            to: start + visible.length,
            total: view.bodyRows.length,
          })}`,
        ),
      );
    }
    while (lines.length < totals - 3) lines.push('');
  }

  lines.push(messageLine(view, width));
  const footer = footerLines(view.footer, width);
  for (let row = 0; row < footerRows; row += 1) lines.push(footer[row] || '');

  return { lines: lines.slice(0, totals), hits };
}

export function renderScreen(view) {
  return buildScreen(view).lines;
}
