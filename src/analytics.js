// Live server analytics: daily counts buffered in memory, flushed to SQLite every minute,
// pruned after 90 days, plus a rolling 5-minute message counter for the live "Now" panel.
import { Events } from 'discord.js';
import { sql } from './db.js';

export const ANALYTICS_DAYS = [7, 30, 90];
export const RETENTION_DAYS = 90;

const FIELDS = new Set(['joins', 'leaves', 'messages', 'voiceMinutes', 'commands']);
const FIVE_MINUTES_MS = 300_000;
const DAY_MS = 86_400_000;

// Pending daily increments: `${guildId}:${day}` -> { guildId, day, joins, leaves, messages, voiceMinutes, commands }
const pending = new Map();
// Rolling 5-minute message buckets: guildId -> Map<epochSecond, count>
const recentMessages = new Map();

export const dayKey = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);

function emptyBucket(guildId, day) {
  return { guildId, day, joins: 0, leaves: 0, messages: 0, voiceMinutes: 0, commands: 0 };
}

function recordRecentMessage(guildId, n, now) {
  const sec = Math.floor(now / 1000);
  let buckets = recentMessages.get(guildId);
  if (!buckets) {
    buckets = new Map();
    recentMessages.set(guildId, buckets);
  }
  buckets.set(sec, (buckets.get(sec) ?? 0) + n);
  // Keep each guild map bounded when traffic arrives continuously.
  if (buckets.size > 360) {
    const cutoff = Math.floor((now - FIVE_MINUTES_MS) / 1000);
    for (const s of buckets.keys()) {
      if (s < cutoff) buckets.delete(s);
    }
  }
}

export function recentMessageCount(guildId, now = Date.now()) {
  const buckets = recentMessages.get(guildId);
  if (!buckets) return 0;
  const minSec = Math.floor((now - FIVE_MINUTES_MS) / 1000);
  const maxSec = Math.floor(now / 1000);
  let total = 0;
  for (const [sec, count] of buckets) {
    if (sec < minSec) buckets.delete(sec);
    else if (sec <= maxSec) total += count;
  }
  if (buckets.size === 0) recentMessages.delete(guildId);
  return total;
}

export function record(guildId, field, n = 1, now = Date.now()) {
  if (!guildId || !FIELDS.has(field)) return;
  const amount = Math.floor(Number(n));
  if (!Number.isFinite(amount) || amount <= 0) return;
  const day = dayKey(now);
  const key = `${guildId}:${day}`;
  let bucket = pending.get(key);
  if (!bucket) {
    bucket = emptyBucket(guildId, day);
    pending.set(key, bucket);
  }
  bucket[field] += amount;
  if (field === 'messages') recordRecentMessage(guildId, amount, now);
}

export function flushAnalytics() {
  if (pending.size === 0) return 0;
  const stmt = sql(
    `INSERT INTO analytics_daily (guild_id, day, joins, leaves, messages, voice_minutes, commands)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(guild_id, day) DO UPDATE SET
       joins = joins + excluded.joins,
       leaves = leaves + excluded.leaves,
       messages = messages + excluded.messages,
       voice_minutes = voice_minutes + excluded.voice_minutes,
       commands = commands + excluded.commands`,
  );
  let flushed = 0;
  for (const [key, b] of [...pending.entries()]) {
    stmt.run(b.guildId, b.day, b.joins, b.leaves, b.messages, b.voiceMinutes, b.commands);
    pending.delete(key);
    flushed += 1;
  }
  return flushed;
}

export function pruneAnalytics(now = Date.now(), keepDays = RETENTION_DAYS) {
  const days = Math.max(1, Math.floor(Number(keepDays) || RETENTION_DAYS));
  const cutoffDay = dayKey(now - days * DAY_MS);
  const res = sql('DELETE FROM analytics_daily WHERE day < ?').run(cutoffDay);

  const minSec = Math.floor((now - FIVE_MINUTES_MS) / 1000);
  for (const [guildId, buckets] of recentMessages) {
    for (const sec of buckets.keys()) {
      if (sec < minSec) buckets.delete(sec);
    }
    if (buckets.size === 0) recentMessages.delete(guildId);
  }
  return Number(res.changes ?? 0);
}

