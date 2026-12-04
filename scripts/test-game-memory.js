// Standalone tests for Memory match (`src/games/memory.js`).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-test-'));
process.env.DATA_DIR = dataDir;

const { SlashCommandSubcommandBuilder } = await import('discord.js');
const mod = await import('../src/games/memory.js');
const memory = mod.default;
const { UserError } = await import('../src/util.js');

const GUILD_ID = '100000000000000101';
const MSG_ID = '200000000000000101';
const P1 = '300000000000000101';
const P2 = '300000000000000102';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertDiscordPayload(payload, { prefix = 'memory', expectPing = null } = {}) {
  if (expectPing) {
    assert.equal(payload.content, `<@${expectPing}>`);
    assert.deepEqual(payload.allowedMentions, { users: [expectPing] });
  } else {
    assert.deepEqual(payload.allowedMentions, { parse: [] });
  }

  assert.ok(Array.isArray(payload.embeds) && payload.embeds.length >= 1);
  for (const e of payload.embeds) {
    const json = e.toJSON();
    if (json.title) assert.ok(json.title.length <= 256, 'embed title <= 256');
    if (json.description) assert.ok(json.description.length <= 4096, 'embed description <= 4096');
  }

  const rows = payload.components ?? [];
  assert.ok(rows.length <= 5, `action rows <= 5 (got ${rows.length})`);
  const seenIds = new Set();
  for (const row of rows) {
    const json = row.toJSON();
    assert.ok(json.components.length >= 1 && json.components.length <= 5, `buttons per row 1..5 (got ${json.components.length})`);
    for (const btn of json.components) {
      assert.ok(typeof btn.custom_id === 'string' && btn.custom_id.length > 0 && btn.custom_id.length <= 100, `customId length: ${btn.custom_id}`);
      assert.ok(btn.custom_id.startsWith(`${prefix}:`), `customId prefix: ${btn.custom_id}`);
      assert.ok(!seenIds.has(btn.custom_id), `duplicate customId: ${btn.custom_id}`);
      seenIds.add(btn.custom_id);
      const hasLabel = typeof btn.label === 'string' && btn.label.length >= 1 && btn.label.length <= 80;
      const hasEmoji = Boolean(btn.emoji);
      assert.ok(hasLabel || hasEmoji, `button ${btn.custom_id} needs label or emoji`);
    }
  }
  return seenIds;
}

await test('module contract and subcommand build', () => {
  assert.equal(memory.key, 'memory');
  assert.ok(memory.description.length >= 1 && memory.description.length <= 100);
  assert.equal(typeof memory.start, 'function');
  assert.deepEqual(Object.keys(memory.components), ['memory']);
  const sub = memory.options(new SlashCommandSubcommandBuilder().setName(memory.key).setDescription(memory.description)).toJSON();
  assert.equal(sub.options.length, 1);
  assert.equal(sub.options[0].name, 'opponent');
  assert.equal(sub.options[0].required, false);
});

await test('newDeck produces 20 cards with 10 distinct pairs across seeds', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 50; seed += 1) {
    const deck = mod.newDeck(mulberry32(seed));
    assert.equal(deck.length, 20);
    const counts = new Map();
    for (const card of deck) counts.set(card, (counts.get(card) ?? 0) + 1);
    assert.equal(counts.size, 10, '10 distinct emojis');
    for (const [emoji, count] of counts) {
      assert.equal(count, 2, `${emoji} appears twice`);
    }
    seen.add(deck.join(','));
  }
  assert.ok(seen.size > 40, 'decks actually shuffle across seeds');
});

