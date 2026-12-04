// Welcome and leave messages, a welcome DM, and roles given to new members.
import { Events } from 'discord.js';
import { getGuild } from '../settings.js';
import { embed, theme } from '../theme.js';
import { fill, memberVars, UserError } from '../util.js';
import { tooYoung } from './automod.js';

// Builds the message for a template. Embeds don't ping, so a {user} template also gets a plain
// mention above the embed.
export function messagePayload(member, template, asEmbed) {
  const text = fill(template, memberVars(member));
  if (!asEmbed) return { content: text };
  const t = theme(member.guild.id);
  return {
    content: template.includes('{user}') ? `${member}` : undefined,
    embeds: [embed(t, { text, thumbnail: member.user.displayAvatarURL({ size: 256 }) })],
  };
}

async function post(guild, channelId, payload) {
  const channel = channelId && guild.channels.cache.get(channelId);
  if (!channel?.isTextBased()) return false;
  await channel.send(payload);
  return true;
}

function assignable(guild, roleIds) {
  const top = guild.members.me.roles.highest;
  return roleIds.filter((id) => {
    const role = guild.roles.cache.get(id);
    return role && !role.managed && top.comparePositionTo(role) > 0;
  });
}

async function giveRoles(member) {
  const settings = getGuild(member.guild.id).welcome;
  const roles = assignable(member.guild, member.user.bot ? settings.botRoles : settings.autoroles);
  if (roles.length) await member.roles.add(roles, 'Join roles').catch((error) => console.warn(`[welcome] Join roles failed in ${member.guild.id}: ${error.message}`));
}

// Sends the welcome message for `member` right now. Used by the dashboard's "Send test" button.
export async function sendWelcome(member) {
  const settings = getGuild(member.guild.id).welcome;
  if (!settings.channel) throw new UserError('Pick a welcome channel first.');
  const sent = await post(member.guild, settings.channel, messagePayload(member, settings.message, settings.embed));
  if (!sent) throw new UserError("The welcome channel doesn't exist anymore or isn't a text channel.");
}

export default {
  name: 'Welcome',
  slot: 'join',
  module: 'welcome',
  commands: [],

  register(client) {
    client.on(Events.GuildMemberAdd, async (member) => {
      const settings = getGuild(member.guild.id);
      if (!settings.modules.welcome || tooYoung(member)) return;
      // Servers with rules screening: roles are given once the member accepts the rules.
      if (!member.pending) await giveRoles(member);
      const w = settings.welcome;
      if (w.channel) await post(member.guild, w.channel, messagePayload(member, w.message, w.embed)).catch((error) => console.warn(`[welcome] ${member.guild.id}: ${error.message}`));
      if (w.dm && !member.user.bot) await member.send(messagePayload(member, w.dm, w.embed)).catch(() => {});
    });

    client.on(Events.GuildMemberUpdate, async (before, after) => {
      if (before.pending && !after.pending && getGuild(after.guild.id).modules.welcome) await giveRoles(after);
    });

    client.on(Events.GuildMemberRemove, async (member) => {
      const settings = getGuild(member.guild.id);
      if (!settings.modules.welcome || !settings.welcome.leaveChannel) return;
      await post(member.guild, settings.welcome.leaveChannel, messagePayload(member, settings.welcome.leaveMessage, settings.welcome.embed))
        .catch((error) => console.warn(`[welcome] ${member.guild.id}: ${error.message}`));
    });
  },
};
