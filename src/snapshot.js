import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { snapshotsDir } from './state.js';

function stamp() {
  // Colon-free so the id is usable as a Windows filename too.
  return new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '');
}

export function snapshotDir() {
  return snapshotsDir();
}

export function saveSnapshot(device, entries, meta = {}) {
  const dir = snapshotsDir();
  mkdirSync(dir, { recursive: true });
  const base = `${stamp()}-${device.serial.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  let id = base;
  // Two applies inside the same millisecond must not overwrite each other.
  for (let suffix = 2; existsSync(join(dir, `${id}.json`)); suffix += 1) {
    id = `${base}-${suffix}`;
  }
  const snapshot = {
    version: 2,
    id,
    kind: meta.kind === 'checkpoint' ? 'checkpoint' : 'apply',
    label: meta.label || '',
    createdAt: new Date().toISOString(),
    device: {
      serial: device.serial,
      model: device.model,
      manufacturer: device.manufacturer,
      brand: device.brand,
      sdk: device.sdk,
      release: device.release,
      rom: device.rom.label,
    },
    entries,
  };
  const file = join(dir, `${id}.json`);
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  return { file, snapshot };
}

export function listSnapshots() {
  const dir = snapshotsDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => {
      const file = join(dir, name);
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        return {
          id: data.id,
          file,
          kind: data.kind === 'checkpoint' ? 'checkpoint' : 'apply',
          label: data.label || '',
          createdAt: data.createdAt,
          device: data.device,
          entries: data.entries?.length ?? 0,
        };
      } catch {
        return { id: name.replace(/\.json$/, ''), file, createdAt: null, device: null, entries: 0, broken: true };
      }
    })
    // Ids are timestamp-prefixed, so they break ties when two snapshots share a
    // millisecond — otherwise "latest" could keep resolving to the same file.
    .sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id),
    );
}

export function loadSnapshot(reference) {
  const dir = snapshotsDir();
  if (!reference || reference === 'latest') {
    const [latest] = listSnapshots();
    if (!latest) throw new Error(`No snapshots in ${dir}. Apply something first.`);
    if (latest.broken) throw new Error(`Snapshot file is not valid JSON: ${latest.file}`);
    return JSON.parse(readFileSync(latest.file, 'utf8'));
  }

  const direct = reference.endsWith('.json') ? reference : join(dir, `${reference}.json`);
  if (existsSync(direct)) return JSON.parse(readFileSync(direct, 'utf8'));

  const match = listSnapshots().find((snapshot) => snapshot.id === reference || snapshot.id.startsWith(reference));
  if (!match) throw new Error(`No snapshot matches "${reference}". Run \`adbtune snapshots\` to see them.`);
  return JSON.parse(readFileSync(match.file, 'utf8'));
}
