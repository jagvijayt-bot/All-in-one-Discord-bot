// Support tickets: multi-category panels, intake modals, staff claiming, SQLite transcripts, and CSAT ratings.
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  DiscordAPIError,
  EmbedBuilder,
  Events,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { sql } from '../db.js';
import { getGuild, patchGuild } from '../settings.js';
import { embed, note, ok, theme } from '../theme.js';
import { formatTranscriptText, recordRating, saveTranscript, serializeMessages } from '../ticket-store.js';
import { dashboardUrl, fill, formatDuration, memberVars, truncate, UserError } from '../util.js';

const MEMBER_ACCESS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
const MEMBER_ACCESS_NAMES = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true };

const BUTTON_STYLES = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};

const ticketFor = (channelId) => sql('SELECT * FROM tickets WHERE channel_id = ?').get(channelId);

function ticketOrThrow(interaction) {
  const ticket = ticketFor(interaction.channelId);
  if (!ticket) throw new UserError('Use this inside a ticket channel.');
  return ticket;
}

function parseAnswersJson(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function staffRolesFor(guildId, categoryName = null) {
  const settings = getGuild(guildId).tickets;
  const roles = new Set(settings.supportRoles ?? []);
  if (categoryName) {
    for (const panel of settings.panels ?? []) {
      for (const type of panel.types ?? []) {
        if (type.label === categoryName) {
          for (const roleId of type.supportRoles ?? []) roles.add(roleId);
        }
      }
    }
  }
  return roles;
}

function isStaff(member, ticket = null) {
  if (!member) return false;
  if (member.permissions?.has?.(P.ManageChannels)) return true;
  const roles = staffRolesFor(member.guild.id, ticket?.category_name ?? null);
  return Boolean(member.roles?.cache?.some?.((r) => roles.has(r.id)));
}

function button(id, label, slot, style, t) {
  const btn = new ButtonBuilder().setCustomId(`ticket:${id}`).setLabel(label).setStyle(style);
  const emoji = t.e(slot);
  if (emoji) btn.setEmoji(emoji);
  return btn;
}

function ticketControlsRow(t, claimedBy) {
  return new ActionRowBuilder().addComponents(
    claimedBy
      ? button('unclaim', 'Unclaim', 'unlock', ButtonStyle.Secondary, t)
      : button('claim', 'Claim', 'user', ButtonStyle.Secondary, t),
    button('close', 'Close ticket', 'lock', ButtonStyle.Danger, t),
  );
}

function slugify(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function rawEmbedData(item) {
  if (!item) return null;
  if (typeof item.toJSON === 'function') return item.toJSON();
  return item.data ?? item;
}

// Builds the embed and interactive component row (buttons or select dropdown) for a ticket panel.
export function buildPanelPayload(guildId, panel, panelIndex = 0) {
  if (!panel || typeof panel !== 'object') {
    throw new UserError('Ticket panel configuration is missing.');
  }
  if (!Number.isInteger(panelIndex) || panelIndex < 0) {
    throw new UserError('Invalid ticket panel index.');
  }
  const types = Array.isArray(panel.types) ? panel.types.slice(0, 5) : [];
  if (!types.length) {
    throw new UserError('Add at least one ticket category to the panel.');
  }
  for (const type of types) {
    if (!type?.label || !String(type.label).trim()) {
      throw new UserError('Every ticket category needs a label.');
    }
  }

  const t = theme(guildId);
  const titleText = String(panel.title || 'Need help?').trim();
  const descriptionText = String(
    panel.description || 'Pick a category below to open a private ticket with our team.',
  ).trim();

  const style = panel.style === 'select' ? 'select' : 'buttons';
  const fields = style === 'buttons'
    ? types
        .filter((type) => type.description && String(type.description).trim())
        .map((type) => ({
          name: truncate(`${type.emoji ? `${type.emoji} ` : ''}${String(type.label).trim()}`, 256),
          value: truncate(String(type.description).trim(), 1024),
          inline: true,
        }))
    : undefined;

  const panelEmbed = embed(t, {
    title: truncate(`${t.e('ticket')} ${titleText}`, 256),
    text: descriptionText ? truncate(descriptionText, 4096) : undefined,
    fields: fields?.length ? fields : undefined,
    footer: true,
  });

  let row;
  if (style === 'select') {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`ticket:select:${panelIndex}`)
      .setPlaceholder('Choose a ticket category…')
      .addOptions(
        types.map((type, typeIndex) => {
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(String(type.label).trim().slice(0, 100))
            .setValue(String(typeIndex));
          if (type.description && String(type.description).trim()) {
            opt.setDescription(String(type.description).trim().slice(0, 100));
          }
          if (type.emoji && String(type.emoji).trim()) {
            opt.setEmoji(String(type.emoji).trim());
          }
          return opt;
        }),
      );
    row = new ActionRowBuilder().addComponents(menu);
  } else {
    const buttons = types.map((type, typeIndex) => {
      const btn = new ButtonBuilder()
        .setCustomId(`ticket:open:${panelIndex}:${typeIndex}`)
        .setLabel(String(type.label).trim().slice(0, 80))
        .setStyle(BUTTON_STYLES[type.buttonStyle] ?? ButtonStyle.Primary);
      if (type.emoji && String(type.emoji).trim()) {
        btn.setEmoji(String(type.emoji).trim());
      }
      return btn;
    });
    row = new ActionRowBuilder().addComponents(buttons);
  }

  return { embeds: [panelEmbed], components: [row] };
}

// Posts a ticket panel or edits its existing message in place. Returns the message ID.
export async function publishTicketPanel(guild, panel, panelIndex = 0) {
  if (!panel?.channel) throw new UserError('Pick a text channel for this ticket panel.');
  const channel = guild.channels.cache.get(panel.channel);
  if (!channel?.isTextBased()) throw new UserError('Pick a text channel for this ticket panel.');

  const payload = buildPanelPayload(guild.id, panel, panelIndex);

  try {
    if (panel.messageId) {
      const existing = await channel.messages.fetch(panel.messageId).catch(() => null);
      if (existing) return (await existing.edit(payload)).id;
    }
    return (await channel.send(payload)).id;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === 50035) {
      throw new UserError('One of the category emojis is not a valid emoji.');
    }
    if (error instanceof DiscordAPIError && error.code === 50013) {
      throw new UserError(`I can't post in #${channel.name}. Check my permissions there.`);
    }
    throw error;
  }
}

