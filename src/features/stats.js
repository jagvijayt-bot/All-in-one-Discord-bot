// Server stats channels: locked voice channels in a "Server stats" category showing live server
// counts (members, humans, bots, boosts, channels, roles). Updated every 10 minutes, only when
// a channel's name actually changes.
import { ChannelType, Events, PermissionFlagsBits as P } from 'discord.js';
import { getGuild, patchGuild } from '../settings.js';
import { fill, UserError } from '../util.js';

export const STATS_INTERVAL_MS = 10 * 60_000;

export const STAT_COUNTERS = [
  { key: 'members', label: 'Members', defaultTemplate: 'Members: {count}' },
  { key: 'humans', label: 'Humans', defaultTemplate: 'Humans: {count}' },
  { key: 'bots', label: 'Bots', defaultTemplate: 'Bots: {count}' },
  { key: 'boosts', label: 'Boosts', defaultTemplate: 'Boosts: {count}' },
  { key: 'channels', label: 'Channels', defaultTemplate: 'Channels: {count}' },
  { key: 'roles', label: 'Roles', defaultTemplate: 'Roles: {count}' },
];

const COUNTER_LABELS = Object.fromEntries(STAT_COUNTERS.map((c) => [c.key, c.label]));

// Formats a voice channel name from a template and numeric count (1–100 chars).
export function formatStatName(template, value) {
  const count = Number(value ?? 0).toLocaleString('en-US');
  return fill(String(template || '{count}'), { count })
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100) || count;
}

// Ensures every provided counter template includes the {count} placeholder.
export function validateStatsTemplates(stats) {
  if (!stats?.counters || typeof stats.counters !== 'object') return;
  for (const [key, counter] of Object.entries(stats.counters)) {
    if (!Object.hasOwn(COUNTER_LABELS, key)) continue;
    if (typeof counter?.template === 'string' && !counter.template.includes('{count}')) {
      throw new UserError(`${COUNTER_LABELS[key]} template must include {count}.`);
    }
  }
}

// Computes the six live server counts (no online count).
export function computeCounts(guild) {
  const totalMembers = Math.max(0, Number(guild.memberCount ?? guild.members?.cache?.size ?? 0));
  let bots = 0;
  if (guild.members?.cache) {
    for (const member of guild.members.cache.values()) {
      if (member.user?.bot) bots += 1;
    }
  }
  const humans = Math.max(0, totalMembers - bots);
  const boosts = Math.max(0, Number(guild.premiumSubscriptionCount ?? 0));

  let channels = 0;
  if (guild.channels?.cache) {
    for (const channel of guild.channels.cache.values()) {
      if (channel.type === ChannelType.GuildCategory) continue;
      if (typeof channel.isThread === 'function' && channel.isThread()) continue;
      channels += 1;
    }
  }

  let roles = 0;
  if (guild.roles?.cache) {
    for (const role of guild.roles.cache.values()) {
      if (role.id !== guild.id) roles += 1;
    }
  }

  return { members: totalMembers, humans, bots, boosts, channels, roles };
}

function requireManageChannels(guild) {
  if (!guild.members?.me?.permissions?.has(P.ManageChannels)) {
    throw new UserError('I need the Manage Channels permission to manage server stats channels.');
  }
}

function lockedOverwrites(guild) {
  const overwrites = [{ id: guild.id, deny: [P.Connect] }];
  const botId = guild.members?.me?.id;
  if (botId) {
    overwrites.push({ id: botId, allow: [P.ViewChannel, P.Connect, P.ManageChannels] });
  }
  return overwrites;
}

async function ensureMembersLoaded(guild, cfg) {
  const needsMembers = cfg.counters.humans?.enabled || cfg.counters.bots?.enabled;
  if (!needsMembers) return;
  const cachedSize = guild.members?.cache?.size ?? 0;
  const total = guild.memberCount ?? 0;
  if (cachedSize < total && typeof guild.members?.fetch === 'function') {
    await guild.members.fetch().catch(() => null);
  }
}

