// Standalone checks for the Blackjack game: `node scripts/test-game-blackjack.js`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-test-'));
process.env.DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

const { cardText, newDeck } = await import('../src/games/cards.js');
const { dealerPlay, gamePayload, handValue, outcome } = await import('../src/games/blackjack.js');
const { getBest, recordBest } = await import('../src/games/records.js');

const card = (rank, suit = '♠') => ({ rank, suit });
// A deck is drawn with pop(), so reverse the wanted draw order.
const stack = (cards) => [...cards].reverse();
const buttons = (payload) => payload.components.flatMap((row) => row.toJSON().components);
const button = (payload, id) => buttons(payload).find((b) => b.custom_id === id);

function checkPayload(payload) {
  assert.deepEqual(payload.allowedMentions, { parse: [] }, 'never pings');
  assert.ok(payload.components.length <= 5, 'at most 5 action rows');
  const ids = [];
  for (const row of payload.components) {
    const json = row.toJSON();
    assert.ok(json.components.length <= 5, 'at most 5 buttons per row');
    for (const item of json.components) {
      assert.ok(item.custom_id.length <= 100, `customId too long: ${item.custom_id}`);
      assert.ok(item.label.length <= 80, `label too long: ${item.label}`);
      ids.push(item.custom_id);
    }
  }
  assert.equal(new Set(ids).size, ids.length, 'customIds are unique in the message');
  for (const item of payload.embeds) {
    const data = item.data;
    if (data.title) assert.ok(data.title.length <= 256, 'title fits');
    if (data.description) assert.ok(data.description.length <= 4096, 'description fits');
  }
}

const guildId = '100000000000000012';
const userId = '200000000000000012';

const state = (overrides = {}) => ({
  guildId,
  userId,
  player: [card(10), card(7)],
  dealer: [card(9), card(8)],
  phase: 'playing',
  result: null,
  reason: null,
  streak: 0,
  best: 0,
  isNewBest: false,
  expired: false,
  ...overrides,
});

await test('newDeck: 52 unique cards and short labels', () => {
  const deck = newDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((c) => `${c.rank}${c.suit}`)).size, 52);
  assert.ok(deck.every((c) => c.rank >= 2 && c.rank <= 14));
  assert.equal(newDeck(() => 0).length, 52, 'a fixed rng still gives a full deck');
  assert.equal(cardText(card(14)), 'A♠');
  assert.equal(cardText(card(10, '♥')), '10♥');
  assert.equal(cardText(card(11, '♣')), 'J♣');
  assert.equal(cardText(card(12, '♦')), 'Q♦');
  assert.equal(cardText(card(13, '♥')), 'K♥');
});

await test('handValue: aces count as 11 or 1', () => {
  assert.deepEqual(handValue([card(14), card(13)]), { total: 21, soft: true });
  assert.deepEqual(handValue([card(14), card(14), card(9)]), { total: 21, soft: true });
  assert.deepEqual(handValue([card(14), card(13), card(5)]), { total: 16, soft: false });
  assert.deepEqual(handValue([card(10), card(9), card(5)]), { total: 24, soft: false });
  assert.deepEqual(handValue([card(11), card(12), card(13)]), { total: 30, soft: false });
  assert.deepEqual(handValue([]), { total: 0, soft: false });
});

await test('dealerPlay: draws to 17 and stands on soft 17', () => {
  const soft17 = [card(14), card(6)];
  const untouched = [card(5)];
  dealerPlay(soft17, untouched);
  assert.equal(soft17.length, 2, 'stands on soft 17');
  assert.equal(untouched.length, 1);

  const sixteen = [card(10), card(6)];
  const deck = [card(5)];
  dealerPlay(sixteen, deck);
  assert.equal(handValue(sixteen).total, 21);
  assert.equal(deck.length, 0);

  const bust = [card(10), card(6)];
  dealerPlay(bust, [card(9)]);
  assert.equal(handValue(bust).total, 25, 'keeps drawing even when it busts');
});

await test('outcome: wins, losses, pushes, naturals and busts', () => {
  assert.equal(outcome([card(10), card(9)], [card(10), card(8)]), 'win');
  assert.equal(outcome([card(10), card(8)], [card(10), card(9)]), 'lose');
  assert.equal(outcome([card(10), card(8)], [card(10), card(8)]), 'push');
  assert.equal(outcome([card(14), card(13)], [card(10), card(9)]), 'blackjack');
  assert.equal(outcome([card(14), card(13)], [card(14), card(12)]), 'push', 'two naturals push');
  assert.equal(outcome([card(10), card(9), card(5)], [card(10), card(9)]), 'bust');
  assert.equal(outcome([card(10), card(8)], [card(10), card(6), card(9)]), 'win', 'the dealer busts');
  assert.equal(outcome([card(7), card(7), card(7)], [card(14), card(13)]), 'lose', 'a dealer natural beats a three-card 21');
});