// Builds the intake modal shown before creating a ticket when a category defines questions.
export function buildIntakeModal(panelIndex, typeIndex, typeCfg) {
  const questions = Array.isArray(typeCfg?.questions) ? typeCfg.questions.slice(0, 5) : [];
  if (!questions.length) {
    throw new UserError('This ticket category has no intake questions.');
  }

  const label = String(typeCfg?.label || 'Ticket').trim();
  const modal = new ModalBuilder()
    .setCustomId(`ticket:modal:${panelIndex}:${typeIndex}`)
    .setTitle(truncate(`${label} — Details`, 45));

  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    const input = new TextInputBuilder()
      .setCustomId(`q:${i}`)
      .setLabel(truncate(String(q.label || `Question ${i + 1}`).trim(), 45))
      .setStyle(q.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(q.required !== false)
      .setMaxLength(q.long ? 1000 : 250);
    if (q.placeholder && String(q.placeholder).trim()) {
      input.setPlaceholder(truncate(String(q.placeholder).trim(), 100));
    }
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }

  return modal;
}

function resolvePanelType(guildId, panelIndex, typeIndex) {
  if (!Number.isInteger(panelIndex) || !Number.isInteger(typeIndex) || panelIndex < 0 || typeIndex < 0) {
    throw new UserError('This ticket panel is out of date. Ask an admin to publish it again.');
  }
  const panels = getGuild(guildId).tickets.panels ?? [];
  const type = panels[panelIndex]?.types?.[typeIndex];
  if (!type) {
    throw new UserError('This ticket panel is out of date. Ask an admin to publish it again.');
  }
  return type;
}