// Creates (or syncs/recreates) the "Server stats" category and enabled locked voice channels.
export async function createStatsChannels(guild) {
  requireManageChannels(guild);
  const cfg = getGuild(guild.id).stats;
  const enabled = STAT_COUNTERS.filter(({ key }) => cfg.counters[key]?.enabled);
  if (!enabled.length) {
    throw new UserError('Turn on at least one counter before creating stats channels.');
  }
  for (const { key, label } of enabled) {
    if (!cfg.counters[key].template.includes('{count}')) {
      throw new UserError(`${label} template must include {count}.`);
    }
  }

  await ensureMembersLoaded(guild, cfg);
  const counts = computeCounts(guild);
  const overwrites = lockedOverwrites(guild);

  let category = cfg.categoryId ? guild.channels.cache.get(cfg.categoryId) : null;
  if (!category || category.type !== ChannelType.GuildCategory) {
    category = await guild.channels.create({
      name: cfg.categoryName || 'Server stats',
      type: ChannelType.GuildCategory,
      permissionOverwrites: overwrites,
      reason: 'Server stats channels',
    });
  } else if (cfg.categoryName && category.name !== cfg.categoryName) {
    await category.setName(cfg.categoryName, 'Server stats update').catch(() => {});
  }

  const nextCounters = structuredClone(cfg.counters);
  let created = 0;
  let updated = 0;
  let removed = 0;

  for (const { key } of STAT_COUNTERS) {
    const counter = nextCounters[key];
    const existing = counter.channelId ? guild.channels.cache.get(counter.channelId) : null;

    if (counter.enabled) {
      const desiredName = formatStatName(counter.template, counts[key]);
      if (existing && existing.type === ChannelType.GuildVoice) {
        if (existing.parentId !== category.id && typeof existing.setParent === 'function') {
          await existing.setParent(category.id, { lockPermissions: false }).catch(() => {});
        }
        if (existing.name !== desiredName) {
          await existing.setName(desiredName, 'Server stats update');
          updated += 1;
        }
      } else {
        const ch = await guild.channels.create({
          name: desiredName,
          type: ChannelType.GuildVoice,
          parent: category.id,
          permissionOverwrites: overwrites,
          reason: 'Server stats channels',
        });
        counter.channelId = ch.id;
        created += 1;
      }
    } else if (existing) {
      await existing.delete('Server stats counter disabled').catch(() => {});
      counter.channelId = null;
      removed += 1;
    } else {
      counter.channelId = null;
    }
  }

  const settings = patchGuild(guild.id, {
    stats: { categoryId: category.id, counters: nextCounters },
  });
  return { settings, created, updated, removed };
}

// Deletes all created stats channels and removes the stats category if it is now empty.
export async function removeStatsChannels(guild) {
  requireManageChannels(guild);
  const cfg = getGuild(guild.id).stats;
  const nextCounters = structuredClone(cfg.counters);
  const deletedIds = new Set();
  let removed = 0;

  for (const { key } of STAT_COUNTERS) {
    const id = nextCounters[key].channelId;
    if (id) {
      const channel = guild.channels.cache.get(id);
      if (channel) {
        await channel.delete('Removed server stats channels').catch(() => {});
        deletedIds.add(id);
        removed += 1;
      }
      nextCounters[key].channelId = null;
    }
  }

  if (cfg.categoryId) {
    const category = guild.channels.cache.get(cfg.categoryId);
    if (category && category.type === ChannelType.GuildCategory) {
      const hasOtherChildren = [...guild.channels.cache.values()].some(
        (c) => c.parentId === category.id && !deletedIds.has(c.id),
      );
      if (!hasOtherChildren) {
        await category.delete('Removed server stats channels').catch(() => {});
      }
    }
  }

  const settings = patchGuild(guild.id, {
    stats: { categoryId: null, counters: nextCounters },
  });
  return { settings, removed };
}

// Updates every existing enabled stats channel for one guild, renaming only when the name changes.
// Channels deleted by hand are skipped quietly.
export async function updateGuildStats(guild) {
  const s = getGuild(guild.id);
  if (!s.modules.stats) return { updated: 0, skipped: 0 };
  const cfg = s.stats;

  const active = STAT_COUNTERS.filter(({ key }) => {
    const counter = cfg.counters[key];
    return counter?.enabled && counter.channelId && guild.channels.cache.has(counter.channelId);
  });
  if (!active.length) return { updated: 0, skipped: 0 };
  if (!guild.members?.me?.permissions?.has(P.ManageChannels)) return { updated: 0, skipped: active.length };

  await ensureMembersLoaded(guild, cfg);
  const counts = computeCounts(guild);

  let updated = 0;
  let skipped = 0;
  for (const { key } of STAT_COUNTERS) {
    const counter = cfg.counters[key];
    if (!counter?.enabled || !counter.channelId) continue;
    const channel = guild.channels.cache.get(counter.channelId);
    if (!channel) {
      skipped += 1;
      continue;
    }
    const desiredName = formatStatName(counter.template, counts[key]);
    if (channel.name === desiredName) {
      skipped += 1;
      continue;
    }
    await channel.setName(desiredName, 'Server stats update').catch((error) => {
      console.warn(`[stats] Rename failed in ${guild.id}: ${error.message}`);
    });
    updated += 1;
  }

  return { updated, skipped };
}

async function updateAllStats(client) {
  for (const guild of client.guilds.cache.values()) {
    await updateGuildStats(guild).catch((error) => {
      console.warn(`[stats] ${guild.id}: ${error.message}`);
    });
  }
}

const warn = (error) => console.warn(`[stats] ${error.message}`);

export default {
  name: 'Server stats',
  slot: 'members',
  module: 'stats',
  commands: [],

  register(client) {
    client.once(Events.ClientReady, () => {
      setInterval(() => updateAllStats(client).catch(warn), STATS_INTERVAL_MS).unref();
    });
  },
};
