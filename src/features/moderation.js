// Moderation commands with cases, DMs to the member, temp bans and a mod log.
import {
  ChannelType,
  Events,
  MessageFlags,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
  time,
  TimestampStyles,
} from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, ok, reply, theme } from '../theme.js';
import { auditReason, formatDuration, ID_RE, moderationBlock, parseDuration, truncate, UserError } from '../util.js';
import { markHandled, sendLog } from './logging.js';

const ACTIONS = {
  ban: { label: 'Ban', slot: 'ban', tone: 'error', verb: 'banned from' },
  unban: { label: 'Unban', slot: 'unlock', tone: 'success' },
  kick: { label: 'Kick', slot: 'kick', tone: 'error', verb: 'kicked from' },
  timeout: { label: 'Timeout', slot: 'timeout', tone: 'warning', verb: 'timed out in' },
  untimeout: { label: 'Timeout removed', slot: 'clock', tone: 'success' },
  warn: { label: 'Warning', slot: 'warn', tone: 'warning', verb: 'warned in' },
};

const MAX_TIMEOUT = 28 * 86_400_000;

export function createCase(guildId, { userId, modId, action, reason = null, duration = null }) {
  const id = (sql('SELECT MAX(id) AS max FROM cases WHERE guild_id = ?').get(guildId).max ?? 0) + 1;
  const createdAt = Date.now();
  sql(
    'INSERT INTO cases (guild_id, id, user_id, mod_id, action, reason, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(guildId, id, userId, modId, action, reason, duration, createdAt);
  return { id, userId, modId, action, reason, duration, createdAt };
}

export async function logCase(guild, record, user, moderator) {
  const t = theme(guild.id);
  const a = ACTIONS[record.action];
  const fields = [
    { name: 'User', value: `${user} (${user.username})`, inline: true },
    { name: 'Moderator', value: `${moderator}`, inline: true },
    { name: 'Reason', value: truncate(record.reason || 'No reason given', 1024) },
  ];
  if (record.duration) fields.splice(2, 0, { name: 'Duration', value: formatDuration(record.duration), inline: true });
  await sendLog(guild, 'moderation', embed(t, { tone: a.tone, title: `${t.e(a.slot)} Case #${record.id} · ${a.label}`, fields })
    .setFooter({ text: `User ID ${user.id}` })
    .setTimestamp(record.createdAt));
}

// Tells the member what happened. Must run before kicks and bans, while a DM is still possible.
async function notify(guild, user, action, reason, duration) {
  if (!getGuild(guild.id).moderation.dmOnAction || user.bot) return false;
  const t = theme(guild.id);
  const a = ACTIONS[action];
  const fields = [{ name: 'Reason', value: truncate(reason || 'No reason given', 1024) }];
  if (duration) fields.push({ name: 'Duration', value: formatDuration(duration) });
  try {
    await user.send({ embeds: [embed(t, { tone: a.tone, text: `${t.e(a.slot)} You were ${a.verb} **${guild.name}**.`, fields })] });
    return true;
  } catch {
    return false;
  }
}

// Shared flow for every action: reason check, DM, the action itself, the case and the log.
async function moderate(interaction, { action, user, reason, duration = null, perform, dm = true }) {
  if (getGuild(interaction.guildId).moderation.requireReason && !reason) {
    throw new UserError('This server requires a reason for moderation actions.');
  }
  const dmed = dm && ACTIONS[action].verb ? await notify(interaction.guild, user, action, reason, duration) : false;
  if (action === 'ban' || action === 'unban') markHandled(`${interaction.guildId}:${user.id}:${action}`);
  await perform();
  const record = createCase(interaction.guildId, { userId: user.id, modId: interaction.user.id, action, reason, duration });
  await logCase(interaction.guild, record, user, interaction.user);
  return { record, dmed };
}

const confirmation = (record, dmed, dm = true) => ` Case #${record.id}.${dm && !dmed ? ' (Their DMs are closed, so they were not notified.)' : ''}`;

function memberOrThrow(interaction, name = 'user') {
  const member = interaction.options.getMember(name);
  if (!member) throw new UserError("That user isn't in this server.");
  return member;
}

function checkTarget(interaction, member, verb, options) {
  const block = moderationBlock(interaction.member, member, verb, options);
  if (block) throw new UserError(block);
}

const reasonOption = (o) => o.setName('reason').setDescription('Why (shown in the log and sent to them)').setMaxLength(500);

// Ban list cache for /unban autocomplete, so typing doesn't refetch every keystroke.
const banCache = new Map();
async function bans(guild) {
  const cached = banCache.get(guild.id);
  if (cached && Date.now() - cached.at < 30_000) return cached.list;
  const list = [...(await guild.bans.fetch({ limit: 1000 })).values()];
  banCache.set(guild.id, { at: Date.now(), list });
  return list;
}

const ban = {
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a user from the server')
    .setDefaultMemberPermissions(P.BanMembers)
    .addUserOption((o) => o.setName('user').setDescription('Who to ban (works for people not in the server too)').setRequired(true))
    .addStringOption(reasonOption)
    .addStringOption((o) => o.setName('duration').setDescription('Temporary ban length, like 12h or 7d. Empty = permanent').setMaxLength(20))
    .addIntegerOption((o) =>
      o.setName('delete_messages').setDescription('Delete their recent messages').addChoices(
        { name: "Don't delete", value: 0 },
        { name: 'Last hour', value: 3600 },
        { name: 'Last 24 hours', value: 86_400 },
        { name: 'Last 7 days', value: 604_800 },
      ),
    ),
  async run(interaction) {
    const user = interaction.options.getUser('user', true);
    const member = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');
    const durationText = interaction.options.getString('duration');
    const duration = durationText ? parseDuration(durationText) : null;
    if (durationText && !duration) throw new UserError('Use a duration like 30m, 12h or 7d.');
    if (member) checkTarget(interaction, member, 'ban');
    if (await interaction.guild.bans.fetch(user.id).catch(() => null)) throw new UserError(`**${user.username}** is already banned.`);

    const { record, dmed } = await moderate(interaction, {
      action: 'ban',
      user,
      reason,
      duration,
      dm: Boolean(member),
      perform: () => interaction.guild.bans.create(user.id, {
        reason: auditReason(interaction.user, reason),
        deleteMessageSeconds: interaction.options.getInteger('delete_messages') ?? 0,
      }),
    });
    banCache.delete(interaction.guildId);
    const length = duration ? ` for **${formatDuration(duration)}**` : '';
    await ok(interaction, `**${user.username}** was banned${length}.${confirmation(record, dmed, Boolean(member))}`, 'ban');
  },
};

const unban = {
  data: new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Lift a ban')
    .setDefaultMemberPermissions(P.BanMembers)
    .addStringOption((o) => o.setName('user').setDescription('Banned user (start typing a name or ID)').setRequired(true).setAutocomplete(true))
    .addStringOption(reasonOption),
  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const list = await bans(interaction.guild);
    await interaction.respond(
      list
        .filter((b) => b.user.username.toLowerCase().includes(query) || b.user.id.startsWith(query))
        .slice(0, 25)
        .map((b) => ({ name: truncate(`${b.user.username} (${b.user.id})`, 100), value: b.user.id })),
    );
  },
  async run(interaction) {
    const id = interaction.options.getString('user', true).trim();
    if (!ID_RE.test(id)) throw new UserError('Pick a user from the list, or paste their user ID.');
    const existing = await interaction.guild.bans.fetch(id).catch(() => null);
    if (!existing) throw new UserError("That user isn't banned.");
    const reason = interaction.options.getString('reason');
    const { record } = await moderate(interaction, {
      action: 'unban',
      user: existing.user,
      reason,
      dm: false,
      perform: () => interaction.guild.bans.remove(id, auditReason(interaction.user, reason)),
    });
    sql("UPDATE cases SET active = 0 WHERE guild_id = ? AND user_id = ? AND action = 'ban'").run(interaction.guildId, id);
    banCache.delete(interaction.guildId);
    await ok(interaction, `**${existing.user.username}** was unbanned. Case #${record.id}.`, 'unlock');
  },
};