function checkOpenLimit(guild, user, settings) {
  const live = sql('SELECT channel_id FROM tickets WHERE guild_id = ? AND user_id = ?')
    .all(guild.id, user.id)
    .filter((row) => guild.channels.cache.has(row.channel_id));
  if (live.length >= settings.limit) {
    const links = live.map((row) => `<#${row.channel_id}>`).join(', ');
    throw new UserError(
      settings.limit === 1
        ? `You already have an open ticket: ${links}`
        : `You already have the maximum of ${settings.limit} open tickets: ${links}`,
    );
  }
}

async function createTicketChannel(interaction, { type = null, answers = [] } = {}) {
  const { guild, user } = interaction;
  const settings = getGuild(guild.id).tickets;
  checkOpenLimit(guild, user, settings);

  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  const categoryName = type?.label?.trim() || null;
  const categoryId = type?.category || settings.category;
  const category = categoryId ? guild.channels.cache.get(categoryId) : null;
  const rawSupportRoles = type?.supportRoles?.length ? type.supportRoles : settings.supportRoles;
  const supportRoles = rawSupportRoles.filter((id) => guild.roles.cache.has(id));
  const openingTemplate = type?.message?.trim() ? type.message : settings.message;

  const prefix = categoryName ? slugify(categoryName).slice(0, 30) || 'ticket' : 'ticket';
  const userSlug = slugify(user.username).slice(0, 40) || user.id.slice(-6);
  const channelName = `${prefix}-${userSlug}`.slice(0, 90);

  const channel = await guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: category?.type === ChannelType.GuildCategory ? category.id : null,
    topic: categoryName
      ? `${categoryName} ticket for ${user.username} (${user.id})`
      : `Ticket for ${user.username} (${user.id})`,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
      { id: user.id, allow: MEMBER_ACCESS },
      ...supportRoles.map((id) => ({ id, allow: MEMBER_ACCESS })),
      { id: guild.members.me.id, allow: [...MEMBER_ACCESS, P.ManageChannels] },
    ],
  });

  const cleanAnswers = Array.isArray(answers)
    ? answers.map((a) => ({ question: String(a.question ?? ''), answer: String(a.answer ?? '') }))
    : [];
  const answersJson = cleanAnswers.length ? JSON.stringify(cleanAnswers) : null;

  sql(
    `INSERT INTO tickets (channel_id, guild_id, user_id, created_at, category_name, claimed_by, answers_json, panel_message_id)
     VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)`,
  ).run(channel.id, guild.id, user.id, Date.now(), categoryName, answersJson);

  const t = theme(guild.id);
  const member = interaction.member ?? { id: user.id, user, displayName: user.username, guild };
  const fields = [
    { name: 'Opened by', value: `<@${user.id}>`, inline: true },
    { name: 'Status', value: 'Unclaimed', inline: true },
    ...cleanAnswers.map((a) => ({
      name: truncate(a.question || 'Answer', 256),
      value: truncate(a.answer || '—', 1024),
      inline: false,
    })),
  ];

  const openingMessage = await channel.send({
    content: [`${user}`, ...supportRoles.map((id) => `<@&${id}>`)].join(' '),
    embeds: [
      embed(t, {
        title: `${t.e('ticket')} ${categoryName ? `${categoryName} ticket` : 'Ticket'}`,
        text: fill(openingTemplate, memberVars(member)),
        fields,
      }),
    ],
    components: [ticketControlsRow(t, null)],
  });

  if (openingMessage?.id) {
    sql('UPDATE tickets SET panel_message_id = ? WHERE channel_id = ?').run(openingMessage.id, channel.id);
  }

  await ok(interaction, `Your ticket is open: ${channel}`, 'ticket');
}