await test('records: the best win streak is stored and only raised', () => {
  assert.equal(getBest(guildId, userId, 'blackjack'), 0);
  assert.deepEqual(recordBest(guildId, userId, 'blackjack', 3), { best: 3, isNew: true });
  assert.deepEqual(recordBest(guildId, userId, 'blackjack', 2), { best: 3, isNew: false });
  assert.deepEqual(recordBest(guildId, userId, 'blackjack', 5), { best: 5, isNew: true });
  assert.equal(getBest(guildId, userId, 'blackjack'), 5);
});

await test('payloads: every state fits the Discord limits', () => {
  const playing = gamePayload(state());
  checkPayload(playing);
  assert.equal(button(playing, 'bj:hit').disabled, false);
  assert.equal(button(playing, 'bj:stand').disabled, false);
  assert.equal(button(playing, 'bj:again').disabled, true);
  assert.match(playing.embeds[0].data.description, /🂠/, 'the second dealer card stays hidden');
  assert.match(playing.embeds[0].data.description, /Hit or stand\?/);

  const mid = gamePayload(state({ player: [card(10), card(7), card(3)], streak: 2, best: 4 }));
  checkPayload(mid);
  assert.match(mid.embeds[0].data.description, /20/);
  assert.match(mid.embeds[0].data.description, /Wins in a row: \*\*2\*\*/);

  const soft = gamePayload(state({ player: [card(14), card(6)] }));
  checkPayload(soft);
  assert.match(soft.embeds[0].data.description, /17 \(soft\)/);

  for (const result of ['win', 'lose', 'push', 'blackjack', 'bust']) {
    const done = gamePayload(state({ phase: 'done', result }));
    checkPayload(done);
    assert.equal(button(done, 'bj:hit').disabled, true, `${result}: hit is disabled`);
    assert.equal(button(done, 'bj:stand').disabled, true, `${result}: stand is disabled`);
    assert.equal(button(done, 'bj:again').disabled, false, `${result}: play again is live`);
    assert.match(done.embeds[0].data.description, /Best win streak:/);
  }

  const dealerBust = gamePayload(state({ phase: 'done', result: 'win', dealer: [card(10), card(6), card(9)] }));
  checkPayload(dealerBust);
  assert.match(dealerBust.embeds[0].data.description, /Melon busts/);

  const timeout = gamePayload(state({ phase: 'done', reason: 'timeout' }));
  checkPayload(timeout);
  assert.match(timeout.embeds[0].data.description, /Time ran out/);
  assert.equal(button(timeout, 'bj:again').disabled, false);

  const expired = gamePayload(state({ phase: 'done', result: 'win', expired: true }));
  checkPayload(expired);
  assert.equal(button(expired, 'bj:again').disabled, true, 'a timed-out session cannot be restarted');

  const streak = gamePayload(state({ phase: 'done', result: 'win', streak: 4, best: 4, isNewBest: true }));
  checkPayload(streak);
  assert.match(streak.embeds[0].data.description, /New best!/);
});

await test('flow: the game is registered and only its player may press', async () => {
  const { default: blackjack } = await import('../src/games/blackjack.js');
  const deckFor = () => stack([
    card(10, '♠'), card(7, '♥'), // the player: 17
    card(9, '♦'), card(8, '♣'), // Melon: 17
  ]);
  const message = { id: '900000000000000001', edits: [], async edit(payload) { this.edits.push(payload); } };
  const interaction = {
    guildId,
    user: { id: userId },
    replies: [],
    async reply(payload) { this.replies.push(payload); },
    async fetchReply() { return message; },
  };
  await blackjack.start(interaction, { deckFor });
  assert.equal(interaction.replies.length, 1);
  assert.match(interaction.replies[0].embeds[0].data.description, /You:.*17/);
  assert.match(interaction.replies[0].embeds[0].data.description, /🂠/);

  const press = (id, action) => blackjack.components.bj(
    {
      guildId,
      user: { id },
      message,
      async update(payload) { message.edits.push(payload); },
    },
    [action],
  );

  await assert.rejects(press('200000000000000099', 'hit'), /This isn't your game\./);
  await press(userId, 'stand');
  assert.match(message.edits.at(-1).embeds[0].data.description, /Push/, '17 against 17 pushes');
  assert.match(message.edits.at(-1).embeds[0].data.description, /Melon:\*\* 9♦ 8♣/, 'the dealer hand is revealed');

  await press(userId, 'again');
  const again = message.edits.at(-1);
  assert.match(again.embeds[0].data.description, /Hit or stand\?/, 'a new hand starts in the same message');
  assert.equal(button(again, 'bj:hit').disabled, false);
});

rmSync(dataDir, { recursive: true, force: true });
console.log(`Blackjack: ${passed} tests passed.`);
