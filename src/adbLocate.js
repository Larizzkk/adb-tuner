import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

import { AdbError } from './errors.js';
import { adbCacheFile, stateDir, toolsDir } from './state.js';
import { installPlatformTools, platformToolsUrl } from './adbInstall.js';

export const ADB_NAME = process.platform === 'win32' ? 'adb.exe' : 'adb';

export function bundledAdbPath() {
  return join(toolsDir(), 'platform-tools', ADB_NAME);
}

async function isExecutableFile(path) {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    // Windows has no useful execute bit; the extension is the signal there.
    if (process.platform !== 'win32') await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function searchPath(env, name = ADB_NAME) {
  const raw = env.PATH || env.Path || '';
  const dirs = raw
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  for (const dir of dirs) {
    const candidate = join(dir, name);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function sdkRoots(env) {
  const roots = [];
  const add = (root, source) => {
    if (root) roots.push({ root, source });
  };

  add(env.ANDROID_HOME, 'ANDROID_HOME');
  add(env.ANDROID_SDK_ROOT, 'ANDROID_SDK_ROOT');

  if (process.platform === 'win32') {
    add(env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android', 'Sdk'), 'LOCALAPPDATA');
    add(env.USERPROFILE && join(env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk'), 'USERPROFILE');
    add(env.USERPROFILE && join(env.USERPROFILE, 'Android', 'Sdk'), 'USERPROFILE');
    add('C:\\Android\\SDK', 'C:\\Android\\SDK');
    add('C:\\Android\\Sdk', 'C:\\Android\\Sdk');
  } else if (process.platform === 'darwin') {
    add(env.HOME && join(env.HOME, 'Library', 'Android', 'sdk'), '~/Library/Android/sdk');
    add(env.HOME && join(env.HOME, 'Android', 'Sdk'), '~/Android/Sdk');
    add('/usr/local/share/android-sdk', '/usr/local/share/android-sdk');
  } else {
    add(env.HOME && join(env.HOME, 'Android', 'Sdk'), '~/Android/Sdk');
    add(env.HOME && join(env.HOME, 'android-sdk'), '~/android-sdk');
    add('/opt/android-sdk', '/opt/android-sdk');
    add('/usr/lib/android-sdk', '/usr/lib/android-sdk');
  }
  return roots;
}

function directBinaryPaths(env) {
  const paths = [];

  if (process.platform === 'win32') {
    paths.push(
      env.USERPROFILE && join(env.USERPROFILE, 'platform-tools', ADB_NAME),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', ADB_NAME),
      'C:\\platform-tools\\' + ADB_NAME,
      'C:\\adb\\' + ADB_NAME,
      'C:\\ProgramData\\chocolatey\\bin\\' + ADB_NAME,
    );
  } else if (process.platform === 'darwin') {
    paths.push(
      '/opt/homebrew/bin/adb',
      '/usr/local/bin/adb',
      env.HOME && join(env.HOME, 'platform-tools', ADB_NAME),
    );
  } else {
    paths.push(
      '/usr/bin/adb',
      '/usr/local/bin/adb',
      '/snap/bin/adb',
      env.HOME && join(env.HOME, 'platform-tools', ADB_NAME),
    );
  }

  return paths;
}

function candidateLocations(env) {
  const seen = new Set();
  const candidates = [];

  const add = (path, source) => {
    if (!path) return;
    const full = resolve(path);
    const key = process.platform === 'win32' ? full.toLowerCase() : full;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ path: full, source });
  };

  add(bundledAdbPath(), 'downloaded platform-tools');
  for (const { root, source } of sdkRoots(env)) {
    add(join(root, 'platform-tools', ADB_NAME), source);
  }
  for (const path of directBinaryPaths(env)) add(path, 'standard location');
  add(join(process.cwd(), 'platform-tools', ADB_NAME), 'project platform-tools folder');

  return candidates;
}

async function readCache() {
  try {
    const raw = JSON.parse(await readFile(adbCacheFile(), 'utf8'));
    if (!raw?.path) return null;
    if (await isExecutableFile(raw.path)) return raw;
  } catch {
    // no cache yet, or it is unreadable
  }
  return null;
}

async function writeCache(path, source) {
  try {
    await mkdir(stateDir(), { recursive: true });
    const data = { path, source, savedAt: new Date().toISOString() };
    await writeFile(adbCacheFile(), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  } catch {
    // A read-only working directory should not break the actual work.
  }
}

async function resolveExplicit(value) {
  const cleaned = value.trim().replace(/^"(.*)"$/, '$1');
  if (!cleaned) return null;

  if (await isExecutableFile(cleaned)) return resolve(cleaned);

  try {
    const info = await stat(cleaned);
    if (info.isDirectory()) {
      const inside = join(cleaned, ADB_NAME);
      if (await isExecutableFile(inside)) return resolve(inside);
    }
  } catch {
    // fall through to a PATH lookup for bare names
  }

  if (!cleaned.includes('/') && !cleaned.includes('\\')) {
    const fromPath = await searchPath(process.env, cleaned);
    if (fromPath) return fromPath;
  }
  return null;
}

function notFoundMessage(searched) {
  return (
    `adb was not found on PATH or in ${searched} known locations. ` +
    'Run `adbtune setup` to download official platform-tools into .adbtune/tools, ' +
    'or set ADB / pass --adb <path>.'
  );
}

/**
 * Resolve the adb binary using, in order: --adb, ADB, the cached path, PATH,
 * known SDK/tool locations, and finally an optional download.
 */
export async function resolveAdb({
  explicit,
  allowInstall = false,
  forceInstall = false,
  confirmInstall,
  onProgress,
  onStatus,
} = {}) {
  if (explicit) {
    const found = await resolveExplicit(explicit);
    if (!found) throw new AdbError(`--adb "${explicit}" does not point at an executable adb binary.`);
    return { path: found, source: '--adb flag' };
  }

  if (process.env.ADB) {
    const found = await resolveExplicit(process.env.ADB);
    if (!found) {
      throw new AdbError(
        `ADB="${process.env.ADB}" does not point at an executable. Fix or unset it to allow auto-discovery.`,
      );
    }
    return { path: found, source: 'ADB environment variable' };
  }

  // --force means "get me the bundled copy", so skip the search entirely.
  const candidates = candidateLocations(process.env);
  if (!forceInstall) {
    const cached = await readCache();
    if (cached) return { path: cached.path, source: 'cached path' };

    const onPath = await searchPath(process.env);
    if (onPath) {
      await writeCache(onPath, 'PATH');
      return { path: onPath, source: 'PATH' };
    }

    for (const candidate of candidates) {
      if (await isExecutableFile(candidate.path)) {
        await writeCache(candidate.path, candidate.source);
        return { path: candidate.path, source: candidate.source };
      }
    }
  }

  if (!allowInstall) throw new AdbError(notFoundMessage(candidates.length));

  const url = platformToolsUrl();
  if (confirmInstall) {
    const accepted = await confirmInstall({ url, target: join(toolsDir(), 'platform-tools') });
    if (!accepted) {
      throw new AdbError('Download declined. Install adb yourself, or run `adbtune setup --yes`.');
    }
  }

  const installed = await installPlatformTools({ force: forceInstall, onProgress, onStatus });
  await writeCache(installed.path, 'downloaded platform-tools');
  return { path: installed.path, source: 'downloaded platform-tools', version: installed.version };
}
