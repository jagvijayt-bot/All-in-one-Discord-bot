// Starboard: highlights messages that collect enough star reactions in a dedicated channel.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, PermissionFlagsBits as P } from 'discord.js';
import { sql } from '../db.js';
import { getGuild, moduleOn } from '../settings.js';
import { embed, theme } from '../theme.js';
import { truncate } from '../util.js';

const DEFAULT_EMOJI = '⭐';
const CUSTOM_EMOJI_RE = /^<a?:\w{2,32}:(\d{17,20})>$/;
const IMAGE_URL_RE = /\.(png|jpe?g|gif|webp)(\?.*)?$/i;

const stripVariationSelectors = (value) => String(value).replace(/\uFE0F/g, '');

// Serializes updates per source message so simultaneous reactions never double-post.
const inFlight = new Map();
function serialize(key, job) {
  const result = (inFlight.get(key) ?? Promise.resolve()).then(job);
  const tail = result.catch(() => {});
  inFlight.set(key, tail);
  tail.then(() => {
    if (inFlight.get(key) === tail) inFlight.delete(key);
  });
  return result;
}

// Matches a Discord reaction emoji object against the configured starboard emoji
// (default '⭐', any unicode emoji, or a custom <:name:id> / <a:name:id>).
export function emojiMatches(reactionEmoji, configuredEmoji) {
  if (!reactionEmoji) return false;
  const target = String(configuredEmoji ?? '').trim() || DEFAULT_EMOJI;
  const custom = CUSTOM_EMOJI_RE.exec(target);
  if (custom) return Boolean(reactionEmoji.id && reactionEmoji.id === custom[1]);
  if (reactionEmoji.id) return false;
  return Boolean(reactionEmoji.name) && stripVariationSelectors(reactionEmoji.name) === stripVariationSelectors(target);
}

async function fetchReactionUsers(reaction) {
  const users = new Map();
  if (!reaction?.users) return users;
  if (typeof reaction.users.fetch !== 'function') {
    const source = reaction.users.cache ?? reaction.users;
    const list = typeof source?.values === 'function' ? [...source.values()] : Array.isArray(source) ? source : [];
    for (const user of list) if (user?.id) users.set(user.id, user);
    return users;
  }

  let after;
  for (let page = 0; page < 10; page += 1) {
    const batch = await reaction.users.fetch(after ? { limit: 100, after } : { limit: 100 }).catch(() => null);
    if (!batch) break;
    const list = typeof batch.values === 'function' ? [...batch.values()] : Array.isArray(batch) ? batch : [];
    let added = 0;
    let lastId = null;
    for (const user of list) {
      if (!user?.id) continue;
      if (!users.has(user.id)) added += 1;
      users.set(user.id, user);
      lastId = user.id;
    }
    if (list.length < 100 || added === 0 || !lastId) break;
    after = lastId;
  }
  return users;
}

// Counts valid star reactions: excludes bots, and excludes the message author unless selfStar is on.
export async function countValidStars(reaction, message, settings) {
  if (!reaction) return 0;
  const users = await fetchReactionUsers(reaction);
  const authorId = message?.author?.id;
  let count = 0;
  for (const user of users.values()) {
    if (user.bot) continue;
    if (!settings?.selfStar && authorId && user.id === authorId) continue;
    count += 1;
  }
  return count;
}

function firstImageUrl(message) {
  const raw = message?.attachments;
  const attachments = typeof raw?.values === 'function' ? [...raw.values()] : Array.isArray(raw) ? raw : [];
  for (const att of attachments) {
    if (!att?.url) continue;
    if (att.contentType?.startsWith('image/') || IMAGE_URL_RE.test(att.url)) return att.url;
  }
  const embedded = message?.embeds?.find?.((item) => item?.image?.url || item?.thumbnail?.url);
  return embedded?.image?.url ?? embedded?.thumbnail?.url ?? null;
}

function canPost(channel) {
  if (!channel?.permissionsFor || !channel.guild?.members?.me) return true;
  return channel.permissionsFor(channel.guild.members.me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks]) ?? false;
}