async function handlePanelPick(interaction, panelIndex, typeIndex) {
  const type = resolvePanelType(interaction.guildId, panelIndex, typeIndex);
  const settings = getGuild(interaction.guildId).tickets;
  checkOpenLimit(interaction.guild, interaction.user, settings);

  if (type.questions?.length) {
    await interaction.showModal(buildIntakeModal(panelIndex, typeIndex, type));
    return;
  }
  await createTicketChannel(interaction, { type, answers: [] });
}

async function handleModalSubmit(interaction, panelIndex, typeIndex) {
  const type = resolvePanelType(interaction.guildId, panelIndex, typeIndex);
  const answers = (type.questions ?? []).map((q, i) => {
    let value = '';
    try {
      value = interaction.fields.getTextInputValue(`q:${i}`)?.trim() ?? '';
    } catch {
      value = '';
    }
    return { question: q.label, answer: value };
  });
  await createTicketChannel(interaction, { type, answers });
}

async function updateOpeningMessage(channel, ticket, claimedBy) {
  if (!ticket.panel_message_id || !channel?.messages?.fetch) return;
  const msg = await channel.messages.fetch(ticket.panel_message_id).catch(() => null);
  if (!msg?.edit) return;

  const t = theme(ticket.guild_id);
  const existing = rawEmbedData(msg.embeds?.[0]);
  const statusField = claimedBy
    ? { name: 'Claimed by', value: `<@${claimedBy}>`, inline: true }
    : { name: 'Status', value: 'Unclaimed', inline: true };

  let nextEmbed;
  if (existing) {
    const fields = Array.isArray(existing.fields) ? existing.fields.map((f) => ({ ...f })) : [];
    const idx = fields.findIndex((f) => f.name === 'Status' || f.name === 'Claimed by');
    if (idx >= 0) fields[idx] = statusField;
    else fields.push(statusField);
    nextEmbed = EmbedBuilder.from({ ...existing, fields });
  } else {
    const answers = parseAnswersJson(ticket.answers_json);
    nextEmbed = embed(t, {
      title: `${t.e('ticket')} ${ticket.category_name ? `${ticket.category_name} ticket` : 'Ticket'}`,
      fields: [
        { name: 'Opened by', value: `<@${ticket.user_id}>`, inline: true },
        statusField,
        ...answers.map((a) => ({
          name: truncate(a.question || 'Answer', 256),
          value: truncate(a.answer || '—', 1024),
          inline: false,
        })),
      ],
    });
  }

  await msg.edit({ embeds: [nextEmbed], components: [ticketControlsRow(t, claimedBy)] }).catch(() => {});
}

// Staff claims the current ticket. Respects guild claimLock setting.
export async function handleClaim(interaction) {
  const ticket = ticketOrThrow(interaction);
  if (!isStaff(interaction.member, ticket)) {
    throw new UserError('Only staff can claim a ticket.');
  }
  if (ticket.claimed_by === interaction.user.id) {
    throw new UserError('You have already claimed this ticket.');
  }
  const settings = getGuild(interaction.guildId).tickets;
  const isManager = Boolean(interaction.member?.permissions?.has?.(P.ManageChannels));
  if (ticket.claimed_by && settings.claimLock && !isManager) {
    throw new UserError(`This ticket is already claimed by <@${ticket.claimed_by}>.`);
  }

  sql('UPDATE tickets SET claimed_by = ? WHERE channel_id = ?').run(interaction.user.id, ticket.channel_id);
  await updateOpeningMessage(interaction.channel, ticket, interaction.user.id);
  await ok(interaction, `Ticket claimed by ${interaction.user}.`, 'user');
}

