// Checks for the 2048 game: `node scripts/test-game-2048.js`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-test-'));
process.env.DATA_DIR = dataDir;

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

const { newBoard, addTile, slideRow, move, canMove, boardPayload, endGame } = await import('../src/games/2048.js');
const { getBest } = await import('../src/games/records.js');

const GUILD = '100000000000000001';
const USER = '200000000000000001';
const MESSAGE = '900000000000000001';
const DIRECTIONS = ['left', 'up', 'down', 'right'];

const board = (rows) => rows.flat();
const sequence = (values) => {
  let index = 0;
  return () => values[index++ % values.length];
};

const gameState = (overrides = {}) => ({
  guildId: GUILD,
  userId: USER,
  board: Array(16).fill(0),
  score: 0,
  best: 0,
  phase: 'playing',
  made2048: false,
  showMilestone: false,
  isNew: false,
  messageId: MESSAGE,
  message: null,
  timer: null,
  ...overrides,
});

// Every message must fit Discord's limits and use unique customIds.
function checkPayload(payload, label) {
  assert.deepEqual(payload.allowedMentions, { parse: [] }, `${label}: never pings`);
  const data = payload.embeds[0].data;
  assert.ok(data.title.length > 0 && data.title.length <= 256, `${label}: title length`);
  assert.ok((data.description ?? '').length <= 4096, `${label}: description length`);
  assert.ok(payload.components.length >= 1 && payload.components.length <= 5, `${label}: row count`);

  const ids = new Set();
  for (const row of payload.components) {
    const json = row.toJSON();
    assert.ok(json.components.length >= 1 && json.components.length <= 5, `${label}: buttons per row`);
    for (const button of json.components) {
      assert.ok(button.custom_id.length <= 100, `${label}: customId length`);
      assert.ok(!ids.has(button.custom_id), `${label}: duplicate customId ${button.custom_id}`);
      ids.add(button.custom_id);
      assert.ok(button.label !== undefined || button.emoji, `${label}: needs a label or emoji`);
      assert.ok((button.label ?? '').length <= 80, `${label}: label length`);
      assert.ok([1, 2, 3, 4].includes(button.style), `${label}: valid button style`);
    }
  }
  return ids;
}

const buttons = (payload) => payload.components.flatMap((row) => row.toJSON().components);

test('slideRow: merges equal tiles once and adds the score', () => {
  assert.deepEqual(slideRow([2, 2, 2, 2]), { row: [4, 4, 0, 0], gained: 8 });
  assert.deepEqual(slideRow([4, 4, 8, 0]), { row: [8, 8, 0, 0], gained: 8 });
  assert.deepEqual(slideRow([2, 2, 4, 4]), { row: [4, 8, 0, 0], gained: 12 });
  assert.deepEqual(slideRow([2, 0, 0, 2]), { row: [4, 0, 0, 0], gained: 4 });
  assert.deepEqual(slideRow([4, 2, 2, 4]), { row: [4, 4, 4, 0], gained: 4 });
  assert.deepEqual(slideRow([2, 2, 2, 0]), { row: [4, 2, 0, 0], gained: 4 });
  assert.deepEqual(slideRow([8, 8, 8, 8]), { row: [16, 16, 0, 0], gained: 32 });
  assert.deepEqual(slideRow([2, 4, 2, 4]), { row: [2, 4, 2, 4], gained: 0 });
  assert.deepEqual(slideRow([0, 0, 0, 0]), { row: [0, 0, 0, 0], gained: 0 });
  assert.deepEqual(slideRow([0, 0, 0, 2]), { row: [2, 0, 0, 0], gained: 0 });
});

test('move: left and right slide each row', () => {
  const start = board([
    [2, 0, 0, 2],
    [2, 2, 2, 0],
    [0, 0, 0, 0],
    [4, 0, 4, 8],
  ]);

  const left = move(start, 'left');
  assert.deepEqual(left.board, board([
    [4, 0, 0, 0],
    [4, 2, 0, 0],
    [0, 0, 0, 0],
    [8, 8, 0, 0],
  ]));
  assert.equal(left.gained, 4 + 4 + 8);
  assert.equal(left.moved, true);

  const right = move(start, 'right');
  assert.deepEqual(right.board, board([
    [0, 0, 0, 4],
    [0, 0, 2, 4],
    [0, 0, 0, 0],
    [0, 0, 8, 8],
  ]));
  assert.equal(right.gained, 4 + 4 + 8);
  assert.equal(right.moved, true);
});

test('move: up and down slide each column', () => {
  const start = board([
    [2, 0, 0, 0],
    [2, 0, 0, 0],
    [4, 0, 0, 0],
    [4, 0, 0, 0],
  ]);

  const up = move(start, 'up');
  assert.deepEqual(up.board, board([
    [4, 0, 0, 0],
    [8, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]));
  assert.equal(up.gained, 12);
  assert.equal(up.moved, true);

  const down = move(start, 'down');
  assert.deepEqual(down.board, board([
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [4, 0, 0, 0],
    [8, 0, 0, 0],
  ]));
  assert.equal(down.gained, 12);
  assert.equal(down.moved, true);
});

test('move: a board that cannot slide reports moved false', () => {
  const full = board([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 2],
  ]);
  for (const dir of DIRECTIONS) {
    const result = move(full, dir);
    assert.deepEqual(result.board, full, `${dir}: board unchanged`);
    assert.equal(result.moved, false, `${dir}: nothing moved`);
    assert.equal(result.gained, 0);
  }
  assert.equal(move(full, 'sideways').moved, false, 'unknown directions do nothing');
});