async function resolveStarChannel(guild, channelId) {
  if (!guild?.channels || !channelId) return null;
  const channel = guild.channels.cache?.get?.(channelId)
    ?? (typeof guild.channels.fetch === 'function' ? await guild.channels.fetch(channelId).catch(() => null) : null);
  if (!channel) return null;
  if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) return null;
  if (typeof channel.send !== 'function') return null;
  return channel;
}

async function deleteStarMessage(starChannel, messageId) {
  if (!starChannel?.messages || !messageId) return;
  if (typeof starChannel.messages.delete === 'function') {
    await starChannel.messages.delete(messageId).catch(() => {});
  } else if (typeof starChannel.messages.fetch === 'function') {
    const existing = await starChannel.messages.fetch(messageId).catch(() => null);
    await existing?.delete?.().catch(() => {});
  }
}

export function buildStarboardPayload(message, count, settings) {
  const guildId = message.guildId ?? message.guild?.id;
  const starEmoji = String(settings?.emoji ?? '').trim() || DEFAULT_EMOJI;
  const t = theme(guildId);
  const authorName = message.member?.displayName ?? message.author?.displayName ?? message.author?.username ?? 'Unknown';
  const authorIcon = typeof message.author?.displayAvatarURL === 'function'
    ? message.author.displayAvatarURL({ size: 128 })
    : undefined;

  let text = String(message.content ?? '').trim();
  const imageUrl = firstImageUrl(message);
  if (!text && !imageUrl) {
    const raw = message.attachments;
    const attachments = typeof raw?.values === 'function' ? [...raw.values()] : Array.isArray(raw) ? raw : [];
    if (attachments.length) {
      text = attachments.slice(0, 3).map((att) => `[${att.name || 'Attachment'}](${att.url})`).join('\n');
    } else if (message.embeds?.[0]?.description) {
      text = String(message.embeds[0].description).trim();
    }
  }
  if (text) text = truncate(text, 2000);

  const channelName = message.channel?.name ?? 'channel';
  const card = embed(t, {
    tone: 'warning',
    author: authorIcon ? { name: authorName, iconURL: authorIcon } : { name: authorName },
    text: text || undefined,
    image: imageUrl || undefined,
  }).setFooter({ text: `#${channelName}` });
  if (message.createdTimestamp) card.setTimestamp(message.createdTimestamp);

  const jumpUrl = message.url ?? `https://discord.com/channels/${guildId}/${message.channelId}/${message.id}`;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Jump to message').setURL(jumpUrl),
  );

  return {
    content: `${starEmoji} **${count}** · <#${message.channelId}>`,
    embeds: [card],
    components: [row],
    allowedMentions: { parse: [] },
  };
}

