// Captures recent warnings and errors in memory and collects runtime health for bot owners.
import { format } from 'node:util';
import { dbSizeBytes } from './db.js';
import { musicStatus } from './features/music.js';

const MAX_LOGS = 200;
const logs = [];
let nextId = 1;
let installed = false;
const startedAt = Date.now();

const SECRET_ENV_KEYS = [
  'DISCORD_TOKEN',
  'DISCORD_CLIENT_SECRET',
  'LAVALINK_PASSWORD',
  'UPDATE_TOKEN',
  'UPDATE_WEBHOOK_SECRET',
];

function redact(text) {
  let out = text;
  for (const key of SECRET_ENV_KEYS) {
    const val = process.env[key];
    if (val && val.length >= 8) out = out.replaceAll(val, '[redacted]');
  }
  return out;
}

export function recordLog(level, rawMessage, source = null) {
  const text = redact(String(rawMessage ?? '')).trim();
  if (!text) return;
  let tag = source;
  let message = text;
  if (!tag) {
    const match = /^\[([a-z0-9_-]{1,24})\]\s*(.*)$/is.exec(text);
    if (match) {
      tag = match[1].toLowerCase();
      message = match[2] || text;
    }
  }
  logs.push({
    id: nextId++,
    ts: Date.now(),
    level,
    source: tag || 'bot',
    message: message.length > 2000 ? `${message.slice(0, 1999)}…` : message,
  });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
}

export function installDiagnostics() {
  if (installed) return;
  installed = true;
  for (const level of ['error', 'warn']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      try {
        recordLog(level, format(...args));
      } catch {
        // never break logging
      }
      orig(...args);
    };
  }
}

export function getLogs({ level = 'all', limit = 100 } = {}) {
  const cap = Math.max(1, Math.min(MAX_LOGS, Number(limit) || 100));
  const filtered = level === 'error' || level === 'warn' ? logs.filter((entry) => entry.level === level) : logs;
  return filtered.slice(-cap).reverse();
}

export function clearLogs() {
  logs.length = 0;
}

export function getHealth(client) {
  const mem = process.memoryUsage();
  let errors = 0;
  let warns = 0;
  for (const entry of logs) {
    if (entry.level === 'error') errors += 1;
    else if (entry.level === 'warn') warns += 1;
  }
  return {
    startedAt,
    uptime: client?.uptime ?? 0,
    processUptime: Math.floor(process.uptime() * 1000),
    ping: typeof client?.ws?.ping === 'number' ? Math.round(client.ws.ping) : -1,
    servers: client?.guilds?.cache?.size ?? 0,
    members: client ? client.guilds.cache.reduce((sum, g) => sum + (g.memberCount ?? 0), 0) : 0,
    memory: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
    },
    dbBytes: dbSizeBytes(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    pid: process.pid,
    supervised: process.env.MELON_SUPERVISED === '1',
    lavalink: musicStatus(),
    counts: { errors, warns },
  };
}
