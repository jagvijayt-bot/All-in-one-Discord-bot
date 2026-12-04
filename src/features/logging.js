// Server logs: messages, members, roles, bans and voice, posted to the channels set in the dashboard.
import { AuditLogEvent, Events, time, TimestampStyles } from 'discord.js';
import { getGuild } from '../settings.js';
import { embed, theme } from '../theme.js';
import { truncate } from '../util.js';

// "guildId:userId:action" keys for bans the bot just made itself. The ban event that follows is
// skipped because the moderation case was already logged.
export const handled = new Set();
export function markHandled(key) {
  handled.add(key);
  setTimeout(() => handled.delete(key), 15_000).unref();
}

// kind: messages | members | moderation | roles | voice
export async function sendLog(guild, kind, logEmbed) {
  const settings = getGuild(guild.id);
  if (!settings.modules.logging || !settings.logging[kind]) return;
  const channelId = kind === 'moderation' ? settings.logging.modChannel || settings.logging.channel : settings.logging.channel;
  const channel = channelId && guild.channels.cache.get(channelId);
  if (!channel?.isTextBased()) return;
  await channel
    .send({ embeds: [logEmbed], allowedMentions: { parse: [] } })
    .catch((error) => console.warn(`[logging] Could not post in guild ${guild.id}: ${error.message}`));
}

const ignored = (guildId, channelId) => getGuild(guildId).logging.ignoredChannels.includes(channelId);
const who = (user) => (user ? `${user} (${user.username})` : 'Unknown user');

// Finds who performed a recent audit log action on `targetId`, if the bot can read the audit log.
async function executor(guild, type, targetId) {
  const logs = await guild.fetchAuditLogs({ type, limit: 5 }).catch(() => null);
  const entry = logs?.entries.find((e) => e.targetId === targetId && Date.now() - e.createdTimestamp < 10_000);
  return entry ? { user: entry.executor, reason: entry.reason } : null;
}

