// Memory match: flip cards to find all 10 emoji pairs, solo or against another member.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';

export const EMOJIS = ['🍎', '🍌', '🍇', '🍉', '🍒', '🍋', '🥝', '🍑', '🍍', '🥥'];

const MOVE_MS = 120_000;
const SOLO_MS = 600_000;
const REVEAL_MS = 2_000;

const games = new Map(); // message id -> game state

export function newDeck(rng = Math.random) {
  const deck = [...EMOJIS, ...EMOJIS];
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.max(0, Math.min(i, Math.floor(rng() * (i + 1))));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function isCleared(state) {
  return state.matched.length === state.deck.length && state.matched.length > 0 && state.matched.every(Boolean);
}

// Flips card at `index`. Returns 'first', 'match', 'miss', or 'invalid'.
export function flip(state, index) {
  if (state.busy) return 'invalid';
  if (!Number.isInteger(index) || index < 0 || index >= state.deck.length) return 'invalid';
  if (state.matched[index] || state.open.includes(index) || state.open.length >= 2) return 'invalid';

  if (state.open.length === 0) {
    state.open.push(index);
    return 'first';
  }

  const first = state.open[0];
  state.open.push(index);
  state.moves = (state.moves ?? 0) + 1;

  if (state.deck[first] === state.deck[index]) {
    state.matched[first] = true;
    state.matched[index] = true;
    state.open = [];
    if (Array.isArray(state.scores) && typeof state.turn === 'number') {
      state.scores[state.turn] += 1;
    }
    return 'match';
  }

  state.busy = true;
  return 'miss';
}

export function closeMismatch(state) {
  state.open = [];
  state.busy = false;
  if (!state.solo) state.turn = 1 - state.turn;
}

export function createMemoryState({
  guildId,
  channelId = null,
  players,
  deck = newDeck(),
  messageId = null,
  phase = players.length === 1 ? 'playing' : 'pending',
}) {
  const solo = players.length === 1;
  return {
    guildId,
    channelId,
    solo,
    players,
    turn: 0,
    phase,
    deck,
    matched: Array(deck.length).fill(false),
    open: [],
    busy: false,
    moves: 0,
    scores: solo ? [0] : [0, 0],
    lastEvent: null,
    messageId,
    message: null,
    timer: null,
    flipTimer: null,
    reason: null,
    loser: undefined,
  };
}

function statusText(state) {
  const done = state.phase === 'done';
  if (state.solo) {
    const pairs = state.matched.filter(Boolean).length / 2;
    const header = `<@${state.players[0]}> · Pairs: **${pairs}/${EMOJIS.length}** · Moves: **${state.moves}**`;
    let status;
    if (done) {
      if (state.reason === 'cleared') status = `Cleared in ${state.moves} moves!`;
      else if (state.reason === 'forfeit') status = `<@${state.players[0]}> gave up after ${state.moves} ${state.moves === 1 ? 'move' : 'moves'}.`;
      else status = 'Game ended after 10 minutes of inactivity.';
    } else if (state.busy) {
      status = 'No match — flipping back...';
    } else if (state.open.length === 1) {
      status = 'Pick a second card.';
    } else if (state.lastEvent === 'match') {
      status = 'Match! Pick your next card.';
    } else {
      status = 'Pick a card to flip.';
    }
    return `${header}\n${status}`;
  }

  const [p0, p1] = state.players;
  const [s0, s1] = state.scores;
  const header = `<@${p0}> **${s0}** · <@${p1}> **${s1}**`;
  let status;
  if (done) {
    if (state.reason === 'cleared') {
      if (s0 > s1) status = `<@${p0}> wins ${s0}–${s1}!`;
      else if (s1 > s0) status = `<@${p1}> wins ${s1}–${s0}!`;
      else status = `It's a draw (${s0}–${s1}). Nobody wins.`;
    } else if (state.reason === 'forfeit') {
      status = `<@${state.players[state.loser]}> forfeited. <@${state.players[1 - state.loser]}> wins!`;
    } else {
      status = `<@${state.players[state.loser]}> ran out of time. <@${state.players[1 - state.loser]}> wins!`;
    }
  } else if (state.busy) {
    status = 'No match — flipping back...';
  } else {
    const cur = state.players[state.turn];
    if (state.open.length === 1) status = `<@${cur}>, pick a second card.`;
    else if (state.lastEvent === 'match') status = `<@${cur}> found a pair and goes again! You have 2 minutes.`;
    else status = `<@${cur}>'s turn. You have 2 minutes.`;
  }
  return `${header}\n${status}`;
}

function cardRows(state, done) {
  const rows = [];
  for (let row = 0; row < 4; row += 1) {
    const buttons = [];
    for (let col = 0; col < 5; col += 1) {
      const index = row * 5 + col;
      const btn = new ButtonBuilder().setCustomId(`memory:flip:${state.messageId}:${index}`);
      if (state.matched[index]) {
        btn.setEmoji(state.deck[index]).setStyle(ButtonStyle.Success).setDisabled(true);
      } else if (state.open.includes(index)) {
        btn.setEmoji(state.deck[index]).setStyle(state.busy ? ButtonStyle.Danger : ButtonStyle.Primary).setDisabled(true);
      } else if (done) {
        btn.setEmoji(state.deck[index]).setStyle(ButtonStyle.Secondary).setDisabled(true);
      } else {
        btn.setLabel('\u200b').setStyle(ButtonStyle.Secondary).setDisabled(state.busy);
      }
      buttons.push(btn);
    }
    rows.push(new ActionRowBuilder().addComponents(buttons));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`memory:forfeit:${state.messageId}`)
      .setLabel(state.solo ? 'Give up' : 'Forfeit')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(done),
  ));
  return rows;
}

