import { createWriteStream } from 'node:fs';
import { chmod, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

import { AdbError } from './errors.js';
import { downloadsDir, toolsDir } from './state.js';

const execFileAsync = promisify(execFile);

// Google's stable "latest" bundles. No mirrors: these are the same archives
// Android Studio downloads, and they need no SDK manager to unpack.
const BUNDLES = {
  win32: 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip',
  darwin: 'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip',
  linux: 'https://dl.google.com/android/repository/platform-tools-latest-linux.zip',
};

const ADB_NAME = process.platform === 'win32' ? 'adb.exe' : 'adb';
const MAX_UNCOMPRESSED = 512 * 1024 * 1024;

export function platformToolsUrl() {
  const url = BUNDLES[process.platform];
  if (!url) {
    throw new AdbError(
      `No platform-tools bundle for "${process.platform}". Install adb manually and pass --adb <path>.`,
    );
  }
  return url;
}

export async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function adbVersion(binary) {
  try {
    const { stdout } = await execFileAsync(binary, ['version'], { timeout: 20_000, windowsHide: true });
    const match = stdout.match(/Android Debug Bridge version\s+([\w.-]+)/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function progressTap(onProgress) {
  let received = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      onProgress(received);
      callback(null, chunk);
    },
  });
}

async function download(url, destination, onProgress) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!response.ok || !response.body) {
    throw new AdbError(`Download failed: HTTP ${response.status} from ${url}`);
  }
  const expected = Number(response.headers.get('content-length')) || 0;
  const total = expected || null;

  await mkdir(dirname(destination), { recursive: true });
  const sink = createWriteStream(destination);
  const tap = progressTap((received) => onProgress?.(received, total));
  await pipeline(Readable.fromWeb(response.body), tap, sink);

  const written = (await stat(destination)).size;
  if (expected && written !== expected) {
    throw new AdbError(`Download is incomplete (${written} of ${expected} bytes).`);
  }
  return written;
}

function safeTarget(destination, entryName) {
  // Zip entries are untrusted input even from Google. Reject absolute paths,
  // drive letters, backslash tricks and anything that escapes the target dir.
  if (entryName.includes('\0')) return null;
  const parts = entryName.split(/[\\/]+/);
  if (parts.some((part) => part === '..')) return null;
  if (entryName.startsWith('/') || entryName.startsWith('\\') || /^[a-zA-Z]:/.test(entryName)) {
    return null;
  }

  const target = join(destination, ...parts.filter((part) => part && part !== '.'));
  if (target !== destination && !target.startsWith(destination + sep)) return null;
  return target;
}

async function extractZip(zipPath, destination) {
  const zipfile = await yauzl.openPromise(zipPath, { lazyEntries: true });

  await new Promise((resolve, reject) => {
    let totalBytes = 0;

    const fail = (error) => {
      try {
        zipfile.close();
      } catch {
        // already closed
      }
      reject(error);
    };

    zipfile.on('error', fail);
    zipfile.on('end', resolve);
    zipfile.on('entry', async (entry) => {
      try {
        const target = safeTarget(destination, entry.fileName);
        if (!target) throw new AdbError(`Refusing unsafe archive entry: ${entry.fileName}`);

        if (entry.fileName.endsWith('/')) {
          await mkdir(target, { recursive: true });
        } else {
          totalBytes += entry.uncompressedSize;
          if (totalBytes > MAX_UNCOMPRESSED) throw new AdbError('Archive expands to more than 512 MB; refusing.');

          await mkdir(dirname(target), { recursive: true });
          const stream = await zipfile.openReadStreamPromise(entry);
          await pipeline(stream, createWriteStream(target, { mode: 0o755 }));
        }
        zipfile.readEntry();
      } catch (error) {
        fail(error);
      }
    });

    zipfile.readEntry();
  });
}

/**
 * Download the official bundle and put it at .adbtune/tools/platform-tools.
 * Extraction and the adb smoke test happen in a staging directory first, so a
 * failed download never replaces a working installation.
 */
export async function installPlatformTools({ force = false, onProgress, onStatus } = {}) {
  const url = platformToolsUrl();
  const installDir = join(toolsDir(), 'platform-tools');
  const adbPath = join(installDir, ADB_NAME);

  if (!force && (await pathExists(adbPath))) {
    const version = await adbVersion(adbPath);
    if (version) return { path: adbPath, version, reused: true, url };
  }

  const staging = join(toolsDir(), `.staging-${process.pid}-${Date.now()}`);
  const zipPath = join(downloadsDir(), `platform-tools-${process.platform}.zip`);

  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });

  try {
    onStatus?.(`Downloading ${url}`);
    const bytes = await download(url, zipPath, onProgress);
    onStatus?.(`Downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB, extracting`);

    await extractZip(zipPath, staging);

    const stagedDir = join(staging, 'platform-tools');
    const stagedAdb = join(stagedDir, ADB_NAME);
    if (!(await pathExists(stagedAdb))) {
      throw new AdbError('Archive did not contain platform-tools/adb.');
    }
    if (process.platform !== 'win32') await chmod(stagedAdb, 0o755);

    onStatus?.('Checking the extracted adb');
    const version = await adbVersion(stagedAdb);
    if (!version) {
      throw new AdbError('The downloaded adb did not run, so nothing was installed.');
    }

    try {
      await rm(installDir, { recursive: true, force: true });
    } catch {
      // Windows keeps adb.exe locked while its server process is alive.
      throw new AdbError(
        `Cannot replace ${installDir}; an adb server may be running from it. ` +
          'Run `adb kill-server` and try again.',
      );
    }
    await mkdir(toolsDir(), { recursive: true });
    await rename(stagedDir, installDir);

    return { path: adbPath, version, reused: false, url };
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    await rm(zipPath, { force: true }).catch(() => {});
  }
}