await test('flip: first, match, miss, invalid, busy, and isCleared', () => {
  const deck = [...mod.EMOJIS, ...mod.EMOJIS]; // pair i is at i and i + 10
  const state = mod.createMemoryState({ guildId: GUILD_ID, players: [P1], deck, messageId: MSG_ID });

  assert.equal(mod.isCleared(state), false);
  assert.equal(mod.flip(state, -1), 'invalid');
  assert.equal(mod.flip(state, 20), 'invalid');
  assert.equal(mod.flip(state, 1.5), 'invalid');

  // First card, then duplicate of same card is invalid
  assert.equal(mod.flip(state, 0), 'first');
  assert.equal(mod.flip(state, 0), 'invalid');
  assert.equal(state.moves, 0);

  // Match pair 0 (0 and 10)
  assert.equal(mod.flip(state, 10), 'match');
  assert.equal(state.moves, 1);
  assert.equal(state.matched[0], true);
  assert.equal(state.matched[10], true);
  assert.equal(state.open.length, 0);
  assert.equal(state.busy, false);
  assert.equal(mod.flip(state, 0), 'invalid', 'matched card cannot be flipped again');

  // Miss (1 and 2 are different emojis)
  assert.equal(mod.flip(state, 1), 'first');
  assert.equal(mod.flip(state, 2), 'miss');
  assert.equal(state.moves, 2);
  assert.equal(state.busy, true);
  assert.deepEqual(state.open, [1, 2]);
  assert.equal(mod.flip(state, 3), 'invalid', 'cannot flip while busy');

  // Close mismatch and clear remaining 9 pairs
  mod.closeMismatch(state);
  assert.equal(state.busy, false);
  assert.deepEqual(state.open, []);
  for (let i = 1; i < 10; i += 1) {
    assert.equal(mod.flip(state, i), 'first');
    assert.equal(mod.flip(state, i + 10), 'match');
  }
  assert.equal(mod.isCleared(state), true);
  assert.equal(state.moves, 11);
});

await test('two-player scoring and turn rotation', () => {
  const deck = [...mod.EMOJIS, ...mod.EMOJIS];
  const state = mod.createMemoryState({ guildId: GUILD_ID, players: [P1, P2], deck, messageId: MSG_ID, phase: 'playing' });

  // P1 matches -> stays P1's turn and scores 1
  assert.equal(mod.flip(state, 0), 'first');
  assert.equal(mod.flip(state, 10), 'match');
  assert.equal(state.turn, 0);
  assert.deepEqual(state.scores, [1, 0]);

  // P1 misses -> closeMismatch passes turn to P2
  assert.equal(mod.flip(state, 1), 'first');
  assert.equal(mod.flip(state, 2), 'miss');
  assert.equal(state.turn, 0);
  mod.closeMismatch(state);
  assert.equal(state.turn, 1);

  // P2 matches -> scores 1 and keeps turn
  assert.equal(mod.flip(state, 1), 'first');
  assert.equal(mod.flip(state, 11), 'match');
  assert.equal(state.turn, 1);
  assert.deepEqual(state.scores, [1, 1]);
});

await test('payloads: challenge, declined, expired, solo play, mismatch, cleared, 2p finished, timeout', () => {
  const deck = [...mod.EMOJIS, ...mod.EMOJIS];

  // Challenge pending
  const ch = mod.createMemoryState({ guildId: GUILD_ID, players: [P1, P2], deck, messageId: MSG_ID, phase: 'pending' });
  const chPayload = mod.challengePayload(ch);
  const chIds = assertDiscordPayload(chPayload, { expectPing: P2 });
  assert.equal(chIds.size, 2);

  // Challenge declined
  ch.phase = 'done';
  ch.reason = 'declined';
  assertDiscordPayload(mod.challengePayload(ch));

  // Challenge expired
  ch.reason = 'expired';
  assertDiscordPayload(mod.challengePayload(ch));

  // Solo play (hidden, one open, mismatch busy, cleared, give up, timeout)
  const solo = mod.createMemoryState({ guildId: GUILD_ID, players: [P1], deck, messageId: MSG_ID, phase: 'playing' });
  const startPayload = mod.boardPayload(solo);
  const startIds = assertDiscordPayload(startPayload);
  assert.equal(startPayload.components.length, 5);
  assert.equal(startIds.size, 21);
  assert.equal(startPayload.components[4].toJSON().components[0].label, 'Give up');

  // Mismatch state: all 20 card buttons disabled
  mod.flip(solo, 0);
  mod.flip(solo, 1);
  const busyPayload = mod.boardPayload(solo);
  assertDiscordPayload(busyPayload);
  for (let r = 0; r < 4; r += 1) {
    for (const btn of busyPayload.components[r].toJSON().components) {
      assert.equal(btn.disabled, true, 'all card buttons disabled during mismatch');
    }
  }
  mod.closeMismatch(solo);

  // Solo cleared
  for (let i = 0; i < 10; i += 1) {
    mod.flip(solo, i);
    mod.flip(solo, i + 10);
  }
  solo.phase = 'done';
  solo.reason = 'cleared';
  const clearedPayload = mod.boardPayload(solo);
  assertDiscordPayload(clearedPayload);
  assert.match(clearedPayload.embeds[0].toJSON().description, /Cleared in 11 moves/);

  // Solo timeout
  solo.reason = 'timeout';
  assertDiscordPayload(mod.boardPayload(solo));

  // 2-player play, draw, forfeit, timeout
  const duo = mod.createMemoryState({ guildId: GUILD_ID, players: [P1, P2], deck, messageId: MSG_ID, phase: 'playing' });
  const duoPlay = mod.boardPayload(duo);
  assertDiscordPayload(duoPlay);
  assert.equal(duoPlay.components[4].toJSON().components[0].label, 'Forfeit');

  duo.scores = [5, 5];
  duo.phase = 'done';
  duo.reason = 'cleared';
  const drawPayload = mod.boardPayload(duo);
  assertDiscordPayload(drawPayload);
  assert.match(drawPayload.embeds[0].toJSON().description, /draw/i);

  duo.reason = 'timeout';
  duo.loser = 1;
  const timeoutPayload = mod.boardPayload(duo);
  assertDiscordPayload(timeoutPayload);
  assert.match(timeoutPayload.embeds[0].toJSON().description, new RegExp(`<@${P2}> ran out of time.*<@${P1}> wins`));
});

