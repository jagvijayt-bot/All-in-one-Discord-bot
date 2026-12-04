// Standalone tests for Battleship (`src/games/battleship.js`).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-test-'));
process.env.DATA_DIR = dataDir;

const { MessageFlags, SlashCommandSubcommandBuilder } = await import('discord.js');
const mod = await import('../src/games/battleship.js');
const battleship = mod.default;
const { UserError } = await import('../src/util.js');

const GUILD_ID = '100000000000000201';
const MSG_ID = '200000000000000201';
const P1 = '300000000000000201';
const P2 = '300000000000000202';
const P3 = '300000000000000203';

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

function assertDiscordPayload(payload, { prefix = 'bship', expectPing = null } = {}) {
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
  assert.equal(battleship.key, 'battleship');
  assert.ok(battleship.description.length >= 1 && battleship.description.length <= 100);
  assert.equal(typeof battleship.start, 'function');
  assert.deepEqual(Object.keys(battleship.components), ['bship']);
  const sub = battleship.options(new SlashCommandSubcommandBuilder().setName(battleship.key).setDescription(battleship.description)).toJSON();
  assert.equal(sub.options.length, 1);
  assert.equal(sub.options[0].name, 'opponent');
  assert.equal(sub.options[0].required, true);
});

await test('placeFleet: 7 ship cells, in bounds, no overlap, straight lines over 200 seeds', () => {
  const layouts = new Set();
  for (let seed = 1; seed <= 200; seed += 1) {
    const ships = mod.placeFleet(mulberry32(seed));
    assert.deepEqual(ships.map((s) => s.length), [3, 2, 2], 'ship lengths are 3, 2, 2');
    const allCells = [];
    for (const ship of ships) {
      assert.equal(ship.cells.length, ship.length);
      for (const cell of ship.cells) {
        assert.ok(Number.isInteger(cell) && cell >= 0 && cell < 20, `cell ${cell} in bounds`);
        allCells.push(cell);
      }
      const rows = ship.cells.map((c) => Math.floor(c / mod.COLS));
      const cols = ship.cells.map((c) => c % mod.COLS);
      const sameRow = rows.every((r) => r === rows[0]);
      const sameCol = cols.every((c) => c === cols[0]);
      assert.ok(sameRow || sameCol, 'ship must be horizontal or vertical');
      if (sameRow) {
        for (let i = 1; i < cols.length; i += 1) assert.equal(cols[i], cols[i - 1] + 1, 'horizontal cells contiguous');
      } else {
        for (let i = 1; i < rows.length; i += 1) assert.equal(rows[i], rows[i - 1] + 1, 'vertical cells contiguous');
      }
    }
    assert.equal(allCells.length, 7, '7 total ship cells');
    assert.equal(new Set(allCells).size, 7, 'no overlapping ship cells');
    layouts.add(ships.map((s) => s.cells.join(',')).join('|'));
  }
  assert.ok(layouts.size > 150, 'placements vary across seeds');
});

await test('fire: miss, hit, sunk, repeat, invalid, and allSunk', () => {
  const board = {
    ships: [
      { length: 3, cells: [0, 1, 2] },
      { length: 2, cells: [5, 10] },
      { length: 2, cells: [18, 19] },
    ],
    shots: Array(20).fill(null),
  };

  assert.equal(mod.allSunk(board), false);
  assert.equal(mod.fire(board, -1).result, 'invalid');
  assert.equal(mod.fire(board, 20).result, 'invalid');

  // Miss and repeat on miss
  assert.equal(mod.fire(board, 3).result, 'miss');
  assert.equal(board.shots[3], 'miss');
  assert.equal(mod.fire(board, 3).result, 'repeat');

  // Hit, repeat on hit, then sink length-3 ship
  assert.equal(mod.fire(board, 0).result, 'hit');
  assert.equal(mod.fire(board, 0).result, 'repeat');
  assert.equal(mod.fire(board, 1).result, 'hit');
  const sunk3 = mod.fire(board, 2);
  assert.equal(sunk3.result, 'sunk');
  assert.equal(sunk3.length, 3);
  assert.equal(mod.allSunk(board), false);

  // Sink remaining two ships
  assert.equal(mod.fire(board, 5).result, 'hit');
  assert.equal(mod.fire(board, 10).result, 'sunk');
  assert.equal(mod.allSunk(board), false);
  assert.equal(mod.fire(board, 18).result, 'hit');
  assert.equal(mod.fire(board, 19).result, 'sunk');
  assert.equal(mod.allSunk(board), true);
});

