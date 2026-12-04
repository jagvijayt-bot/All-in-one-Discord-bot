// Scheduled announcements: one-time, interval, daily, and weekly messages per server.
import { Events, PermissionFlagsBits as P } from 'discord.js';
import { sql } from '../db.js';
import { moduleOn } from '../settings.js';
import { embed, theme } from '../theme.js';
import { fill, ID_RE, UserError } from '../util.js';

const MAX_PER_GUILD = 25;
const MIN_INTERVAL = 5;
const MAX_INTERVAL = 43_200; // 30 days
const TICK_MS = 30_000;
const SCHEDULE_TYPES = new Set(['once', 'interval', 'daily', 'weekly']);
const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const formatterCache = new Map();
function getFormatter(timeZone) {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string') return false;
  const clean = tz.trim();
  if (!clean || clean.length > 64 || /\s/.test(clean)) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: clean });
    return true;
  } catch {
    return false;
  }
}

function zonedParts(utcMs, timeZone) {
  const parts = Object.fromEntries(getFormatter(timeZone).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAYS[parts.weekday],
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function wallAsUtc(utcMs, timeZone) {
  const p = zonedParts(utcMs, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// Finds the UTC epoch ms for wall-clock (year, month, day, hour, minute) in `timeZone`.
// Uses two-step offset refinement so DST boundaries resolve cleanly.
function wallTimeToUtc(year, month, day, hour, minute, timeZone) {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const off1 = wallAsUtc(target, timeZone) - target;
  const guess1 = target - off1;
  const off2 = wallAsUtc(guess1, timeZone) - guess1;
  const guess2 = target - off2;
  const p2 = zonedParts(guess2, timeZone);
  if (p2.year === year && p2.month === month && p2.day === day && p2.hour === hour && p2.minute === minute) {
    return guess2;
  }
  // Wall time fell inside a spring-forward DST gap; shift to the post-gap instant.
  return Math.max(guess1, guess2);
}

function parseDaysOfWeek(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseEmbedJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function computeNextRun(schedule, nowMs = Date.now()) {
  if (!schedule || !Number.isFinite(nowMs)) return null;
  const type = schedule.schedule_type;

  if (type === 'once') {
    const runAt = Number(schedule.run_at);
    return Number.isFinite(runAt) && runAt > nowMs ? runAt : null;
  }

  if (type === 'interval') {
    const mins = Number(schedule.interval_minutes);
    if (!Number.isInteger(mins) || mins < MIN_INTERVAL || mins > MAX_INTERVAL) return null;
    return nowMs + mins * 60_000;
  }

  if (type === 'daily' || type === 'weekly') {
    const match = TIME_OF_DAY_RE.exec(String(schedule.time_of_day ?? '').trim());
    if (!match) return null;
    const targetHour = Number(match[1]);
    const targetMinute = Number(match[2]);
    const tz = String(schedule.timezone || 'UTC').trim();
    if (!isValidTimeZone(tz)) return null;

    let allowedDays = null;
    if (type === 'weekly') {
      const days = parseDaysOfWeek(schedule.days_of_week).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      if (!days.length) return null;
      allowedDays = new Set(days);
    }

    const start = zonedParts(nowMs, tz);
    for (let offsetDays = 0; offsetDays <= 8; offsetDays += 1) {
      const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offsetDays));
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth() + 1;
      const day = date.getUTCDate();
      const dow = date.getUTCDay();
      if (allowedDays && !allowedDays.has(dow)) continue;
      const candidate = wallTimeToUtc(year, month, day, targetHour, targetMinute, tz);
      if (candidate > nowMs) return candidate;
    }
    return null;
  }

  return null;
}

function serializeSchedule(row) {
  if (!row) return null;
  return {
    id: row.id,
    guild_id: row.guild_id,
    channel_id: row.channel_id,
    name: row.name,
    content: row.content ?? '',
    embed: parseEmbedJson(row.embed_json),
    embed_json: row.embed_json ?? null,
    schedule_type: row.schedule_type,
    interval_minutes: row.interval_minutes ?? 0,
    run_at: row.run_at ?? null,
    time_of_day: row.time_of_day ?? null,
    days_of_week: parseDaysOfWeek(row.days_of_week),
    timezone: row.timezone || 'UTC',
    next_run_at: row.next_run_at ?? null,
    last_run_at: row.last_run_at ?? null,
    enabled: Boolean(row.enabled),
  };
}

function hasOwnAny(obj, keys) {
  return keys.some((k) => Object.hasOwn(obj, k));
}

function pickKey(obj, keys) {
  for (const k of keys) if (Object.hasOwn(obj, k)) return obj[k];
  return undefined;
}

function normalizeEmbed(input, existingEmbed) {
  const hasEmbedKey = hasOwnAny(input, ['embed', 'embed_json', 'embedTitle', 'embed_title']);
  if (!hasEmbedKey) return existingEmbed;

  let raw = pickKey(input, ['embed', 'embed_json']);
  if (raw === undefined) {
    const titleInput = pickKey(input, ['embedTitle', 'embed_title']);
    if (titleInput === null || titleInput === undefined || String(titleInput).trim() === '') return null;
    raw = { title: String(titleInput).trim() };
  }

  if (raw === null || raw === '') return null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new UserError('Embed payload must be valid JSON.');
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new UserError('Embed must be an object.');
  }

  const out = {};
  if (raw.title !== undefined && raw.title !== null) {
    if (typeof raw.title !== 'string') throw new UserError('Embed title must be text.');
    const title = raw.title.trim();
    if (title.length > 256) throw new UserError('Embed title must be 256 characters or fewer.');
    if (title) out.title = title;
  }
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== 'string') throw new UserError('Embed description must be text.');
    const desc = raw.description.trim();
    if (desc.length > 4000) throw new UserError('Embed description must be 4000 characters or fewer.');
    if (desc) out.description = desc;
  }
  if (raw.color !== undefined && raw.color !== null && raw.color !== '') {
    if (typeof raw.color !== 'string' || !HEX_COLOR_RE.test(raw.color.trim())) {
      throw new UserError('Embed color must be a hex color like #3fb950.');
    }
    out.color = raw.color.trim().toLowerCase();
  }
  if (raw.footer !== undefined && raw.footer !== null) {
    if (typeof raw.footer !== 'string') throw new UserError('Embed footer must be text.');
    const footer = raw.footer.trim();
    if (footer.length > 2048) throw new UserError('Embed footer must be 2048 characters or fewer.');
    if (footer) out.footer = footer;
  }

  return Object.keys(out).length ? out : null;
}

