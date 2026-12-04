// Always-on commands: help, info, links, reminders and AFK.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  DiscordAPIError,
  Events,
  MessageFlags,
  SlashCommandBuilder,
  time,
  TimestampStyles,
  version as discordJsVersion,
} from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, note, ok, reply, theme } from '../theme.js';
import { canOpenDashboard, dashboardLink, isPrivate } from '../access.js';
import { formatDuration, inviteUrl, parseDuration, truncate, UserError } from '../util.js';

const SOURCE_URL = 'https://github.com/jagvijayt-bot/All-in-one-Discord-bot';

// A row of link buttons from [label, url] pairs, skipping empty urls.
function links(pairs) {
  const buttons = pairs
    .filter(([, url]) => url)
    .map(([label, url]) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url));
  return buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [];
}

const help = {
  data: new SlashCommandBuilder().setName('help').setDescription('List every command'),
  async run(interaction) {
    const t = theme(interaction.guildId);
    const modules = getGuild(interaction.guildId).modules;
    const isOwner = interaction.client.owners?.has(interaction.user.id);
    const fields = interaction.client.features
      .filter((f) => f.commands?.length && (!f.ownerOnly || isOwner))
      .map((f) => ({
        name: `${t.e(f.slot)} ${f.name}${f.module && !modules[f.module] ? ' · off' : ''}`,
        value: f.commands.map((c) => `\`/${c.data.name}\``).join(' '),
      }));
    await reply(interaction, {
      embeds: [embed(t, {
        title: `${t.brand.name} commands`,
        text: 'Type `/` and pick a command. Server admins can change every setting in the dashboard.',
        fields,
        footer: true,
      })],
      // The dashboard address stays private: only members who can open it get a link, in this private reply.
      components: links([
        ['Dashboard', canOpenDashboard(interaction.member) ? dashboardLink(`/servers/${interaction.guildId}`) : null],
        ['Website', t.brand.website],
        ['Support', t.brand.support],
      ]),
      flags: MessageFlags.Ephemeral,
    });
  },
};

const ping = {
  data: new SlashCommandBuilder().setName('ping').setDescription("Check the bot's response time"),
  async run(interaction) {
    const started = Date.now();
    await interaction.deferReply();
    const t = theme(interaction.guildId);
    await reply(interaction, {
      embeds: [note(t, 'ping', `Gateway **${Math.round(interaction.client.ws.ping)} ms** · Round trip **${Date.now() - started} ms**`)],
    });
  },
};

const botinfo = {
  data: new SlashCommandBuilder().setName('botinfo').setDescription('About this bot'),
  async run(interaction) {
    const { client } = interaction;
    const t = theme(interaction.guildId);
    const members = client.guilds.cache.reduce((sum, g) => sum + g.memberCount, 0);
    await reply(interaction, {
      embeds: [embed(t, {
        title: `${t.e('bot')} ${t.brand.name}`,
        text: 'Built on **Melon**, the open-source all-in-one Discord bot by [melondev.shop](https://melondev.shop).',
        thumbnail: client.user.displayAvatarURL(),
        fields: [
          { name: 'Servers', value: `${client.guilds.cache.size}`, inline: true },
          { name: 'Members', value: members.toLocaleString('en-US'), inline: true },
          { name: 'Uptime', value: formatDuration(client.uptime), inline: true },
          { name: 'Memory', value: `${Math.round(process.memoryUsage().rss / 1_048_576)} MB`, inline: true },
          { name: 'Versions', value: `Node ${process.version} · discord.js ${discordJsVersion}`, inline: true },
        ],
        footer: true,
      })],
      components: links([
        ['Invite', isPrivate() ? null : inviteUrl(client)],
        ['Website', t.brand.website],
        ['Support', t.brand.support],
        ['Source', SOURCE_URL],
      ]),
    });
  },
};

