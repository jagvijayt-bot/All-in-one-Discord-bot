// Starts Melon under a lightweight supervisor so updates and restarts work inside a single
// `node index.js` process (including Pterodactyl's Node.js egg) with automatic rollback on boot failure.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  clearPendingUpdate,
  installDependencies,
  readPendingUpdate,
  RESTART_CODE,
  rollbackPendingUpdate,
  ROOT,
} from './src/rollback.js';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Node.js 22.13 or newer is required (you have ${process.version}). In Pterodactyl, pick a Node 22 or newer Docker image.`);
  process.exit(1);
}

// Blank variables (Pterodactyl passes every Startup field, even empty ones) would block .env values.
for (const [key, value] of Object.entries(process.env)) if (value === '') delete process.env[key];
if (existsSync('.env')) process.loadEnvFile('.env');

if (!process.env.DISCORD_TOKEN && !process.env.MELON_WORKER_SCRIPT) {
  console.error('DISCORD_TOKEN is not set. Copy .env.example to .env and paste your bot token into it (Developer Portal > your application > Bot > Reset Token). README.md walks through every step.');
  process.exit(1);
}

const noSupervisor = process.argv.includes('--no-supervisor') || process.env.MELON_NO_SUPERVISOR === '1';
if (noSupervisor) {
  await import('./src/main.js');
} else {
  const dataDir = resolve(process.env.DATA_DIR || 'data');
  const workerScript = process.env.MELON_WORKER_SCRIPT
    ? resolve(process.env.MELON_WORKER_SCRIPT)
    : resolve(ROOT, 'src/main.js');
  const stableMs = Math.max(100, Number(process.env.MELON_STABLE_MS || 15_000));

  let child = null;
  let shuttingDown = false;
  let forceKillTimer = null;

  function forwardSignal(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    if (!child) process.exit(0);
    child.kill(signal);
    forceKillTimer = setTimeout(() => {
      try {
        child?.kill('SIGKILL');
      } catch {
        // already exited
      }
      process.exit(1);
    }, 10_000);
    forceKillTimer.unref();
  }

  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  function launch() {
    const pending = readPendingUpdate(dataDir);
    let ready = false;
    let stableTimer = null;

    child = spawn(process.execPath, [workerScript], {
      cwd: process.cwd(),
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, MELON_SUPERVISED: '1' },
    });

    child.on('message', (msg) => {
      if (msg?.type !== 'ready' || ready) return;
      ready = true;
      if (pending) {
        stableTimer = setTimeout(() => {
          clearPendingUpdate(dataDir);
          console.log(`[supervisor] Update to ${pending.toLabel ?? pending.toRef ?? 'new version'} confirmed healthy.`);
        }, stableMs);
        stableTimer.unref();
      }
    });

    child.once('exit', (code, signal) => {
      clearTimeout(stableTimer);
      clearTimeout(forceKillTimer);
      child = null;

      if (shuttingDown) {
        process.exit(code ?? 0);
        return;
      }

      if (code === RESTART_CODE) {
        const nextPending = readPendingUpdate(dataDir);
        if (nextPending?.depsChanged) {
          console.log('[supervisor] Package lock changed; installing dependencies...');
          const dep = installDependencies(process.cwd());
          if (!dep.ok) {
            console.error(`[supervisor] Dependency install failed: ${dep.error}. Rolling back...`);
            rollbackPendingUpdate(nextPending, { rootDir: process.cwd(), dataDir, reason: dep.error });
          }
        }
        console.log('[supervisor] Restarting Melon...');
        setTimeout(launch, 300);
        return;
      }

      const activePending = readPendingUpdate(dataDir);
      if (activePending) {
        const why = signal ? `terminated by ${signal}` : `exited with code ${code}`;
        console.error(`[supervisor] Updated build failed before stabilizing (${why}). Rolling back to ${activePending.fromLabel ?? activePending.fromRef ?? 'previous version'}...`);
        const rolled = rollbackPendingUpdate(activePending, {
          rootDir: process.cwd(),
          dataDir,
          reason: `New version ${why} during startup`,
        });
        if (rolled.ok) console.log('[supervisor] Rollback complete. Restarting previous version...');
        else console.error(`[supervisor] Rollback had errors: ${rolled.errors.join('; ')}`);
        setTimeout(launch, 500);
        return;
      }

      process.exit(code ?? (signal ? 1 : 0));
    });
  }

  launch();
}
