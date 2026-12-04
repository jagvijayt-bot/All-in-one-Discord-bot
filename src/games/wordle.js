// Daily Wordle: one word per server per UTC day, played privately and saved in SQLite.
import { createHash } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { sql } from '../db.js';
import { embed, reply, theme } from '../theme.js';
import { UserError } from '../util.js';
import { ALLOWED5, ANSWERS5 } from './words.js';

const MAX_GUESSES = 6;
const DAY_MS = 86_400_000;
const SQUARES = { g: '🟩', y: '🟨', b: '⬛' };

// 'YYYY-MM-DD' in UTC.
export const dayKey = (date = new Date()) => new Date(date).toISOString().slice(0, 10);

const previousDay = (day) => dayKey(new Date(`${day}T00:00:00Z`).getTime() - DAY_MS);

// Whole days since 1 January 2026, plus one.
export function puzzleNumber(day) {
  const start = Date.UTC(2026, 0, 1);
  return Math.floor((new Date(`${day}T00:00:00Z`).getTime() - start) / DAY_MS) + 1;
}

// The same server gets the same word all day, picked from the answer list by a hash.
export function wordFor(guildId, day) {
  const hash = createHash('sha256').update(`${guildId}:${day}`).digest();
  return ANSWERS5[hash.readUInt32BE(0) % ANSWERS5.length];
}

// Greens first, then yellows limited by how many of each letter the answer has left.
export function scoreGuess(guess, answer) {
  const marks = Array(guess.length).fill('b');
  const left = new Map();
  for (let i = 0; i < answer.length; i += 1) {
    if (guess[i] === answer[i]) marks[i] = 'g';
    else left.set(answer[i], (left.get(answer[i]) ?? 0) + 1);
  }
  for (let i = 0; i < guess.length; i += 1) {
    if (marks[i] === 'g') continue;
    const count = left.get(guess[i]) ?? 0;
    if (count > 0) {
      marks[i] = 'y';
      left.set(guess[i], count - 1);
    }
  }
  return marks;
}

// Streak after solving on `day`: consecutive wins grow it, a missed day starts again at one.
export function nextStreak(stats, day) {
  const streak = stats?.last_win_day === previousDay(day) ? (stats.streak ?? 0) + 1 : 1;
  return { streak, best_streak: Math.max(streak, stats?.best_streak ?? 0) };
}

const playRow = (guildId, userId, day) =>
  sql('SELECT guesses, done, solved FROM wordle_plays WHERE guild_id = ? AND user_id = ? AND day = ?')
    .get(guildId, userId, day);

