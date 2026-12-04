// Visual embed builder: validation, Discord message construction, reusable templates, and sent message editing.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  DiscordAPIError,
  EmbedBuilder,
  PermissionFlagsBits as P,
} from 'discord.js';
import { sql } from '../db.js';
import { theme } from '../theme.js';
import { ID_RE, UserError } from '../util.js';

export const MAX_TEMPLATES = 25;
export const MAX_SENT_EMBEDS = 50;
const MAX_EMBED_CHARS = 6000;
const HEX_RE = /^#[0-9a-f]{6}$/i;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function cleanString(value, label, { max, required = false } = {}) {
  if (value === null || value === undefined) {
    if (required) throw new UserError(`${label} cannot be empty.`);
    return '';
  }
  if (typeof value !== 'string') throw new UserError(`${label} must be text.`);
  if (required && value.trim().length === 0) throw new UserError(`${label} cannot be empty.`);
  if (max !== undefined && value.length > max) throw new UserError(`${label} must be ${max} characters or fewer.`);
  return value;
}

function cleanUrl(value, label, { required = false } = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new UserError(`${label} must be a link starting with http:// or https://.`);
    return '';
  }
  if (typeof value !== 'string') throw new UserError(`${label} must be a link starting with http:// or https://.`);
  const trimmed = value.trim();
  if (trimmed === '') {
    if (required) throw new UserError(`${label} must be a link starting with http:// or https://.`);
    return '';
  }
  if (trimmed.length > 2048 || /[\s<>"]/.test(trimmed)) {
    throw new UserError(`${label} must be a valid link starting with http:// or https://.`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UserError(`${label} must be a valid link starting with http:// or https://.`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw new UserError(`${label} must start with http:// or https://.`);
  }
  return trimmed;
}

function cleanColor(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !HEX_RE.test(value.trim())) {
    throw new UserError('Embed color must be a hex color like #8fd14f.');
  }
  return value.trim().toLowerCase();
}

export function validateEmbedPayload(input) {
  if (!isObject(input)) throw new UserError('Embed payload must be an object.');

  const content = cleanString(input.content, 'Message content', { max: 2000 });

  if (input.embed !== undefined && input.embed !== null && !isObject(input.embed)) {
    throw new UserError('Embed data must be an object.');
  }
  const rawEmbed = input.embed ?? {};

  const title = cleanString(rawEmbed.title, 'Embed title', { max: 256 });
  const url = cleanUrl(rawEmbed.url, 'Title URL');
  const description = cleanString(rawEmbed.description, 'Embed description', { max: 4096 });
  const color = cleanColor(rawEmbed.color);
  const authorName = cleanString(rawEmbed.authorName, 'Author name', { max: 256 });
  const authorIcon = cleanUrl(rawEmbed.authorIcon, 'Author icon URL');
  const footerText = cleanString(rawEmbed.footerText, 'Footer text', { max: 2048 });
  const footerIcon = cleanUrl(rawEmbed.footerIcon, 'Footer icon URL');
  const thumbnail = cleanUrl(rawEmbed.thumbnail, 'Thumbnail URL');
  const image = cleanUrl(rawEmbed.image, 'Image URL');
  const timestamp = Boolean(rawEmbed.timestamp);

  let fields = [];
  if (rawEmbed.fields !== undefined && rawEmbed.fields !== null) {
    if (!Array.isArray(rawEmbed.fields)) throw new UserError('Embed fields must be a list.');
    if (rawEmbed.fields.length > 25) throw new UserError('An embed can have at most 25 fields.');
    fields = rawEmbed.fields.map((f, i) => {
      if (!isObject(f)) throw new UserError(`Field ${i + 1} must be an object.`);
      return {
        name: cleanString(f.name, `Field ${i + 1} name`, { max: 256, required: true }),
        value: cleanString(f.value, `Field ${i + 1} value`, { max: 1024, required: true }),
        inline: Boolean(f.inline),
      };
    });
  }

  let buttons = [];
  if (input.buttons !== undefined && input.buttons !== null) {
    if (!Array.isArray(input.buttons)) throw new UserError('Buttons must be a list.');
    if (input.buttons.length > 5) throw new UserError('A message can have at most 5 link buttons.');
    buttons = input.buttons.map((b, i) => {
      if (!isObject(b)) throw new UserError(`Button ${i + 1} must be an object.`);
      return {
        label: cleanString(b.label, `Button ${i + 1} label`, { max: 80, required: true }),
        url: cleanUrl(b.url, `Button ${i + 1} URL`, { required: true }),
      };
    });
  }

  const hasContent = content.trim().length > 0;
  const hasEmbed = Boolean(title.trim() || description.trim() || fields.length > 0 || image);
  if (!hasContent && !hasEmbed) {
    throw new UserError('Add message text or embed content (a title, description, field or image) before saving or sending.');
  }

  const totalChars =
    title.length +
    description.length +
    authorName.length +
    footerText.length +
    fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0);

  if (totalChars > MAX_EMBED_CHARS) {
    throw new UserError(`Embed text exceeds Discord's ${MAX_EMBED_CHARS}-character limit (${totalChars} characters).`);
  }

  return {
    content,
    embed: {
      title,
      url,
      description,
      color,
      authorName,
      authorIcon,
      footerText,
      footerIcon,
      thumbnail,
      image,
      timestamp,
      fields,
    },
    buttons,
  };
}

