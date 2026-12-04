// Word scramble: the bot posts mixed-up letters and the first person to type the word wins.
import { Events, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { addXp } from '../features/leveling.js';
import { embed, note, reply, theme } from '../theme.js';
import { getGuild } from '../settings.js';
import { UserError } from '../util.js';
import { COMMON, randomWord } from './words.js';

export const ROUND_MS = 60_000; // a round lasts a minute
export const MIN_MESSAGES = 5; // automatic rounds need some chatter first
const TICK_MS = 60_000;
const MAX_ATTEMPTS = 12;

// Mixes the letters of a word and returns them uppercase and spaced: "T A N L E P".
// The order is never the word itself when a different order is possible.
export function scramble(word, rng = Math.random) {
  const letters = [...String(word).toUpperCase()];
  if (letters.length < 2) return letters.join(' ');
  const target = letters.join('');
  const draw = () => Math.min(letters.length - 1, Math.floor(rng() * letters.length));
  const mix = () => {
    const out = [...letters];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = draw();
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const out = mix();
    if (out.join('') !== target) return out.join(' ');
  }
  if (new Set(letters).size === 1) return target.split('').join(' ');
  // Very unlucky draws: one rotation is always a different order when the letters differ.
  return [...letters.slice(1), letters[0]].join(' ');
}

// True when a message is exactly the answer, ignoring case and surrounding spaces.
export function isAnswer(content, word) {
  const answer = String(word ?? '').trim().toLowerCase();
  if (!answer) return false;
  return String(content ?? '').trim().toLowerCase() === answer;
}

// Automatic rounds start when enough time and enough messages have passed since the last one.
export function shouldStartRound({ lastRoundAt = 0, now = Date.now(), everyMinutes = 30, messagesSince = 0 } = {}) {
  if (!Number.isFinite(everyMinutes) || everyMinutes <= 0) return false;
  if (!Number.isFinite(messagesSince) || messagesSince < MIN_MESSAGES) return false;
  return now - (lastRoundAt ?? 0) >= everyMinutes * 60_000;
}

// The round message: the scrambled letters and the rule.
export function roundPayload(round) {
  const t = theme(round.guildId);
  return {
    content: '',
    embeds: [embed(t, {
      title: `${t.e('dice')} Word scramble`,
      text: `\`\`\`\n${round.scrambled}\n\`\`\`\nFirst to type the word wins. You have ${Math.round(ROUND_MS / 1000)} seconds.`,
    })],
    allowedMentions: { parse: [] },
  };
}

export const winnerPayload = (userId, word, xp = 0) => ({
  content: `<@${userId}> got it: **${word}**${xp > 0 ? ` and earns ${xp} XP` : ''}`,
  allowedMentions: { parse: [] },
});

export const timeoutPayload = (word) => ({
  content: `Time's up. The word was **${word}**.`,
  allowedMentions: { parse: [] },
});

const rounds = new Map(); // channel id -> round
const counts = new Map(); // channel id -> messages since its last round
const lastRound = new Map(); // guild id -> when its last round started

async function beginRound({ guild, guildId, channel, channelId, xp = 0, now = Date.now() }) {
  const word = randomWord(COMMON, 5, 7);
  const round = {
    guild,
    guildId,
    channel,
    channelId,
    word,
    scrambled: scramble(word),
    xp,
    answered: false,
    message: null,
    timer: null,
    startedAt: now,
  };
  rounds.set(channelId, round);
  try {
    round.message = await channel.send(roundPayload(round));
  } catch (error) {
    rounds.delete(channelId);
    throw error;
  }
  lastRound.set(guildId, now);
  counts.set(channelId, 0);
  round.timer = setTimeout(() => expire(round), ROUND_MS);
  round.timer.unref?.();
  return round;
}

function expire(round) {
  if (rounds.get(round.channelId) !== round || round.answered) return;
  rounds.delete(round.channelId);
  round.channel.send(timeoutPayload(round.word)).catch(() => {});
}

async function finishRound(round, message) {
  if (rounds.get(round.channelId) !== round || round.answered) return;
  round.answered = true;
  clearTimeout(round.timer);
  rounds.delete(round.channelId);

  await message.react('✅').catch(() => {});
  let xp = 0;
  const settings = getGuild(round.guildId);
  if (round.xp > 0 && settings.modules.leveling) {
    let member = message.member;
    if (!member && round.guild?.members?.fetch) {
      member = await round.guild.members.fetch(message.author.id).catch(() => null);
    }
    if (member) {
      try {
        await addXp(round.guild, member, round.xp, message.channel);
        xp = round.xp;
      } catch (error) {
        console.warn(`[scramble] XP failed in ${round.guildId}: ${error.message}`);
      }
    }
  }
  await message.channel.send(winnerPayload(message.author.id, round.word, xp)).catch(() => {});
}

async function onMessage(message) {
  if (!message?.guildId || message.author?.bot || message.webhookId || message.system) return;
  const round = rounds.get(message.channelId);
  if (round && round.guildId === message.guildId && !round.answered && isAnswer(message.content, round.word)) {
    await finishRound(round, message);
    return;
  }
  const settings = getGuild(message.guildId);
  if (!settings.modules.games || settings.games.scrambleChannel !== message.channelId) return;
  counts.set(message.channelId, (counts.get(message.channelId) ?? 0) + 1);
}

// One pass over every server, once a minute. A slow pass never overlaps the next.
let ticking = false;
async function tick(client, now = Date.now()) {
  if (ticking) return;
  ticking = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      const settings = getGuild(guild.id);
      if (!settings.modules.games) continue;
      const channelId = settings.games.scrambleChannel;
      if (!channelId) continue;
      const channel = guild.channels.cache.get(channelId);
      if (!channel?.isTextBased?.()) continue;
      const permissions = guild.members?.me && channel.permissionsFor?.(guild.members.me);
      if (permissions && !permissions.has(PermissionFlagsBits.SendMessages)) continue;
      if (rounds.has(channelId)) continue;
      if (!shouldStartRound({
        lastRoundAt: lastRound.get(guild.id) ?? 0,
        now,
        everyMinutes: settings.games.scrambleEvery,
        messagesSince: counts.get(channelId) ?? 0,
      })) continue;

      const xp = settings.modules.leveling ? settings.games.scrambleXp : 0;
      try {
        await beginRound({ guild, guildId: guild.id, channel, channelId, xp, now });
      } catch (error) {
        console.warn(`[scramble] ${guild.id}: ${error.message}`);
      }
    }
  } finally {
    ticking = false;
  }
}

async function start(interaction) {
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  if (rounds.has(interaction.channelId)) throw new UserError('A word scramble is already running in this channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await beginRound({
    guild: interaction.guild,
    guildId: interaction.guildId,
    channel: interaction.channel,
    channelId: interaction.channelId,
    xp: 0,
  });
  const t = theme(interaction.guildId);
  await reply(interaction, {
    embeds: [note(t, 'dice', 'Round started. No XP for rounds started with /game scramble.')],
  });
}

export default {
  key: 'scramble',
  description: 'Unscramble the word before anyone else',
  async start(interaction) {
    await start(interaction);
  },
  components: {},
  register(client) {
    client.on(Events.MessageCreate, (message) => {
      onMessage(message).catch((error) => console.warn(`[scramble] ${message?.guildId}: ${error.message}`));
    });
    const timer = setInterval(() => {
      tick(client).catch((error) => console.warn(`[scramble] ${error.message}`));
    }, TICK_MS);
    timer.unref?.();
  },
};
