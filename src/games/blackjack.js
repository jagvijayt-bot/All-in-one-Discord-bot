// Blackjack: one hand against Melon, played with buttons on the message.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { embed, theme } from '../theme.js';
import { UserError } from '../util.js';
import { cardText, newDeck } from './cards.js';
import { getBest, recordBest } from './records.js';

const IDLE_MS = 300_000;

const games = new Map(); // message id -> game

// Best non-busting total; `soft` means an ace is still counted as 11.
export function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    if (card.rank === 14) {
      aces += 1;
      total += 11;
    } else {
      total += Math.min(card.rank, 10);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return { total, soft: aces > 0 };
}

// Draws for the dealer until 17 or more, standing on every 17 including soft 17.
// Changes `hand` and `deck` in place and returns the hand.
export function dealerPlay(hand, deck) {
  while (handValue(hand).total < 17) {
    const card = deck.pop();
    if (!card) break;
    hand.push(card);
  }
  return hand;
}

const natural = (hand) => hand.length === 2 && handValue(hand).total === 21;

export function outcome(player, dealer) {
  const mine = handValue(player);
  const theirs = handValue(dealer);
  if (mine.total > 21) return 'bust';
  if (natural(player) && natural(dealer)) return 'push';
  if (natural(player)) return 'blackjack';
  if (natural(dealer)) return 'lose';
  if (theirs.total > 21) return 'win';
  if (mine.total > theirs.total) return 'win';
  if (mine.total < theirs.total) return 'lose';
  return 'push';
}

const draw = (state) => {
  if (!state.deck.length) state.deck = state.deckFor();
  return state.deck.pop();
};

const totalText = (value) => `${value.total}${value.soft ? ' (soft)' : ''}`;

function resultText(state) {
  if (state.reason === 'timeout') return 'Time ran out. The hand is over.';
  const mine = handValue(state.player);
  const theirs = handValue(state.dealer);
  switch (state.result) {
    case 'blackjack':
      return '**Blackjack!** You win.';
    case 'bust':
      return `**Bust.** You went over 21 with ${mine.total}.`;
    case 'win':
      return theirs.total > 21
        ? `**Melon busts** with ${theirs.total}. You win.`
        : `**You win**, ${mine.total} to ${theirs.total}.`;
    case 'lose':
      return natural(state.dealer)
        ? '**Melon has blackjack.** You lose.'
        : `**Melon wins**, ${theirs.total} to ${mine.total}.`;
    default:
      return `**Push.** You both have ${mine.total}.`;
  }
}

function bestLine(state) {
  return state.isNewBest
    ? `Best win streak: **${state.best}** (New best!)`
    : `Best win streak: **${state.best}**`;
}

export function gamePayload(state) {
  const t = theme(state.guildId);
  const mine = handValue(state.player);
  const theirs = handValue(state.dealer);
  const dealerText = state.phase === 'playing'
    ? `${cardText(state.dealer[0])} 🂠`
    : `${state.dealer.map(cardText).join(' ')} · **${totalText(theirs)}**`;
  const lines = [
    `**You:** ${state.player.map(cardText).join(' ')} · **${totalText(mine)}**`,
    `**Melon:** ${dealerText}`,
    '',
  ];
  if (state.phase === 'done') lines.push(resultText(state));
  else lines.push('Hit or stand?');
  lines.push('', `Wins in a row: **${state.streak}**`, bestLine(state));

  const done = state.phase === 'done';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('bj:hit').setLabel('Hit').setStyle(ButtonStyle.Primary).setDisabled(done),
    new ButtonBuilder().setCustomId('bj:stand').setLabel('Stand').setStyle(ButtonStyle.Secondary).setDisabled(done),
    new ButtonBuilder()
      .setCustomId('bj:again')
      .setLabel('Play again')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!done || state.expired),
  );
  return {
    embeds: [embed(t, { title: `${t.e('dice')} Blackjack`, text: lines.join('\n') })],
    components: [row],
    allowedMentions: { parse: [] },
  };
}

function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), IDLE_MS);
  state.timer.unref?.();
}

function save(state) {
  const { best, isNew } = recordBest(state.guildId, state.userId, 'blackjack', state.streak);
  state.best = Math.max(state.best, best, state.streak);
  state.isNewBest = isNew;
}

function settle(state, result) {
  clearTimeout(state.timer);
  state.timer = null;
  state.phase = 'done';
  state.result = result;
  if (result === 'win' || result === 'blackjack') {
    state.streak += 1;
    state.best = Math.max(state.best, state.streak);
    state.isNewBest = false;
  } else {
    if (state.streak > 0) save(state);
    state.streak = 0;
  }
  // The hand is over, but Play again stays live until the idle timeout.
  arm(state);
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  clearTimeout(state.timer);
  state.timer = null;
  if (state.phase === 'playing') {
    state.phase = 'done';
    state.reason = 'timeout';
    if (state.streak > 0) save(state);
    state.streak = 0;
  } else if (state.streak > 0) {
    // The hand was won but nobody pressed Play again; the session ends here.
    save(state);
  }
  state.expired = true;
  games.delete(state.messageId);
  state.message?.edit(gamePayload(state)).catch(() => {});
}

function deal(state) {
  state.deck = state.deckFor();
  state.player = [state.deck.pop(), state.deck.pop()];
  state.dealer = [state.deck.pop(), state.deck.pop()];
  state.phase = 'playing';
  state.result = null;
  state.reason = null;
  state.isNewBest = false;
  if (handValue(state.player).total === 21 || handValue(state.dealer).total === 21) {
    settle(state, outcome(state.player, state.dealer));
  } else {
    arm(state);
  }
}

async function start(interaction, { deckFor = () => newDeck() } = {}) {
  const state = {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    messageId: null,
    message: null,
    deckFor,
    deck: [],
    player: [],
    dealer: [],
    phase: 'playing',
    result: null,
    reason: null,
    streak: 0,
    best: getBest(interaction.guildId, interaction.user.id, 'blackjack'),
    isNewBest: false,
    expired: false,
    timer: null,
  };
  deal(state);
  await interaction.reply(gamePayload(state));
  const message = await interaction.fetchReply();
  state.message = message;
  state.messageId = message.id;
  games.set(message.id, state);
}

async function onBlackjack(interaction, [action]) {
  const state = games.get(interaction.message.id);
  if (!state || state.guildId !== interaction.guildId) {
    throw new UserError('This game has ended. Start a new one with `/game blackjack`.');
  }
  if (interaction.user.id !== state.userId) throw new UserError("This isn't your game.");

  if (action === 'again') {
    if (state.phase !== 'done') throw new UserError('This hand is still going.');
    deal(state);
  } else {
    if (state.phase !== 'playing') throw new UserError('This hand is over. Press Play again to deal a new one.');
    if (action === 'hit') {
      state.player.push(draw(state));
      const { total } = handValue(state.player);
      if (total > 21) settle(state, 'bust');
      else if (total === 21) {
        dealerPlay(state.dealer, state.deck);
        settle(state, outcome(state.player, state.dealer));
      } else {
        arm(state);
      }
    } else if (action === 'stand') {
      dealerPlay(state.dealer, state.deck);
      settle(state, outcome(state.player, state.dealer));
    } else {
      return;
    }
  }
  await interaction.update(gamePayload(state));
}

export default {
  key: 'blackjack',
  description: 'Beat the dealer to 21',
  start,
  components: { bj: onBlackjack },
};
