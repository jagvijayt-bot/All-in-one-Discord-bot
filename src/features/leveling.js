// Leveling: members earn XP for chatting, level up, and can unlock reward roles.
import { randomInt } from 'node:crypto';
import { AttachmentBuilder, Events, PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';
import { renderRankCard } from '../cards.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, ok, palette, reply, theme } from '../theme.js';
import { fill, memberVars, UserError } from '../util.js';

// XP needed to go from `level` to the next one.
export const xpToNext = (level) => 5 * level ** 2 + 50 * level + 100;

export function levelInfo(totalXp) {
  let level = 0;
  let rest = totalXp;
  while (rest >= xpToNext(level)) {
    rest -= xpToNext(level);
    level += 1;
  }
  return { level, current: rest, needed: xpToNext(level) };
}

const getXp = (guildId, userId) => sql('SELECT xp FROM levels WHERE guild_id = ? AND user_id = ?').get(guildId, userId)?.xp ?? 0;
const setXp = (guildId, userId, xp) =>
  sql('INSERT INTO levels (guild_id, user_id, xp) VALUES (?, ?, ?) ON CONFLICT(guild_id, user_id) DO UPDATE SET xp = excluded.xp').run(guildId, userId, xp);

export const leaderboard = (guildId, limit = 10, offset = 0) =>
  sql('SELECT user_id, xp FROM levels WHERE guild_id = ? ORDER BY xp DESC LIMIT ? OFFSET ?').all(guildId, limit, offset);

// Gives the reward roles earned at `level`. Without stacking, only the highest earned reward is kept.
async function applyRewards(member, level) {
  const settings = getGuild(member.guild.id).leveling;
  const top = member.guild.members.me.roles.highest;
  const earned = settings.rewards
    .filter((r) => r.role && r.level <= level && member.guild.roles.cache.get(r.role))
    .sort((a, b) => a.level - b.level)
    .map((r) => r.role)
    .filter((id) => top.comparePositionTo(id) > 0);
  const keep = settings.stackRewards ? earned : earned.slice(-1);
  const drop = settings.stackRewards ? [] : earned.slice(0, -1).filter((id) => member.roles.cache.has(id));
  const add = keep.filter((id) => !member.roles.cache.has(id));
  try {
    if (add.length) await member.roles.add(add, `Level ${level} reward`);
    if (drop.length) await member.roles.remove(drop, `Level ${level} reward`);
  } catch (error) {
    console.warn(`[leveling] Reward roles failed in ${member.guild.id}: ${error.message}`);
  }
}

async function announce(message, level) {
  const settings = getGuild(message.guildId).leveling;
  if (settings.announce === 'off') return;
  const t = theme(message.guildId);
  const text = fill(settings.message, { ...memberVars(message.member), level });
  const payload = { embeds: [embed(t, { text: `${t.e('level')} ${text}` })] };
  if (settings.announce === 'dm') {
    await message.author.send(payload).catch(() => {});
    return;
  }
  const channel = settings.announce === 'channel' ? message.guild.channels.cache.get(settings.channel) : message.channel;
  if (channel?.isTextBased()) await channel.send(payload).catch(() => {});
}

const cooldowns = new Map(); // "guild:user" -> last XP time

async function onMessage(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || !message.member) return;
  const settings = getGuild(message.guildId);
  if (!settings.modules.leveling) return;
  const l = settings.leveling;
  if (l.ignoredChannels.includes(message.channelId) || message.member.roles.cache.some((r) => l.ignoredRoles.includes(r.id))) return;

  const key = `${message.guildId}:${message.author.id}`;
  const now = Date.now();
  if (now - (cooldowns.get(key) ?? 0) < l.cooldown * 1000) return;
  cooldowns.set(key, now);

  const before = getXp(message.guildId, message.author.id);
  const after = before + randomInt(Math.min(l.xpMin, l.xpMax), Math.max(l.xpMin, l.xpMax) + 1);
  setXp(message.guildId, message.author.id, after);
  const oldLevel = levelInfo(before).level;
  const newLevel = levelInfo(after).level;
  if (newLevel > oldLevel) {
    await applyRewards(message.member, newLevel);
    await announce(message, newLevel);
  }
}

const bar = (current, needed, size = 16) => {
  const filled = Math.round((current / needed) * size);
  return `${'█'.repeat(filled)}${'░'.repeat(size - filled)}`;
};

