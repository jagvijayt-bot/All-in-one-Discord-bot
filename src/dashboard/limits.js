// Per-address request limits for the dashboard, without extra packages: fixed one-minute windows
// in memory. Every hidden "Error" answer counts as a miss, so scanners get blocked quickly.
import { isIP } from 'node:net';

const MINUTE = 60_000;
const GROUP_LIMITS = { auth: 30, api: 300 };
const ALL_LIMIT = 1200;
const MISS_LIMIT = 60;
const MAX_ENTRIES = 100_000;
const MAX_CONNECTIONS = 50;

export const isLoopback = (address) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);

// Behind Cloudflare Tunnel or a local reverse proxy every request arrives from this machine, and the
// visitor's address is in a header. Headers from anywhere else are ignored (anyone can send them).
export function clientAddress(req) {
  const socket = req.socket.remoteAddress ?? '';
  if (!isLoopback(socket)) return socket;
  const cf = String(req.headers['cf-connecting-ip'] ?? '').trim();
  if (isIP(cf)) return cf;
  const last = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim();
  return isIP(last) ? last : socket;
}

// A request that came through a proxy, even though the socket is local.
export const isProxied = (req) => Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);

// One person usually owns a whole IPv6 /64, so it counts as one address.
export function addressKey(address) {
  const ip = String(address).replace(/^::ffff:(?=\d+\.)/i, '').split('%')[0];
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

const groupOf = (path) => (path.startsWith('/auth/') || path.startsWith('/go/') ? 'auth' : path.startsWith('/api/') ? 'api' : null);

export function createLimiter(now = Date.now) {
  const table = new Map();
  const entry = (key) => {
    const t = now();
    let e = table.get(key);
    if (!e || t - e.start >= MINUTE) {
      // ponytail: a flood of fresh addresses resets everyone's window; fine for one small dashboard.
      if (table.size >= MAX_ENTRIES) table.clear();
      e = { start: t, all: 0, auth: 0, api: 0, misses: 0 };
      table.set(key, e);
    }
    return e;
  };
  return {
    // Counts one request. Returns 0 to let it through, or the seconds to wait.
    hit(key, path) {
      const e = entry(key);
      const wait = Math.max(1, Math.ceil((e.start + MINUTE - now()) / 1000));
      if (e.misses > MISS_LIMIT) return wait;
      e.all++;
      const group = groupOf(path);
      if (group) e[group]++;
      return e.all > ALL_LIMIT || (group && e[group] > GROUP_LIMITS[group]) ? wait : 0;
    },
    miss(key) {
      if (key) entry(key).misses++;
    },
    sweep() {
      const t = now();
      for (const [key, e] of table) if (t - e.start >= MINUTE) table.delete(key);
    },
    get size() {
      return table.size;
    },
  };
}

// Slow or piled-up connections (slowloris): short header timeout and a cap per address.
// Local connections are exempt, because all tunnel traffic arrives from this machine.
export function guardServer(server) {
  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;
  const open = new Map();
  server.on('connection', (socket) => {
    const address = socket.remoteAddress ?? '';
    if (isLoopback(address)) return;
    const key = addressKey(address);
    const count = (open.get(key) ?? 0) + 1;
    if (count > MAX_CONNECTIONS) return socket.destroy();
    open.set(key, count);
    socket.once('close', () => {
      const left = (open.get(key) ?? 1) - 1;
      if (left > 0) open.set(key, left);
      else open.delete(key);
    });
  });
  return server;
}
