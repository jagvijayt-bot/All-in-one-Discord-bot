// Self-test for Phase 1: supervisor restart & rollback, updater helpers, tarball safety,
// webhook HMAC verification, SQLite backup and diagnostics ring buffer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-p1-'));
process.env.DATA_DIR = dataDir;
process.env.DISCORD_TOKEN = 'super-secret-test-token-1234567890';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

const { DatabaseSync } = await import('node:sqlite');
const { backupDatabase, dbSizeBytes, kv } = await import('../src/db.js');
const diagnostics = await import('../src/diagnostics.js');
const updater = await import('../src/updater.js');
const settings = await import('../src/settings.js');
const { RESTART_CODE, ROOT } = await import('../src/rollback.js');

// Builds a valid USTAR tar buffer for testing extractTarGz without external tools.
function makeTarEntry(name, content = Buffer.alloc(0), typeFlag = '0') {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const header = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(header, 0, 0, 100);
  Buffer.from('0000644\0').copy(header, 100);
  Buffer.from('0000000\0').copy(header, 108);
  Buffer.from('0000000\0').copy(header, 116);
  Buffer.from(`${data.length.toString(8).padStart(11, '0')}\0`).copy(header, 124);
  Buffer.from(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`).copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = typeFlag.charCodeAt(0);
  Buffer.from('ustar\0').copy(header, 257);
  Buffer.from('00').copy(header, 263);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  Buffer.from(`${sum.toString(8).padStart(6, '0')}\0 `).copy(header, 148);
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad, 0)]);
}

function makePaxEntry(pathValue) {
  const body = `path=${pathValue}\n`;
  let len = body.length + 2;
  while (`${len} ${body}`.length !== len) len = `${len} ${body}`.length;
  const record = Buffer.from(`${len} ${body}`, 'utf8');
  return makeTarEntry('PaxHeader', record, 'x');
}

await test('updater: semver parsing and comparisons', () => {
  assert.equal(updater.compareSemver('v1.2.0', '1.1.9'), 1);
  assert.equal(updater.compareSemver('1.10.0', '1.2.0'), 1);
  assert.equal(updater.compareSemver('v1.0.0', '1.0.0'), 0);
  assert.equal(updater.compareSemver('1.0.0-beta.1', '1.0.0'), -1);
  assert.equal(updater.compareSemver('1.0.0-beta.10', '1.0.0-beta.2'), 1);
  assert.equal(updater.compareSemver('1.0.0-alpha', '1.0.0-1'), 1);
  assert.equal(updater.parseSemver('not-a-version'), null);
});

await test('updater: repo validation and settings schema', () => {
  assert.ok(updater.isValidRepo('jagvijayt-bot/All-in-one-Discord-bot'));
  assert.ok(!updater.isValidRepo(''));
  assert.ok(!updater.isValidRepo('../evil'));
  assert.ok(!updater.isValidRepo('owner/repo/extra'));
  assert.ok(!updater.isValidRepo('owner/..'));
  assert.throws(() => settings.patchBot({ updater: { repo: '../bad' } }), /GitHub repository/);
  assert.throws(() => settings.patchBot({ updater: { intervalMinutes: 9999 } }), /0 to 1440/);
  const saved = settings.patchBot({ updater: { mode: 'auto', channel: 'main', intervalMinutes: 5, quietHourUtc: 4 } });
  assert.equal(saved.updater.mode, 'auto');
  assert.equal(saved.updater.intervalMinutes, 5);
  assert.equal(saved.updater.quietHourUtc, 4);
  settings.patchBot({ updater: { mode: '', channel: '', intervalMinutes: 0, quietHourUtc: -1 } });
});

await test('updater: webhook HMAC signature and event handling', () => {
  const secret = 'whsec_test_12345';
  const payload = Buffer.from(JSON.stringify({ zen: 'Keep it logically awesome.' }));
  const sig = `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
  assert.ok(updater.verifyWebhookSignature(payload, sig, secret));
  assert.ok(!updater.verifyWebhookSignature(payload, `${sig}0`, secret));
  assert.ok(!updater.verifyWebhookSignature(payload, 'sha256=deadbeef', secret));
  assert.ok(!updater.verifyWebhookSignature(payload, sig, 'wrong-secret'));

  delete process.env.UPDATE_WEBHOOK_SECRET;
  assert.equal(updater.handleWebhook({ event: 'ping', rawBody: payload, signature: sig }).status, 404);

  process.env.UPDATE_WEBHOOK_SECRET = secret;
  assert.equal(updater.handleWebhook({ event: 'ping', rawBody: payload, signature: 'sha256=bad' }).status, 401);
  assert.equal(updater.handleWebhook({ event: 'ping', rawBody: payload, signature: sig }).status, 200);

  const otherRepo = Buffer.from(JSON.stringify({ repository: { full_name: 'someone/else' }, ref: 'refs/heads/main' }));
  const otherSig = `sha256=${createHmac('sha256', secret).update(otherRepo).digest('hex')}`;
  const res = updater.handleWebhook({ event: 'push', rawBody: otherRepo, signature: otherSig });
  assert.equal(res.status, 200);
  assert.equal(res.body.ignored, true);
  delete process.env.UPDATE_WEBHOOK_SECRET;
});

