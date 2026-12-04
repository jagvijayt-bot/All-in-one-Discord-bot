// Hangman: a co-op game in one channel. Anyone there can pick a letter or guess the whole word.
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';
import { COMMON, randomWord } from './words.js';

export const LIVES = 6; // wrong guesses before the game is lost
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const GUESS_MS = 300_000; // five minutes with no guesses ends the game
const EMPTY = 'No letters left';

const STAGES = [
  '  +---+\n  |   |\n      |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n  |   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n /    |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n / \\  |\n      |\n=========',
];

// The gallows at a given number of wrong guesses (0 to 6).
export function gallows(wrong) {
  const stage = Math.min(Math.max(0, Math.floor(Number(wrong) || 0)), LIVES);
  return STAGES[stage];
}

// The word with guessed letters shown and the rest as underscores: "_ _ A _ _".
export function maskWord(word, guessed = []) {
  const known = new Set([...guessed].map((letter) => String(letter).toUpperCase()));
  return [...String(word).toUpperCase()].map((letter) => (known.has(letter) ? letter : '_')).join(' ');
}

export const wrongLetters = (state) =>
  state.guessed.filter((letter) => !state.word.toUpperCase().includes(letter));

const revealed = (state) =>
  [...state.word.toUpperCase()].every((letter) => state.guessed.includes(letter));

// One guess. Returns { state, result }, where result is { type: 'letter' | 'word' | 'repeat' | 'invalid' }
// plus hit for letters. The old state is never changed.
export function applyGuess(state, input) {
  if (state.phase !== 'playing') return { state, result: { type: 'over' } };
  const clean = String(input ?? '').trim();
  if (/^[a-z]$/i.test(clean)) {
    const letter = clean.toUpperCase();
    if (state.guessed.includes(letter)) return { state, result: { type: 'repeat', letter } };
    const next = { ...state, guessed: [...state.guessed, letter] };
    if (state.word.toUpperCase().includes(letter)) {
      if (revealed(next)) next.phase = 'won';
      return { state: next, result: { type: 'letter', letter, hit: true } };
    }
    next.wrong = state.wrong + 1;
    if (next.wrong >= LIVES) next.phase = 'lost';
    return { state: next, result: { type: 'letter', letter, hit: false } };
  }
  if (!/^[a-z]+$/i.test(clean)) return { state, result: { type: 'invalid' } };

  const guess = clean.toLowerCase();
  if (guess === state.word.toLowerCase()) {
    return {
      state: { ...state, guessed: [...new Set(state.word.toUpperCase().split(''))], phase: 'won' },
      result: { type: 'word', correct: true },
    };
  }
  const next = { ...state, wrong: state.wrong + 1 };
  if (next.wrong >= LIVES) next.phase = 'lost';
  return { state: next, result: { type: 'word', correct: false } };
}

// The last line of the game: who won, or that the word is revealed.
function finalText(state) {
  const word = state.word.toUpperCase();
  if (state.phase === 'won') {
    const who = state.winnerId ? `<@${state.winnerId}>` : 'Someone';
    return state.reason === 'word'
      ? `${who} guessed the word: **${word}**.`
      : `${who} found the last letter. The word was **${word}**.`;
  }
  if (state.reason === 'giveup') {
    return `${state.starter ? `<@${state.starter}>` : 'The starter'} gave up. The word was **${word}**.`;
  }
  if (state.reason === 'timeout') return `Five minutes passed with no guesses. The word was **${word}**.`;
  return `Out of lives. The word was **${word}**.`;
}

function panelText(state) {
  const wrong = wrongLetters(state);
  const lines = [
    '```',
    gallows(state.wrong),
    '```',
    '```',
    maskWord(state.word, state.guessed),
    '```',
    `Lives left: **${Math.max(0, LIVES - state.wrong)}** of **${LIVES}**`,
    `Wrong letters: ${wrong.length ? wrong.join(' ') : 'none yet'}`,
  ];
  if (state.phase !== 'playing') lines.push('', finalText(state));
  return lines.join('\n');
}

function halfMenu(state, from, to, half, done) {
  const guessed = new Set(state.guessed);
  const options = ALPHABET
    .filter((letter) => letter >= from && letter <= to && !guessed.has(letter))
    .map((letter) => ({ label: letter, value: letter }));
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`hangman:pick${half}:${state.messageId}`)
    .setPlaceholder(options.length ? `Pick a letter (${from}–${to})` : `${EMPTY} (${from}–${to})`)
    .setDisabled(done || options.length === 0);
  return menu.addOptions(options.length ? options : [{ label: EMPTY, value: 'none' }]);
}

function hangmanRows(state) {
  const done = state.phase !== 'playing';
  return [
    new ActionRowBuilder().addComponents(halfMenu(state, 'A', 'M', 1, done)),
    new ActionRowBuilder().addComponents(halfMenu(state, 'N', 'Z', 2, done)),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`hangman:word:${state.messageId}`)
        .setLabel('Guess the word')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(done),
      new ButtonBuilder()
        .setCustomId(`hangman:giveup:${state.messageId}`)
        .setLabel('Give up')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(done),
    ),
  ];
}

