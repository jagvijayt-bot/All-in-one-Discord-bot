// Minecraft server status checks (/mc status), player lookups (/mc player), and live status panels.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  DiscordAPIError,
  Events,
  SlashCommandBuilder,
} from 'discord.js';
import { sql } from '../db.js';
import { parseAddress, pingMinecraft } from '../minecraft-ping.js';
import { getGuild, moduleOn } from '../settings.js';
import { embed, reply, theme } from '../theme.js';
import { truncate, UserError } from '../util.js';

const USERNAME_RE = /^[A-Za-z0-9_]{1,16}$/;
const REFRESH_INTERVAL_MS = 120_000;
const MAX_CONCURRENCY = 4;
const MOJANG_TIMEOUT_MS = 6_000;

function formatUuid(raw) {
  const clean = String(raw ?? '').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(clean)) return clean;
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
}

function serverKey(serverEntry) {
  const edition = serverEntry?.edition === 'bedrock' ? 'bedrock' : 'java';
  const address = String(serverEntry?.address ?? '').trim().toLowerCase();
  return `${edition}:${address}`;
}

export function buildServerEmbed(guildId, serverEntry, status) {
  const t = theme(guildId);
  const edition = serverEntry?.edition || status.edition || 'java';
  const editionLabel = edition === 'bedrock' ? 'Bedrock' : 'Java';
  const titleName = serverEntry?.name?.trim() || status.address || serverEntry?.address || 'Minecraft Server';
  const displayAddress = status.address || serverEntry?.address || 'Unknown';
  const badge = status.online ? `${t.e('success')} Online` : `${t.e('error')} Offline`;

  const fields = [
    { name: 'Status', value: badge, inline: true },
    { name: 'Address', value: `\`${displayAddress.replace(/`/g, '')}\``, inline: true },
    { name: 'Edition', value: editionLabel, inline: true },
  ];

  let description;
  if (status.online) {
    if (status.motd) {
      description = truncate(status.motd, 300)
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    }
    const onlineCount = Number(status.players?.online ?? 0).toLocaleString('en-US');
    const maxCount = Number(status.players?.max ?? 0).toLocaleString('en-US');
    fields.push(
      { name: 'Players', value: `**${onlineCount}** / ${maxCount}`, inline: true },
      { name: 'Version', value: truncate(status.version || 'Unknown', 100), inline: true },
      { name: 'Latency', value: status.latencyMs != null ? `${status.latencyMs} ms` : '—', inline: true },
    );
    if (status.players?.sample?.length > 0) {
      const names = status.players.sample
        .map((name) => `\`${String(name).replace(/`/g, '')}\``)
        .join(', ');
      fields.push({ name: 'Online players', value: truncate(names, 1024), inline: false });
    }
  } else {
    description = 'Server is currently unreachable.';
  }

  return embed(t, {
    tone: status.online ? 'success' : 'error',
    title: `${t.e('server')} ${truncate(titleName, 240)}`,
    text: description,
    fields,
  })
    .setFooter({ text: `${t.brand.footer} · ${editionLabel}` })
    .setTimestamp();
}

export async function publishMinecraftPanel(guild, serverEntry) {
  const channel = guild.channels.cache.get(serverEntry?.channel);
  if (!channel?.isTextBased()) {
    throw new UserError('Pick a text channel for this Minecraft server panel.');
  }
  const address = String(serverEntry?.address ?? '').trim();
  if (!address) {
    throw new UserError('Enter a server address before posting the panel.');
  }
  const edition = serverEntry.edition === 'bedrock' ? 'bedrock' : 'java';
  const status = await pingMinecraft(address, edition);
  const payload = { embeds: [buildServerEmbed(guild.id, serverEntry, status)] };

  let messageId;
  try {
    if (serverEntry.messageId) {
      const existing = await channel.messages.fetch(serverEntry.messageId).catch(() => null);
      if (existing) {
        messageId = (await existing.edit(payload)).id;
      }
    }
    if (!messageId) {
      messageId = (await channel.send(payload)).id;
    }
  } catch (error) {
    if (error instanceof DiscordAPIError && (error.code === 50013 || error.code === 50001)) {
      throw new UserError(`I can't post in #${channel.name}. Check my permissions there.`);
    }
    throw error;
  }

  sql(
    `INSERT INTO minecraft_panels (guild_id, server_key, channel_id, message_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(guild_id, server_key) DO UPDATE SET
       channel_id = excluded.channel_id,
       message_id = excluded.message_id,
       updated_at = excluded.updated_at`,
  ).run(guild.id, serverKey(serverEntry), channel.id, messageId, Date.now());

  return messageId;
}

let refreshing = false;