export function getDailySeries(guildId, days = 30, now = Date.now()) {
  const count = Math.max(1, Math.min(RETENTION_DAYS, Math.floor(Number(days) || 30)));
  const dates = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    dates.push(dayKey(now - i * DAY_MS));
  }
  const startDay = dates[0];
  const endDay = dates[dates.length - 1];

  const rows = sql(
    `SELECT day, joins, leaves, messages, voice_minutes, commands
     FROM analytics_daily
     WHERE guild_id = ? AND day >= ? AND day <= ?`,
  ).all(guildId, startDay, endDay);

  const byDay = new Map();
  for (const row of rows) {
    byDay.set(row.day, {
      day: row.day,
      joins: row.joins,
      leaves: row.leaves,
      messages: row.messages,
      voiceMinutes: row.voice_minutes,
      commands: row.commands,
    });
  }

  for (const day of dates) {
    const live = pending.get(`${guildId}:${day}`);
    if (!live) continue;
    const entry = byDay.get(day) ?? { day, joins: 0, leaves: 0, messages: 0, voiceMinutes: 0, commands: 0 };
    entry.joins += live.joins;
    entry.leaves += live.leaves;
    entry.messages += live.messages;
    entry.voiceMinutes += live.voiceMinutes;
    entry.commands += live.commands;
    byDay.set(day, entry);
  }

  const totals = { joins: 0, leaves: 0, messages: 0, voiceMinutes: 0, commands: 0 };
  const series = dates.map((day) => {
    const entry = byDay.get(day) ?? { day, joins: 0, leaves: 0, messages: 0, voiceMinutes: 0, commands: 0 };
    totals.joins += entry.joins;
    totals.leaves += entry.leaves;
    totals.messages += entry.messages;
    totals.voiceMinutes += entry.voiceMinutes;
    totals.commands += entry.commands;
    return entry;
  });

  return { days: count, series, totals };
}

// Counts non-bot members currently connected to a voice or stage channel. Never uses presences.
export function countInVoice(guild) {
  const states = guild?.voiceStates?.cache;
  if (!states) return 0;
  let total = 0;
  for (const vs of states.values()) {
    if (vs.channelId && !vs.member?.user?.bot) total += 1;
  }
  return total;
}

export function getAnalytics(guild, { days = 30, now = Date.now() } = {}) {
  const range = ANALYTICS_DAYS.includes(days) ? days : 30;
  const { series, totals } = getDailySeries(guild.id, range, now);
  return {
    days: range,
    now: {
      members: guild.memberCount ?? 0,
      inVoice: countInVoice(guild),
      messagesLast5m: recentMessageCount(guild.id, now),
    },
    totals,
    series,
  };
}

export function startAnalytics(client) {
  client.on(Events.GuildMemberAdd, (member) => {
    if (member?.guild?.id && !member.user?.bot) record(member.guild.id, 'joins', 1);
  });
  client.on(Events.GuildMemberRemove, (member) => {
    if (member?.guild?.id && !member.user?.bot) record(member.guild.id, 'leaves', 1);
  });
  client.on(Events.MessageCreate, (message) => {
    if (message?.inGuild?.() && !message.author?.bot && !message.webhookId) {
      record(message.guildId, 'messages', 1);
    }
  });
  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction?.inGuild?.() && interaction.isChatInputCommand?.()) {
      record(interaction.guildId, 'commands', 1);
    }
  });

  client.once(Events.ClientReady, () => {
    try {
      pruneAnalytics();
    } catch (error) {
      console.warn(`[analytics] Initial prune failed: ${error.message}`);
    }

    setInterval(() => {
      for (const guild of client.guilds.cache.values()) {
        const active = countInVoice(guild);
        if (active > 0) record(guild.id, 'voiceMinutes', active);
      }
      try {
        flushAnalytics();
      } catch (error) {
        console.warn(`[analytics] Flush failed: ${error.message}`);
      }
    }, 60_000).unref();

    setInterval(() => {
      try {
        pruneAnalytics();
      } catch (error) {
        console.warn(`[analytics] Prune failed: ${error.message}`);
      }
    }, DAY_MS).unref();
  });
}

export function resetAnalyticsMemory() {
  pending.clear();
  recentMessages.clear();
}
