// Giveaways with an Enter button, automatic ending, rerolls and a list of running giveaways.
import { randomInt } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Events,
  MessageFlags,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
  time,
  TimestampStyles,
} from 'discord.js';
import { sql } from '../db.js';
import { embed, note, reply, theme } from '../theme.js';
import { parseDuration, truncate, UserError } from '../util.js';

const MAX_LENGTH = 30 * 86_400_000;

// Picks `count` different winners at random (Fisher-Yates with a crypto random source).
export function pickWinners(entries, count) {
  const pool = [...entries];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

const entryCount = (id) => sql('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?').get(id).count;
const mentions = (ids) => ids.map((id) => `<@${id}>`).join(', ');

function giveawayMessage(g, winners) {
  const t = theme(g.guild_id);
  const ended = Boolean(g.ended);
  const ends = Math.floor(g.ends_at / 1000);
  let text;
  if (!ended) text = `Click **Enter** to join.\nEnds ${time(ends, TimestampStyles.RelativeTime)} · ${time(ends, TimestampStyles.LongDateTime)}`;
  else if (winners?.length) text = `Winner${winners.length === 1 ? '' : 's'}: ${mentions(winners)}`;
  else text = 'This giveaway has ended.';
  return {
    embeds: [embed(t, {
      tone: ended ? 'info' : 'primary',
      title: `${t.e('giveaway')} ${g.prize}`,
      text,
      fields: [
        { name: 'Hosted by', value: `<@${g.host_id}>`, inline: true },
        { name: 'Winners', value: `${g.winners}`, inline: true },
        { name: 'Entries', value: `${entryCount(g.id)}`, inline: true },
      ],
    }).setFooter({ text: `Giveaway #${g.id}${ended ? ' · ended' : ''}` })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`giveaway:enter:${g.id}`)
        .setLabel(ended ? 'Ended' : 'Enter')
        .setStyle(ButtonStyle.Primary)
        .setEmoji(t.e('giveaway'))
        .setDisabled(ended),
    )],
    allowedMentions: { parse: [] },
  };
}

async function fetchMessage(client, g) {
  const channel = await client.channels.fetch(g.channel_id).catch(() => null);
  if (!channel?.isTextBased() || !g.message_id) return { channel, message: null };
  return { channel, message: await channel.messages.fetch(g.message_id).catch(() => null) };
}

