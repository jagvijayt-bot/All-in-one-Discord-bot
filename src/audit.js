// Dashboard audit log and guild settings export/import with schema-aware ID stripping.
import { sql } from './db.js';
import { getGuild, guildSchema, patchGuild, validate } from './settings.js';
import { truncate, UserError } from './util.js';

export const AUDIT_ACTIONS = ['settings', 'embeds', 'import', 'rolemenus'];

const AUDIT_MAX = 500;
const DIFF_MAX = 50;
const VALUE_MAX = 160;

const isLeaf = (spec) => typeof spec.t === 'string';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function formatScalar(value) {
  if (typeof value === 'string') return truncate(value, VALUE_MAX);
  return value;
}

function summarizeArrayDiff(before, after) {
  const beforeText = plural(before.length, 'item');
  if (before.length !== after.length) {
    return { before: beforeText, after: plural(after.length, 'item') };
  }
  let changed = 0;
  for (let i = 0; i < before.length; i += 1) {
    if (JSON.stringify(before[i]) !== JSON.stringify(after[i])) changed += 1;
  }
  return {
    before: beforeText,
    after: `${plural(after.length, 'item')} (${changed} changed)`,
  };
}

// Recursively compares two settings objects and returns up to 50 { path, before, after } entries.
export function diffSettings(before, after) {
  const changes = [];

  function walk(a, b, path) {
    if (changes.length >= DIFF_MAX) return;
    if (Object.is(a, b)) return;

    if (Array.isArray(a) || Array.isArray(b)) {
      if (Array.isArray(a) && Array.isArray(b)) {
        if (JSON.stringify(a) === JSON.stringify(b)) return;
        const summary = summarizeArrayDiff(a, b);
        changes.push({ path, before: summary.before, after: summary.after });
      } else {
        changes.push({
          path,
          before: Array.isArray(a) ? plural(a.length, 'item') : formatScalar(a),
          after: Array.isArray(b) ? plural(b.length, 'item') : formatScalar(b),
        });
      }
      return;
    }

    if (isObject(a) && isObject(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const key of keys) {
        if (changes.length >= DIFF_MAX) return;
        walk(a[key], b[key], path ? `${path}.${key}` : key);
      }
      return;
    }

    changes.push({ path, before: formatScalar(a), after: formatScalar(b) });
  }

  walk(before, after, '');
  return changes;
}

// Records one audit entry for a guild and prunes older rows beyond the newest 500.
export function recordAudit(guildId, user, action, summary, diff = null) {
  const userId = String(user?.id ?? 'system');
  const username = String(user?.username ?? user?.name ?? 'Unknown').slice(0, 100);
  const cleanAction = String(action || 'settings').slice(0, 40);
  const cleanSummary = String(summary || '').slice(0, 500);
  const diffJson = diff !== null && diff !== undefined ? JSON.stringify(diff) : null;
  const createdAt = Date.now();

  const res = sql(
    'INSERT INTO audit_log (guild_id, user_id, username, action, summary, diff_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(guildId, userId, username, cleanAction, cleanSummary, diffJson, createdAt);

  sql(
    `DELETE FROM audit_log
     WHERE guild_id = ?
       AND id NOT IN (
         SELECT id FROM audit_log WHERE guild_id = ? ORDER BY id DESC LIMIT ?
       )`,
  ).run(guildId, guildId, AUDIT_MAX);

  return {
    id: Number(res.lastInsertRowid),
    guildId,
    userId,
    username,
    action: cleanAction,
    summary: cleanSummary,
    diff: diff ?? null,
    createdAt,
  };
}

function parseDiffJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function listAudit(guildId, { action = 'all', limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : Number.parseInt(limit, 10) || 50));
  const safeOffset = Math.max(0, Number.isInteger(offset) ? offset : Number.parseInt(offset, 10) || 0);
  const filterAction = typeof action === 'string' && action && action !== 'all' ? action : null;

  const total = filterAction
    ? sql('SELECT COUNT(*) AS count FROM audit_log WHERE guild_id = ? AND action = ?').get(guildId, filterAction).count
    : sql('SELECT COUNT(*) AS count FROM audit_log WHERE guild_id = ?').get(guildId).count;

  const rows = filterAction
    ? sql('SELECT * FROM audit_log WHERE guild_id = ? AND action = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(
      guildId,
      filterAction,
      safeLimit,
      safeOffset,
    )
    : sql('SELECT * FROM audit_log WHERE guild_id = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(
      guildId,
      safeLimit,
      safeOffset,
    );

  const entries = rows.map((row) => ({
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    username: row.username,
    action: row.action,
    summary: row.summary,
    diff: parseDiffJson(row.diff_json),
    createdAt: row.created_at,
  }));

  return { entries, total };
}

export function exportGuildSettings(guildId) {
  return {
    format: 'melon-settings',
    version: 1,
    exportedAt: Date.now(),
    settings: structuredClone(getGuild(guildId)),
  };
}

function stripNode(spec, value) {
  if (value === undefined) return undefined;
  if (isLeaf(spec)) {
    if (spec.t === 'id') return null;
    if (spec.t === 'ids') return [];
    if (spec.t === 'list') {
      if (!Array.isArray(value)) return [];
      return value.map((item) => stripNode(spec.item, item));
    }
    return value;
  }
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = Object.hasOwn(spec, key) ? stripNode(spec[key], v) : v;
  }
  return out;
}

// Pure helper: clones settings and clears every guild-specific Discord ID (channels, roles,
// and published message IDs like rolemenus.menus[*].messageId and minecraft.servers[*].messageId).
export function stripGuildIds(settings) {
  if (!isObject(settings)) return settings;
  return stripNode(guildSchema, structuredClone(settings));
}

function mergeWithSchema(spec, current, patch) {
  if (isLeaf(spec) || patch === undefined) return patch === undefined ? current : patch;
  return Object.fromEntries(
    Object.entries(spec).map(([key, s]) => [key, mergeWithSchema(s, current[key], patch[key])]),
  );
}

export function importGuildSettings(guildId, payload, { stripIds = false, dryRun = false } = {}) {
  if (!isObject(payload)) {
    throw new UserError('Import data must be a JSON object.');
  }

  let raw = payload;
  if (Object.hasOwn(payload, 'format') || Object.hasOwn(payload, 'settings')) {
    if (payload.format !== undefined && payload.format !== 'melon-settings') {
      throw new UserError('Unrecognized settings export format.');
    }
    if (payload.version !== undefined && payload.version !== 1) {
      throw new UserError(`Unsupported settings export version (${payload.version}).`);
    }
    if (!isObject(payload.settings)) {
      throw new UserError('Export file is missing a valid settings object.');
    }
    raw = payload.settings;
  }

  if (Object.keys(raw).length === 0) {
    throw new UserError('Import data has no settings to apply.');
  }

  let candidate = validate(guildSchema, raw);
  if (stripIds) candidate = stripGuildIds(candidate);

  const before = getGuild(guildId);
  const after = mergeWithSchema(guildSchema, structuredClone(before), candidate);
  const changes = diffSettings(before, after);

  if (dryRun) return { changes, settings: after };

  const settings = patchGuild(guildId, candidate);
  return { changes, settings };
}