// Releases the current ticket claim. Respects claimLock (claimer or ManageChannels when locked).
export async function handleUnclaim(interaction) {
  const ticket = ticketOrThrow(interaction);
  if (!isStaff(interaction.member, ticket)) {
    throw new UserError('Only staff can unclaim a ticket.');
  }
  if (!ticket.claimed_by) {
    throw new UserError('This ticket is not currently claimed.');
  }
  const settings = getGuild(interaction.guildId).tickets;
  const isManager = Boolean(interaction.member?.permissions?.has?.(P.ManageChannels));
  if (ticket.claimed_by !== interaction.user.id && settings.claimLock && !isManager) {
    throw new UserError(`Only <@${ticket.claimed_by}> or someone with Manage Channels can unclaim this ticket.`);
  }

  sql('UPDATE tickets SET claimed_by = NULL WHERE channel_id = ?').run(ticket.channel_id);
  await updateOpeningMessage(interaction.channel, ticket, null);
  await ok(interaction, `Ticket unclaimed by ${interaction.user}.`, 'unlock');
}

// Handles DM (or in-server) CSAT rating button clicks: ticket:rate:<transcriptId>:<score>.
export async function handleRating(interaction, transcriptId, score) {
  const result = recordRating(transcriptId, interaction.user.id, score);
  const t = theme(result.guildId);
  const thanks = embed(t, {
    tone: 'success',
    title: `${t.e('star')} Feedback recorded`,
    text: `Thanks for rating your support **${result.rating}/5** ⭐`,
    footer: true,
  });
  await interaction.update({ embeds: [thanks], components: [] });
}

function checkCanClose(interaction) {
  const ticket = ticketOrThrow(interaction);
  if (ticket.user_id !== interaction.user.id && !isStaff(interaction.member, ticket)) {
    throw new UserError('Only the person who opened the ticket or staff can close it.');
  }
  return ticket;
}

async function askToClose(interaction) {
  checkCanClose(interaction);
  const t = theme(interaction.guildId);
  await interaction.reply({
    embeds: [note(t, 'warning', 'Close this ticket? The channel will be deleted and a transcript will be saved.', 'warning')],
    components: [new ActionRowBuilder().addComponents(
      button('confirm', 'Close', 'lock', ButtonStyle.Danger, t),
      button('cancel', 'Keep open', 'unlock', ButtonStyle.Secondary, t),
    )],
    flags: MessageFlags.Ephemeral,
  });
}

// Fetches up to 500 messages from a ticket channel, oldest first.
async function fetchTicketMessages(channel) {
  const collected = [];
  let before;
  for (let page = 0; page < 5; page += 1) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch?.size) break;
    collected.push(...batch.values());
    before = typeof batch.last === 'function' ? batch.last()?.id : collected.at(-1)?.id;
    if (batch.size < 100) break;
  }
  return collected.reverse();
}

async function resolveUserAndTarget(guild, client, userId) {
  if (!userId) return { name: null, dmTarget: null };
  let member = guild.members?.cache?.get?.(userId) ?? null;
  if (!member && typeof guild.members?.fetch === 'function') {
    member = await guild.members.fetch(userId).catch(() => null);
  }
  if (member) {
    return {
      name: member.user?.username ?? member.displayName ?? userId,
      dmTarget: member.user ?? member,
    };
  }
  let user = client?.users?.cache?.get?.(userId) ?? null;
  if (!user && typeof client?.users?.fetch === 'function') {
    user = await client.users.fetch(userId).catch(() => null);
  }
  return {
    name: user?.username ?? userId,
    dmTarget: user ?? null,
  };
}