export async function refreshAllPanels(client) {
  if (refreshing) return;
  refreshing = true;
  try {
    const jobs = [];
    for (const guild of client.guilds.cache.values()) {
      if (!moduleOn(guild.id, 'minecraft')) continue;
      const servers = getGuild(guild.id).minecraft.servers;
      for (const server of servers) {
        if (server.address?.trim() && server.channel && server.messageId) {
          jobs.push({ guild, server, key: serverKey(server) });
        }
      }
    }
    if (!jobs.length) return;

    // Deduplicate pings when multiple servers/guilds track the same address + edition.
    const uniqueTargets = new Map();
    for (const job of jobs) {
      if (!uniqueTargets.has(job.key)) {
        uniqueTargets.set(job.key, {
          address: job.server.address.trim(),
          edition: job.server.edition === 'bedrock' ? 'bedrock' : 'java',
        });
      }
    }

    const statuses = new Map();
    const targetEntries = [...uniqueTargets.entries()];
    let cursor = 0;

    async function pingWorker() {
      while (cursor < targetEntries.length) {
        const index = cursor;
        cursor += 1;
        const [key, target] = targetEntries[index];
        try {
          statuses.set(key, await pingMinecraft(target.address, target.edition, { timeoutMs: 5000 }));
        } catch {
          // Invalid address or unexpected ping failure: skip silently so dead entries never spam logs.
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENCY, targetEntries.length) }, () => pingWorker()),
    );

    let editCursor = 0;
    async function editWorker() {
      while (editCursor < jobs.length) {
        const index = editCursor;
        editCursor += 1;
        const { guild, server, key } = jobs[index];
        const status = statuses.get(key);
        if (!status) continue;
        try {
          const channel = guild.channels.cache.get(server.channel)
            ?? (await guild.channels.fetch(server.channel).catch(() => null));
          if (!channel?.isTextBased()) continue;
          const message = await channel.messages.fetch(server.messageId).catch(() => null);
          if (!message) continue;
          await message.edit({ embeds: [buildServerEmbed(guild.id, server, status)] });
          sql(
            `INSERT INTO minecraft_panels (guild_id, server_key, channel_id, message_id, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(guild_id, server_key) DO UPDATE SET
               channel_id = excluded.channel_id,
               message_id = excluded.message_id,
               updated_at = excluded.updated_at`,
          ).run(guild.id, key, channel.id, message.id, Date.now());
        } catch {
          // Channel deleted, missing permissions, or transient Discord error: skip silently.
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENCY, jobs.length) }, () => editWorker()),
    );
  } finally {
    refreshing = false;
  }
}

async function runStatus(interaction) {
  const address = interaction.options.getString('address', true).trim();
  const edition = interaction.options.getString('edition') || 'java';
  parseAddress(address, edition === 'bedrock' ? 19132 : 25565);

  await interaction.deferReply();
  const status = await pingMinecraft(address, edition);
  await reply(interaction, {
    embeds: [buildServerEmbed(interaction.guildId, { name: address, address, edition }, status)],
  });
}

async function runPlayer(interaction) {
  const username = interaction.options.getString('username', true).trim();
  if (!USERNAME_RE.test(username)) {
    throw new UserError('Minecraft usernames are 1 to 16 characters using letters, numbers, and underscores.');
  }

  await interaction.deferReply();
  let res;
  try {
    res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(MOJANG_TIMEOUT_MS),
    });
  } catch {
    throw new UserError('Could not reach Mojang right now. Try again in a moment.');
  }

  if (res.status === 404 || res.status === 204) {
    throw new UserError(`No Minecraft player named **${username}** was found.`);
  }
  if (!res.ok) {
    throw new UserError('Could not look up that Minecraft player right now. Try again in a moment.');
  }

  const profile = await res.json().catch(() => null);
  if (!profile?.id || !profile?.name) {
    throw new UserError(`No Minecraft player named **${username}** was found.`);
  }

  const uuid = formatUuid(profile.id);
  const t = theme(interaction.guildId);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('View on NameMC')
      .setURL(`https://namemc.com/profile/${uuid}`),
  );

  await reply(interaction, {
    embeds: [embed(t, {
      title: `${t.e('user')} ${profile.name}`,
      thumbnail: `https://mc-heads.net/avatar/${uuid}/128`,
      image: `https://mc-heads.net/body/${uuid}/180`,
      fields: [
        { name: 'Username', value: `\`${profile.name}\``, inline: true },
        { name: 'UUID', value: `\`${uuid}\``, inline: false },
      ],
      footer: true,
    })],
    components: [row],
  });
}

const mc = {
  data: new SlashCommandBuilder()
    .setName('mc')
    .setDescription('Check Minecraft server status or look up a player')
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Ping a Java or Bedrock Minecraft server')
        .addStringOption((o) =>
          o
            .setName('address')
            .setDescription('Server address, like play.example.net or host:port')
            .setRequired(true)
            .setMaxLength(120),
        )
        .addStringOption((o) =>
          o
            .setName('edition')
            .setDescription('Server edition (default: Java)')
            .addChoices({ name: 'Java', value: 'java' }, { name: 'Bedrock', value: 'bedrock' }),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('player')
        .setDescription('Look up a Minecraft player profile, UUID, and skin')
        .addStringOption((o) =>
          o
            .setName('username')
            .setDescription('Minecraft username')
            .setRequired(true)
            .setMaxLength(16),
        ),
    ),

  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'status') return runStatus(interaction);
    if (sub === 'player') return runPlayer(interaction);
    throw new UserError('Unknown subcommand.');
  },
};

export default {
  name: 'Minecraft',
  slot: 'server',
  module: 'minecraft',
  commands: [mc],

  register(client) {
    client.once(Events.ClientReady, () => {
      setInterval(() => {
        refreshAllPanels(client).catch((error) => console.error('[minecraft]', error));
      }, REFRESH_INTERVAL_MS).unref();
    });
  },
};