const kick = {
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Remove a member from the server (they can rejoin)')
    .setDefaultMemberPermissions(P.KickMembers)
    .addUserOption((o) => o.setName('user').setDescription('Who to kick').setRequired(true))
    .addStringOption(reasonOption),
  async run(interaction) {
    const member = memberOrThrow(interaction);
    checkTarget(interaction, member, 'kick');
    const reason = interaction.options.getString('reason');
    const { record, dmed } = await moderate(interaction, {
      action: 'kick',
      user: member.user,
      reason,
      perform: () => member.kick(auditReason(interaction.user, reason)),
    });
    await ok(interaction, `**${member.user.username}** was kicked.${confirmation(record, dmed)}`, 'kick');
  },
};

const timeout = {
  data: new SlashCommandBuilder()
    .setName('timeout')
    .setDescription("Stop a member from chatting or speaking for a while")
    .setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Who to time out').setRequired(true))
    .addStringOption((o) => o.setName('duration').setDescription('How long, like 10m, 2h or 1d (max 28d)').setRequired(true).setMaxLength(20))
    .addStringOption(reasonOption),
  async run(interaction) {
    const member = memberOrThrow(interaction);
    checkTarget(interaction, member, 'time out');
    if (member.permissions.has(P.Administrator)) throw new UserError("Members with Administrator can't be timed out.");
    const duration = parseDuration(interaction.options.getString('duration', true));
    if (!duration || duration > MAX_TIMEOUT) throw new UserError('Use a duration between 1s and 28d, like 10m or 2h.');
    const reason = interaction.options.getString('reason');
    const { record, dmed } = await moderate(interaction, {
      action: 'timeout',
      user: member.user,
      reason,
      duration,
      perform: () => member.timeout(duration, auditReason(interaction.user, reason)),
    });
    await ok(interaction, `**${member.user.username}** was timed out for **${formatDuration(duration)}**.${confirmation(record, dmed)}`, 'timeout');
  },
};

