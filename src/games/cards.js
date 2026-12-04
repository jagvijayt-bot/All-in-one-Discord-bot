// A 52-card deck and the short labels the card games show on buttons and in embeds.
import { randomInt } from 'node:crypto';

export const SUITS = ['♠', '♥', '♦', '♣'];

// Returns a shuffled 52-card deck. `rng(max)` must return an integer in [0, max);
// tests pass a fixed function to get a predictable order.
export function newDeck(rng = (max) => randomInt(max)) {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank += 1) deck.push({ rank, suit });
  }
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = rng(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const NAMES = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

// { rank: 14, suit: '♠' } -> 'A♠', { rank: 10, suit: '♥' } -> '10♥'.
export const cardText = (card) => `${NAMES[card.rank] ?? card.rank}${card.suit}`;
