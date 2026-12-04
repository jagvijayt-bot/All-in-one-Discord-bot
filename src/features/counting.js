// Counting channel: members count up one number at a time in one configured channel.
// Non-number messages are deleted, the same person cannot count twice in a row, and edits or
// deletions of the current last number are announced.
import { Events } from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';

const cache = new Map();

export function getCountingState(guildId) {
  let state = cache.get(guildId);
  if (!state) {
    const row = sql('SELECT count, high_score, last_user_id, last_message_id FROM counting WHERE guild_id = ?').get(guildId);
    state = {
      count: row?.count ?? 0,
      highScore: row?.high_score ?? 0,
      lastUserId: row?.last_user_id ?? null,
      lastMessageId: row?.last_message_id ?? null,
    };
    cache.set(guildId, state);
  }
  return state;
}

function saveState(guildId, next) {
  sql(
    `INSERT INTO counting (guild_id, count, high_score, last_user_id, last_message_id)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(guild_id) DO UPDATE SET
       count = excluded.count,
       high_score = excluded.high_score,
       last_user_id = excluded.last_user_id,
       last_message_id = excluded.last_message_id`,
  ).run(guildId, next.count, next.highScore, next.lastUserId, next.lastMessageId);
  cache.set(guildId, next);
  return next;
}

// Clears the in-memory cache so the next read reloads from SQLite (used in tests).
export function clearCountingCache(guildId) {
  if (guildId) cache.delete(guildId);
  else cache.clear();
}

// Parses a plain integer (allowing leading/trailing whitespace). Returns null for anything else.
export function parseCount(content) {
  const trimmed = String(content ?? '').trim();
  if (!/^-?(?:0|[1-9]\d*)$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

// Pure state transition for one integer message in the counting channel.
export function evaluateCount(state, userId, value, messageId, { resetOnWrong = true } = {}) {
  const expected = state.count + 1;
  const sameUser = state.count > 0 && state.lastUserId === userId;

  if (!sameUser && value === expected) {
    const count = expected;
    const highScore = Math.max(state.highScore, count);
    return {
      ok: true,
      reason: null,
      reaction: '✅',
      notice: null,
      state: { count, highScore, lastUserId: userId, lastMessageId: messageId },
    };
  }

  const reason = sameUser ? 'same_user' : 'wrong_number';
  if (resetOnWrong) {
    const next = { count: 0, highScore: state.highScore, lastUserId: null, lastMessageId: null };
    let notice;
    if (sameUser) {
      notice = `<@${userId}> ruined it at **${state.count}** — you can't count twice in a row. Count reset to **0** (next number is **1**). High score: **${state.highScore}**.`;
    } else if (state.count > 0) {
      notice = `<@${userId}> ruined it at **${state.count}** (expected **${expected}**). Count reset to **0** (next number is **1**). High score: **${state.highScore}**.`;
    } else {
      notice = `<@${userId}> sent the wrong number (expected **1**). Next number is **1**.${state.highScore > 0 ? ` High score: **${state.highScore}**.` : ''}`;
    }
    return { ok: false, reason, reaction: '❌', notice, state: next };
  }

  const notice = sameUser
    ? `<@${userId}> can't count twice in a row. The next number is still **${expected}**.`
    : `<@${userId}> sent the wrong number. The next number is still **${expected}**.`;
  return { ok: false, reason, reaction: '❌', notice, state: { ...state } };
}

export function tamperNotice(state, action) {
  return `<@${state.lastUserId}> ${action} their number (**${state.count}**). The next number is **${state.count + 1}**.`;
}

export async function handleMessage(message) {
  if (!message?.guildId || message.author?.bot || message.webhookId || message.system) return;
  const settings = getGuild(message.guildId);
  if (!settings.modules.counting || settings.counting.channel !== message.channelId) return;

  const hasMedia = (message.attachments?.size ?? 0) > 0 || (message.stickers?.size ?? 0) > 0;
  const value = hasMedia ? null : parseCount(message.content);
  if (value === null) {
    await message.delete?.().catch(() => {});
    return;
  }

  const current = getCountingState(message.guildId);
  const result = evaluateCount(current, message.author.id, value, message.id, {
    resetOnWrong: settings.counting.resetOnWrong,
  });
  saveState(message.guildId, result.state);

  await message.react(result.reaction).catch(() => {});
  if (result.notice) {
    await message.channel.send({ content: result.notice, allowedMentions: { parse: [] } }).catch(() => {});
  }
}

export async function handleMessageDelete(message) {
  if (!message?.guildId) return;
  const settings = getGuild(message.guildId);
  if (!settings.modules.counting || settings.counting.channel !== message.channelId) return;

  const state = getCountingState(message.guildId);
  if (!state.lastMessageId || state.lastMessageId !== message.id) return;

  saveState(message.guildId, { ...state, lastMessageId: null });
  const channel = message.channel ?? message.guild?.channels?.cache?.get(message.channelId);
  await channel?.send?.({ content: tamperNotice(state, 'deleted'), allowedMentions: { parse: [] } }).catch(() => {});
}

export async function handleMessageUpdate(before, after) {
  if (!after?.guildId) return;
  const settings = getGuild(after.guildId);
  if (!settings.modules.counting || settings.counting.channel !== after.channelId) return;

  const state = getCountingState(after.guildId);
  if (!state.lastMessageId || state.lastMessageId !== after.id) return;

  if (after.partial) {
    const fetched = await after.fetch?.().catch(() => null);
    if (!fetched) return;
  }
  if (before?.content != null && after.content === before.content) return;
  if (parseCount(after.content) === state.count) return;

  const latest = getCountingState(after.guildId);
  if (latest.lastMessageId !== after.id) return;

  saveState(after.guildId, { ...latest, lastMessageId: null });
  const channel = after.channel ?? after.guild?.channels?.cache?.get(after.channelId);
  await channel?.send?.({ content: tamperNotice(latest, 'edited'), allowedMentions: { parse: [] } }).catch(() => {});
}

const warn = (guildId) => (error) => console.warn(`[counting] ${guildId}: ${error.message}`);

export default {
  name: 'Counting',
  slot: 'channel',
  module: 'counting',
  commands: [],

  register(client) {
    client.on(Events.MessageCreate, (message) => handleMessage(message).catch(warn(message.guildId)));
    client.on(Events.MessageDelete, (message) => handleMessageDelete(message).catch(warn(message.guildId)));
    client.on(Events.MessageUpdate, (before, after) => handleMessageUpdate(before, after).catch(warn(after?.guildId)));
  },
};