function hasAnyEmbedVisual(e) {
  return Boolean(
    e.title.trim() ||
    e.description.trim() ||
    e.fields.length > 0 ||
    e.image ||
    e.thumbnail ||
    e.authorName.trim() ||
    e.footerText.trim(),
  );
}

export function buildDiscordMessage(guildId, payload) {
  const clean = validateEmbedPayload(payload);
  const t = theme(guildId);
  const e = clean.embed;

  const embeds = [];
  if (hasAnyEmbedVisual(e)) {
    const colorInt = e.color ? Number.parseInt(e.color.slice(1), 16) : t.colors.primary;
    const builder = new EmbedBuilder().setColor(colorInt);
    if (e.title.trim()) {
      builder.setTitle(e.title);
      if (e.url) builder.setURL(e.url);
    }
    if (e.description.trim()) builder.setDescription(e.description);
    if (e.authorName.trim()) {
      builder.setAuthor({ name: e.authorName, ...(e.authorIcon ? { iconURL: e.authorIcon } : {}) });
    }
    if (e.footerText.trim()) {
      builder.setFooter({ text: e.footerText, ...(e.footerIcon ? { iconURL: e.footerIcon } : {}) });
    }
    if (e.thumbnail) builder.setThumbnail(e.thumbnail);
    if (e.image) builder.setImage(e.image);
    if (e.timestamp) builder.setTimestamp();
    if (e.fields.length > 0) {
      builder.addFields(e.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline })));
    }
    embeds.push(builder);
  }

  const components = clean.buttons.length > 0
    ? [
      new ActionRowBuilder().addComponents(
        clean.buttons.map((b) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label).setURL(b.url)),
      ),
    ]
    : [];

  return {
    content: clean.content,
    embeds,
    components,
    allowedMentions: { parse: ['users', 'roles'] },
  };
}

// ---- Templates ------------------------------------------------------------------------------

function parsePayloadJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function listTemplates(guildId) {
  const rows = sql(
    'SELECT id, name, payload, updated_at FROM embed_templates WHERE guild_id = ? ORDER BY updated_at DESC, id DESC',
  ).all(guildId);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    payload: parsePayloadJson(row.payload),
    updatedAt: row.updated_at,
  }));
}

export function saveTemplate(guildId, { id = null, name, payload } = {}) {
  const cleanName = cleanString(name, 'Template name', { max: 80, required: true }).trim();
  const cleanPayload = validateEmbedPayload(payload);
  const now = Date.now();
  const json = JSON.stringify(cleanPayload);

  if (id !== null && id !== undefined && id !== '') {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) throw new UserError('Invalid template ID.');
    const existing = sql('SELECT id FROM embed_templates WHERE id = ? AND guild_id = ?').get(numId, guildId);
    if (!existing) throw new UserError('That template no longer exists.');
    sql('UPDATE embed_templates SET name = ?, payload = ?, updated_at = ? WHERE id = ? AND guild_id = ?').run(
      cleanName,
      json,
      now,
      numId,
      guildId,
    );
    return { id: numId, name: cleanName, payload: cleanPayload, updatedAt: now };
  }

  const { count } = sql('SELECT COUNT(*) AS count FROM embed_templates WHERE guild_id = ?').get(guildId);
  if (count >= MAX_TEMPLATES) {
    throw new UserError(`You can save up to ${MAX_TEMPLATES} embed templates per server. Delete one before creating another.`);
  }

  const res = sql('INSERT INTO embed_templates (guild_id, name, payload, updated_at) VALUES (?, ?, ?, ?)').run(
    guildId,
    cleanName,
    json,
    now,
  );
  return { id: Number(res.lastInsertRowid), name: cleanName, payload: cleanPayload, updatedAt: now };
}

export function deleteTemplate(guildId, id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) throw new UserError('Invalid template ID.');
  const res = sql('DELETE FROM embed_templates WHERE id = ? AND guild_id = ?').run(numId, guildId);
  if (res.changes === 0) throw new UserError('That template no longer exists.');
  return { deleted: true, id: numId };
}

// ---- Sent embeds ----------------------------------------------------------------------------

export function listSentEmbeds(guildId) {
  const rows = sql(
    'SELECT id, channel_id, message_id, label, payload, sent_at FROM sent_embeds WHERE guild_id = ? ORDER BY sent_at DESC, id DESC LIMIT ?',
  ).all(guildId, MAX_SENT_EMBEDS);
  return rows.map((row) => ({
    id: row.id,
    channelId: row.channel_id,
    messageId: row.message_id,
    label: row.label,
    payload: parsePayloadJson(row.payload),
    sentAt: row.sent_at,
  }));
}

