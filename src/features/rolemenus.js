// Role menus: messages with buttons or a dropdown that give or take a role. Built and published from
// the dashboard. A menu can be one-role-at-a-time (color roles) and can require a role to use it.
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError, MessageFlags, PermissionFlagsBits as P, StringSelectMenuBuilder,
} from 'discord.js';
import { getGuild } from '../settings.js';
import { embed, note, reply, theme } from '../theme.js';
import { givenRoleProblem, UserError } from '../util.js';

// The colors "Add a color menu" creates, as [name, color].
export const COLORS = [
  ['Red', 0xe74c3c], ['Orange', 0xe67e22], ['Yellow', 0xf1c40f], ['Green', 0x2ecc71], ['Teal', 0x1abc9c],
  ['Blue', 0x3498db], ['Purple', 0x9b59b6], ['Pink', 0xe91e63], ['White', 0xf2f3f5], ['Gray', 0x95a5a6],
];

function components(menu, roles) {
  if (menu.style === 'dropdown') {
    const select = new StringSelectMenuBuilder()
      .setCustomId('rrs')
      .setPlaceholder(menu.single ? 'Pick one…' : 'Pick roles…')
      .setMinValues(1)
      .setMaxValues(menu.single ? 1 : roles.length)
      .addOptions(roles.map((entry) => {
        const option = { label: (entry.label || entry.role.name).slice(0, 100), value: entry.role.id };
        if (entry.emoji) option.emoji = entry.emoji;
        return option;
      }));
    return [new ActionRowBuilder().addComponents(select)];
  }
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
  return rows;
}

// Posts the menu, or edits the message it was posted as before. Returns the message ID.
// `member` is the person publishing: every role must be one they may hand out.
export async function publishMenu(guild, menu, member) {
  const channel = guild.channels.cache.get(menu.channel);
  if (!channel?.isTextBased()) throw new UserError('Pick a text channel for this role menu.');
  const roles = menu.roles
    .map((entry) => ({ ...entry, role: guild.roles.cache.get(entry.role) }))
    .filter((entry) => entry.role);
  if (!roles.length) throw new UserError('Add at least one role to the menu.');
  const top = guild.members.me.roles.highest;
  const blocked = roles.find((entry) => entry.role.managed || top.comparePositionTo(entry.role) <= 0);
  if (blocked) throw new UserError(`I can't give out the ${blocked.role.name} role. Move my role above it in Server Settings → Roles.`);
  const problem = roles.map((entry) => givenRoleProblem(entry.role, member)).find(Boolean);
  if (problem) throw new UserError(problem);

  const payload = { embeds: [embed(theme(guild.id), { title: menu.title, text: menu.description || undefined })], components: components(menu, roles) };
  try {
    if (menu.messageId) {
      const existing = await channel.messages.fetch(menu.messageId).catch(() => null);
      if (existing) return (await existing.edit(payload)).id;
    }
    return (await channel.send(payload)).id;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === 50035) throw new UserError('One of the emojis is not a valid emoji.');
    if (error instanceof DiscordAPIError && error.code === 50013) throw new UserError(`I can't post in #${channel.name}. Check my permissions there.`);
    throw error;
  }
}

// Creates the color roles just under the bot's highest role, or under the highest role of `member`
// (who asked for them) when that is lower, reusing any that already exist there with the same name.
// Returns a one-at-a-time dropdown menu for them, ready to publish.
export async function createColorRoles(guild, member) {
  const me = guild.members.me;
  if (!me.permissions.has(P.ManageRoles)) throw new UserError('I need the Manage Roles permission to create color roles.');
  const owner = member.id === guild.ownerId;
  const ceiling = owner || me.roles.highest.comparePositionTo(member.roles.highest) < 0 ? me.roles.highest : member.roles.highest;
  const roles = [];
  for (const [name, color] of COLORS) {
    const existing = guild.roles.cache.find((r) => r.name === name && !r.managed && ceiling.comparePositionTo(r) > 0 && !givenRoleProblem(r));
    roles.push(existing ?? await guild.roles.create({ name, color, permissions: [], position: ceiling.position, reason: 'Color roles from the dashboard' }));
  }
  return {
    channel: null, title: 'Pick a name color', description: 'Choose one color. Pick it again to remove it.', messageId: null,
    style: 'dropdown', single: true, requiredRole: null,
    roles: roles.map((r) => ({ role: r.id, label: r.name, emoji: '' })),
  };
}

// Toggles each picked role. In a one-at-a-time menu, adding a role takes the menu's other roles away.
// Returns the role IDs added and removed.
export function planPicks(menu, memberRoleIds, picked) {
  const has = (id) => memberRoleIds.has(id);
  let add = picked.filter((id) => !has(id));
  const remove = picked.filter(has);
  if (menu.single && add.length) {
    add = add.slice(0, 1);
    for (const entry of menu.roles) if (entry.role && entry.role !== add[0] && has(entry.role) && !remove.includes(entry.role)) remove.push(entry.role);
  }
  return { add, remove };
}

async function applyPicks(interaction, picked) {
  // Only a currently published menu counts, so removing a role from the menu takes effect even if an
  // old copy of the message is still around.
  const menu = getGuild(interaction.guildId).rolemenus.menus.find((m) => m.messageId === interaction.message.id);
  if (!menu || !picked.every((id) => menu.roles.some((entry) => entry.role === id))) {
    throw new UserError('This role menu is out of date. Ask an admin to publish it again from the dashboard.');
  }
  const member = interaction.member;
  if (menu.requiredRole && !member.roles.cache.has(menu.requiredRole)) throw new UserError(`Only members with <@&${menu.requiredRole}> can use this menu.`);
  if (picked.some((id) => !interaction.guild.roles.cache.has(id))) throw new UserError('That role no longer exists.');

  const { add, remove } = planPicks(menu, new Set(member.roles.cache.keys()), picked);
  // Checked again here: someone may have given the role admin powers after the menu was made.
  const problem = add.map((id) => givenRoleProblem(interaction.guild.roles.cache.get(id))).find(Boolean);
  if (problem) throw new UserError(problem);
  if (remove.length) await member.roles.remove(remove, 'Role menu');
  if (add.length) await member.roles.add(add, 'Role menu');
  const list = (ids) => ids.map((id) => `<@&${id}>`).join(', ');
  const text = [add.length && `You now have ${list(add)}.`, remove.length && `Removed ${list(remove)}.`].filter(Boolean).join(' ') || 'Nothing changed.';
  await reply(interaction, { embeds: [note(theme(interaction.guildId), 'role', text, 'success')], flags: MessageFlags.Ephemeral });
}

export default {
  name: 'Role menus',
  slot: 'role',
  module: 'rolemenus',
  commands: [],
  components: {
    rr: (interaction, [roleId]) => applyPicks(interaction, [roleId]),
    rrs: (interaction) => applyPicks(interaction, interaction.values),
  },
};