function validateScheduleInput(input, existing = null, nowMs = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new UserError('Invalid schedule data.');
  }

  const rawName = hasOwnAny(input, ['name']) ? input.name : existing?.name;
  if (typeof rawName !== 'string' || !rawName.trim()) throw new UserError('Give this scheduled announcement a name.');
  const name = rawName.trim();
  if (name.length > 80) throw new UserError('Schedule name must be 80 characters or fewer.');

  const rawChannel = hasOwnAny(input, ['channel_id', 'channelId', 'channel'])
    ? pickKey(input, ['channel_id', 'channelId', 'channel'])
    : existing?.channel_id;
  if (typeof rawChannel !== 'string' || !ID_RE.test(rawChannel)) {
    throw new UserError('Pick a valid channel for the announcement.');
  }
  const channel_id = rawChannel;

  const rawContent = hasOwnAny(input, ['content']) ? input.content : (existing?.content ?? '');
  if (typeof rawContent !== 'string') throw new UserError('Message content must be text.');
  if (rawContent.length > 2000) throw new UserError('Message content must be 2000 characters or fewer.');
  const content = rawContent;

  const embedObj = normalizeEmbed(input, existing ? existing.embed : null);
  if (!content.trim() && !embedObj?.title && !embedObj?.description) {
    throw new UserError('Write a message or an embed title for the announcement.');
  }

  const schedule_type = hasOwnAny(input, ['schedule_type', 'scheduleType'])
    ? pickKey(input, ['schedule_type', 'scheduleType'])
    : existing?.schedule_type;
  if (!SCHEDULE_TYPES.has(schedule_type)) {
    throw new UserError('Schedule type must be one of: once, interval, daily, weekly.');
  }

  const rawEnabled = hasOwnAny(input, ['enabled']) ? input.enabled : (existing ? existing.enabled : true);
  if (typeof rawEnabled !== 'boolean') throw new UserError('Enabled must be true or false.');
  const enabled = rawEnabled;

  let interval_minutes = 0;
  let run_at = null;
  let time_of_day = null;
  let days_of_week = [];
  let timezone = 'UTC';

  if (schedule_type === 'once') {
    const rawRunAt = hasOwnAny(input, ['run_at', 'runAt']) ? pickKey(input, ['run_at', 'runAt']) : existing?.run_at;
    const parsed = typeof rawRunAt === 'string' && rawRunAt.trim() && !/^\d+$/.test(rawRunAt.trim())
      ? Date.parse(rawRunAt)
      : Number(rawRunAt);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new UserError('Pick a valid date and time for a one-time announcement.');
    }
    run_at = Math.round(parsed);
  } else if (schedule_type === 'interval') {
    const rawInterval = hasOwnAny(input, ['interval_minutes', 'intervalMinutes'])
      ? pickKey(input, ['interval_minutes', 'intervalMinutes'])
      : existing?.interval_minutes;
    const mins = Number(rawInterval);
    if (!Number.isInteger(mins) || mins < MIN_INTERVAL || mins > MAX_INTERVAL) {
      throw new UserError(`Interval must be a whole number from ${MIN_INTERVAL} to ${MAX_INTERVAL} minutes.`);
    }
    interval_minutes = mins;
  } else if (schedule_type === 'daily' || schedule_type === 'weekly') {
    const rawTime = hasOwnAny(input, ['time_of_day', 'timeOfDay'])
      ? pickKey(input, ['time_of_day', 'timeOfDay'])
      : existing?.time_of_day;
    const cleanTime = String(rawTime ?? '').trim();
    if (!TIME_OF_DAY_RE.test(cleanTime)) {
      throw new UserError('Time of day must be in HH:MM format (00:00 to 23:59).');
    }
    time_of_day = cleanTime;

    const rawTz = hasOwnAny(input, ['timezone'])
      ? input.timezone
      : (existing?.timezone || 'UTC');
    const cleanTz = String(rawTz || 'UTC').trim();
    if (!isValidTimeZone(cleanTz)) {
      throw new UserError('Enter a valid IANA timezone such as UTC or America/New_York.');
    }
    timezone = cleanTz;

    if (schedule_type === 'weekly') {
      const rawDays = hasOwnAny(input, ['days_of_week', 'daysOfWeek'])
        ? pickKey(input, ['days_of_week', 'daysOfWeek'])
        : existing?.days_of_week;
      const list = Array.isArray(rawDays) ? rawDays : parseDaysOfWeek(rawDays);
      if (!list.length || !list.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
        throw new UserError('Pick at least one weekday (0 = Sunday through 6 = Saturday).');
      }
      days_of_week = [...new Set(list)].sort((a, b) => a - b);
    }
  }

  const timingChanged = !existing
    || existing.schedule_type !== schedule_type
    || existing.interval_minutes !== interval_minutes
    || existing.run_at !== run_at
    || existing.time_of_day !== time_of_day
    || JSON.stringify(existing.days_of_week) !== JSON.stringify(days_of_week)
    || existing.timezone !== timezone;

  const candidate = {
    schedule_type,
    interval_minutes,
    run_at,
    time_of_day,
    days_of_week,
    timezone,
  };

  let next_run_at = null;
  if (enabled) {
    if (!existing || timingChanged || !existing.enabled || !existing.next_run_at) {
      next_run_at = computeNextRun(candidate, nowMs);
      if (next_run_at === null) {
        if (schedule_type === 'once') {
          throw new UserError('Pick a date and time in the future for a one-time announcement.');
        }
        throw new UserError('Could not compute the next run time for this schedule.');
      }
    } else {
      next_run_at = existing.next_run_at;
    }
  }

  return {
    name,
    channel_id,
    content,
    embed_json: embedObj ? JSON.stringify(embedObj) : null,
    schedule_type,
    interval_minutes,
    run_at,
    time_of_day,
    days_of_week: days_of_week.length ? JSON.stringify(days_of_week) : null,
    timezone,
    next_run_at,
    enabled: enabled ? 1 : 0,
  };
}