export function boardPayload(state) {
  const t = theme(state.guildId);
  const done = state.phase === 'done';
  return {
    content: '',
    embeds: [embed(t, { title: `${t.e('dice')} Memory match`, text: statusText(state) })],
    components: cardRows(state, done),
    allowedMentions: { parse: [] },
  };
}

export function challengePayload(state) {
  const t = theme(state.guildId);
  const [challenger, opponent] = state.players;
  let text = `<@${challenger}> challenged <@${opponent}> to **Memory match**.\n<@${opponent}>, press **Accept** within 2 minutes to start.`;
  if (state.reason === 'declined') text = `<@${challenger}> challenged <@${opponent}> to **Memory match**, but they declined.`;
  if (state.reason === 'expired') text = `<@${challenger}> challenged <@${opponent}> to **Memory match**, but nobody answered in time.`;
  const done = state.phase === 'done';
  return {
    content: done ? '' : `<@${opponent}>`,
    embeds: [embed(t, { title: `${t.e('dice')} Memory match`, text })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`memory:accept:${state.messageId}`).setLabel('Accept').setStyle(ButtonStyle.Success).setDisabled(done),
      new ButtonBuilder().setCustomId(`memory:decline:${state.messageId}`).setLabel('Decline').setStyle(ButtonStyle.Danger).setDisabled(done),
    )],
    allowedMentions: done ? { parse: [] } : { users: [opponent] },
  };
}

function clearTimers(state) {
  clearTimeout(state.timer);
  clearTimeout(state.flipTimer);
}

function arm(state) {
  clearTimeout(state.timer);
  const ms = state.solo ? SOLO_MS : MOVE_MS;
  state.timer = setTimeout(() => expire(state), ms);
  state.timer.unref?.();
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  games.delete(state.messageId);
  clearTimers(state);
  const wasPending = state.phase === 'pending';
  state.phase = 'done';
  state.busy = false;
  state.open = [];
  if (wasPending) {
    state.reason = 'expired';
  } else {
    state.reason = 'timeout';
    if (!state.solo) state.loser = state.turn;
  }
  state.message.edit(wasPending ? challengePayload(state) : boardPayload(state)).catch(() => {});
}

function finish(state, reason) {
  games.delete(state.messageId);
  clearTimers(state);
  state.phase = 'done';
  state.busy = false;
  state.open = [];
  state.reason = reason;
}

function findGame(interaction, id) {
  const state = games.get(id);
  if (!state || state.guildId !== interaction.guildId) {
    throw new UserError('This game has ended. Start a new one with `/game memory`.');
  }
  return state;
}