test('canMove: empty cells, merges and full locked boards', () => {
  assert.equal(canMove(Array(16).fill(0)), true, 'empty cells can move');
  assert.equal(canMove(board([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 2],
  ])), false, 'a full board with no equal neighbours is stuck');
  assert.equal(canMove(board([
    [2, 2, 4, 8],
    [4, 8, 16, 2],
    [8, 16, 2, 4],
    [16, 2, 4, 8],
  ])), true, 'a horizontal pair can merge');
  assert.equal(canMove(board([
    [2, 4, 8, 16],
    [2, 8, 16, 2],
    [4, 16, 2, 4],
    [8, 2, 4, 8],
  ])), true, 'a vertical pair can merge');
  const almost = Array(16).fill(2);
  almost[15] = 0;
  assert.equal(canMove(almost), true, 'one empty cell is enough');
});

test('addTile: 2 or 4 in a random empty cell, never on a tile', () => {
  const four = addTile(Array(16).fill(0), sequence([0, 0.95]));
  assert.equal(four[0], 4);
  assert.equal(four.filter(Boolean).length, 1);

  const two = addTile(Array(16).fill(0), sequence([0, 0]));
  assert.equal(two[0], 2);

  const full = Array(16).fill(2);
  assert.deepEqual(addTile(full, () => 0), full, 'a full board stays full');

  const oneGap = Array(16).fill(2);
  oneGap[7] = 0;
  assert.equal(addTile(oneGap, () => 0)[7], 2, 'the only empty cell is used');
});

test('newBoard: starts with two tiles', () => {
  const fresh = newBoard(sequence([0, 0, 0, 0.95]));
  assert.equal(fresh.filter(Boolean).length, 2);
  assert.equal(fresh[0], 2);
  assert.equal(fresh[1], 4);
  assert.ok(fresh.every((value) => value === 0 || value === 2 || value === 4));

  const random = newBoard();
  assert.equal(random.length, 16);
  assert.equal(random.filter(Boolean).length, 2);
});

test('payload: start shows a code block, score, best and five buttons', () => {
  const state = gameState({ board: [2, ...Array(15).fill(0)], best: 30 });
  const payload = boardPayload(state);
  const ids = checkPayload(payload, 'start');
  assert.equal(payload.components.length, 1);
  assert.equal(ids.size, 5);
  for (const dir of DIRECTIONS) assert.ok(ids.has(`g2048:${MESSAGE}:${dir}`));
  assert.ok(ids.has(`g2048:${MESSAGE}:end`));

  const description = payload.embeds[0].data.description;
  assert.match(description, /```/);
  assert.match(description, /Score: \*\*0\*\* · Best: \*\*30\*\*/);
  assert.match(description, /    2    \.    \.    \./, 'tiles are right-aligned in five characters');
  assert.equal(buttons(payload)[4].label, 'End');
});

test('payload: mid game formats the board and score', () => {
  const state = gameState({
    board: board([
      [2, 16, 128, 0],
      [4, 0, 0, 0],
      [0, 0, 0, 0],
      [1024, 0, 0, 2048],
    ]),
    score: 1234,
    best: 9999,
    made2048: true,
  });
  const payload = boardPayload(state);
  checkPayload(payload, 'mid');
  const description = payload.embeds[0].data.description;
  assert.match(description, /    2   16  128    \./);
  assert.match(description, / 1024    \.    \. 2048/);
  assert.match(description, /Score: \*\*1234\*\* · Best: \*\*9999\*\*/);
});

test('payload: reaching 2048 is announced while play continues', () => {
  const payload = boardPayload(gameState({ showMilestone: true }));
  checkPayload(payload, 'milestone');
  assert.match(payload.embeds[0].data.description, /You made 2048!/);
  assert.ok(buttons(payload).every((button) => !button.disabled), 'the game is still playable');
});

test('payload: game over, end and timeout close the buttons', () => {
  const over = boardPayload(gameState({ phase: 'over', score: 100, best: 100, isNew: true }));
  checkPayload(over, 'over');
  assert.match(over.embeds[0].data.description, /Game over\. No moves left\./);
  assert.match(over.embeds[0].data.description, /New best!/);
  assert.ok(buttons(over).every((button) => button.disabled));

  const ended = boardPayload(gameState({ phase: 'ended', score: 40, best: 90 }));
  checkPayload(ended, 'ended');
  assert.match(ended.embeds[0].data.description, /Game ended\./);
  assert.ok(!/New best!/.test(ended.embeds[0].data.description));
  assert.ok(buttons(ended).every((button) => button.disabled));

  const timeout = boardPayload(gameState({ phase: 'timeout', score: 10, best: 90 }));
  checkPayload(timeout, 'timeout');
  assert.match(timeout.embeds[0].data.description, /10 minutes/);
  assert.ok(buttons(timeout).every((button) => button.disabled));
});

test('endGame: saves the score and only reports a new best when it is one', () => {
  const first = gameState({ score: 64 });
  endGame(first, 'over');
  assert.equal(first.phase, 'over');
  assert.equal(first.best, 64);
  assert.equal(first.isNew, true);
  assert.equal(getBest(GUILD, USER, '2048'), 64);

  const lower = gameState({ score: 20 });
  endGame(lower, 'ended');
  assert.equal(lower.best, 64);
  assert.equal(lower.isNew, false);
  assert.equal(getBest(GUILD, USER, '2048'), 64);

  const higher = gameState({ score: 100 });
  endGame(higher, 'timeout');
  assert.equal(higher.best, 100);
  assert.equal(higher.isNew, true);
  assert.equal(getBest(GUILD, USER, '2048'), 100);
});

rmSync(dataDir, { recursive: true, force: true });
if (process.exitCode) process.exit(1);
console.log(`2048: ${passed} tests passed.`);