await test('renderBoard hides unhit ships in public view and shows sunk/hit/miss/ships properly', () => {
  const board = {
    ships: [
      { length: 3, cells: [0, 1, 2] },
      { length: 2, cells: [5, 10] },
      { length: 2, cells: [18, 19] },
    ],
    shots: Array(20).fill(null),
  };
  mod.fire(board, 3); // miss
  mod.fire(board, 0); // hit
  mod.fire(board, 18); // hit
  mod.fire(board, 19); // sunk

  const pub = mod.renderBoard(board, { showShips: false });
  assert.ok(!pub.includes('🚢'), 'public view never shows unhit ships');
  assert.ok(pub.includes('🟦') && pub.includes('⚪') && pub.includes('💥') && pub.includes('❌'));

  const priv = mod.renderBoard(board, { showShips: true });
  assert.ok(priv.includes('🚢'), 'private view shows unhit ships');
  assert.ok(priv.includes('🟦') && priv.includes('⚪') && priv.includes('💥') && priv.includes('❌'));
});

await test('payloads: challenge, setup, fleet view, my fleet, play, finished, timeout', () => {
  const b0 = mod.createBoard(mulberry32(1));
  const b1 = mod.createBoard(mulberry32(2));
  const state = mod.createBattleshipState({
    guildId: GUILD_ID,
    players: [P1, P2],
    messageId: MSG_ID,
    phase: 'pending',
    boards: [b0, b1],
  });

  // Challenge pending, declined, expired
  const chIds = assertDiscordPayload(mod.challengePayload(state), { expectPing: P2 });
  assert.equal(chIds.size, 2);
  state.phase = 'done';
  state.reason = 'declined';
  assertDiscordPayload(mod.challengePayload(state));
  state.reason = 'expired';
  assertDiscordPayload(mod.challengePayload(state));

  // Setup phase, fleet setup ephemeral (unlocked and locked), setup timeout & expiry
  state.phase = 'setup';
  state.reason = null;
  const setup = mod.setupPayload(state);
  const setupIds = assertDiscordPayload(setup);
  assert.equal(setupIds.size, 2);
  assert.match(setup.embeds[0].toJSON().description, /Both players: set up your fleet\./);

  const fleetUnlocked = mod.fleetSetupPayload(state, 0);
  const fleetIds = assertDiscordPayload(fleetUnlocked);
  assert.equal(fleetIds.size, 2);
  assert.ok(fleetUnlocked.embeds[0].toJSON().description.includes('🚢'));

  state.ready[0] = true;
  const fleetLocked = mod.fleetSetupPayload(state, 0);
  assertDiscordPayload(fleetLocked);
  for (const btn of fleetLocked.components[0].toJSON().components) {
    assert.equal(btn.disabled, true, 'locked fleet disables Shuffle and Ready');
  }

  state.phase = 'done';
  state.reason = 'setup-timeout';
  state.loser = 1;
  assertDiscordPayload(mod.setupPayload(state));
  state.reason = 'setup-expired';
  assertDiscordPayload(mod.setupPayload(state));

  // Play phase with a miss and a hit on P2's board
  state.phase = 'playing';
  state.reason = null;
  state.turn = 0;
  const shipCell = b1.ships[0].cells[0];
  const waterCell = Array.from({ length: 20 }, (_, i) => i).find((i) => !b1.ships.some((s) => s.cells.includes(i)));
  mod.fire(b1, waterCell);
  mod.fire(b1, shipCell);
  state.lastEvent = `<@${P1}> fired at **${mod.cellLabel(shipCell)}**: Hit!`;

  const play = mod.playPayload(state);
  const playIds = assertDiscordPayload(play);
  assert.equal(play.components.length, 5);
  assert.equal(playIds.size, 22);
  const flatGridBtns = play.components.slice(0, 4).flatMap((r) => r.toJSON().components);
  assert.equal(flatGridBtns[waterCell].disabled, true);
  assert.equal(flatGridBtns[waterCell].emoji?.name, '⚪');
  assert.equal(flatGridBtns[shipCell].disabled, true);
  assert.equal(flatGridBtns[shipCell].emoji?.name, '💥');
  assert.equal(play.components[4].toJSON().components[0].label, 'My fleet');
  assert.equal(play.components[4].toJSON().components[1].label, 'Forfeit');

  // My fleet ephemeral view
  const myFleet = mod.myFleetPayload(state, 1);
  assertDiscordPayload(myFleet);
  assert.ok(myFleet.embeds[0].toJSON().description.includes('🚢'));

  // Finished: win
  state.phase = 'done';
  state.reason = 'win';
  state.winner = 0;
  const winPayload = mod.playPayload(state);
  assertDiscordPayload(winPayload);
  assert.match(winPayload.embeds[0].toJSON().description, new RegExp(`<@${P1}> sank the entire fleet and wins!`));

  // Finished: timeout
  state.reason = 'timeout';
  state.loser = 1;
  const timeoutPayload = mod.playPayload(state);
  assertDiscordPayload(timeoutPayload);
  assert.match(timeoutPayload.embeds[0].toJSON().description, new RegExp(`<@${P2}> ran out of time.*<@${P1}> wins!`));
});