export function listSchedules(guildId) {
  const rows = sql('SELECT * FROM scheduled_messages WHERE guild_id = ? ORDER BY id ASC').all(guildId);
  return rows.map(serializeSchedule);
}

export function createSchedule(guildId, input) {
  const count = sql('SELECT COUNT(*) AS count FROM scheduled_messages WHERE guild_id = ?').get(guildId).count;
  if (count >= MAX_PER_GUILD) {
    throw new UserError(`This server already has ${MAX_PER_GUILD} scheduled announcements. Delete one first.`);
  }
  const clean = validateScheduleInput(input, null, Date.now());
  const { lastInsertRowid } = sql(
    `INSERT INTO scheduled_messages (
      guild_id, channel_id, name, content, embed_json, schedule_type,
      interval_minutes, run_at, time_of_day, days_of_week, timezone, next_run_at, enabled
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    guildId,
    clean.channel_id,
    clean.name,
    clean.content,
    clean.embed_json,
    clean.schedule_type,
    clean.interval_minutes,
    clean.run_at,
    clean.time_of_day,
    clean.days_of_week,
    clean.timezone,
    clean.next_run_at,
    clean.enabled,
  );
  const row = sql('SELECT * FROM scheduled_messages WHERE id = ?').get(Number(lastInsertRowid));
  return serializeSchedule(row);
}

export function updateSchedule(guildId, id, input) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) throw new UserError('Invalid schedule ID.');
  const row = sql('SELECT * FROM scheduled_messages WHERE id = ? AND guild_id = ?').get(numericId, guildId);
  if (!row) throw new UserError('That scheduled announcement does not exist.');

  const existing = serializeSchedule(row);
  const clean = validateScheduleInput(input, existing, Date.now());
  sql(
    `UPDATE scheduled_messages SET
      channel_id = ?, name = ?, content = ?, embed_json = ?, schedule_type = ?,
      interval_minutes = ?, run_at = ?, time_of_day = ?, days_of_week = ?,
      timezone = ?, next_run_at = ?, enabled = ?
     WHERE id = ? AND guild_id = ?`,
  ).run(
    clean.channel_id,
    clean.name,
    clean.content,
    clean.embed_json,
    clean.schedule_type,
    clean.interval_minutes,
    clean.run_at,
    clean.time_of_day,
    clean.days_of_week,
    clean.timezone,
    clean.next_run_at,
    clean.enabled,
    numericId,
    guildId,
  );
  const updated = sql('SELECT * FROM scheduled_messages WHERE id = ? AND guild_id = ?').get(numericId, guildId);
  return serializeSchedule(updated);
}

export function deleteSchedule(guildId, id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) throw new UserError('Invalid schedule ID.');
  const res = sql('DELETE FROM scheduled_messages WHERE id = ? AND guild_id = ?').run(numericId, guildId);
  if (!res.changes) throw new UserError('That scheduled announcement does not exist.');
  return { deleted: true, id: numericId };
}

export async function sendScheduleMessage(guild, schedule) {
  if (!guild) throw new UserError('Server not found.');
  const channel = guild.channels.cache?.get?.(schedule.channel_id)
    ?? (typeof guild.channels.fetch === 'function' ? await guild.channels.fetch(schedule.channel_id).catch(() => null) : null);
  if (!channel || (typeof channel.isTextBased === 'function' && !channel.isTextBased()) || typeof channel.send !== 'function') {
    throw new UserError("That channel doesn't exist anymore or isn't a text channel.");
  }

  const embedData = schedule.embed ?? parseEmbedJson(schedule.embed_json);
  const hasEmbed = Boolean(embedData && (embedData.title || embedData.description));

  if (channel.permissionsFor && guild.members?.me) {
    const needed = hasEmbed ? [P.ViewChannel, P.SendMessages, P.EmbedLinks] : [P.ViewChannel, P.SendMessages];
    if (!channel.permissionsFor(guild.members.me)?.has(needed)) {
      throw new UserError(`I need View Channel, Send Messages${hasEmbed ? ' and Embed Links' : ''} in #${channel.name ?? schedule.channel_id}.`);
    }
  }

  const vars = { server: guild.name, count: guild.memberCount };
  const filledContent = schedule.content ? fill(schedule.content, vars) : '';
  const payload = { allowedMentions: { parse: ['users', 'roles'] } };

  if (hasEmbed) {
    const t = theme(guild.id);
    const title = embedData.title ? fill(embedData.title, vars) : undefined;
    const text = embedData.description
      ? fill(embedData.description, vars)
      : (filledContent || undefined);
    const card = embed(t, { title, text });
    if (embedData.color && HEX_COLOR_RE.test(embedData.color)) {
      card.setColor(Number.parseInt(embedData.color.slice(1), 16));
    }
    if (embedData.footer) card.setFooter({ text: fill(embedData.footer, vars) });
    payload.embeds = [card];
    if (embedData.description && filledContent) payload.content = filledContent;
  } else {
    if (!filledContent.trim()) throw new UserError('The scheduled announcement has no message content.');
    payload.content = filledContent;
  }

  return channel.send(payload);
}

