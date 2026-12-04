// Music through a Lavalink v4 server (set LAVALINK_HOST in .env). Without it, music commands
// explain that music isn't set up and everything else keeps working.
import { LavalinkManager } from 'lavalink-client';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  MessageFlags,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
} from 'discord.js';
import { getGuild } from '../settings.js';
import { embed, note, reply, theme } from '../theme.js';
import { clock, progressBar, truncate, UserError } from '../util.js';

let manager = null;
const SEARCH = process.env.MUSIC_SEARCH || 'ytsearch';
const leaveTimers = new Map();

export function musicStatus() {
  if (!manager) return { configured: false, connected: false, activePlayers: 0 };
  let activePlayers = 0;
  for (const player of manager.players?.values?.() ?? []) {
    if (player.playing || player.queue?.current) activePlayers += 1;
  }
  return {
    configured: true,
    connected: Boolean(manager.useable),
    activePlayers,
  };
}

function lavalinkNode() {
  if (!process.env.LAVALINK_HOST) return null;
  return {
    id: 'main',
    host: process.env.LAVALINK_HOST,
    port: Number(process.env.LAVALINK_PORT || 2333),
    authorization: process.env.LAVALINK_PASSWORD || 'youshallnotpass',
    secure: process.env.LAVALINK_SECURE === 'true',
    retryAmount: 1_000_000,
    retryDelay: 15_000,
  };
}

function requireManager() {
  if (!manager) throw new UserError("Music isn't set up on this bot. The bot owner needs to connect a Lavalink server (see the README).");
  if (!manager.useable) throw new UserError("The music server isn't connected right now. Try again in a minute.");
  return manager;
}

function currentPlayer(interaction) {
  const player = requireManager().getPlayer(interaction.guildId);
  if (!player?.queue.current) throw new UserError('Nothing is playing right now. Start something with `/play`.');
  return player;
}

// Members must share the bot's voice channel. With a DJ role set, only DJs, server managers, or
// someone alone with the bot can control playback.
function checkControl(interaction, player) {
  const member = interaction.member;
  if (member.voice.channelId !== player.voiceChannelId) throw new UserError(`Join <#${player.voiceChannelId}> to control the music.`);
  const djRole = getGuild(interaction.guildId).music.djRole;
  if (!djRole || member.permissions.has(P.ManageGuild) || member.roles.cache.has(djRole)) return;
  const listeners = member.voice.channel.members.filter((m) => !m.user.bot).size;
  if (listeners > 1) throw new UserError(`You need the <@&${djRole}> role to control the music.`);
}

const trackLink = (track) => `[${truncate(track.info.title, 80)}](${track.info.uri})`;
const length = (track) => (track.info.isStream ? 'Live' : clock(track.info.duration));
const LOOP_LABEL = { off: 'Off', track: 'This song', queue: 'Whole queue' };

