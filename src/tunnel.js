// Optional Cloudflare Tunnel: the dashboard gets an https:// address on your own domain without an
// open port and without showing the server's IP. It runs as a normal user (no install, no admin),
// so it works on a plain Pterodactyl server. Set CLOUDFLARE_TUNNEL_TOKEN in .env to turn it on.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { dataDir } from './db.js';

const DOWNLOAD = 'https://github.com/cloudflare/cloudflared/releases/latest/download/';
const BUILDS = { 'linux-x64': 'cloudflared-linux-amd64', 'linux-arm64': 'cloudflared-linux-arm64', 'win32-x64': 'cloudflared-windows-amd64.exe' };
const MAX_AGE = 30 * 86_400_000;

// Downloads cloudflared into data/bin (again after 30 days). Other systems use CLOUDFLARED_PATH or the PATH.
async function cloudflared() {
  if (process.env.CLOUDFLARED_PATH) return process.env.CLOUDFLARED_PATH;
  const build = BUILDS[`${process.platform}-${process.arch}`];
  if (!build) return 'cloudflared';
  const dir = join(dataDir, 'bin');
  const file = join(dir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < MAX_AGE) return file;
  try {
    console.log('[tunnel] Downloading cloudflared...');
    const res = await fetch(DOWNLOAD + build);
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    mkdirSync(dir, { recursive: true });
    await writeFile(`${file}.tmp`, Buffer.from(await res.arrayBuffer()));
    chmodSync(`${file}.tmp`, 0o755);
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    if (!existsSync(file)) throw error;
    console.warn(`[tunnel] Could not update cloudflared (${error.message}). Using the copy from before.`);
  }
  return file;
}

export function startTunnel() {
  const token = process.env.CLOUDFLARE_TUNNEL_TOKEN;
  if (!token) return null;
  let child = null;
  let stopped = false;
  let delay = 5_000;

  const retry = (why) => {
    if (stopped) return;
    console.error(`[tunnel] ${why} Trying again in ${delay / 1000} s.`);
    setTimeout(run, delay).unref();
    delay = Math.min(delay * 2, 300_000);
  };

  async function run() {
    let file;
    try {
      file = await cloudflared();
    } catch (error) {
      return retry(`Could not download cloudflared: ${error.message}.`);
    }
    if (stopped) return;
    // The token goes in the environment, not the command line, so it doesn't show in process lists.
    let proc;
    try {
      proc = spawn(file, ['tunnel', '--no-autoupdate', 'run'], { env: { ...process.env, TUNNEL_TOKEN: token }, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      // A file for another system (or not a program at all) fails here instead of with an 'error' event.
      return retry(`cloudflared could not start: ${error.message}. Set CLOUDFLARED_PATH to a cloudflared built for this system.`);
    }
    child = proc;
    let connected = false;
    createInterface({ input: proc.stderr }).on('line', (line) => {
      if (!connected && line.includes('Registered tunnel connection')) {
        connected = true;
        delay = 5_000;
        console.log('[tunnel] Connected. The dashboard is reachable at DASHBOARD_URL.');
      } else if (/\b(ERR|FTL)\b/.test(line)) {
        console.error(`[tunnel] ${line.replace(/^\S+\s+(ERR|FTL)\s+/, '')}`);
      }
    });
    let ended = false;
    const end = (why) => {
      if (ended) return;
      ended = true;
      if (child === proc) child = null;
      retry(why);
    };
    proc.once('error', (error) => end(`cloudflared could not start: ${error.message}.`));
    proc.once('close', (code, signal) => end(`cloudflared stopped (${signal ?? `code ${code}`}).`));
  }

  run();
  const stop = () => {
    stopped = true;
    child?.kill();
  };
  process.once('exit', stop);
  return { stop };
}
