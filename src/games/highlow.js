// Higher or Lower: guess the next card and keep the streak alive.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { embed, theme } from '../theme.js';
import { UserError } from '../util.js';
import { cardText, newDeck } from './cards.js';
import { getBest, recordBest } from './records.js';

const IDLE_MS = 300_000;

const games = new Map(); // message id -> game

// Aces are high (14). An equal rank survives without adding to the streak.
export function judge(current, next, guess) {
  if (next.rank === current.rank) return 'same';
  return (next.rank > current.rank) === (guess === 'higher') ? 'right' : 'wrong';
}

const draw = (state) => {
  if (!state.deck.length) state.deck = state.deckFor();
  return state.deck.pop();
};

function resultText(state) {
  if (state.result === 'wrong') {
    return `The next card was **${cardText(state.lastCard)}**. You guessed ${state.lastGuess}.`;
  }
  if (state.result === 'cash') return 'You cashed out.';
  return 'Time ran out. The game is over.';
}

function bestLine(state) {
  return state.isNewBest ? `Best: **${state.best}** (New best!)` : `Best: **${state.best}**`;
}

export function gamePayload(state) {
  const t = theme(state.guildId);
  const lines = [`# ${cardText(state.current)}`, ''];
  if (state.phase === 'done') {
    lines.push(resultText(state), '', `Final streak: **${state.streak}**`);
  } else {
    if (state.note) lines.push(state.note);
    lines.push('Will the next card be higher or lower?', '', `Streak: **${state.streak}**`);
  }
  lines.push(bestLine(state));

  const done = state.phase === 'done';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('hilo:high').setLabel('Higher').setStyle(ButtonStyle.Primary).setDisabled(done),
    new ButtonBuilder().setCustomId('hilo:low').setLabel('Lower').setStyle(ButtonStyle.Primary).setDisabled(done),
    new ButtonBuilder().setCustomId('hilo:cash').setLabel('Cash out').setStyle(ButtonStyle.Secondary).setDisabled(done),
  );
  return {
    embeds: [embed(t, { title: `${t.e('dice')} Higher or Lower`, text: lines.join('\n') })],
    components: [row],
    allowedMentions: { parse: [] },
  };
}

function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), IDLE_MS);
  state.timer.unref?.();
}

function finish(state, result, extra = {}) {
  clearTimeout(state.timer);
  state.timer = null;
  games.delete(state.messageId);
  state.phase = 'done';
  state.result = result;
  Object.assign(state, extra);
  const saved = recordBest(state.guildId, state.userId, 'highlow', state.streak);
  state.best = Math.max(state.best, saved.best, state.streak);
  state.isNewBest = saved.isNew;
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  finish(state, 'timeout');
  state.message?.edit(gamePayload(state)).catch(() => {});
}

async function start(interaction, { deckFor = () => newDeck() } = {}) {
  const state = {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    messageId: null,
    message: null,
    deckFor,
    deck: deckFor(),
    current: null,
    streak: 0,
    best: getBest(interaction.guildId, interaction.user.id, 'highlow'),
    isNewBest: false,
    note: '',
    result: null,
    lastCard: null,
    lastGuess: null,
    phase: 'playing',
    timer: null,
  };
  state.current = draw(state);
  await interaction.reply(gamePayload(state));
  const message = await interaction.fetchReply();
  state.message = message;
  state.messageId = message.id;
  games.set(message.id, state);
  arm(state);
}

async function onHighlow(interaction, [action]) {
  const state = games.get(interaction.message.id);
  if (!state || state.guildId !== interaction.guildId) {
    throw new UserError('This game has ended. Start a new one with `/game highlow`.');
  }
  if (interaction.user.id !== state.userId) throw new UserError("This isn't your game.");
  if (state.phase !== 'playing') {
    throw new UserError('This game has ended. Start a new one with `/game highlow`.');
  }

  if (action === 'cash') {
    finish(state, 'cash');
  } else if (action === 'high' || action === 'low') {
    const guess = action === 'high' ? 'higher' : 'lower';
    const next = draw(state);
    const verdict = judge(state.current, next, guess);
    state.current = next;
    if (verdict === 'wrong') {
      finish(state, 'wrong', { lastCard: next, lastGuess: guess });
    } else {
      if (verdict === 'right') state.streak += 1;
      state.best = Math.max(state.best, state.streak);
      state.note = verdict === 'same' ? 'Same rank, you survive.' : 'Right! You guessed correctly.';
      arm(state);
    }
  } else {
    return;
  }
  await interaction.update(gamePayload(state));
}

export default {
  key: 'highlow',
  description: 'Guess if the next card is higher or lower',
  start,
  components: { hilo: onHighlow },
};