function controls(t, player) {
  const button = (id, slot, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`music:${id}`).setStyle(style).setEmoji(t.e(slot));
  return [new ActionRowBuilder().addComponents(
    button('pause', player.paused ? 'play' : 'pause', player.paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    button('skip', 'skip'),
    button('stop', 'stop', ButtonStyle.Danger),
    button('loop', player.repeatMode === 'track' ? 'loopTrack' : 'loop', player.repeatMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary),
    button('shuffle', 'shuffle'),
  )];
}

function nowPlayingEmbed(t, player) {
  const track = player.queue.current;
  return embed(t, {
    title: `${t.e('music')} Now playing`,
    text: `**${trackLink(track)}**\n${track.info.author}\n\n\`${clock(player.position)}\` ${progressBar(player.position, track.info.isStream ? 0 : track.info.duration)} \`${length(track)}\``,
    thumbnail: track.info.artworkUrl ?? undefined,
    fields: [
      { name: 'Requested by', value: track.requester?.id ? `<@${track.requester.id}>` : 'Unknown', inline: true },
      { name: 'Up next', value: `${player.queue.tracks.length} song${player.queue.tracks.length === 1 ? '' : 's'}`, inline: true },
      { name: 'Loop', value: LOOP_LABEL[player.repeatMode], inline: true },
    ],
  });
}

function textChannel(client, player) {
  const channel = player.textChannelId && client.channels.cache.get(player.textChannelId);
  return channel?.isTextBased() ? channel : null;
}

async function removeNowPlaying(client, player) {
  const ref = player.get('nowPlaying');
  if (!ref) return;
  player.set('nowPlaying', null);
  await client.channels.cache.get(ref.channelId)?.messages.delete(ref.messageId).catch(() => {});
}

const play = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play a song or playlist, or add it to the queue')
    .addStringOption((o) => o.setName('song').setDescription('Song name or link').setRequired(true).setMaxLength(500)),
  async run(interaction) {
    const lavalink = requireManager();
    const voice = interaction.member.voice.channel;
    if (!voice) throw new UserError('Join a voice channel first.');
    let player = lavalink.getPlayer(interaction.guildId);
    if (player?.voiceChannelId && player.voiceChannelId !== voice.id) {
      throw new UserError(`I'm already playing in <#${player.voiceChannelId}>. Join that channel to add songs.`);
    }
    const perms = voice.permissionsFor(interaction.guild.members.me);
    if (!perms.has([P.ViewChannel, P.Connect, P.Speak])) throw new UserError(`I need permission to join and speak in ${voice}.`);
    if (!player && voice.full && !perms.has(P.MoveMembers)) throw new UserError(`${voice} is full.`);

    await interaction.deferReply();
    const settings = getGuild(interaction.guildId).music;
    player ??= lavalink.createPlayer({
      guildId: interaction.guildId,
      voiceChannelId: voice.id,
      textChannelId: interaction.channelId,
      selfDeaf: true,
      volume: settings.defaultVolume,
    });
    if (!player.connected) await player.connect();

    const result = await player.search({ query: interaction.options.getString('song', true), source: SEARCH }, interaction.user);
    if (result.loadType === 'error' || !result.tracks.length) {
      if (!player.queue.current) await player.destroy();
      throw new UserError(result.loadType === 'error' ? `Couldn't load that: ${result.exception?.message ?? 'unknown error'}.` : 'No results for that.');
    }
    const room = settings.maxQueue - player.queue.tracks.length;
    if (room <= 0) throw new UserError(`The queue is full (${settings.maxQueue} songs).`);
    const tracks = result.loadType === 'playlist' ? result.tracks.slice(0, room) : [result.tracks[0]];
    const wasIdle = !player.queue.current;
    await player.queue.add(tracks);
    if (!player.playing && !player.paused) await player.play();

    const t = theme(interaction.guildId);
    let text;
    if (result.loadType === 'playlist') text = `Added **${tracks.length}** songs from **${truncate(result.playlist?.name ?? 'playlist', 80)}**.`;
    else if (wasIdle) text = `Playing **${trackLink(tracks[0])}** · \`${length(tracks[0])}\``;
    else text = `Added **${trackLink(tracks[0])}** to the queue at position **${player.queue.tracks.length}**.`;
    await reply(interaction, { embeds: [note(t, 'music', text)] });
  },
};

// A command that needs a playing player and control rights.
function control(name, description, build, action) {
  const data = new SlashCommandBuilder().setName(name).setDescription(description);
  return {
    data: build ? build(data) : data,
    async run(interaction) {
      const player = currentPlayer(interaction);
      checkControl(interaction, player);
      await action(interaction, player, theme(interaction.guildId));
    },
  };
}

async function togglePause(player) {
  if (player.paused) await player.resume();
  else await player.pause();
  return player.paused;
}