const untimeout = {
  data: new SlashCommandBuilder()
    .setName('untimeout')
    .setDescription("End a member's timeout early")
    .setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Who to release').setRequired(true))
    .addStringOption(reasonOption),
  async run(interaction) {
    const member = memberOrThrow(interaction);
    if (!member.isCommunicationDisabled()) throw new UserError(`**${member.user.username}** isn't timed out.`);
    checkTarget(interaction, member, 'update');
    const reason = interaction.options.getString('reason');
    const { record } = await moderate(interaction, {
      action: 'untimeout',
      user: member.user,
      reason,
      dm: false,
      perform: () => member.timeout(null, auditReason(interaction.user, reason)),
    });
    await ok(interaction, `**${member.user.username}**'s timeout was removed. Case #${record.id}.`, 'clock');
  },
};

const warn = {
  data: new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Give a member a warning')
    .setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Who to warn').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Why (sent to them)').setRequired(true).setMaxLength(500)),
  async run(interaction) {
    const member = memberOrThrow(interaction);
    if (member.user.bot) throw new UserError("Bots can't be warned.");
    checkTarget(interaction, member, 'warn', { botActs: false });
    const reason = interaction.options.getString('reason', true);
    const { record, dmed } = await moderate(interaction, { action: 'warn', user: member.user, reason, perform: async () => {} });
    const { count } = sql("SELECT COUNT(*) AS count FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn' AND active = 1").get(interaction.guildId, member.id);
    await ok(interaction, `**${member.user.username}** was warned. They have **${count}** active warning${count === 1 ? '' : 's'}.${confirmation(record, dmed)}`, 'warn');
  },
};

const unwarn = {
  data: new SlashCommandBuilder()
    .setName('unwarn')
    .setDescription('Remove a warning by its case number')
    .setDefaultMemberPermissions(P.ModerateMembers)
    .addIntegerOption((o) => o.setName('case').setDescription('Case number (see /cases)').setRequired(true).setMinValue(1)),
  async run(interaction) {
    const id = interaction.options.getInteger('case', true);
    const record = sql("SELECT * FROM cases WHERE guild_id = ? AND id = ? AND action = 'warn'").get(interaction.guildId, id);
    if (!record) throw new UserError(`Case #${id} isn't a warning in this server.`);
    if (!record.active) throw new UserError(`Warning #${id} was already removed.`);
    sql('UPDATE cases SET active = 0 WHERE guild_id = ? AND id = ?').run(interaction.guildId, id);
    await ok(interaction, `Warning #${id} for <@${record.user_id}> was removed.`);
  },
};