async function finish(client, g, { count = g.winners, reroll = false } = {}) {
  if (!reroll) sql('UPDATE giveaways SET ended = 1 WHERE id = ?').run(g.id);
  const entries = sql('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(g.id).map((row) => row.user_id);
  const winners = pickWinners(entries, count);
  const done = { ...g, ended: 1 };
  const { channel, message } = await fetchMessage(client, done);
  if (message) await message.edit(giveawayMessage(done, winners)).catch(() => {});

  const t = theme(g.guild_id);
  let text;
  if (!winners.length) text = `No one entered the giveaway for **${g.prize}**, so there is no winner.`;
  else if (reroll) text = `New winner${winners.length === 1 ? '' : 's'} for **${g.prize}**: ${mentions(winners)}!`;
  else text = `Congratulations ${mentions(winners)}! You won **${g.prize}**.`;
  if (channel?.isTextBased()) {
    await channel.send({
      embeds: [note(t, 'giveaway', text)],
      reply: message ? { messageReference: message.id, failIfNotExists: false } : undefined,
      content: winners.length ? winners.map((id) => `<@${id}>`).join(' ') : undefined,
      allowedMentions: { users: winners },
    }).catch(() => {});
  }
  return winners;
}

// Entry counts on the giveaway message update at most every 5 seconds.
const refreshing = new Set();
function refreshSoon(client, id) {
  if (refreshing.has(id)) return;
  refreshing.add(id);
  setTimeout(async () => {
    refreshing.delete(id);
    const g = sql('SELECT * FROM giveaways WHERE id = ?').get(id);
    if (!g || g.ended) return;
    const { message } = await fetchMessage(client, g);
    await message?.edit(giveawayMessage(g)).catch(() => {});
  }, 5_000).unref();
}

function giveawayInGuild(interaction, id) {
  const g = sql('SELECT * FROM giveaways WHERE id = ? AND guild_id = ?').get(id, interaction.guildId);
  if (!g) throw new UserError(`There's no giveaway #${id} in this server. See \`/giveaway list\`.`);
  return g;
}

const giveaway = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Run giveaways')
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('start').setDescription('Start a giveaway')
      .addStringOption((o) => o.setName('duration').setDescription('How long, like 1h or 3d').setRequired(true).setMaxLength(20))
      .addIntegerOption((o) => o.setName('winners').setDescription('Number of winners').setRequired(true).setMinValue(1).setMaxValue(20))
      .addStringOption((o) => o.setName('prize').setDescription('What they win').setRequired(true).setMaxLength(200))
      .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (default: here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('end').setDescription('End a giveaway now')
      .addIntegerOption((o) => o.setName('id').setDescription('Giveaway number (shown under the giveaway)').setRequired(true).setMinValue(1)))
    .addSubcommand((s) => s.setName('reroll').setDescription('Pick new winners for an ended giveaway')
      .addIntegerOption((o) => o.setName('id').setDescription('Giveaway number').setRequired(true).setMinValue(1))
      .addIntegerOption((o) => o.setName('winners').setDescription('How many new winners (default: same as before)').setMinValue(1).setMaxValue(20)))
    .addSubcommand((s) => s.setName('list').setDescription('Show running giveaways')),
  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    const t = theme(interaction.guildId);

    if (sub === 'start') {
      const length = parseDuration(interaction.options.getString('duration', true));
      if (!length || length < 10_000 || length > MAX_LENGTH) throw new UserError('Use a length between 10s and 30d, like 1h or 2d.');
      const channel = interaction.options.getChannel('channel') ?? interaction.channel;
      if (!channel?.isTextBased()) throw new UserError('Pick a text channel for the giveaway.');
      const { lastInsertRowid } = sql(
        'INSERT INTO giveaways (guild_id, channel_id, host_id, prize, winners, ends_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(interaction.guildId, channel.id, interaction.user.id, interaction.options.getString('prize', true), interaction.options.getInteger('winners', true), Date.now() + length);
      const g = sql('SELECT * FROM giveaways WHERE id = ?').get(Number(lastInsertRowid));
      try {
        const message = await channel.send(giveawayMessage(g));
        sql('UPDATE giveaways SET message_id = ? WHERE id = ?').run(message.id, g.id);
      } catch (error) {
        sql('DELETE FROM giveaways WHERE id = ?').run(g.id);
        throw error;
      }
      await reply(interaction, { embeds: [note(t, 'giveaway', `Giveaway #${g.id} started in ${channel}.`)], flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'list') {
      const running = sql('SELECT * FROM giveaways WHERE guild_id = ? AND ended = 0 ORDER BY ends_at').all(interaction.guildId);
      const lines = running.map((g) => `**#${g.id}** ${truncate(g.prize, 60)} · <#${g.channel_id}> · ends ${time(Math.floor(g.ends_at / 1000), TimestampStyles.RelativeTime)} · ${entryCount(g.id)} entries`);
      await reply(interaction, {
        embeds: [embed(t, { title: `${t.e('giveaway')} Running giveaways`, text: lines.join('\n') || 'No giveaways are running.' })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const g = giveawayInGuild(interaction, interaction.options.getInteger('id', true));
    if (sub === 'end' && g.ended) throw new UserError(`Giveaway #${g.id} already ended. Use \`/giveaway reroll\` to pick new winners.`);
    if (sub === 'reroll' && !g.ended) throw new UserError(`Giveaway #${g.id} is still running. End it first with \`/giveaway end\`.`);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (sub === 'end') {
      const winners = await finish(interaction.client, g);
      await reply(interaction, { embeds: [note(t, 'giveaway', `Giveaway #${g.id} ended with ${winners.length} winner${winners.length === 1 ? '' : 's'}.`)] });
      return;
    }
    const winners = await finish(interaction.client, g, { count: interaction.options.getInteger('winners') ?? g.winners, reroll: true });
    await reply(interaction, { embeds: [note(t, 'giveaway', winners.length ? `Rerolled giveaway #${g.id}.` : 'Nobody entered that giveaway.')] });
  },
};

async function onEnter(interaction, [action, idText]) {
  if (action !== 'enter') return;
  const id = Number(idText);
  const g = sql('SELECT * FROM giveaways WHERE id = ?').get(id);
  if (!g || g.ended) throw new UserError('This giveaway has ended.');
  const t = theme(interaction.guildId);
  const entered = sql('SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').get(id, interaction.user.id);
  if (entered) sql('DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').run(id, interaction.user.id);
  else sql('INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)').run(id, interaction.user.id);
  await interaction.reply({
    embeds: [note(t, 'giveaway', entered ? 'You left the giveaway.' : "You're in! Good luck. Click again to leave.")],
    flags: MessageFlags.Ephemeral,
  });
  refreshSoon(interaction.client, id);
}

async function endDue(client) {
  const due = sql('SELECT * FROM giveaways WHERE ended = 0 AND ends_at <= ?').all(Date.now());
  for (const g of due) await finish(client, g);
}

export default {
  name: 'Giveaways',
  slot: 'giveaway',
  module: 'giveaways',
  commands: [giveaway],
  components: { giveaway: onEnter },

  register(client) {
    client.once(Events.ClientReady, () => {
      setInterval(() => endDue(client).catch((error) => console.error('[giveaways]', error)), 10_000);
    });
  },
};