async function skip(player, to) {
  if (!player.queue.tracks.length) {
    await player.stopPlaying(true, false);
    return 'Skipped. The queue is empty now.';
  }
  if (to && to > player.queue.tracks.length) throw new UserError(`There are only ${player.queue.tracks.length} songs in the queue.`);
  await player.skip(to ?? 0);
  return to ? `Skipped to song **${to}**.` : 'Skipped.';
}

// "1:30", "1:02:03", "90s" or "2m" -> ms
export function parsePosition(text) {
  const value = text.trim();
  if (/^\d+(:\d{1,2}){1,2}$/.test(value)) return value.split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000;
  const match = value.match(/^(\d+)\s*([sm]?)$/i);
  if (!match) return null;
  return Number(match[1]) * (match[2].toLowerCase() === 'm' ? 60_000 : 1000);
}

const FILTERS = {
  off: 'Off',
  bassboost: 'Bass boost',
  nightcore: 'Nightcore',
  vaporwave: 'Vaporwave',
  rotation: '8D',
  karaoke: 'Karaoke',
};

const commands = [
  play,
  control('pause', 'Pause or resume the music', null, async (i, player, t) => {
    const paused = await togglePause(player);
    await reply(i, { embeds: [note(t, paused ? 'pause' : 'play', paused ? 'Paused.' : 'Resumed.')] });
  }),
  control('skip', 'Skip the current song', (d) => d.addIntegerOption((o) => o.setName('to').setDescription('Jump to this position in the queue').setMinValue(1)), async (i, player, t) => {
    await reply(i, { embeds: [note(t, 'skip', await skip(player, i.options.getInteger('to')))] });
  }),
  control('stop', 'Stop the music, clear the queue and leave', null, async (i, player, t) => {
    await removeNowPlaying(i.client, player);
    await player.destroy();
    await reply(i, { embeds: [note(t, 'stop', 'Stopped and left the voice channel.')] });
  }),
  control('volume', 'Change the volume', (d) => d.addIntegerOption((o) => o.setName('level').setDescription('1 to 150 (100 is normal)').setRequired(true).setMinValue(1).setMaxValue(150)), async (i, player, t) => {
    const level = i.options.getInteger('level', true);
    await player.setVolume(level);
    await reply(i, { embeds: [note(t, 'volume', `Volume set to **${level}%**.`)] });
  }),
  control('loop', 'Repeat the current song or the whole queue', (d) => d.addStringOption((o) => o.setName('mode').setDescription('What to repeat').setRequired(true).addChoices(
    { name: 'Off', value: 'off' }, { name: 'This song', value: 'track' }, { name: 'Whole queue', value: 'queue' },
  )), async (i, player, t) => {
    const mode = i.options.getString('mode', true);
    await player.setRepeatMode(mode);
    await reply(i, { embeds: [note(t, mode === 'track' ? 'loopTrack' : 'loop', `Loop: **${LOOP_LABEL[mode]}**.`)] });
  }),
  control('shuffle', 'Shuffle the queue', null, async (i, player, t) => {
    if (player.queue.tracks.length < 2) throw new UserError('Add a few more songs before shuffling.');
    await player.queue.shuffle();
    await reply(i, { embeds: [note(t, 'shuffle', `Shuffled **${player.queue.tracks.length}** songs.`)] });
  }),
  control('seek', 'Jump to a time in the current song', (d) => d.addStringOption((o) => o.setName('time').setDescription('Like 1:30 or 90s').setRequired(true).setMaxLength(12)), async (i, player, t) => {
    const track = player.queue.current;
    if (!track.info.isSeekable || track.info.isStream) throw new UserError("You can't jump around in this song.");
    const position = parsePosition(i.options.getString('time', true));
    if (position === null || position > track.info.duration) throw new UserError(`Use a time like 1:30, within the song's length (${clock(track.info.duration)}).`);
    await player.seek(position);
    await reply(i, { embeds: [note(t, 'clock', `Jumped to **${clock(position)}**.`)] });
  }),
  control('remove', 'Remove a song from the queue', (d) => d.addIntegerOption((o) => o.setName('position').setDescription('Position in the queue (see /queue)').setRequired(true).setMinValue(1)), async (i, player, t) => {
    const position = i.options.getInteger('position', true);
    if (position > player.queue.tracks.length) throw new UserError(`There are only ${player.queue.tracks.length} songs in the queue.`);
    const result = await player.queue.remove(position - 1);
    const removed = result?.removed[0];
    await reply(i, { embeds: [note(t, 'purge', removed ? `Removed **${trackLink(removed)}**.` : 'Removed.')] });
  }),
  control('filter', 'Apply a sound effect', (d) => d.addStringOption((o) => o.setName('effect').setDescription('Effect').setRequired(true)
    .addChoices(...Object.entries(FILTERS).map(([value, name]) => ({ name, value })))), async (i, player, t) => {
    const effect = i.options.getString('effect', true);
    const filters = player.filterManager;
    await filters.resetFilters();
    await filters.clearEQ();
    if (effect === 'bassboost') await filters.setEQPreset('BassboostMedium');
    if (effect === 'nightcore') await filters.toggleNightcore();
    if (effect === 'vaporwave') await filters.toggleVaporwave();
    if (effect === 'rotation') await filters.toggleRotation(0.2);
    if (effect === 'karaoke') await filters.toggleKaraoke();
    await reply(i, { embeds: [note(t, 'music', effect === 'off' ? 'Effects cleared.' : `Effect: **${FILTERS[effect]}**. It can take a few seconds to kick in.`)] });
  }),
  {
    data: new SlashCommandBuilder().setName('nowplaying').setDescription('Show the current song'),
    async run(interaction) {
      const player = currentPlayer(interaction);
      const t = theme(interaction.guildId);
      await reply(interaction, { embeds: [nowPlayingEmbed(t, player)], components: controls(t, player) });
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('queue')
      .setDescription('Show the upcoming songs')
      .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
    async run(interaction) {
      const player = currentPlayer(interaction);
      const t = theme(interaction.guildId);
      const tracks = player.queue.tracks;
      const pages = Math.max(1, Math.ceil(tracks.length / 10));
      const page = Math.min(interaction.options.getInteger('page') ?? 1, pages);
      const lines = tracks.slice((page - 1) * 10, page * 10).map((track, i) => `**${(page - 1) * 10 + i + 1}.** ${trackLink(track)} · \`${length(track)}\``);
      const total = tracks.reduce((sum, track) => sum + (track.info.isStream ? 0 : track.info.duration ?? 0), 0);
      await reply(interaction, {
        embeds: [embed(t, {
          title: `${t.e('queue')} Queue`,
          text: `**Now:** ${trackLink(player.queue.current)} · \`${length(player.queue.current)}\`\n\n${lines.join('\n') || 'Nothing else queued.'}`,
        }).setFooter({ text: `Page ${page}/${pages} · ${tracks.length} songs · ${clock(total)} total` })],
      });
    },
  },
];

// Now-playing buttons.
async function onButton(interaction, [action]) {
  const player = currentPlayer(interaction);
  checkControl(interaction, player);
  const t = theme(interaction.guildId);
  const refresh = () => interaction.update({ embeds: [nowPlayingEmbed(t, player)], components: controls(t, player) });

  if (action === 'pause') {
    await togglePause(player);
    await refresh();
  } else if (action === 'loop') {
    await player.setRepeatMode({ off: 'track', track: 'queue', queue: 'off' }[player.repeatMode]);
    await refresh();
  } else if (action === 'skip') {
    await interaction.reply({ embeds: [note(t, 'skip', await skip(player))], flags: MessageFlags.Ephemeral });
  } else if (action === 'shuffle') {
    if (player.queue.tracks.length < 2) throw new UserError('Add a few more songs before shuffling.');
    await player.queue.shuffle();
    await interaction.reply({ embeds: [note(t, 'shuffle', 'Shuffled the queue.')], flags: MessageFlags.Ephemeral });
  } else if (action === 'stop') {
    player.set('nowPlaying', null); // this message becomes the "stopped" note instead of being deleted
    await player.destroy();
    await interaction.update({ embeds: [note(t, 'stop', `Stopped by ${interaction.user}.`)], components: [] });
  }
}

const listeners = (guild, channelId) => guild.channels.cache.get(channelId)?.members.filter((m) => !m.user.bot).size ?? 0;

// Leaves when everyone else has been gone from the voice channel for a minute.
function watchEmptyChannel(client, guild) {
  const player = manager.getPlayer(guild.id);
  clearTimeout(leaveTimers.get(guild.id));
  leaveTimers.delete(guild.id);
  if (!player?.voiceChannelId || listeners(guild, player.voiceChannelId) > 0) return;
  leaveTimers.set(guild.id, setTimeout(async () => {
    leaveTimers.delete(guild.id);
    const still = manager.getPlayer(guild.id);
    if (!still || listeners(guild, still.voiceChannelId) > 0) return;
    const text = textChannel(client, still);
    await still.destroy();
    await text?.send({ embeds: [note(theme(guild.id), 'stop', 'Left the voice channel because everyone else left.')] }).catch(() => {});
  }, 60_000));
}

export default {
  name: 'Music',
  slot: 'music',
  module: 'music',
  commands,
  components: { music: onButton },

  register(client) {
    const node = lavalinkNode();
    if (!node) {
      console.log('[music] LAVALINK_HOST is not set, so music is off. See README.md to connect a Lavalink server.');
      return;
    }
    manager = new LavalinkManager({
      nodes: [node],
      sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard?.send(payload),
      autoSkip: true,
      playerOptions: {
        defaultSearchPlatform: SEARCH,
        onDisconnect: { autoReconnect: false, destroyPlayer: true },
        onEmptyQueue: { destroyAfterMs: 120_000 },
        requesterTransformer: (user) => ({ id: user.id, username: user.username }),
      },
      queueOptions: { maxPreviousTracks: 25 },
    });

    client.on(Events.Raw, (data) => manager.sendRawData(data));
    client.once(Events.ClientReady, () => manager.init({ id: client.user.id, username: client.user.username }));

    manager.nodeManager.on('connect', (n) => console.log(`[music] Connected to Lavalink node "${n.id}".`));
    manager.nodeManager.on('disconnect', (n, reason) => console.warn(`[music] Lavalink node "${n.id}" disconnected: ${reason?.reason ?? 'unknown reason'}`));
    manager.nodeManager.on('error', (n, error) => console.warn(`[music] Lavalink node "${n.id}" error: ${error?.message ?? error}`));

    manager.on('trackStart', async (player) => {
      await removeNowPlaying(client, player);
      if (!getGuild(player.guildId).music.announce) return;
      const t = theme(player.guildId);
      const message = await textChannel(client, player)?.send({ embeds: [nowPlayingEmbed(t, player)], components: controls(t, player) }).catch(() => null);
      if (message) player.set('nowPlaying', { channelId: message.channelId, messageId: message.id });
    });

    manager.on('queueEnd', async (player) => {
      await removeNowPlaying(client, player);
      await textChannel(client, player)?.send({ embeds: [note(theme(player.guildId), 'queue', 'The queue is finished. Add more with `/play`.')] }).catch(() => {});
    });

    manager.on('trackError', async (player, track) => {
      await textChannel(client, player)?.send({ embeds: [note(theme(player.guildId), 'error', `Couldn't play **${track ? truncate(track.info.title, 80) : 'that song'}**, skipping it.`, 'error')] }).catch(() => {});
    });

    manager.on('playerDestroy', (player) => removeNowPlaying(client, player));

    client.on(Events.VoiceStateUpdate, (before, after) => {
      if (manager.getPlayer(after.guild.id)) watchEmptyChannel(client, after.guild);
    });
  },
};
