// Zero-dependency helpers shared by the supervisor (index.js) and the updater (src/updater.js).
// Keeping this file free of third-party imports ensures rollback still works if an update breaks
// node_modules or syntax elsewhere in src/.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RESTART_CODE = 75;
export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

// Plain top-level names listed in a git exclude file (local files kept out of the repository).
// Comments, globs, negations and nested paths are skipped. A missing file gives no names.
export function excludedNames(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text.split(/\r?\n/)
    .map((line) => line.trim().replace(/^\/+|\/+$/g, ''))
    .filter((name) => name && !name.startsWith('#') && !/[*?[\]!/\\]/.test(name));
}

// Top-level entries untouched when swapping release files or rolling back: config, data,
// dependencies, and anything the owner lists in .git/info/exclude.
export const PRESERVE_ENTRIES = new Set([
  '.env',
  '.git',
  'data',
  'node_modules',
  ...excludedNames(join(ROOT, '.git', 'info', 'exclude')),
]);

export const pendingFilePath = (dataDir) => join(resolve(dataDir), 'updater-pending.json');
export const rollbackReportPath = (dataDir) => join(resolve(dataDir), 'updater-rollback.json');

export function readJsonFile(path) {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function writeJsonFile(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function readPendingUpdate(dataDir) {
  return readJsonFile(pendingFilePath(dataDir));
}

export function clearPendingUpdate(dataDir) {
  rmSync(pendingFilePath(dataDir), { force: true });
}

export function readRollbackReport(dataDir) {
  return readJsonFile(rollbackReportPath(dataDir));
}

export function clearRollbackReport(dataDir) {
  rmSync(rollbackReportPath(dataDir), { force: true });
}

export function installDependencies(cwd = ROOT) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['install', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) return { ok: false, error: `npm install exited with status ${result.status}` };
  return { ok: true, error: null };
}

// Copies every non-preserved entry from `fromDir` into `toDir`.
export function copyCodeTree(fromDir, toDir, { skipConfig = false } = {}) {
  for (const entry of readdirSync(fromDir)) {
    if (PRESERVE_ENTRIES.has(entry)) continue;
    if (skipConfig && entry === 'config.js' && existsSync(join(toDir, 'config.js'))) continue;
    const src = join(fromDir, entry);
    const dst = join(toDir, entry);
    rmSync(dst, { recursive: true, force: true });
    cpSync(src, dst, { recursive: true });
  }
}

export function rollbackPendingUpdate(pending, { rootDir = ROOT, dataDir, reason = 'Startup failed after update' } = {}) {
  if (!pending) return { ok: false, error: 'No pending update to roll back.' };
  const resolvedDataDir = resolve(dataDir || process.env.DATA_DIR || 'data');
  const errors = [];

  try {
    if (pending.installType === 'git' && pending.fromRef) {
      if (pending.fromBranch && pending.fromBranch !== 'HEAD') {
        execFileSync('git', ['checkout', '-B', pending.fromBranch, pending.fromRef], { cwd: rootDir, stdio: 'pipe' });
      } else {
        execFileSync('git', ['reset', '--hard', pending.fromRef], { cwd: rootDir, stdio: 'pipe' });
      }
    } else if (pending.installType === 'tarball' && pending.codeBackupDir && existsSync(pending.codeBackupDir)) {
      for (const rel of pending.addedFiles ?? []) {
        const target = resolve(rootDir, rel);
        if (target.startsWith(`${resolve(rootDir)}${sep}`)) rmSync(target, { recursive: true, force: true });
      }
      copyCodeTree(pending.codeBackupDir, rootDir, { skipConfig: false });
    }
  } catch (error) {
    errors.push(`code restore failed: ${error.message}`);
  }

  if (pending.configBackup && existsSync(pending.configBackup)) {
    try {
      copyFileSync(pending.configBackup, join(rootDir, 'config.js'));
    } catch (error) {
      errors.push(`config.js restore failed: ${error.message}`);
    }
  }

  if (pending.dbBackup && existsSync(pending.dbBackup)) {
    try {
      const targetDb = join(resolvedDataDir, 'melon.db');
      rmSync(`${targetDb}-wal`, { force: true });
      rmSync(`${targetDb}-shm`, { force: true });
      copyFileSync(pending.dbBackup, targetDb);
    } catch (error) {
      errors.push(`database restore failed: ${error.message}`);
    }
  }

  if (pending.depsChanged) {
    const dep = installDependencies(rootDir);
    if (!dep.ok) errors.push(dep.error);
  }

  const report = {
    at: Date.now(),
    fromRef: pending.fromRef ?? null,
    fromLabel: pending.fromLabel ?? pending.fromRef ?? 'previous version',
    toRef: pending.toRef ?? null,
    toLabel: pending.toLabel ?? pending.toRef ?? 'new version',
    reason,
    errors,
  };
  writeJsonFile(rollbackReportPath(resolvedDataDir), report);
  clearPendingUpdate(resolvedDataDir);
  return { ok: errors.length === 0, report, errors };
}