const rank = {
  data: new SlashCommandBuilder()
    .setName('rank')
    .setDescription("Show your level, or someone else's")
    .addUserOption((o) => o.setName('user').setDescription('Who (default: you)')),
  async run(interaction) {
    const user = interaction.options.getUser('user') ?? interaction.user;
    if (user.bot) throw new UserError("Bots don't earn XP.");
    const xp = getXp(interaction.guildId, user.id);
    const info = levelInfo(xp);
    const { position } = sql('SELECT COUNT(*) + 1 AS position FROM levels WHERE guild_id = ? AND xp > ?').get(interaction.guildId, xp);
    if (getGuild(interaction.guildId).leveling.rankCard) {
      if (!interaction.deferred && !interaction.replied) await interaction.deferReply();
      try {
        const member = interaction.options.getMember?.('user') ?? (user.id === interaction.user.id ? interaction.member : null);
        const png = await renderRankCard({
          username: member?.displayName ?? user.globalName ?? user.username,
          rank: xp ? position : null,
          level: info.level,
          currentXp: info.current,
          neededXp: info.needed,
          totalXp: xp,
          avatarUrl: user.displayAvatarURL({ extension: 'png', size: 256 }),
          colors: palette(interaction.guildId),
        });
        await reply(interaction, { files: [new AttachmentBuilder(png, { name: 'rank.png' })] });
        return;
      } catch (error) {
        console.warn(`[leveling] Rank card render failed in ${interaction.guildId}: ${error.message}`);
      }
    }
    const t = theme(interaction.guildId);
    await reply(interaction, {
      embeds: [embed(t, {
        title: `${t.e('level')} ${user.username}`,
        thumbnail: user.displayAvatarURL({ size: 256 }),
        text: `\`${bar(info.current, info.needed)}\` ${info.current} / ${info.needed} XP`,
        fields: [
          { name: 'Level', value: `${info.level}`, inline: true },
          { name: 'Rank', value: xp ? `#${position}` : 'Unranked', inline: true },
          { name: 'Total XP', value: xp.toLocaleString('en-US'), inline: true },
        ],
      })],
    });
  },
};

const top = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Most active members by XP')
    .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
  async run(interaction) {
    const page = interaction.options.getInteger('page') ?? 1;
    const rows = leaderboard(interaction.guildId, 10, (page - 1) * 10);
    const t = theme(interaction.guildId);
    const lines = rows.map((r, i) => `**${(page - 1) * 10 + i + 1}.** <@${r.user_id}> · Level ${levelInfo(r.xp).level} · ${r.xp.toLocaleString('en-US')} XP`);
    await reply(interaction, {
      embeds: [embed(t, {
        title: `${t.e('trophy')} Leaderboard · ${interaction.guild.name}`,
        text: lines.join('\n') || (page === 1 ? 'Nobody has earned XP yet. Start chatting!' : 'No one on this page.'),
      }).setFooter({ text: `Page ${page}` })],
      allowedMentions: { parse: [] },
    });
  },
};

const xpCommand = {
  data: new SlashCommandBuilder()
    .setName('xp')
    .setDescription("Change a member's XP")
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('add').setDescription('Give XP')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('How much').setRequired(true).setMinValue(1).setMaxValue(1_000_000)))
    .addSubcommand((s) => s.setName('remove').setDescription('Take XP away')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('How much').setRequired(true).setMinValue(1).setMaxValue(1_000_000)))
    .addSubcommand((s) => s.setName('set').setDescription('Set XP to an exact amount')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('New total').setRequired(true).setMinValue(0).setMaxValue(100_000_000)))
    .addSubcommand((s) => s.setName('reset').setDescription('Reset XP to zero')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))),
  async run(interaction) {
    const user = interaction.options.getUser('user', true);
    if (user.bot) throw new UserError("Bots don't earn XP.");
    const sub = interaction.options.getSubcommand();
    const amount = interaction.options.getInteger('amount') ?? 0;
    const current = getXp(interaction.guildId, user.id);
    const next = { add: current + amount, remove: Math.max(0, current - amount), set: amount, reset: 0 }[sub];
    setXp(interaction.guildId, user.id, next);
    const level = levelInfo(next).level;
    const member = interaction.options.getMember('user');
    if (member) await applyRewards(member, level);
    await ok(interaction, `**${user.username}** now has **${next.toLocaleString('en-US')} XP** (level ${level}).`, 'level');
  },
};

export default {
  name: 'Leveling',
  slot: 'level',
  module: 'leveling',
  commands: [rank, top, xpCommand],

  register(client) {
    client.on(Events.MessageCreate, (message) => onMessage(message).catch((error) => console.error('[leveling]', error)));
    setInterval(() => {
      const cutoff = Date.now() - 3_600_000;
      for (const [key, at] of cooldowns) if (at < cutoff) cooldowns.delete(key);
    }, 600_000).unref();
  },
};