await test('start validation and interactive flow (solo and 2-player)', async () => {
  const makeStartInteraction = (opponent) => ({
    guildId: GUILD_ID,
    channelId: '400000000000000001',
    user: { id: P1 },
    channel: { isTextBased: () => true },
    options: { getUser: () => opponent },
  });
  await assert.rejects(memory.start(makeStartInteraction({ id: P1, bot: false })), UserError);
  await assert.rejects(memory.start(makeStartInteraction({ id: '999', bot: true })), UserError);

  // Solo flow: start, flip 1st card, give up
  const soloMsg = { id: '299999999999999101', edit: async () => soloMsg };
  let soloReply = null;
  const soloStart = {
    guildId: GUILD_ID,
    channelId: '400000000000000001',
    user: { id: P1 },
    options: { getUser: () => null },
    deferReply: async () => {},
    fetchReply: async () => soloMsg,
    editReply: async (p) => { soloReply = p; },
  };
  await memory.start(soloStart);
  assertDiscordPayload(soloReply);

  const makeComp = (userId) => {
    const out = { updated: null };
    return {
      out,
      interaction: {
        guildId: GUILD_ID,
        user: { id: userId },
        update: async (p) => { out.updated = p; },
      },
    };
  };

  // Outsider cannot flip solo game
  await assert.rejects(memory.components.memory(makeComp(P2).interaction, ['flip', soloMsg.id, '0']), UserError);
  const f0 = makeComp(P1);
  await memory.components.memory(f0.interaction, ['flip', soloMsg.id, '0']);
  assertDiscordPayload(f0.out.updated);
  const giveUp = makeComp(P1);
  await memory.components.memory(giveUp.interaction, ['forfeit', soloMsg.id]);
  assert.match(giveUp.out.updated.embeds[0].toJSON().description, /gave up/);

  // 2-player flow: start -> accept -> turn enforcement -> forfeit
  const duoMsg = { id: '299999999999999102', edit: async () => duoMsg };
  const duoStart = {
    guildId: GUILD_ID,
    channelId: '400000000000000001',
    user: { id: P1 },
    channel: { isTextBased: () => true, send: async () => duoMsg },
    options: { getUser: () => ({ id: P2, bot: false }) },
    deferred: false,
    replied: false,
    deferReply: async () => { duoStart.deferred = true; },
    editReply: async () => {},
  };
  await memory.start(duoStart);
  await assert.rejects(memory.components.memory(makeComp(P1).interaction, ['accept', duoMsg.id]), UserError);
  await memory.components.memory(makeComp(P2).interaction, ['accept', duoMsg.id]);
  await assert.rejects(memory.components.memory(makeComp(P2).interaction, ['flip', duoMsg.id, '0']), UserError);
  const forf = makeComp(P2);
  await memory.components.memory(forf.interaction, ['forfeit', duoMsg.id]);
  assert.match(forf.out.updated.embeds[0].toJSON().description, new RegExp(`<@${P2}> forfeited.*<@${P1}> wins!`));
});

rmSync(dataDir, { recursive: true, force: true });

if (failed > 0) {
  console.error(`Memory match: ${failed} failed, ${passed} passed.`);
  process.exit(1);
}
console.log(`Memory match: ${passed} tests passed.`);