const cases = {
  data: new SlashCommandBuilder()
    .setName('cases')
    .setDescription("Show a member's moderation history, or the latest cases")
    .setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Whose history (empty = latest cases in the server)')),
  async run(interaction) {
    const user = interaction.options.getUser('user');
    const rows = user
      ? sql('SELECT * FROM cases WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15').all(interaction.guildId, user.id)
      : sql('SELECT * FROM cases WHERE guild_id = ? ORDER BY id DESC LIMIT 15').all(interaction.guildId);
    const t = theme(interaction.guildId);
    const lines = rows.map((c) => {
      const a = ACTIONS[c.action] ?? { label: c.action, slot: 'case' };
      const removed = c.action === 'warn' && !c.active ? ' ~~removed~~' : '';
      const target = user ? '' : ` · <@${c.user_id}>`;
      return `${t.e(a.slot)} **#${c.id} ${a.label}**${removed}${target} · ${time(Math.floor(c.created_at / 1000), TimestampStyles.RelativeTime)}\n${truncate(c.reason || 'No reason given', 120)}`;
    });
    await reply(interaction, {
      embeds: [embed(t, {
        title: user ? `${t.e('case')} Cases for ${user.username}` : `${t.e('case')} Latest cases`,
        text: lines.join('\n\n') || 'No cases yet.',
      })],
      flags: MessageFlags.Ephemeral,
    });
  },
};