async function start(interaction) {
  const opponent = interaction.options.getUser('opponent', false);
  if (!opponent) {
    await interaction.deferReply();
    const message = await interaction.fetchReply();
    const state = createMemoryState({
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      players: [interaction.user.id],
      messageId: message.id,
      phase: 'playing',
    });
    state.message = message;
    games.set(message.id, state);
    arm(state);
    await interaction.editReply(boardPayload(state));
    return;
  }

  if (opponent.id === interaction.user.id) throw new UserError("You can't play against yourself.");
  if (opponent.bot) throw new UserError('Pick a real person to play against.');
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const state = createMemoryState({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    players: [interaction.user.id, opponent.id],
    phase: 'pending',
  });
  const message = await interaction.channel.send({ content: `<@${opponent.id}>`, allowedMentions: { users: [opponent.id] } });
  state.messageId = message.id;
  state.message = message;
  games.set(message.id, state);
  await message.edit(challengePayload(state));
  arm(state);

  const t = theme(interaction.guildId);
  await reply(interaction, {
    embeds: [note(t, 'dice', `Challenge sent to <@${opponent.id}>.`)],
    allowedMentions: { parse: [] },
  });
}

async function accept(interaction, id) {
  const state = findGame(interaction, id);
  if (state.phase !== 'pending') throw new UserError('This game has already started.');
  if (interaction.user.id !== state.players[1]) throw new UserError('Only the person who was challenged can accept.');
  state.phase = 'playing';
  state.turn = 0;
  arm(state);
  await interaction.update(boardPayload(state));
}

async function decline(interaction, id) {
  const state = findGame(interaction, id);
  if (state.phase !== 'pending') throw new UserError('This game has already started.');
  if (interaction.user.id !== state.players[1]) throw new UserError('Only the person who was challenged can decline.');
  finish(state, 'declined');
  await interaction.update(challengePayload(state));
}

async function onFlip(interaction, id, index) {
  const state = findGame(interaction, id);
  if (!state.players.includes(interaction.user.id)) throw new UserError("This isn't your game.");
  if (state.phase !== 'playing') throw new UserError('This game has not started yet.');
  if (state.busy) throw new UserError('Wait a moment.');
  if (!state.solo && state.players[state.turn] !== interaction.user.id) throw new UserError("It's not your turn.");
  if (!Number.isInteger(index) || index < 0 || index >= state.deck.length) return;

  const result = flip(state, index);
  if (result === 'invalid') throw new UserError('That card is already flipped.');

  if (result === 'first') {
    state.lastEvent = null;
    arm(state);
    await interaction.update(boardPayload(state));
    return;
  }

  if (result === 'match') {
    if (isCleared(state)) {
      finish(state, 'cleared');
    } else {
      state.lastEvent = 'match';
      arm(state);
    }
    await interaction.update(boardPayload(state));
    return;
  }

  // Mismatch: show both cards for ~2 s with all cards disabled, then flip back via stored message.
  state.lastEvent = 'miss';
  clearTimeout(state.timer);
  try {
    await interaction.update(boardPayload(state));
  } finally {
    clearTimeout(state.flipTimer);
    state.flipTimer = setTimeout(() => {
      if (games.get(state.messageId) !== state || state.phase !== 'playing') return;
      closeMismatch(state);
      arm(state);
      state.message.edit(boardPayload(state)).catch(() => {});
    }, REVEAL_MS);
    state.flipTimer.unref?.();
  }
}

async function onForfeit(interaction, id) {
  const state = findGame(interaction, id);
  if (!state.players.includes(interaction.user.id)) throw new UserError("This isn't your game.");
  if (state.phase !== 'playing') throw new UserError('This game has not started yet.');
  state.loser = state.players.indexOf(interaction.user.id);
  finish(state, 'forfeit');
  await interaction.update(boardPayload(state));
}

async function onMemory(interaction, [action, id, extra]) {
  if (action === 'accept') await accept(interaction, id);
  else if (action === 'decline') await decline(interaction, id);
  else if (action === 'flip') await onFlip(interaction, id, Number(extra));
  else if (action === 'forfeit') await onForfeit(interaction, id);
}

export default {
  key: 'memory',
  description: 'Flip cards and find the pairs',
  options: (sub) => sub.addUserOption((o) => o
    .setName('opponent')
    .setDescription('Who you want to play (leave blank for solo)')
    .setRequired(false)),
  start,
  components: { memory: onMemory },
};