// The whole game message: board, word, lives and controls.
export function panelPayload(state) {
  const t = theme(state.guildId);
  const tone = state.phase === 'won' ? 'success' : state.phase === 'lost' ? 'error' : 'primary';
  return {
    content: '',
    embeds: [embed(t, { tone, title: `${t.e('dice')} Hangman`, text: panelText(state) })],
    components: hangmanRows(state),
    allowedMentions: { parse: [] },
  };
}

const games = new Map(); // message id -> game

function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), GUESS_MS);
  state.timer.unref?.();
}

function expire(state) {
  if (games.get(state.messageId) !== state || state.phase !== 'playing') return;
  games.delete(state.messageId);
  state.phase = 'lost';
  state.reason = 'timeout';
  state.message.edit(panelPayload(state)).catch(() => {});
}

function findGame(interaction, id) {
  const state = games.get(id);
  if (!state || state.guildId !== interaction.guildId || state.channelId !== interaction.channelId) {
    throw new UserError('This game has ended. Start a new one with `/game hangman`.');
  }
  return state;
}

function commit(state, next, result, userId) {
  state.guessed = next.guessed;
  state.wrong = next.wrong;
  state.phase = next.phase;
  if (next.phase === 'won') {
    state.winnerId = userId;
    state.reason = result.type === 'word' ? 'word' : 'letter';
  } else if (next.phase === 'lost') {
    state.reason = 'letters';
  }
  if (next.phase === 'playing') arm(state);
  else {
    games.delete(state.messageId);
    clearTimeout(state.timer);
  }
}

async function start(interaction) {
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  const running = [...games.values()].find((game) => game.channelId === interaction.channelId);
  if (running) throw new UserError('A hangman game is already running in this channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const state = {
    word: randomWord(COMMON, 5, 8),
    guessed: [],
    wrong: 0,
    phase: 'playing',
    starter: interaction.user.id,
    winnerId: null,
    reason: null,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId: null,
    message: null,
    timer: null,
  };
  // The game is keyed by its message, so the message has to exist before the controls are built.
  const message = await interaction.channel.send({ content: 'Starting **Hangman**…', allowedMentions: { parse: [] } });
  state.messageId = message.id;
  state.message = message;
  games.set(message.id, state);
  await message.edit(panelPayload(state));
  arm(state);

  const t = theme(interaction.guildId);
  await reply(interaction, {
    embeds: [note(t, 'dice', 'Hangman started. Anyone in this channel can guess a letter.')],
  });
}

async function pick(interaction, id, letter) {
  const state = findGame(interaction, id);
  const { state: next, result } = applyGuess(state, letter);
  if (result.type === 'repeat') throw new UserError('That letter was already guessed.');
  if (result.type !== 'letter') throw new UserError('Pick a letter from the menu.');
  commit(state, next, result, interaction.user.id);
  await interaction.update(panelPayload(state));
}

async function openWordModal(interaction, id) {
  const state = findGame(interaction, id);
  if (state.phase !== 'playing') throw new UserError('This game has ended.');
  const modal = new ModalBuilder()
    .setCustomId(`hangman:modal:${state.messageId}`)
    .setTitle('Guess the word')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('guess')
        .setLabel('The whole word')
        .setStyle(TextInputStyle.Short)
        .setMaxLength(32)
        .setRequired(true),
    ));
  await interaction.showModal(modal);
}

function guessText(state, result) {
  if (state.phase === 'won') return 'You guessed it.';
  if (state.phase === 'lost') return `Out of lives. The word was **${state.word.toUpperCase()}**.`;
  const lives = Math.max(0, LIVES - state.wrong);
  if (result.type === 'letter') {
    return result.hit ? `Correct: **${result.letter}**.` : `No **${result.letter}**. **${lives}** lives left.`;
  }
  return `Not the word. **${lives}** lives left.`;
}

async function submitWord(interaction, id) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const state = findGame(interaction, id);
  const { state: next, result } = applyGuess(state, interaction.fields.getTextInputValue('guess'));
  if (result.type === 'invalid') throw new UserError('Type a word made of letters.');
  if (result.type === 'repeat') throw new UserError('That letter was already guessed.');
  commit(state, next, result, interaction.user.id);
  await state.message.edit(panelPayload(state));

  const t = theme(interaction.guildId);
  const tone = state.phase === 'won' ? 'success'
    : state.phase === 'lost' ? 'error'
      : result.type === 'letter' && result.hit ? 'success' : 'warning';
  await reply(interaction, {
    embeds: [note(t, tone, guessText(state, result), tone)],
    allowedMentions: { parse: [] },
  });
}

async function giveUp(interaction, id) {
  const state = findGame(interaction, id);
  if (interaction.user.id !== state.starter) {
    throw new UserError('Only the person who started this game can give up.');
  }
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.phase = 'lost';
  state.reason = 'giveup';
  await interaction.update(panelPayload(state));
}

async function onHangman(interaction, [action, id]) {
  if (interaction.isModalSubmit()) {
    if (action === 'modal') await submitWord(interaction, id);
    return;
  }
  if (interaction.isStringSelectMenu()) {
    await pick(interaction, id, interaction.values?.[0]);
    return;
  }
  if (action === 'word') await openWordModal(interaction, id);
  else if (action === 'giveup') await giveUp(interaction, id);
}

export default {
  key: 'hangman',
  description: 'Guess the hidden word one letter at a time',
  async start(interaction) {
    await start(interaction);
  },
  components: { hangman: onHangman },
};