const serverinfo = {
  data: new SlashCommandBuilder().setName('serverinfo').setDescription('About this server'),
  async run(interaction) {
    const { guild } = interaction;
    const t = theme(guild.id);
    const channels = guild.channels.cache;
    const count = (...types) => channels.filter((c) => types.includes(c.type)).size;
    await reply(interaction, {
      embeds: [embed(t, {
        title: `${t.e('server')} ${guild.name}`,
        thumbnail: guild.iconURL(),
        image: guild.bannerURL({ size: 1024 }) ?? undefined,
        fields: [
          { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
          { name: 'Created', value: time(guild.createdAt, TimestampStyles.RelativeTime), inline: true },
          { name: 'Members', value: guild.memberCount.toLocaleString('en-US'), inline: true },
          { name: 'Channels', value: `${count(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)} text · ${count(ChannelType.GuildVoice, ChannelType.GuildStageVoice)} voice`, inline: true },
          { name: 'Roles', value: `${guild.roles.cache.size - 1}`, inline: true },
          { name: 'Boosts', value: `Level ${guild.premiumTier} · ${guild.premiumSubscriptionCount ?? 0} boosts`, inline: true },
        ],
      }).setFooter({ text: `ID ${guild.id}` })],
    });
  },
};

const userinfo = {
  data: new SlashCommandBuilder()
    .setName('userinfo')
    .setDescription('About a member')
    .addUserOption((o) => o.setName('user').setDescription('Who (default: you)')),
  async run(interaction) {
    const user = interaction.options.getUser('user') ?? interaction.user;
    const member = interaction.options.getMember('user') ?? (user.id === interaction.user.id ? interaction.member : null);
    const t = theme(interaction.guildId);
    const fields = [{ name: 'Account created', value: time(user.createdAt, TimestampStyles.RelativeTime), inline: true }];
    if (member) {
      fields.push({ name: 'Joined server', value: time(member.joinedAt, TimestampStyles.RelativeTime), inline: true });
      const roles = member.roles.cache.filter((r) => r.id !== interaction.guildId).sort((a, b) => b.position - a.position);
      if (roles.size) fields.push({ name: `Roles (${roles.size})`, value: truncate(roles.first(20).map((r) => `${r}`).join(' '), 1024) });
    }
    await reply(interaction, {
      embeds: [embed(t, {
        title: `${t.e('user')} ${member?.displayName ?? user.username}`,
        text: `${user}${user.bot ? ' · bot' : ''}`,
        thumbnail: user.displayAvatarURL({ size: 256 }),
        fields,
      }).setFooter({ text: `ID ${user.id}` })],
    });
  },
};

const avatar = {
  data: new SlashCommandBuilder()
    .setName('avatar')
    .setDescription("Show someone's avatar in full size")
    .addUserOption((o) => o.setName('user').setDescription('Who (default: you)')),
  async run(interaction) {
    const user = interaction.options.getUser('user') ?? interaction.user;
    const url = user.displayAvatarURL({ size: 1024 });
    const t = theme(interaction.guildId);
    await reply(interaction, {
      embeds: [embed(t, { title: user.username, image: url })],
      components: links([['Open original', url]]),
    });
  },
};

const dashboard = {
  data: new SlashCommandBuilder().setName('dashboard').setDescription("Open this server's settings in the web dashboard"),
  async run(interaction) {
    if (!canOpenDashboard(interaction.member)) throw new UserError('Only members with Manage Server or a staff dashboard role can open the dashboard.');
    const url = dashboardLink(`/servers/${interaction.guildId}`);
    if (!url) throw new UserError("The dashboard isn't set up on this bot yet. The bot owner needs to set DASHBOARD_URL.");
    const t = theme(interaction.guildId);
    await reply(interaction, {
      embeds: [note(t, 'dashboard', `Open ${t.brand.name}'s dashboard for **${interaction.guild.name}**. This link is only for you and works for one hour.`)],
      components: links([['Open dashboard', url]]),
      flags: MessageFlags.Ephemeral,
    });
  },
};

const invite = {
  data: new SlashCommandBuilder().setName('invite').setDescription('Get a link to add this bot to another server'),
  async run(interaction) {
    if (isPrivate() && !interaction.client.owners?.has(interaction.user.id)) throw new UserError('This bot is private, so it can only be added to its own servers.');
    const t = theme(interaction.guildId);
    await reply(interaction, {
      embeds: [note(t, 'link', `Add **${t.brand.name}** to your server.`)],
      components: links([['Invite', inviteUrl(interaction.client)]]),
      flags: MessageFlags.Ephemeral,
    });
  },
};

const MAX_REMINDER = 365 * 86_400_000;

const remind = {
  data: new SlashCommandBuilder()
    .setName('remind')
    .setDescription('Get a reminder later')
    .addStringOption((o) => o.setName('in').setDescription('When, like 10m, 2h or 3d').setRequired(true).setMaxLength(20))
    .addStringOption((o) => o.setName('about').setDescription('What to remind you about').setRequired(true).setMaxLength(500)),
  async run(interaction) {
    const delay = parseDuration(interaction.options.getString('in', true));
    if (!delay || delay > MAX_REMINDER) throw new UserError('Use a time between 1s and 365d, like 10m or 2h.');
    const { count } = sql('SELECT COUNT(*) AS count FROM reminders WHERE user_id = ?').get(interaction.user.id);
    if (count >= 25) throw new UserError('You already have 25 reminders waiting. Wait for some to finish first.');
    const dueAt = Date.now() + delay;
    sql('INSERT INTO reminders (user_id, channel_id, text, due_at) VALUES (?, ?, ?, ?)').run(
      interaction.user.id,
      interaction.channelId,
      interaction.options.getString('about', true),
      dueAt,
    );
    await ok(interaction, `I'll remind you ${time(Math.floor(dueAt / 1000), TimestampStyles.RelativeTime)}.`, 'reminder');
  },
};

async function deliverReminders(client) {
  for (const r of sql('SELECT * FROM reminders WHERE due_at <= ?').all(Date.now())) {
    const channel = await client.channels.fetch(r.channel_id).catch(() => null);
    const t = theme(channel?.guildId);
    const payload = { content: `<@${r.user_id}>`, embeds: [note(t, 'reminder', `Reminder: ${r.text}`)], allowedMentions: { users: [r.user_id] } };
    try {
      if (!channel?.isTextBased()) throw new Error('channel gone');
      await channel.send(payload);
    } catch (error) {
      // Channel deleted or no access: try a DM. Network trouble: keep it and retry next round.
      if (error instanceof DiscordAPIError || error.message === 'channel gone') {
        await client.users.send(r.user_id, payload).catch(() => {});
      } else {
        continue;
      }
    }
    sql('DELETE FROM reminders WHERE id = ?').run(r.id);
  }
}

const afk = {
  data: new SlashCommandBuilder()
    .setName('afk')
    .setDescription("Let people who mention you know you're away")
    .addStringOption((o) => o.setName('reason').setDescription('Why you are away').setMaxLength(200)),
  async run(interaction) {
    const reason = interaction.options.getString('reason');
    sql('INSERT OR REPLACE INTO afk (guild_id, user_id, reason, since) VALUES (?, ?, ?, ?)').run(interaction.guildId, interaction.user.id, reason, Date.now());
    await ok(interaction, `You're now AFK${reason ? `: ${reason}` : ''}. Sending a message turns it off.`, 'afk');
  },
};

async function handleAfk(message) {
  if (message.author.bot || !message.inGuild()) return;
  const t = theme(message.guildId);
  const own = sql('SELECT since FROM afk WHERE guild_id = ? AND user_id = ?').get(message.guildId, message.author.id);
  // The short grace period stops the message that triggered /afk from ending it straight away.
  if (own && Date.now() - own.since > 10_000) {
    sql('DELETE FROM afk WHERE guild_id = ? AND user_id = ?').run(message.guildId, message.author.id);
    const sent = await message.reply({ embeds: [note(t, 'afk', `Welcome back, you were away for ${formatDuration(Date.now() - own.since)}.`)] }).catch(() => null);
    setTimeout(() => sent?.delete().catch(() => {}), 10_000).unref();
  }
  const notes = [];
  for (const user of message.mentions.users.first(5)) {
    if (user.id === message.author.id) continue;
    const away = sql('SELECT reason, since FROM afk WHERE guild_id = ? AND user_id = ?').get(message.guildId, user.id);
    if (away) notes.push(`**${user.username}** is AFK${away.reason ? `: ${away.reason}` : ''} · ${time(Math.floor(away.since / 1000), TimestampStyles.RelativeTime)}`);
  }
  if (notes.length) await message.reply({ embeds: [note(t, 'afk', notes.join('\n'))], allowedMentions: { parse: [] } }).catch(() => {});
}

export default {
  name: 'Utility',
  slot: 'settings',
  module: null,
  commands: [help, ping, botinfo, serverinfo, userinfo, avatar, dashboard, invite, remind, afk],

  register(client) {
    client.on(Events.MessageCreate, (message) => handleAfk(message).catch((error) => console.error('[afk]', error)));
    client.once(Events.ClientReady, () => {
      setInterval(() => deliverReminders(client).catch((error) => console.error('[reminders]', error)), 15_000);
    });
  },
};
