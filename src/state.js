import { join } from 'node:path';

// Everything the tool owns lives in one directory next to the project: rule
// snapshots, the cached adb path, and a downloaded platform-tools copy. Easy to
// inspect, easy to delete, and already covered by .gitignore.
export function stateDir() {
  return join(process.cwd(), '.adbtune');
}

export function snapshotsDir() {
  return join(stateDir(), 'snapshots');
}

export function toolsDir() {
  return join(stateDir(), 'tools');
}

export function downloadsDir() {
  return join(stateDir(), 'downloads');
}

export function adbCacheFile() {
  return join(stateDir(), 'adb-path.json');
}
