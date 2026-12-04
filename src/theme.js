// Resolves colors, emojis and branding, and builds embeds with them.
// Order of precedence: server appearance (dashboard) > bot settings (dashboard) > config.js.
import { EmbedBuilder, MessageFlags } from 'discord.js';
import config from '../config.js';
import { getBot, getGuild } from './settings.js';
import { SLOTS } from './emojis.js';

export const TONES = ['primary', 'success', 'error', 'warning', 'info'];

export function brand() {
  const b = getBot().brand;
  return {
    name: b.name || config.brand.name,
    footer: b.footer || config.brand.footer,
    website: b.website || config.brand.website,
    support: b.support || config.brand.support,
  };
}

// Theme colors as #rrggbb strings.
export function palette(guildId) {
  const bot = getBot().colors;
  const own = guildId ? getGuild(guildId).appearance.colors : {};
  return Object.fromEntries(TONES.map((tone) => [tone, own[tone] || bot[tone] || config.colors[tone]]));
}

export function emojiFor(guildId, slot) {
  const own = guildId ? getGuild(guildId).appearance.emojis[slot] : '';
  return own || getBot().emojis[slot] || SLOTS[slot]?.unicode || '';
}

export function theme(guildId) {
  const hex = palette(guildId);
  return {
    colors: Object.fromEntries(TONES.map((tone) => [tone, Number.parseInt(hex[tone].slice(1), 16)])),
    e: (slot) => emojiFor(guildId, slot),
    brand: brand(),
  };
}

// Builds an embed in the theme. `footer: true` adds the brand footer.
export function embed(t, { tone = 'primary', title, text, fields, footer, thumbnail, image, author, url } = {}) {
  const e = new EmbedBuilder().setColor(t.colors[tone]);
  if (title) e.setTitle(title);
  if (url) e.setURL(url);
  if (text) e.setDescription(text);
  if (fields?.length) e.addFields(fields);
  if (thumbnail) e.setThumbnail(thumbnail);
  if (image) e.setImage(image);
  if (author) e.setAuthor(author);
  if (footer) e.setFooter({ text: t.brand.footer });
  return e;
}

// One-line status embed: "<emoji> text".
export const note = (t, slot, text, tone = 'primary') => embed(t, { tone, text: `${t.e(slot)} ${text}` });

// Replies whether or not the interaction was deferred or already answered.
export function reply(interaction, payload) {
  if (interaction.deferred && !interaction.replied) {
    const { flags, ...rest } = payload; // ephemerality is fixed by the defer
    return interaction.editReply(rest);
  }
  if (interaction.replied) return interaction.followUp(payload);
  return interaction.reply(payload);
}

export const ok = (interaction, text, slot = 'success') =>
  reply(interaction, { embeds: [note(theme(interaction.guildId), slot, text, 'success')] });

export const fail = (interaction, text) =>
  reply(interaction, { embeds: [note(theme(interaction.guildId), 'error', text, 'error')], flags: MessageFlags.Ephemeral });