export default {
  name: 'Logging',
  slot: 'case',
  module: 'logging',
  commands: [],

  register(client) {
    client.on(Events.MessageDelete, async (message) => {
      if (!message.guild || message.author?.bot || ignored(message.guildId, message.channelId)) return;
      const t = theme(message.guildId);
      const content = message.content ? truncate(message.content, 1800) : '*Text not available (sent before the bot started, or no text)*';
      const files = message.attachments?.size ? `\n\n**Attachments:** ${message.attachments.map((a) => a.name).join(', ')}` : '';
      await sendLog(message.guild, 'messages', embed(t, {
        tone: 'error',
        author: message.author ? { name: message.author.username, iconURL: message.author.displayAvatarURL() } : undefined,
        text: `${t.e('purge')} **Message deleted** in ${message.channel}\n\n${content}${files}`,
        fields: [{ name: 'Author', value: who(message.author), inline: true }],
      }).setTimestamp());
    });

    client.on(Events.MessageUpdate, async (before, after) => {
      if (!after.guild || after.author?.bot || before.partial || before.content === after.content) return;
      if (ignored(after.guildId, after.channelId)) return;
      const t = theme(after.guildId);
      await sendLog(after.guild, 'messages', embed(t, {
        tone: 'warning',
        author: { name: after.author.username, iconURL: after.author.displayAvatarURL() },
        text: `${t.e('edit')} **Message edited** in ${after.channel} · [Jump](${after.url})`,
        fields: [
          { name: 'Before', value: truncate(before.content || '*empty*', 1024) },
          { name: 'After', value: truncate(after.content || '*empty*', 1024) },
        ],
      }).setTimestamp());
    });

    client.on(Events.MessageBulkDelete, async (messages, channel) => {
      if (!channel.guild || ignored(channel.guildId, channel.id)) return;
      const t = theme(channel.guildId);
      await sendLog(channel.guild, 'messages', embed(t, {
        tone: 'error',
        text: `${t.e('purge')} **${messages.size} messages** were bulk deleted in ${channel}`,
      }).setTimestamp());
    });

    client.on(Events.GuildMemberAdd, async (member) => {
      const t = theme(member.guild.id);
      const ageDays = (Date.now() - member.user.createdTimestamp) / 86_400_000;
      await sendLog(member.guild, 'members', embed(t, {
        tone: 'success',
        author: { name: member.user.username, iconURL: member.user.displayAvatarURL() },
        text: `${t.e('join')} ${who(member.user)} **joined** · member #${member.guild.memberCount}`,
        fields: [{ name: 'Account created', value: `${time(member.user.createdAt, TimestampStyles.RelativeTime)}${ageDays < 7 ? ` ${t.e('warning')} new account` : ''}` }],
      }).setFooter({ text: `ID ${member.id}` }).setTimestamp());
    });

    client.on(Events.GuildMemberRemove, async (member) => {
      const t = theme(member.guild.id);
      const roles = member.roles?.cache.filter((r) => r.id !== member.guild.id).map((r) => `${r}`) ?? [];
      await sendLog(member.guild, 'members', embed(t, {
        tone: 'error',
        author: { name: member.user.username, iconURL: member.user.displayAvatarURL() },
        text: `${t.e('leave')} ${who(member.user)} **left**`,
        fields: [
          ...(member.joinedAt ? [{ name: 'Joined', value: time(member.joinedAt, TimestampStyles.RelativeTime), inline: true }] : []),
          ...(roles.length ? [{ name: 'Roles', value: truncate(roles.join(' '), 1024) }] : []),
        ],
      }).setFooter({ text: `ID ${member.id}` }).setTimestamp());
    });

    client.on(Events.GuildMemberUpdate, async (before, after) => {
      if (before.partial) return;
      const t = theme(after.guild.id);
      const added = after.roles.cache.filter((r) => !before.roles.cache.has(r.id));
      const removed = before.roles.cache.filter((r) => !after.roles.cache.has(r.id));
      const lines = [];
      if (before.nickname !== after.nickname) lines.push(`Nickname: **${before.nickname ?? 'none'}** → **${after.nickname ?? 'none'}**`);
      if (added.size) lines.push(`Added: ${added.map((r) => `${r}`).join(' ')}`);
      if (removed.size) lines.push(`Removed: ${removed.map((r) => `${r}`).join(' ')}`);
      if (!lines.length) return;
      await sendLog(after.guild, 'roles', embed(t, {
        author: { name: after.user.username, iconURL: after.user.displayAvatarURL() },
        text: `${t.e('role')} **Member updated** · ${who(after.user)}\n${lines.join('\n')}`,
      }).setTimestamp());
    });

    client.on(Events.GuildBanAdd, async (ban) => {
      if (handled.delete(`${ban.guild.id}:${ban.user.id}:ban`)) return;
      const t = theme(ban.guild.id);
      const by = await executor(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
      await sendLog(ban.guild, 'moderation', embed(t, {
        tone: 'error',
        text: `${t.e('ban')} ${who(ban.user)} **was banned**${by ? ` by ${by.user}` : ''}`,
        fields: [{ name: 'Reason', value: truncate(by?.reason || ban.reason || 'No reason given', 1024) }],
      }).setTimestamp());
    });

    client.on(Events.GuildBanRemove, async (ban) => {
      if (handled.delete(`${ban.guild.id}:${ban.user.id}:unban`)) return;
      const t = theme(ban.guild.id);
      const by = await executor(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
      await sendLog(ban.guild, 'moderation', embed(t, {
        tone: 'success',
        text: `${t.e('unlock')} ${who(ban.user)} **was unbanned**${by ? ` by ${by.user}` : ''}`,
      }).setTimestamp());
    });

    client.on(Events.VoiceStateUpdate, async (before, after) => {
      if (before.channelId === after.channelId || after.member?.user.bot) return;
      const t = theme(after.guild.id);
      const user = who(after.member?.user);
      let text;
      if (!before.channelId) text = `${user} joined ${after.channel}`;
      else if (!after.channelId) text = `${user} left ${before.channel}`;
      else text = `${user} moved ${before.channel} → ${after.channel}`;
      await sendLog(after.guild, 'voice', embed(t, { text: `${t.e('voice')} ${text}` }).setTimestamp());
    });
  },
};