await test('interactive flow: start, accept, setup, ready, turn enforcement, my fleet, forfeit', async () => {
  const edits = [];
  const fakeMsg = {
    id: '299999999999999999',
    edit: async (p) => { edits.push(p); return fakeMsg; },
  };
  const startInteraction = {
    guildId: GUILD_ID,
    channelId: '400000000000000201',
    user: { id: P1 },
    channel: { isTextBased: () => true, send: async () => fakeMsg },
    options: { getUser: () => ({ id: P2, bot: false }) },
    deferred: false,
    replied: false,
    deferReply: async () => { startInteraction.deferred = true; },
    editReply: async () => {},
  };

  // Self and bot rejected
  await assert.rejects(battleship.start({ ...startInteraction, options: { getUser: () => ({ id: P1, bot: false }) } }), UserError);
  await assert.rejects(battleship.start({ ...startInteraction, options: { getUser: () => ({ id: '999', bot: true }) } }), UserError);

  await battleship.start(startInteraction);

  const makeComp = (userId) => {
    const out = { updated: null, replied: null };
    return {
      out,
      interaction: {
        guildId: GUILD_ID,
        user: { id: userId },
        update: async (p) => { out.updated = p; },
        reply: async (p) => { out.replied = p; },
      },
    };
  };

  // Outsider cannot accept
  await assert.rejects(battleship.components.bship(makeComp(P3).interaction, ['accept', fakeMsg.id]), UserError);

  // P2 accepts -> setup phase
  const acc = makeComp(P2);
  await battleship.components.bship(acc.interaction, ['accept', fakeMsg.id]);
  assert.match(acc.out.updated.embeds[0].toJSON().description, /Both players: set up your fleet\./);

  // Outsider cannot open setup
  await assert.rejects(battleship.components.bship(makeComp(P3).interaction, ['setup', fakeMsg.id]), UserError);

  // P1 opens setup (ephemeral), shuffles, readies; P2 readies -> public message switches to play
  const s1 = makeComp(P1);
  await battleship.components.bship(s1.interaction, ['setup', fakeMsg.id]);
  assert.equal(s1.out.replied.flags, MessageFlags.Ephemeral);

  await battleship.components.bship(makeComp(P1).interaction, ['shuffle', fakeMsg.id]);
  await battleship.components.bship(makeComp(P1).interaction, ['ready', fakeMsg.id]);
  await assert.rejects(battleship.components.bship(makeComp(P1).interaction, ['shuffle', fakeMsg.id]), UserError);

  await battleship.components.bship(makeComp(P2).interaction, ['ready', fakeMsg.id]);
  assert.equal(edits.at(-1).components.length, 5, 'public message switched to 5-row play grid');

  // P2 cannot fire on P1's turn, but P2 can view My fleet
  await assert.rejects(battleship.components.bship(makeComp(P2).interaction, ['fire', fakeMsg.id, '0']), UserError);
  const mf = makeComp(P2);
  await battleship.components.bship(mf.interaction, ['fleet', fakeMsg.id]);
  assert.equal(mf.out.replied.flags, MessageFlags.Ephemeral);

  // P1 fires at cell 0 -> turn passes to P2
  const f1 = makeComp(P1);
  await battleship.components.bship(f1.interaction, ['fire', fakeMsg.id, '0']);
  assert.match(f1.out.updated.embeds[0].toJSON().description, /A1/);

  // P2 forfeits -> game ends and cleans up
  const forf = makeComp(P2);
  await battleship.components.bship(forf.interaction, ['forfeit', fakeMsg.id]);
  assert.match(forf.out.updated.embeds[0].toJSON().description, new RegExp(`<@${P2}> forfeited.*<@${P1}> wins!`));
  await assert.rejects(battleship.components.bship(makeComp(P1).interaction, ['fleet', fakeMsg.id]), UserError);
});

rmSync(dataDir, { recursive: true, force: true });

if (failed > 0) {
  console.error(`Battleship: ${failed} failed, ${passed} passed.`);
  process.exit(1);
}
console.log(`Battleship: ${passed} tests passed.`);