const statsRow = (guildId, userId) =>
  sql('SELECT played, wins, streak, best_streak, last_win_day FROM wordle_stats WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);

// Today's play for a member, with the answer for that server and day.
export function loadPlay(guildId, userId, day) {
  const row = playRow(guildId, userId, day);
  return {
    guildId,
    userId,
    day,
    answer: wordFor(guildId, day),
    guesses: row ? JSON.parse(row.guesses) : [],
    done: Boolean(row?.done),
    solved: Boolean(row?.solved),
  };
}

function savePlay(state) {
  sql(
    `INSERT INTO wordle_plays (guild_id, user_id, day, guesses, done, solved) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(guild_id, user_id, day) DO UPDATE SET
       guesses = excluded.guesses, done = excluded.done, solved = excluded.solved`,
  ).run(state.guildId, state.userId, state.day, JSON.stringify(state.guesses), state.done ? 1 : 0, state.solved ? 1 : 0);
}

function recordResult(state) {
  const stats = statsRow(state.guildId, state.userId) ?? {
    played: 0, wins: 0, streak: 0, best_streak: 0, last_win_day: null,
  };
  const played = stats.played + 1;
  if (state.solved) {
    const { streak, best_streak } = nextStreak(stats, state.day);
    sql(
      `INSERT INTO wordle_stats (guild_id, user_id, played, wins, streak, best_streak, last_win_day)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(guild_id, user_id) DO UPDATE SET
         played = excluded.played, wins = excluded.wins, streak = excluded.streak,
         best_streak = excluded.best_streak, last_win_day = excluded.last_win_day`,
    ).run(state.guildId, state.userId, played, stats.wins + 1, streak, best_streak, state.day);
    return;
  }
  sql(
    `INSERT INTO wordle_stats (guild_id, user_id, played, wins, streak, best_streak, last_win_day)
     VALUES (?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(guild_id, user_id) DO UPDATE SET
       played = excluded.played, wins = excluded.wins, streak = 0, best_streak = excluded.best_streak`,
  ).run(state.guildId, state.userId, played, stats.wins, stats.best_streak, stats.last_win_day ?? null);
}

// A streak only stands while the last win was today or yesterday.
function currentStreak(stats, day) {
  if (!stats?.last_win_day) return 0;
  return stats.last_win_day >= previousDay(day) ? stats.streak : 0;
}

// Letters that appeared in a guess but never scored, so they are not in the word.
function absentLetters(state) {
  const guessed = new Set();
  const known = new Set();
  for (const word of state.guesses) {
    const marks = scoreGuess(word, state.answer);
    for (let i = 0; i < word.length; i += 1) {
      guessed.add(word[i]);
      if (marks[i] !== 'b') known.add(word[i]);
    }
  }
  return [...guessed].filter((letter) => !known.has(letter)).sort();
}

function boardText(state) {
  const rows = state.guesses.map((word) => {
    const squares = scoreGuess(word, state.answer).map((mark) => SQUARES[mark]).join('');
    return `${squares}  \`${[...word.toUpperCase()].join(' ')}\``;
  });
  const parts = [];
  if (rows.length) parts.push(rows.join('\n'));
  const absent = absentLetters(state);
  if (absent.length) parts.push(`Not in the word: \`${absent.join(' ').toUpperCase()}\``);
  if (state.solved) parts.push(`Solved in ${state.guesses.length}/${MAX_GUESSES}.`);
  else if (state.done) parts.push(`Out of guesses. The word was **${state.answer.toUpperCase()}**.`);
  else {
    const left = MAX_GUESSES - state.guesses.length;
    parts.push(`${left} ${left === 1 ? 'guess' : 'guesses'} left.`);
  }
  return parts.join('\n\n');
}

function boardRows(state) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('wordle:guess').setLabel('Guess').setStyle(ButtonStyle.Primary).setDisabled(state.done),
    new ButtonBuilder().setCustomId('wordle:share').setLabel('Share').setStyle(ButtonStyle.Secondary).setDisabled(!state.done),
    new ButtonBuilder().setCustomId('wordle:leaderboard').setLabel('Leaderboard').setStyle(ButtonStyle.Secondary),
  )];
}

export function boardPayload(state) {
  const t = theme(state.guildId);
  return {
    embeds: [embed(t, { title: `${t.e('dice')} Wordle #${puzzleNumber(state.day)}`, text: boardText(state) })],
    components: boardRows(state),
    allowedMentions: { parse: [] },
  };
}

// The public share: squares only, never the letters.
export function sharePayload(state) {
  const stats = statsRow(state.guildId, state.userId);
  const squares = state.guesses.map((word) => scoreGuess(word, state.answer).map((mark) => SQUARES[mark]).join(''));
  const result = state.solved ? `${state.guesses.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
  const content = [
    `<@${state.userId}> Wordle #${puzzleNumber(state.day)}  ${result}`,
    ...squares,
    `🔥 streak ${currentStreak(stats, state.day)}`,
  ].join('\n');
  return { content, allowedMentions: { parse: [] } };
}