async function closeTicket(interaction) {
  const ticket = checkCanClose(interaction);
  const { guild, channel, client } = interaction;
  const settings = getGuild(guild.id).tickets;
  const t = theme(guild.id);
  await interaction.update({ embeds: [note(t, 'loading', 'Closing the ticket…')], components: [] });

  const rawMessages = await fetchTicketMessages(channel).catch(() => []);
  const serialized = serializeMessages(rawMessages);
  const closedAt = Date.now();
  const answers = parseAnswersJson(ticket.answers_json);

  const opener = await resolveUserAndTarget(guild, client, ticket.user_id);
  const claimer = ticket.claimed_by ? await resolveUserAndTarget(guild, client, ticket.claimed_by) : { name: null };

  const saved = saveTranscript({
    guildId: guild.id,
    channelId: channel.id,
    channelName: channel.name,
    categoryName: ticket.category_name ?? null,
    userId: ticket.user_id,
    username: opener.name || ticket.user_id,
    claimedBy: ticket.claimed_by ?? null,
    claimedByName: claimer.name,
    closedBy: interaction.user.id,
    closedByName: interaction.user.username,
    openedAt: ticket.created_at,
    closedAt,
    answers,
    messages: serialized,
  });

  const log = settings.logChannel ? guild.channels.cache.get(settings.logChannel) : null;
  if (log?.isTextBased?.()) {
    const text = formatTranscriptText(saved);
    const fields = [
      { name: 'Opened by', value: `<@${ticket.user_id}>`, inline: true },
      ...(ticket.category_name ? [{ name: 'Category', value: ticket.category_name, inline: true }] : []),
      { name: 'Claimed by', value: ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Unclaimed', inline: true },
      { name: 'Closed by', value: `${interaction.user}`, inline: true },
      { name: 'Duration', value: formatDuration(Math.max(0, closedAt - ticket.created_at)), inline: true },
      { name: 'Messages', value: String(serialized.length), inline: true },
    ];
    const dashBase = dashboardUrl();
    const components = dashBase
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel('View transcript')
              .setURL(`${dashBase}/servers/${guild.id}/tickets?transcript=${saved.id}`),
          ),
        ]
      : [];

    await log.send({
      embeds: [
        embed(t, {
          title: `${t.e('ticket')} Ticket closed · ${channel.name}`,
          fields,
        }).setTimestamp(closedAt),
      ],
      files: [new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: `${channel.name}.txt` })],
      components,
      allowedMentions: { parse: [] },
    }).catch((error) => console.warn(`[tickets] Could not post transcript in ${guild.id}: ${error.message}`));
  }

  sql('DELETE FROM tickets WHERE channel_id = ?').run(channel.id);
  await channel.send({
    embeds: [note(t, 'lock', `Ticket closed by ${interaction.user}. This channel will be deleted in 5 seconds.`)],
  }).catch(() => {});

  const timer = setTimeout(() => channel.delete(`Ticket closed by ${interaction.user.username}`).catch(() => {}), 5_000);
  timer.unref?.();

  if (settings.ratings && opener.dmTarget?.send) {
    const ratingEmbed = embed(t, {
      title: `${t.e('star')} How was your support?`,
      text: [
        `Your${ticket.category_name ? ` **${ticket.category_name}**` : ''} ticket **#${channel.name}** in **${guild.name}** has been closed.`,
        'Tap a button below to rate your experience from 1 to 5.',
      ].join('\n'),
      footer: true,
    });
    const ratingRow = new ActionRowBuilder().addComponents(
      [1, 2, 3, 4, 5].map((n) =>
        new ButtonBuilder()
          .setCustomId(`ticket:rate:${saved.id}:${n}`)
          .setLabel(`⭐ ${n}`)
          .setStyle(ButtonStyle.Secondary),
      ),
    );
    await opener.dmTarget.send({ embeds: [ratingEmbed], components: [ratingRow] }).catch(() => {});
  }
}

function findSavedPanel(panels, query) {
  const trimmed = String(query ?? '').trim();
  if (!trimmed || !panels.length) return null;
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (panels[num]) return { panel: panels[num], index: num };
    if (num >= 1 && panels[num - 1]) return { panel: panels[num - 1], index: num - 1 };
    return null;
  }
  const lower = trimmed.toLowerCase();
  const exactIdx = panels.findIndex((p) => String(p.title ?? '').trim().toLowerCase() === lower);
  if (exactIdx >= 0) return { panel: panels[exactIdx], index: exactIdx };
  const partialIdx = panels.findIndex((p) => String(p.title ?? '').toLowerCase().includes(lower));
  if (partialIdx >= 0) return { panel: panels[partialIdx], index: partialIdx };
  return null;
}