await test('updater: extractTarGz handles PAX paths and blocks traversal, symlinks and preserved files', () => {
  const longRel = 'src/very/deep/nested/directory/for/pax/header/testing/file_with_a_really_long_name_over_100_characters.js';
  const tar = Buffer.concat([
    makeTarEntry('owner-repo-abc1234/src/hello.js', 'export const ok = true;\n'),
    makePaxEntry(`owner-repo-abc1234/${longRel}`),
    makeTarEntry('ignored-short-name', 'export const pax = 1;\n'),
    makeTarEntry('owner-repo-abc1234/../../escape.txt', 'evil'),
    makeTarEntry('owner-repo-abc1234/.env', 'DISCORD_TOKEN=hijack'),
    makeTarEntry('owner-repo-abc1234/src/link.js', '', '2'),
    Buffer.alloc(1024, 0),
  ]);
  const out = mkdtempSync(join(tmpdir(), 'melon-tar-'));
  try {
    const files = updater.extractTarGz(gzipSync(tar), out);
    assert.deepEqual(files.sort(), ['src/hello.js', longRel].sort());
    assert.equal(readFileSync(join(out, 'src/hello.js'), 'utf8'), 'export const ok = true;\n');
    assert.equal(readFileSync(join(out, longRel), 'utf8'), 'export const pax = 1;\n');
    assert.ok(!existsSync(join(out, '.env')));
    assert.ok(!existsSync(join(out, 'src/link.js')));
    assert.ok(!existsSync(resolve(out, '../../escape.txt')));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

await test('db & diagnostics: backupDatabase snapshot and secret redaction', () => {
  kv.set('phase1_check', { ok: true });
  const backupFile = join(dataDir, 'snap.db');
  backupDatabase(backupFile);
  assert.ok(dbSizeBytes() > 0);
  const verifyDb = new DatabaseSync(backupFile);
  const row = verifyDb.prepare('SELECT value FROM kv WHERE key = ?').get('phase1_check');
  verifyDb.close();
  assert.deepEqual(JSON.parse(row.value), { ok: true });

  diagnostics.clearLogs();
  diagnostics.recordLog('error', `[updater] Failed with token ${process.env.DISCORD_TOKEN}`);
  diagnostics.recordLog('warn', '[music] Lavalink disconnected');
  const all = diagnostics.getLogs();
  assert.equal(all.length, 2);
  assert.equal(all[0].level, 'warn');
  assert.equal(all[0].source, 'music');
  assert.equal(all[1].source, 'updater');
  assert.ok(!all[1].message.includes(process.env.DISCORD_TOKEN), 'token redacted');
  assert.ok(all[1].message.includes('[redacted]'));
  assert.equal(diagnostics.getLogs({ level: 'error' }).length, 1);
  const health = diagnostics.getHealth(null);
  assert.equal(health.counts.errors, 1);
  assert.equal(health.counts.warns, 1);
  assert.ok(health.dbBytes > 0);
});

await test('supervisor: respawns cleanly on exit code 75', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'melon-sup-restart-'));
  const supData = join(workDir, 'data');
  mkdirSync(supData, { recursive: true });
  const counterFile = join(workDir, 'boots.txt');
  const workerFile = join(workDir, 'worker.mjs');
  writeFileSync(workerFile, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    const file = ${JSON.stringify(counterFile)};
    const n = existsSync(file) ? Number(readFileSync(file, 'utf8')) + 1 : 1;
    writeFileSync(file, String(n));
    if (n === 1) process.exit(${RESTART_CODE});
    process.send?.({ type: 'ready' });
    setTimeout(() => process.exit(0), 150);
  `);
  try {
    const res = spawnSync(process.execPath, [join(ROOT, 'index.js')], {
      cwd: workDir,
      env: { ...process.env, DATA_DIR: supData, MELON_WORKER_SCRIPT: workerFile, MELON_STABLE_MS: '100' },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(readFileSync(counterFile, 'utf8'), '2', 'worker booted twice via supervisor');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

await test('supervisor: automatically rolls back failed update and boots previous version', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'melon-sup-rollback-'));
  const supData = join(workDir, 'data');
  const backupDir = join(supData, 'backups', 'prev');
  const codeBackupDir = join(backupDir, 'code');
  mkdirSync(codeBackupDir, { recursive: true });

  // Previous good snapshot vs broken new version.
  writeFileSync(join(codeBackupDir, 'marker.txt'), 'old-good');
  writeFileSync(join(backupDir, 'melon.db'), 'good-db-bytes');
  writeFileSync(join(workDir, 'marker.txt'), 'broken-new');
  writeFileSync(join(workDir, 'added-bad.txt'), 'should-be-removed');
  writeFileSync(join(supData, 'melon.db'), 'corrupt-db-bytes');
  writeFileSync(join(supData, 'updater-pending.json'), JSON.stringify({
    installType: 'tarball',
    fromRef: '1111111',
    fromLabel: '1111111',
    toRef: '2222222',
    toLabel: '2222222',
    backupDir,
    dbBackup: join(backupDir, 'melon.db'),
    codeBackupDir,
    addedFiles: ['added-bad.txt'],
    depsChanged: false,
  }));

  const workerFile = join(workDir, 'worker.mjs');
  writeFileSync(workerFile, `
    import { readFileSync } from 'node:fs';
    import { join } from 'node:path';
    const marker = readFileSync(join(process.cwd(), 'marker.txt'), 'utf8');
    if (marker === 'broken-new') process.exit(1);
    process.send?.({ type: 'ready' });
    setTimeout(() => process.exit(0), 150);
  `);

  try {
    const res = spawnSync(process.execPath, [join(ROOT, 'index.js')], {
      cwd: workDir,
      env: { ...process.env, DATA_DIR: supData, MELON_WORKER_SCRIPT: workerFile, MELON_STABLE_MS: '100' },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(readFileSync(join(workDir, 'marker.txt'), 'utf8'), 'old-good', 'code rolled back');
    assert.equal(readFileSync(join(supData, 'melon.db'), 'utf8'), 'good-db-bytes', 'db rolled back');
    assert.ok(!existsSync(join(workDir, 'added-bad.txt')), 'added file removed on rollback');
    assert.ok(!existsSync(join(supData, 'updater-pending.json')), 'pending marker cleared');
    const report = JSON.parse(readFileSync(join(supData, 'updater-rollback.json'), 'utf8'));
    assert.equal(report.fromLabel, '1111111');
    assert.equal(report.toLabel, '2222222');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

rmSync(dataDir, { recursive: true, force: true });
console.log(process.exitCode ? 'Some Phase 1 checks failed.' : `All ${passed} Phase 1 checks passed.`);
