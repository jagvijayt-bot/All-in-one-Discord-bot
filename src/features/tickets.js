// Support tickets: a panel button opens a private channel, closing saves a transcript to the log.
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Events,
  MessageFlags,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
} from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, note, ok, theme } from '../theme.js';
import { fill, formatDuration, memberVars, UserError } from '../util.js';

const MEMBER_ACCESS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
const MEMBER_ACCESS_NAMES = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true };

const ticketFor = (channelId) => sql('SELECT * FROM tickets WHERE channel_id = ?').get(channelId);

function ticketOrThrow(interaction) {
  const ticket = ticketFor(interaction.channelId);
  if (!ticket) throw new UserError('Use this inside a ticket channel.');
  return ticket;
}

function isStaff(member) {
  const roles = getGuild(member.guild.id).tickets.supportRoles;
  return member.permissions.has(P.ManageChannels) || member.roles.cache.some((r) => roles.includes(r.id));
}

function button(id, label, slot, style, t) {
  return new ButtonBuilder().setCustomId(`ticket:${id}`).setLabel(label).setStyle(style).setEmoji(t.e(slot));
}

async function openTicket(interaction) {
  const { guild, user } = interaction;
  const settings = getGuild(guild.id).tickets;
  const live = sql('SELECT channel_id FROM tickets WHERE guild_id = ? AND user_id = ?')
    .all(guild.id, user.id)
    .filter((row) => guild.channels.cache.has(row.channel_id));
  if (live.length >= settings.limit) throw new UserError(`You already have an open ticket: <#${live[0].channel_id}>`);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const category = guild.channels.cache.get(settings.category);
  const supportRoles = settings.supportRoles.filter((id) => guild.roles.cache.has(id));
  const channel = await guild.channels.create({
    name: `ticket-${user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 90) || 'ticket',
    type: ChannelType.GuildText,
    parent: category?.type === ChannelType.GuildCategory ? category.id : null,
    topic: `Ticket for ${user.username} (${user.id})`,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
      { id: user.id, allow: MEMBER_ACCESS },
      ...supportRoles.map((id) => ({ id, allow: MEMBER_ACCESS })),
      { id: guild.members.me.id, allow: [...MEMBER_ACCESS, P.ManageChannels] },
    ],
  });
  sql('INSERT INTO tickets (channel_id, guild_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(channel.id, guild.id, user.id, Date.now());

  const t = theme(guild.id);
  await channel.send({
    content: [`${user}`, ...supportRoles.map((id) => `<@&${id}>`)].join(' '),
    embeds: [embed(t, { title: `${t.e('ticket')} Ticket`, text: fill(settings.message, memberVars(interaction.member)) })],
    components: [new ActionRowBuilder().addComponents(button('close', 'Close ticket', 'lock', ButtonStyle.Danger, t))],
  });
  await ok(interaction, `Your ticket is open: ${channel}`, 'ticket');
}

function checkCanClose(interaction) {
  const ticket = ticketOrThrow(interaction);
  if (ticket.user_id !== interaction.user.id && !isStaff(interaction.member)) {
    throw new UserError('Only the person who opened the ticket or staff can close it.');
  }
  return ticket;
}

async function askToClose(interaction) {
  checkCanClose(interaction);
  const t = theme(interaction.guildId);
  await interaction.reply({
    embeds: [note(t, 'warning', 'Close this ticket? The channel will be deleted and a transcript saved to the ticket log.', 'warning')],
    components: [new ActionRowBuilder().addComponents(
      button('confirm', 'Close', 'lock', ButtonStyle.Danger, t),
      button('cancel', 'Keep open', 'unlock', ButtonStyle.Secondary, t),
    )],
    flags: MessageFlags.Ephemeral,
  });
}

// Up to 500 messages, oldest first, as plain text.
async function transcript(channel) {
  const messages = [];
  let before;
  for (let page = 0; page < 5; page += 1) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    messages.push(...batch.values());
    before = batch.last().id;
  }
  return messages
    .reverse()
    .map((m) => {
      const files = m.attachments.size ? ` [files: ${m.attachments.map((a) => a.url).join(' ')}]` : '';
      const embeds = m.embeds.length ? ` [embed: ${m.embeds.map((e) => e.title || e.description || '').join(' | ')}]` : '';
      return `[${m.createdAt.toISOString()}] ${m.author.username}: ${m.content}${embeds}${files}`;
    })
    .join('\n');
}

async function closeTicket(interaction) {
  const ticket = checkCanClose(interaction);
  const { guild, channel } = interaction;
  const t = theme(guild.id);
  await interaction.update({ embeds: [note(t, 'loading', 'Closing the ticket…')], components: [] });

  const log = guild.channels.cache.get(getGuild(guild.id).tickets.logChannel);
  if (log?.isTextBased()) {
    const text = await transcript(channel).catch(() => 'Transcript unavailable.');
    await log.send({
      embeds: [embed(t, {
        title: `${t.e('ticket')} Ticket closed · ${channel.name}`,
        fields: [
          { name: 'Opened by', value: `<@${ticket.user_id}>`, inline: true },
          { name: 'Closed by', value: `${interaction.user}`, inline: true },
          { name: 'Open for', value: formatDuration(Date.now() - ticket.created_at), inline: true },
        ],
      }).setTimestamp()],
      files: [new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: `${channel.name}.txt` })],
      allowedMentions: { parse: [] },
    }).catch((error) => console.warn(`[tickets] Could not post transcript in ${guild.id}: ${error.message}`));
  }
  sql('DELETE FROM tickets WHERE channel_id = ?').run(channel.id);
  await channel.send({ embeds: [note(t, 'lock', `Ticket closed by ${interaction.user}. This channel will be deleted in 5 seconds.`)] }).catch(() => {});
  setTimeout(() => channel.delete(`Ticket closed by ${interaction.user.username}`).catch(() => {}), 5_000);
}

const ticket = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Support tickets')
    .addSubcommand((s) => s.setName('panel').setDescription('Post a panel with an "Open ticket" button')
      .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (default: here)').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('title').setDescription('Panel title').setMaxLength(256))
      .addStringOption((o) => o.setName('text').setDescription('Panel text').setMaxLength(2000)))
    .addSubcommand((s) => s.setName('close').setDescription('Close this ticket'))
    .addSubcommand((s) => s.setName('add').setDescription('Add someone to this ticket')
      .addUserOption((o) => o.setName('user').setDescription('Who to add').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove someone from this ticket')
      .addUserOption((o) => o.setName('user').setDescription('Who to remove').setRequired(true))),
  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    const t = theme(interaction.guildId);

    if (sub === 'panel') {
      if (!interaction.memberPermissions.has(P.ManageGuild)) throw new UserError('You need the Manage Server permission to post a ticket panel.');
      const channel = interaction.options.getChannel('channel') ?? interaction.channel;
      await channel.send({
        embeds: [embed(t, {
          title: `${t.e('ticket')} ${interaction.options.getString('title') ?? 'Need help?'}`,
          text: interaction.options.getString('text') ?? 'Click the button below to open a private ticket with the team.',
          footer: true,
        })],
        components: [new ActionRowBuilder().addComponents(button('open', 'Open ticket', 'ticket', ButtonStyle.Primary, t))],
      });
      await ok(interaction, `Ticket panel posted in ${channel}.`, 'ticket');
      return;
    }
    if (sub === 'close') {
      await askToClose(interaction);
      return;
    }

    const record = ticketOrThrow(interaction);
    if (!isStaff(interaction.member)) throw new UserError('Only staff can change who is in a ticket.');
    const user = interaction.options.getUser('user', true);
    if (sub === 'add') {
      await interaction.channel.permissionOverwrites.edit(user.id, MEMBER_ACCESS_NAMES);
      await ok(interaction, `Added ${user} to this ticket.`, 'join');
      return;
    }
    if (user.id === record.user_id) throw new UserError("You can't remove the person who opened the ticket.");
    await interaction.channel.permissionOverwrites.delete(user.id);
    await ok(interaction, `Removed ${user} from this ticket.`, 'leave');
  },
};

export default {
  name: 'Tickets',
  slot: 'ticket',
  module: 'tickets',
  commands: [ticket],
  components: {
    async ticket(interaction, [action]) {
      if (action === 'open') await openTicket(interaction);
      else if (action === 'close') await askToClose(interaction);
      else if (action === 'confirm') await closeTicket(interaction);
      else if (action === 'cancel') await interaction.update({ embeds: [note(theme(interaction.guildId), 'unlock', 'The ticket stays open.')], components: [] });
    },
  },

  register(client) {
    client.on(Events.ChannelDelete, (channel) => sql('DELETE FROM tickets WHERE channel_id = ?').run(channel.id));
  },
};
