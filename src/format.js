import pc from 'picocolors';

export let c = pc;

export function setColorEnabled(enabled) {
  c = pc.createColors(enabled);
}

export function colorEnabled() {
  return c.isColorSupported !== false;
}

const ANSI = /\u001b\[[0-9;]*m/g;

export function visibleLength(text) {
  return String(text).replace(ANSI, '').length;
}

export function pad(text, width) {
  return `${text}${' '.repeat(Math.max(0, width - visibleLength(text)))}`;
}

export function table(headers, rows) {
  const widths = headers.map((header, index) =>
    Math.max(visibleLength(header), ...rows.map((row) => visibleLength(row[index] ?? ''))),
  );

  const line = (cells) => cells.map((cell, index) => pad(cell ?? '', widths[index])).join('  ').trimEnd();
  const out = [line(headers.map((header) => c.dim(header)))];
  out.push(...rows.map((row) => line(row)));
  return out.join('\n');
}

const STATUS_COLORS = {
  applied: (text) => c.green(text),
  pending: (text) => c.yellow(text),
  'not-installed': (text) => c.dim(text),
  'needs-root': (text) => c.magenta(text),
  unsupported: (text) => c.dim(text),
  unavailable: (text) => c.red(text),
  denied: (text) => c.red(text),
  skipped: (text) => c.dim(text),
  failed: (text) => c.red(text),
};

export function statusLabel(status) {
  const paint = STATUS_COLORS[status] || ((text) => text);
  return paint(status);
}

export function riskLabel(risk) {
  if (risk === 'high') return c.red('high');
  if (risk === 'medium') return c.yellow('medium');
  return c.green('low');
}

export function heading(text) {
  return `\n${c.bold(text)}`;
}

export function bullet(text) {
  return `  ${c.dim('-')} ${text}`;
}
