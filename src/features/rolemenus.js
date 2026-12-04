// Role menus: messages with buttons that give or take a role. Built and published from the dashboard.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError } from 'discord.js';
import { getGuild } from '../settings.js';
import { embed, ok, theme } from '../theme.js';
import { UserError } from '../util.js';

// Posts the menu, or edits the message it was posted as before. Returns the message ID.
export async function publishMenu(guild, menu) {
  const channel = guild.channels.cache.get(menu.channel);
  if (!channel?.isTextBased()) throw new UserError('Pick a text channel for this role menu.');
  const roles = menu.roles
    .map((entry) => ({ ...entry, role: guild.roles.cache.get(entry.role) }))
    .filter((entry) => entry.role);
  if (!roles.length) throw new UserError('Add at least one role to the menu.');
  const top = guild.members.me.roles.highest;
  const blocked = roles.find((entry) => entry.role.managed || top.comparePositionTo(entry.role) <= 0);
  if (blocked) throw new UserError(`I can't give out the ${blocked.role.name} role. Move my role above it in Server Settings → Roles.`);

  const rows = [];
  for (let i = 0; i < roles.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(roles.slice(i, i + 5).map((entry) => {
      const button = new ButtonBuilder()
        .setCustomId(`rr:${entry.role.id}`)
        .setStyle(ButtonStyle.Secondary)
        .setLabel((entry.label || entry.role.name).slice(0, 80));
      if (entry.emoji) button.setEmoji(entry.emoji);
      return button;
    })));
  }
  const payload = { embeds: [embed(theme(guild.id), { title: menu.title, text: menu.description || undefined })], components: rows };

  try {
    if (menu.messageId) {
      const existing = await channel.messages.fetch(menu.messageId).catch(() => null);
      if (existing) return (await existing.edit(payload)).id;
    }
    return (await channel.send(payload)).id;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === 50035) throw new UserError('One of the button emojis is not a valid emoji.');
    if (error instanceof DiscordAPIError && error.code === 50013) throw new UserError(`I can't post in #${channel.name}. Check my permissions there.`);
    throw error;
  }
}

async function onRoleButton(interaction, [roleId]) {
  // Only buttons on a currently published menu count, so removing a role from the menu takes effect
  // even if an old copy of the message is still around.
  const menus = getGuild(interaction.guildId).rolemenus.menus;
  const menu = menus.find((m) => m.messageId === interaction.message.id);
  if (!menu?.roles.some((entry) => entry.role === roleId)) {
    throw new UserError('This role menu is out of date. Ask an admin to publish it again from the dashboard.');
  }
  const role = interaction.guild.roles.cache.get(roleId);
  if (!role) throw new UserError('That role no longer exists.');
  const member = interaction.member;
  if (member.roles.cache.has(role.id)) {
    await member.roles.remove(role, 'Role menu');
    await ok(interaction, `Removed ${role}.`, 'role');
  } else {
    await member.roles.add(role, 'Role menu');
    await ok(interaction, `You now have ${role}.`, 'role');
  }
}

export default {
  name: 'Role menus',
  slot: 'role',
  module: 'rolemenus',
  commands: [],
  components: { rr: onRoleButton },
};