export function leaderboardPayload(guildId, userId, day = dayKey()) {
  const t = theme(guildId);
  const rows = sql('SELECT user_id, played, wins, streak, best_streak, last_win_day FROM wordle_stats WHERE guild_id = ?')
    .all(guildId)
    .map((row) => ({ ...row, streak: currentStreak(row, day) }))
    .sort((a, b) => b.streak - a.streak || b.wins - a.wins || b.played - a.played);
  const top = rows.slice(0, 10).map((row, index) =>
    `${index + 1}. <@${row.user_id}> · 🔥 ${row.streak} · ${row.wins} ${row.wins === 1 ? 'win' : 'wins'}`);
  const mine = rows.find((row) => row.user_id === userId);
  const played = mine?.played ?? 0;
  const percent = played ? Math.round((mine.wins / played) * 100) : 0;
  const text = [
    top.length ? top.join('\n') : 'Nobody has played yet. Be the first.',
    '',
    `**You** · played ${played} · won ${percent}% · streak ${mine?.streak ?? 0} · best ${mine?.best_streak ?? 0}`,
  ].join('\n');
  return {
    embeds: [embed(t, { title: `${t.e('dice')} Wordle leaderboard`, text })],
    allowedMentions: { parse: [] },
  };
}

function requireGuild(interaction) {
  if (!interaction.guildId) throw new UserError('Play this in a server.');
  return interaction.guildId;
}

async function startGame(interaction) {
  const guildId = requireGuild(interaction);
  const state = loadPlay(guildId, interaction.user.id, dayKey());
  await reply(interaction, { ...boardPayload(state), flags: MessageFlags.Ephemeral });
}

async function openGuess(interaction) {
  const guildId = requireGuild(interaction);
  const state = loadPlay(guildId, interaction.user.id, dayKey());
  if (state.done) throw new UserError("You already finished today's puzzle.");
  const modal = new ModalBuilder()
    .setCustomId('wordle:guess')
    .setTitle(`Wordle #${puzzleNumber(state.day)}`)
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('word')
        .setLabel('Your guess')
        .setStyle(TextInputStyle.Short)
        .setMinLength(5)
        .setMaxLength(5)
        .setPlaceholder('Five letters')
        .setRequired(true),
    ));
  await interaction.showModal(modal);
}

async function submitGuess(interaction) {
  const guildId = requireGuild(interaction);
  const day = dayKey();
  const state = loadPlay(guildId, interaction.user.id, day);
  if (state.done) throw new UserError("You already finished today's puzzle.");
  const guess = interaction.fields.getTextInputValue('word').trim().toLowerCase();
  if (!/^[a-z]{5}$/.test(guess)) throw new UserError('Guesses are five letters.');
  if (!ALLOWED5.has(guess) && !ANSWERS5.includes(guess)) throw new UserError("That isn't in my word list.");
  if (state.guesses.includes(guess)) throw new UserError('You already guessed that word.');

  state.guesses.push(guess);
  state.solved = guess === state.answer;
  state.done = state.solved || state.guesses.length >= MAX_GUESSES;
  savePlay(state);
  if (state.done) recordResult(state);

  const payload = boardPayload(state);
  if (interaction.isFromMessage()) await interaction.update(payload);
  else await reply(interaction, { ...payload, flags: MessageFlags.Ephemeral });
}

async function share(interaction) {
  const guildId = requireGuild(interaction);
  const state = loadPlay(guildId, interaction.user.id, dayKey());
  if (!state.done) throw new UserError("Finish today's puzzle before sharing.");
  await interaction.reply(sharePayload(state));
}

async function leaderboard(interaction) {
  const guildId = requireGuild(interaction);
  await reply(interaction, {
    ...leaderboardPayload(guildId, interaction.user.id),
    flags: MessageFlags.Ephemeral,
  });
}

async function onComponent(interaction, [action]) {
  if (action === 'leaderboard') await leaderboard(interaction);
  else if (action === 'share') await share(interaction);
  else if (action === 'guess') {
    if (interaction.isModalSubmit()) await submitGuess(interaction);
    else await openGuess(interaction);
  } else throw new UserError('That button is out of date. Run `/game wordle` again.');
}

export default {
  key: 'wordle',
  description: "Guess today's five-letter word in six tries",
  async start(interaction) {
    await startGame(interaction);
  },
  components: { wordle: onComponent },
};