export async function sendScheduleNow(guild, id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) throw new UserError('Invalid schedule ID.');
  const row = sql('SELECT * FROM scheduled_messages WHERE id = ? AND guild_id = ?').get(numericId, guild.id);
  if (!row) throw new UserError('That scheduled announcement does not exist.');
  await sendScheduleMessage(guild, row);
  const now = Date.now();
  sql('UPDATE scheduled_messages SET last_run_at = ? WHERE id = ? AND guild_id = ?').run(now, numericId, guild.id);
  const updated = sql('SELECT * FROM scheduled_messages WHERE id = ? AND guild_id = ?').get(numericId, guild.id);
  return serializeSchedule(updated);
}

let ticking = false;
export async function runDueSchedules(client, nowMs = Date.now()) {
  if (ticking) return;
  ticking = true;
  try {
    const due = sql(
      'SELECT * FROM scheduled_messages WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?',
    ).all(nowMs);

    for (const row of due) {
      const guild = client.guilds.cache.get(row.guild_id);
      if (!guild) continue;

      const schedule = serializeSchedule(row);
      const nextAt = row.schedule_type === 'once' ? null : computeNextRun(schedule, nowMs);
      const keepEnabled = row.schedule_type === 'once' ? 0 : (nextAt ? 1 : 0);

      if (!moduleOn(row.guild_id, 'schedules')) {
        sql('UPDATE scheduled_messages SET next_run_at = ?, enabled = ? WHERE id = ?')
          .run(nextAt, keepEnabled, row.id);
        continue;
      }

      try {
        await sendScheduleMessage(guild, schedule);
        sql('UPDATE scheduled_messages SET last_run_at = ?, next_run_at = ?, enabled = ? WHERE id = ?')
          .run(nowMs, nextAt, keepEnabled, row.id);
      } catch (error) {
        console.warn(`[schedules] Guild ${row.guild_id} schedule #${row.id} failed: ${error.message}`);
        sql('UPDATE scheduled_messages SET next_run_at = ?, enabled = ? WHERE id = ?')
          .run(nextAt, keepEnabled, row.id);
      }
    }
  } finally {
    ticking = false;
  }
}

export default {
  name: 'Schedules',
  slot: 'clock',
  module: 'schedules',
  commands: [],

  register(client) {
    client.once(Events.ClientReady, () => {
      setInterval(() => {
        runDueSchedules(client).catch((error) => console.error('[schedules]', error));
      }, TICK_MS).unref();
    });
  },
};