function getTargetChannel(guild, channelId, missingMessage) {
  if (typeof channelId !== 'string' || !ID_RE.test(channelId)) {
    throw new UserError(missingMessage);
  }
  const channel = guild.channels.cache.get(channelId);
  if (!channel?.isTextBased?.()) throw new UserError(missingMessage);
  return channel;
}

function checkChannelPerms(guild, channel, { needsEmbed = false, sending = true } = {}) {
  const me = guild.members?.me;
  const perms = me && channel.permissionsFor?.(me);
  if (!perms) return;
  if (!perms.has(P.ViewChannel)) {
    throw new UserError(`I can't see #${channel.name}. Check my View Channel permission there.`);
  }
  if (sending && !perms.has(P.SendMessages)) {
    throw new UserError(`I can't post in #${channel.name}. Check my Send Messages permission there.`);
  }
  if (needsEmbed && !perms.has(P.EmbedLinks)) {
    throw new UserError(`I need the Embed Links permission in #${channel.name} to post embeds there.`);
  }
}

export async function sendEmbed(guild, channelId, payload, label = '') {
  const channel = getTargetChannel(guild, channelId, 'Pick a text channel to send this message to.');
  const cleanPayload = validateEmbedPayload(payload);
  const messagePayload = buildDiscordMessage(guild.id, cleanPayload);
  checkChannelPerms(guild, channel, { needsEmbed: messagePayload.embeds.length > 0, sending: true });

  let sent;
  try {
    sent = await channel.send(messagePayload);
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === 50013) {
      throw new UserError(`I can't post in #${channel.name}. Check my permissions there.`);
    }
    if (error instanceof DiscordAPIError && error.code === 50001) {
      throw new UserError(`I can't see #${channel.name}.`);
    }
    if (error instanceof DiscordAPIError && error.code === 50035) {
      throw new UserError('Discord rejected the embed. Check image URLs, link URLs, and field lengths.');
    }
    throw error;
  }

  const fallbackLabel =
    cleanPayload.embed.title.trim() ||
    cleanPayload.content.trim() ||
    `#${channel.name}`;
  const cleanLabel = (String(label ?? '').trim() || fallbackLabel).slice(0, 80);
  const sentAt = Date.now();

  const res = sql(
    'INSERT INTO sent_embeds (guild_id, channel_id, message_id, label, payload, sent_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(guild.id, channel.id, sent.id, cleanLabel, JSON.stringify(cleanPayload), sentAt);

  sql(
    `DELETE FROM sent_embeds
     WHERE guild_id = ?
       AND id NOT IN (
         SELECT id FROM sent_embeds WHERE guild_id = ? ORDER BY id DESC LIMIT ?
       )`,
  ).run(guild.id, guild.id, MAX_SENT_EMBEDS);

  return {
    id: Number(res.lastInsertRowid),
    channelId: channel.id,
    messageId: sent.id,
    label: cleanLabel,
    payload: cleanPayload,
    sentAt,
  };
}

export async function editSentEmbed(guild, { channelId, messageId } = {}, payload) {
  const channel = getTargetChannel(guild, channelId, 'That channel no longer exists.');
  if (typeof messageId !== 'string' || !messageId.trim()) {
    throw new UserError('Pick a sent message to update.');
  }
  const cleanPayload = validateEmbedPayload(payload);
  const messagePayload = buildDiscordMessage(guild.id, cleanPayload);
  checkChannelPerms(guild, channel, { needsEmbed: messagePayload.embeds.length > 0, sending: false });

  const existing = await channel.messages.fetch(messageId.trim()).catch(() => null);
  if (!existing) {
    throw new UserError('That message could not be found. It may have been deleted.');
  }

  const botId = guild.client?.user?.id ?? guild.members?.me?.id;
  if (botId && existing.author?.id !== botId) {
    throw new UserError('I can only edit messages that I sent.');
  }

  try {
    await existing.edit(messagePayload);
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === 50013) {
      throw new UserError(`I can't edit messages in #${channel.name}. Check my permissions there.`);
    }
    if (error instanceof DiscordAPIError && error.code === 50035) {
      throw new UserError('Discord rejected the updated embed. Check image URLs, link URLs, and field lengths.');
    }
    throw error;
  }

  const sentAt = Date.now();
  const updated = sql(
    'UPDATE sent_embeds SET payload = ?, sent_at = ? WHERE guild_id = ? AND channel_id = ? AND message_id = ?',
  ).run(JSON.stringify(cleanPayload), sentAt, guild.id, channel.id, existing.id);

  return {
    channelId: channel.id,
    messageId: existing.id,
    payload: cleanPayload,
    updated: updated.changes > 0,
    sentAt,
  };
}

export default {
  name: 'Embed builder',
  slot: 'info',
  module: null,
  commands: [],
};
