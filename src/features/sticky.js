// Sticky messages: /sticky create keeps a message at the bottom of a channel. A few seconds after
// someone posts, the bot sends the sticky again and deletes the old copy.
import { ChannelType, Events, MessageFlags, PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';

const DELAY = 3_000; // waits for a pause so a busy chat doesn't repost on every message
const MAX_PER_SERVER = 50;
const TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const stickyRow = (channelId) => sql('SELECT * FROM stickies WHERE channel_id = ?').get(channelId);
const canPost = (channel) => channel.permissionsFor(channel.guild.members.me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks]) ?? false;
const send = (channel, content) => channel.send({ embeds: [embed(theme(channel.guildId), { text: content })], allowedMentions: { parse: [] } });
// The bot deletes only its own sticky, so the only failure is that it is already gone.
const deleteOld = (channel, messageId) => (messageId ? channel.messages.delete(messageId).catch(() => {}) : null);

// Jobs for one channel run one at a time, so a repost never races /sticky create or remove.
const queues = new Map();
function queue(channelId, job) {
  const result = (queues.get(channelId) ?? Promise.resolve()).then(job);
  const tail = result.catch(() => {});
  queues.set(channelId, tail);
  tail.then(() => { if (queues.get(channelId) === tail) queues.delete(channelId); });
  return result;
}

// The new copy is sent before the old one is deleted, so a failed send changes nothing.
export async function create(channel, content) {
  const old = stickyRow(channel.id);
  const message = await send(channel, content);
  sql(`INSERT INTO stickies (channel_id, guild_id, content, message_id) VALUES (?, ?, ?, ?)
    ON CONFLICT(channel_id) DO UPDATE SET content = excluded.content, message_id = excluded.message_id`)
    .run(channel.id, channel.guildId, content, message.id);
  await deleteOld(channel, old?.message_id);
}

export async function remove(channel) {
  const row = stickyRow(channel.id);
  if (!row) throw new UserError(`There's no sticky message in ${channel}.`);
  sql('DELETE FROM stickies WHERE channel_id = ?').run(channel.id);
  await deleteOld(channel, row.message_id);
}

export async function repost(channel) {
  const row = stickyRow(channel.id);
  if (!row || channel.lastMessageId === row.message_id || !canPost(channel)) return;
  const message = await send(channel, row.content);
  sql('UPDATE stickies SET message_id = ? WHERE channel_id = ?').run(message.id, channel.id);
  await deleteOld(channel, row.message_id);
}

const where = (o) => o.setName('channel').setDescription('Which channel (default: this one)').addChannelTypes(...TYPES);

const sticky = {
  data: new SlashCommandBuilder()
    .setName('sticky')
    .setDescription('Keep a message at the bottom of a channel')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addSubcommand((s) => s.setName('create').setDescription('Set the sticky message for a channel (replaces the current one)')
      .addStringOption((o) => o.setName('message').setDescription('What it says. Type \\n for a new line.').setRequired(true).setMaxLength(2000))
      .addChannelOption(where))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove the sticky message from a channel').addChannelOption(where)),
  async run(interaction) {
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;
    if (!TYPES.includes(channel?.type)) throw new UserError('Sticky messages work in text and announcement channels.');
    if (!channel.permissionsFor(interaction.member)?.has(P.ManageMessages)) throw new UserError(`You need Manage Messages in ${channel}.`);
    const t = theme(interaction.guildId);

    if (interaction.options.getSubcommand() === 'remove') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await queue(channel.id, () => remove(channel));
      await reply(interaction, { embeds: [note(t, 'success', `Removed the sticky message from ${channel}.`, 'success')] });
      return;
    }

    const content = interaction.options.getString('message', true).replaceAll('\\n', '\n').trim();
    if (!content) throw new UserError('The sticky message needs some text.');
    const others = sql('SELECT COUNT(*) AS count FROM stickies WHERE guild_id = ? AND channel_id != ?').get(interaction.guildId, channel.id).count;
    if (others >= MAX_PER_SERVER) throw new UserError(`This server already has ${MAX_PER_SERVER} sticky messages. Remove one first with \`/sticky remove\`.`);
    if (!canPost(channel)) throw new UserError(`I need View Channel, Send Messages and Embed Links in ${channel}.`);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await queue(channel.id, () => create(channel, content));
    await reply(interaction, { embeds: [note(t, 'success', `Sticky message set in ${channel}. It moves back to the bottom a few seconds after people chat.`, 'success')] });
  },
};

const timers = new Map(); // channel id -> pending repost

export default {
  name: 'Sticky messages',
  slot: 'message',
  module: 'stickies',
  commands: [sticky],

  register(client) {
    // Every message counts, the bot's own too: repost() does nothing when the sticky is already last.
    client.on(Events.MessageCreate, (message) => {
      if (!message.inGuild() || timers.has(message.channelId)) return;
      if (!stickyRow(message.channelId) || !getGuild(message.guildId).modules.stickies) return;
      timers.set(message.channelId, setTimeout(() => {
        timers.delete(message.channelId);
        queue(message.channelId, () => repost(message.channel)).catch((error) => {
          if (error.code === 10003) sql('DELETE FROM stickies WHERE channel_id = ?').run(message.channelId); // channel is gone
          else console.warn(`[sticky] ${message.guildId}: ${error.message}`);
        });
      }, DELAY).unref());
    });
    client.on(Events.ChannelDelete, (channel) => sql('DELETE FROM stickies WHERE channel_id = ?').run(channel.id));
  },
};
