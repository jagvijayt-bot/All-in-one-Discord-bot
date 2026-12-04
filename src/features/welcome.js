// Welcome and leave messages, a welcome DM, and roles given to new members.
import { AttachmentBuilder, Events } from 'discord.js';
import { renderWelcomeCard } from '../cards.js';
import { getGuild } from '../settings.js';
import { embed, palette, theme } from '../theme.js';
import { fill, givenRoleProblem, memberVars, UserError } from '../util.js';
import { tooYoung } from './automod.js';
import { getStats, inviteVars, waitForJoinInvite } from './invites.js';

// Builds the message for a template. Embeds don't ping, so a {user} template also gets a plain
// mention above the embed.
export function messagePayload(member, template, asEmbed, extraVars = {}) {
  const text = fill(template, { ...memberVars(member), ...extraVars });
  if (!asEmbed) return { content: text };
  const t = theme(member.guild.id);
  return {
    content: template.includes('{user}') ? `${member}` : undefined,
    embeds: [embed(t, { text, thumbnail: member.user.displayAvatarURL({ size: 256 }) })],
  };
}

// Builds the welcome channel payload, attaching a rendered PNG card when enabled.
export async function welcomePayload(member, settings, extraVars = {}) {
  const base = messagePayload(member, settings.message, settings.embed, extraVars);
  if (!settings.card) return base;
  const vars = { ...memberVars(member), ...extraVars };
  // Image cards can't show Discord mentions, so {user} becomes the display name there.
  const cardVars = { ...vars, user: vars['user.name'] };
  try {
    const png = await renderWelcomeCard({
      username: vars['user.name'],
      memberCount: member.guild.memberCount,
      serverName: member.guild.name,
      title: fill(settings.cardTitle, cardVars),
      subtitle: fill(settings.cardSubtitle, cardVars),
      style: settings.cardStyle,
      avatarUrl: member.user.displayAvatarURL({ extension: 'png', size: 256 }),
      colors: palette(member.guild.id),
    });
    const attachment = new AttachmentBuilder(png, { name: 'welcome.png' });
    const text = fill(settings.message, vars);
    if (!settings.embed) return { content: text, files: [attachment] };
    const t = theme(member.guild.id);
    return {
      content: settings.message.includes('{user}') ? `${member}` : undefined,
      embeds: [embed(t, { text, image: 'attachment://welcome.png' })],
      files: [attachment],
    };
  } catch (error) {
    console.warn(`[welcome] Card render failed in ${member.guild.id}: ${error.message}`);
    return base;
  }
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
    return role && !role.managed && top.comparePositionTo(role) > 0 && !givenRoleProblem(role);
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
  const channel = member.guild.channels.cache.get(settings.channel);
  if (!channel?.isTextBased()) throw new UserError("The welcome channel doesn't exist anymore or isn't a text channel.");
  const extra = { inviter: member.displayName ?? member.user.username, invites: String(getStats(member.guild.id, member.id).total) };
  await channel.send(await welcomePayload(member, settings, extra));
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
      const needPost = Boolean(w.channel && member.guild.channels.cache.get(w.channel)?.isTextBased());
      const needDm = Boolean(w.dm && !member.user.bot);
      if (!needPost && !needDm) return;
      const needsInvite = [w.message, w.card ? w.cardTitle : '', w.card ? w.cardSubtitle : '', w.dm]
        .some((tpl) => tpl.includes('{inviter}') || tpl.includes('{invites}'));
      const joinInfo = member.user.bot || !needsInvite ? null : await waitForJoinInvite(member.guild.id, member.id);
      const extra = inviteVars(joinInfo, member.guild);
      if (needPost) {
        await post(member.guild, w.channel, await welcomePayload(member, w, extra)).catch((error) => console.warn(`[welcome] ${member.guild.id}: ${error.message}`));
      }
      if (needDm) await member.send(messagePayload(member, w.dm, w.embed, extra)).catch(() => {});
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