const purge = {
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Bulk delete recent messages in this channel')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addIntegerOption((o) => o.setName('amount').setDescription('How many messages to check (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption((o) => o.setName('user').setDescription('Only delete messages from this user')),
  async run(interaction) {
    const channel = interaction.channel;
    if (!channel?.bulkDelete) throw new UserError("Messages can't be bulk deleted in this channel.");
    const amount = interaction.options.getInteger('amount', true);
    const user = interaction.options.getUser('user');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const twoWeeks = Date.now() - 14 * 86_400_000 + 60_000;
    const messages = [...(await channel.messages.fetch({ limit: amount })).values()]
      .filter((m) => !m.pinned && m.createdTimestamp > twoWeeks && (!user || m.author.id === user.id));
    const deleted = messages.length ? await channel.bulkDelete(messages, true) : new Map();
    const t = theme(interaction.guildId);
    await sendLog(interaction.guild, 'moderation', embed(t, {
      tone: 'error',
      text: `${t.e('purge')} ${interaction.user} deleted **${deleted.size}** messages in ${channel}${user ? ` from ${user}` : ''}`,
    }).setTimestamp());
    await ok(interaction, `Deleted **${deleted.size}** message${deleted.size === 1 ? '' : 's'}. Messages older than 14 days and pinned messages are skipped.`, 'purge');
  },
};

const slowmode = {
  data: new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set how long members wait between messages')
    .setDefaultMemberPermissions(P.ManageChannels)
    .addStringOption((o) => o.setName('delay').setDescription('Like 5s, 1m or 1h (max 6h). Use 0 to turn it off').setRequired(true).setMaxLength(20))
    .addChannelOption((o) => o.setName('channel').setDescription('Channel (default: this one)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildForum)),
  async run(interaction) {
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;
    const text = interaction.options.getString('delay', true).trim().toLowerCase();
    const ms = text === '0' || text === 'off' ? 0 : parseDuration(text);
    if (ms === null || ms > 21_600_000) throw new UserError('Use a delay between 1s and 6h, or 0 to turn slowmode off.');
    await channel.setRateLimitPerUser(Math.round(ms / 1000), auditReason(interaction.user));
    await ok(interaction, ms ? `Slowmode in ${channel} is now **${formatDuration(ms)}**.` : `Slowmode is off in ${channel}.`, 'clock');
  },
};

const LOCKED = { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, AddReactions: false };
const UNLOCKED = { SendMessages: null, SendMessagesInThreads: null, CreatePublicThreads: null, AddReactions: null };

function lockCommand(name, locking) {
  return {
    data: new SlashCommandBuilder()
      .setName(name)
      .setDescription(locking ? 'Stop everyone from sending messages in a channel' : 'Let everyone send messages in a channel again')
      .setDefaultMemberPermissions(P.ManageChannels)
      .addChannelOption((o) => o.setName('channel').setDescription('Channel (default: this one)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildForum, ChannelType.GuildAnnouncement))
      .addStringOption(reasonOption),
    async run(interaction) {
      const channel = interaction.options.getChannel('channel') ?? interaction.channel;
      if (!channel?.permissionOverwrites) throw new UserError("That channel's permissions can't be changed.");
      const reason = interaction.options.getString('reason');
      await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, locking ? LOCKED : UNLOCKED, { reason: auditReason(interaction.user, reason) });
      const t = theme(interaction.guildId);
      const slot = locking ? 'lock' : 'unlock';
      if (channel.id !== interaction.channelId && channel.isTextBased()) {
        await channel.send({ embeds: [embed(t, { text: `${t.e(slot)} This channel was ${locking ? 'locked' : 'unlocked'}.${reason ? ` ${reason}` : ''}` })] }).catch(() => {});
      }
      await ok(interaction, `${channel} is ${locking ? 'locked' : 'unlocked'}.`, slot);
    },
  };
}

export function checkRole(interaction, role) {
  const me = interaction.guild.members.me;
  if (role.managed || role.id === interaction.guildId) throw new UserError(`${role} is managed by Discord or an integration and can't be assigned.`);
  if (me.roles.highest.comparePositionTo(role) <= 0) throw new UserError(`My highest role needs to be above ${role}.`);
  if (interaction.user.id !== interaction.guild.ownerId && interaction.member.roles.highest.comparePositionTo(role) <= 0) {
    throw new UserError(`You can only manage roles below your highest role.`);
  }
}

const role = {
  data: new SlashCommandBuilder()
    .setName('role')
    .setDescription("Add or remove a member's role")
    .setDefaultMemberPermissions(P.ManageRoles)
    .addSubcommand((s) => s.setName('add').setDescription('Give a member a role')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role to add').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Take a role from a member')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role to remove').setRequired(true))),
  async run(interaction) {
    const member = memberOrThrow(interaction);
    const target = interaction.options.getRole('role', true);
    checkRole(interaction, target);
    const adding = interaction.options.getSubcommand() === 'add';
    if (adding === member.roles.cache.has(target.id)) {
      throw new UserError(`**${member.user.username}** ${adding ? 'already has' : "doesn't have"} ${target}.`);
    }
    if (adding) await member.roles.add(target, auditReason(interaction.user));
    else await member.roles.remove(target, auditReason(interaction.user));
    await ok(interaction, `${adding ? 'Gave' : 'Removed'} ${target} ${adding ? 'to' : 'from'} **${member.user.username}**.`, 'role');
  },
};

// Lifts temporary bans whose time is up. Runs every 30 seconds.
async function expireBans(client) {
  const due = sql("SELECT * FROM cases WHERE action = 'ban' AND active = 1 AND duration IS NOT NULL AND created_at + duration <= ?").all(Date.now());
  for (const record of due) {
    const guild = client.guilds.cache.get(record.guild_id);
    if (!guild) continue;
    try {
      markHandled(`${guild.id}:${record.user_id}:unban`);
      await guild.bans.remove(record.user_id, 'Temporary ban expired');
      const user = await client.users.fetch(record.user_id);
      const unbanCase = createCase(guild.id, { userId: record.user_id, modId: client.user.id, action: 'unban', reason: `Temporary ban from case #${record.id} expired` });
      await logCase(guild, unbanCase, user, client.user);
    } catch (error) {
      if (error.code !== 10026) {
        console.warn(`[moderation] Could not lift temp ban case #${record.id} in ${guild.id}: ${error.message}`);
        continue; // try again next round
      }
    }
    sql('UPDATE cases SET active = 0 WHERE guild_id = ? AND id = ?').run(record.guild_id, record.id);
  }
}

export default {
  name: 'Moderation',
  slot: 'ban',
  module: 'moderation',
  commands: [ban, unban, kick, timeout, untimeout, warn, unwarn, cases, purge, slowmode, lockCommand('lock', true), lockCommand('unlock', false), role],

  register(client) {
    client.once(Events.ClientReady, () => {
      setInterval(() => expireBans(client).catch((error) => console.error('[moderation]', error)), 30_000);
    });
  },
};
