// Standalone checks for the Higher or Lower game: `node scripts/test-game-highlow.js`.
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
const { gamePayload, judge } = await import('../src/games/highlow.js');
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

const guildId = '100000000000000022';
const userId = '200000000000000022';

const state = (overrides = {}) => ({
  guildId,
  userId,
  current: card(12, '♥'),
  phase: 'playing',
  note: '',
  streak: 3,
  best: 5,
  isNewBest: false,
  result: null,
  lastCard: null,
  lastGuess: null,
  ...overrides,
});

await test('newDeck: 52 unique cards and short labels', () => {
  const deck = newDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((c) => `${c.rank}${c.suit}`)).size, 52);
  assert.ok(deck.every((c) => c.rank >= 2 && c.rank <= 14));
  assert.equal(newDeck(() => 0).length, 52, 'a fixed rng still gives a full deck');
  assert.equal(cardText(card(14, '♠')), 'A♠');
  assert.equal(cardText(card(10, '♥')), '10♥');
  assert.equal(cardText(card(12, '♦')), 'Q♦');
});

await test('judge: higher, lower and the same rank', () => {
  assert.equal(judge(card(12), card(13), 'higher'), 'right');
  assert.equal(judge(card(12), card(13), 'lower'), 'wrong');
  assert.equal(judge(card(12), card(2), 'lower'), 'right');
  assert.equal(judge(card(12), card(2), 'higher'), 'wrong');
  assert.equal(judge(card(12), card(12), 'higher'), 'same');
  assert.equal(judge(card(12), card(12), 'lower'), 'same');
  assert.equal(judge(card(13), card(14), 'higher'), 'right', 'aces are high');
  assert.equal(judge(card(14), card(13), 'lower'), 'right');
  assert.equal(judge(card(14), card(13), 'higher'), 'wrong');
});

await test('records: the best streak is stored and only raised', () => {
  assert.equal(getBest(guildId, userId, 'highlow'), 0);
  assert.deepEqual(recordBest(guildId, userId, 'highlow', 4), { best: 4, isNew: true });
  assert.deepEqual(recordBest(guildId, userId, 'highlow', 1), { best: 4, isNew: false });
  assert.deepEqual(recordBest(guildId, userId, 'highlow', 7), { best: 7, isNew: true });
  assert.equal(getBest(guildId, userId, 'highlow'), 7);
});

await test('payloads: every state fits the Discord limits', () => {
  const playing = gamePayload(state({ streak: 0, best: 0 }));
  checkPayload(playing);
  assert.match(playing.embeds[0].data.description, /# Q♥/, 'the current card is shown big');
  assert.equal(button(playing, 'hilo:high').disabled, false);
  assert.equal(button(playing, 'hilo:low').disabled, false);
  assert.equal(button(playing, 'hilo:cash').disabled, false);

  const mid = gamePayload(state({ note: 'Right! You guessed correctly.' }));
  checkPayload(mid);
  assert.match(mid.embeds[0].data.description, /Streak: \*\*3\*\*/);
  assert.match(mid.embeds[0].data.description, /Best: \*\*5\*\*/);

  const same = gamePayload(state({ note: 'Same rank, you survive.', streak: 0 }));
  checkPayload(same);
  assert.match(same.embeds[0].data.description, /Same rank, you survive\./);

  const wrong = gamePayload(state({ phase: 'done', result: 'wrong', lastCard: card(13, '♠'), lastGuess: 'lower', streak: 2, best: 2, isNewBest: true }));
  checkPayload(wrong);
  assert.match(wrong.embeds[0].data.description, /The next card was \*\*K♠\*\*\. You guessed lower\./);
  assert.match(wrong.embeds[0].data.description, /Final streak: \*\*2\*\*/);
  assert.match(wrong.embeds[0].data.description, /New best!/);
  assert.equal(button(wrong, 'hilo:high').disabled, true);
  assert.equal(button(wrong, 'hilo:low').disabled, true);
  assert.equal(button(wrong, 'hilo:cash').disabled, true);

  const cash = gamePayload(state({ phase: 'done', result: 'cash', streak: 6, best: 6, isNewBest: true }));
  checkPayload(cash);
  assert.match(cash.embeds[0].data.description, /You cashed out\./);
  assert.match(cash.embeds[0].data.description, /Final streak: \*\*6\*\*/);

  const timeout = gamePayload(state({ phase: 'done', result: 'timeout', streak: 0, best: 5 }));
  checkPayload(timeout);
  assert.match(timeout.embeds[0].data.description, /Time ran out/);
  assert.match(timeout.embeds[0].data.description, /Best: \*\*5\*\*/);
});

await test('flow: right, same, wrong and cash out', async () => {
  const { default: highlow } = await import('../src/games/highlow.js');
  const playerId = '200000000000000023'; // a fresh member, so the stored best starts at 0
  const press = (id, action, message) => highlow.components.hilo(
    {
      guildId,
      user: { id },
      message,
      async update(payload) { message.edits.push(payload); },
    },
    [action],
  );
  const open = async (id, deckFor) => {
    const message = { id, edits: [], async edit(payload) { this.edits.push(payload); } };
    const interaction = {
      guildId,
      user: { id: playerId },
      replies: [],
      async reply(payload) { this.replies.push(payload); },
      async fetchReply() { return message; },
    };
    await highlow.start(interaction, { deckFor });
    return { message, interaction };
  };

  // Q♥, then K♠ (higher), then 2♦ (lower), then cash out with a streak of 2.
  const { message, interaction } = await open('900000000000000002', () => stack([card(12, '♥'), card(13, '♠'), card(2, '♦')]));
  assert.match(interaction.replies[0].embeds[0].data.description, /# Q♥/);
  await assert.rejects(press('200000000000000099', 'high', message), /This isn't your game\./);
  await press(playerId, 'high', message);
  assert.match(message.edits.at(-1).embeds[0].data.description, /Streak: \*\*1\*\*/);
  assert.match(message.edits.at(-1).embeds[0].data.description, /# K♠/);
  await press(playerId, 'low', message);
  assert.match(message.edits.at(-1).embeds[0].data.description, /Streak: \*\*2\*\*/);
  await press(playerId, 'cash', message);
  assert.match(message.edits.at(-1).embeds[0].data.description, /Final streak: \*\*2\*\*/);
  assert.match(message.edits.at(-1).embeds[0].data.description, /New best!/);
  await assert.rejects(press(playerId, 'high', message), /This game has ended\./);

  // A same-rank guess survives without adding to the streak.
  const same = await open('900000000000000003', () => stack([card(12, '♥'), card(12, '♠')]));
  await press(playerId, 'high', same.message);
  const survived = same.message.edits.at(-1).embeds[0].data.description;
  assert.match(survived, /Same rank, you survive\./);
  assert.match(survived, /Streak: \*\*0\*\*/);

  // A wrong guess ends the game and names the card.
  const wrong = await open('900000000000000004', () => stack([card(12, '♥'), card(13, '♠')]));
  await press(playerId, 'low', wrong.message);
  const ended = wrong.message.edits.at(-1).embeds[0].data.description;
  assert.match(ended, /The next card was \*\*K♠\*\*\. You guessed lower\./);
  assert.match(ended, /Final streak: \*\*0\*\*/);
});

rmSync(dataDir, { recursive: true, force: true });
console.log(`Higher or Lower: ${passed} tests passed.`);