const ticket = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Support tickets')
    .addSubcommand((s) => s.setName('panel').setDescription('Post a ticket panel or publish a saved dashboard panel')
      .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (default: here)').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('title').setDescription('Panel title').setMaxLength(256))
      .addStringOption((o) => o.setName('text').setDescription('Panel text').setMaxLength(2000))
      .addStringOption((o) => o.setName('panel').setDescription('Saved dashboard panel index or title').setMaxLength(256)))
    .addSubcommand((s) => s.setName('close').setDescription('Close this ticket'))
    .addSubcommand((s) => s.setName('claim').setDescription('Claim this ticket as staff'))
    .addSubcommand((s) => s.setName('unclaim').setDescription('Release your claim on this ticket'))
    .addSubcommand((s) => s.setName('add').setDescription('Add someone to this ticket')
      .addUserOption((o) => o.setName('user').setDescription('Who to add').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove someone from this ticket')
      .addUserOption((o) => o.setName('user').setDescription('Who to remove').setRequired(true))),
  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    const t = theme(interaction.guildId);

    if (sub === 'panel') {
      if (!interaction.memberPermissions.has(P.ManageGuild)) {
        throw new UserError('You need the Manage Server permission to post a ticket panel.');
      }
      const panelQuery = interaction.options.getString('panel');
      if (panelQuery) {
        const panels = getGuild(interaction.guildId).tickets.panels ?? [];
        const match = findSavedPanel(panels, panelQuery);
        if (!match) {
          throw new UserError('No saved ticket panel matched that index or title.');
        }
        const overrideChannel = interaction.options.getChannel('channel');
        const targetChannelId = overrideChannel?.id ?? match.panel.channel ?? interaction.channelId;
        const messageId = await publishTicketPanel(
          interaction.guild,
          { ...match.panel, channel: targetChannelId },
          match.index,
        );
        const nextPanels = panels.map((p, i) =>
          (i === match.index ? { ...p, channel: targetChannelId, messageId } : p),
        );
        patchGuild(interaction.guildId, { tickets: { panels: nextPanels } });
        await ok(interaction, `Ticket panel posted in <#${targetChannelId}>.`, 'ticket');
        return;
      }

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
    if (sub === 'claim') {
      await handleClaim(interaction);
      return;
    }
    if (sub === 'unclaim') {
      await handleUnclaim(interaction);
      return;
    }

    const record = ticketOrThrow(interaction);
    if (!isStaff(interaction.member, record)) throw new UserError('Only staff can change who is in a ticket.');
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

async function onComponent(interaction, args) {
  const [action, arg1, arg2] = args;
  if (action === 'rate') {
    await handleRating(interaction, arg1, arg2);
    return;
  }
  if (!interaction.guildId || !interaction.guild) return;

  if (action === 'open') {
    if (arg1 !== undefined && arg2 !== undefined) {
      await handlePanelPick(interaction, Number(arg1), Number(arg2));
    } else {
      await createTicketChannel(interaction);
    }
  } else if (action === 'select') {
    const selected = interaction.values?.[0];
    if (selected === undefined) throw new UserError('Pick a ticket category.');
    await handlePanelPick(interaction, Number(arg1), Number(selected));
  } else if (action === 'modal') {
    await handleModalSubmit(interaction, Number(arg1), Number(arg2));
  } else if (action === 'claim') {
    await handleClaim(interaction);
  } else if (action === 'unclaim') {
    await handleUnclaim(interaction);
  } else if (action === 'close') {
    await askToClose(interaction);
  } else if (action === 'confirm') {
    await closeTicket(interaction);
  } else if (action === 'cancel') {
    await interaction.update({
      embeds: [note(theme(interaction.guildId), 'unlock', 'The ticket stays open.')],
      components: [],
    });
  }
}

export default {
  name: 'Tickets',
  slot: 'ticket',
  module: 'tickets',
  allowDMComponents: ['ticket'],
  commands: [ticket],
  components: { ticket: onComponent },

  register(client) {
    client.on(Events.ChannelDelete, (channel) => sql('DELETE FROM tickets WHERE channel_id = ?').run(channel.id));
  },
};