async function processReactionChange(reaction) {
  if (!reaction) return;
  if (reaction.partial && typeof reaction.fetch === 'function') {
    const fetched = await reaction.fetch().catch(() => null);
    if (fetched) reaction = fetched;
  }

  let message = reaction.message;
  if (!message) return;
  if (message.partial && typeof message.fetch === 'function') {
    message = await message.fetch().catch(() => null);
    if (!message) return;
  }

  const guild = message.guild;
  const guildId = message.guildId ?? guild?.id;
  if (!guild || !guildId) return;
  if (!moduleOn(guildId, 'starboard')) return;

  const settings = getGuild(guildId).starboard;
  if (!settings.channel) return;
  if (message.channelId === settings.channel) return;
  if (settings.ignoredChannels.includes(message.channelId)) return;
  if (message.channel?.isThread?.() && message.channel.parentId && settings.ignoredChannels.includes(message.channel.parentId)) return;
  if (!settings.allowNsfw && (message.channel?.nsfw || message.channel?.parent?.nsfw)) return;
  if (!emojiMatches(reaction.emoji, settings.emoji)) return;

  const starChannel = await resolveStarChannel(guild, settings.channel);
  if (!starChannel) return;

  const count = await countValidStars(reaction, message, settings);
  const existing = sql('SELECT * FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?').get(guildId, message.id);

  if (count >= settings.threshold) {
    if (!canPost(starChannel)) return;
    const payload = buildStarboardPayload(message, count, settings);

    if (existing) {
      const starMsg = typeof starChannel.messages?.fetch === 'function'
        ? await starChannel.messages.fetch(existing.star_message_id).catch(() => null)
        : null;
      if (starMsg && typeof starMsg.edit === 'function') {
        await starMsg.edit(payload);
        sql('UPDATE starboard_posts SET count = ? WHERE guild_id = ? AND source_message_id = ?')
          .run(count, guildId, message.id);
        return;
      }
    }

    const sent = await starChannel.send(payload);
    sql(
      `INSERT INTO starboard_posts (guild_id, source_message_id, source_channel_id, star_message_id, count)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(guild_id, source_message_id) DO UPDATE SET
         source_channel_id = excluded.source_channel_id,
         star_message_id = excluded.star_message_id,
         count = excluded.count`,
    ).run(guildId, message.id, message.channelId, sent.id, count);
    return;
  }

  if (!existing) return;

  if (settings.removeBelow || count <= 0) {
    await deleteStarMessage(starChannel, existing.star_message_id);
    sql('DELETE FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?').run(guildId, message.id);
    return;
  }

  if (!canPost(starChannel)) return;
  const starMsg = typeof starChannel.messages?.fetch === 'function'
    ? await starChannel.messages.fetch(existing.star_message_id).catch(() => null)
    : null;
  if (starMsg && typeof starMsg.edit === 'function') {
    await starMsg.edit(buildStarboardPayload(message, count, settings));
    sql('UPDATE starboard_posts SET count = ? WHERE guild_id = ? AND source_message_id = ?')
      .run(count, guildId, message.id);
  } else {
    sql('DELETE FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?').run(guildId, message.id);
  }
}

export function handleReactionChange(reaction) {
  const key = reaction?.message?.id;
  if (!key) return Promise.resolve();
  return serialize(key, () => processReactionChange(reaction));
}

export function handleReactionRemoveAll(message) {
  if (!message?.id) return Promise.resolve();
  return serialize(message.id, async () => {
    const guild = message.guild;
    const guildId = message.guildId ?? guild?.id;
    if (!guild || !guildId) return;
    if (!moduleOn(guildId, 'starboard')) return;

    const existing = sql('SELECT * FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?').get(guildId, message.id);
    if (!existing) return;

    const settings = getGuild(guildId).starboard;
    const starChannel = settings.channel ? await resolveStarChannel(guild, settings.channel) : null;
    if (starChannel) await deleteStarMessage(starChannel, existing.star_message_id);
    sql('DELETE FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?').run(guildId, message.id);
  });
}

export function handleMessageDelete(message) {
  if (!message?.id) return;
  if (message.guildId) {
    sql('DELETE FROM starboard_posts WHERE guild_id = ? AND star_message_id = ?').run(message.guildId, message.id);
  } else {
    sql('DELETE FROM starboard_posts WHERE star_message_id = ?').run(message.id);
  }
}

export default {
  name: 'Starboard',
  slot: 'star',
  module: 'starboard',
  commands: [],

  register(client) {
    const onReaction = (reaction) =>
      handleReactionChange(reaction).catch((error) => console.warn(`[starboard] ${reaction?.message?.guildId ?? '?'}: ${error.message}`));

    client.on(Events.MessageReactionAdd, onReaction);
    client.on(Events.MessageReactionRemove, onReaction);
    client.on(Events.MessageReactionRemoveEmoji, onReaction);
    client.on(Events.MessageReactionRemoveAll, (message) =>
      handleReactionRemoveAll(message).catch((error) => console.warn(`[starboard] ${message?.guildId ?? '?'}: ${error.message}`)),
    );
    client.on(Events.MessageDelete, (message) => handleMessageDelete(message));
    client.on(Events.MessageBulkDelete, (messages) => {
      for (const message of messages.values()) handleMessageDelete(message);
    });
  },
};
