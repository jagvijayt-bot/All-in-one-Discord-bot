// Checks for the Minesweeper game: `node scripts/test-game-minesweeper.js`.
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

const { createBoard, placeMines, reveal, toggleFlag, isWon, minesPayload, COLS, ROWS, MINES } = await import('../src/games/minesweeper.js');

const GUILD = '100000000000000001';
const USER = '200000000000000001';
const MESSAGE = '900000000000000001';

const mineIndexes = (board) => board.cells.flatMap((cell, index) => (cell.mine ? [index] : []));
const revealedIndexes = (board) => board.cells.flatMap((cell, index) => (cell.revealed ? [index] : []));

const gameState = (overrides = {}) => ({
  guildId: GUILD,
  userId: USER,
  board: createBoard(COLS, ROWS),
  placed: false,
  flagMode: false,
  phase: 'playing',
  startedAt: null,
  seconds: 0,
  mineIndex: -1,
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

// Builds a board with four mines in the top row (indices 0-3), keeping 12 safe.
const topRowMines = () => placeMines(createBoard(COLS, ROWS), MINES, 12, () => 0);

test('board: 5 columns and 4 rows of hidden cells', () => {
  const board = createBoard(COLS, ROWS);
  assert.equal(board.cols, 5);
  assert.equal(board.rows, 4);
  assert.equal(board.cells.length, 20);
  for (const cell of board.cells) {
    assert.deepEqual(cell, { mine: false, adjacent: 0, revealed: false, flagged: false });
  }
});

test('mines: placed away from the safe cell and neighbours counted', () => {
  const board = topRowMines();
  assert.deepEqual(mineIndexes(board), [0, 1, 2, 3]);
  assert.ok(!board.cells[12].mine, 'the safe cell has no mine');
  assert.equal(board.cells[0].adjacent, 1);
  assert.equal(board.cells[5].adjacent, 2);
  assert.equal(board.cells[4].adjacent, 1);
  assert.equal(board.cells[6].adjacent, 3);
  assert.equal(board.cells[12].adjacent, 0);
  assert.equal(board.cells[19].adjacent, 0);
});

test('mines: never more than the board can hold', () => {
  const board = placeMines(createBoard(2, 1), 5, 0, () => 0);
  assert.equal(mineIndexes(board).length, 1);
  assert.ok(!board.cells[0].mine);
});

test('first click is safe on every cell', () => {
  for (let index = 0; index < COLS * ROWS; index += 1) {
    const board = placeMines(createBoard(COLS, ROWS), MINES, index);
    assert.equal(mineIndexes(board).length, MINES, `cell ${index}: four mines`);
    assert.ok(!board.cells[index].mine, `cell ${index}: no mine under the first click`);
    const result = reveal(board, index);
    assert.equal(result.hitMine, false, `cell ${index}: first click never hits a mine`);
    assert.equal(result.board.cells[index].revealed, true, `cell ${index}: first click opens`);
  }
});

test('reveal: an empty cell floods its neighbours', () => {
  const result = reveal(topRowMines(), 12);
  assert.equal(result.hitMine, false);
  assert.deepEqual(revealedIndexes(result.board), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.equal(result.board.cells[4].revealed, false, 'a numbered cell past the edge is not flooded');
  assert.equal(result.board.cells[4].adjacent, 1);
});

test('reveal: flagged cells are skipped, and direct clicks are refused', () => {
  let board = topRowMines();
  board = toggleFlag(board, 10);
  const result = reveal(board, 12);
  assert.equal(result.board.cells[10].flagged, true);
  assert.equal(result.board.cells[10].revealed, false, 'the flood fill leaves flags alone');
  assert.equal(result.board.cells[11].revealed, true);

  const flagged = reveal(board, 10);
  assert.equal(flagged.hitMine, false);
  assert.equal(flagged.board.cells[10].revealed, false);
  assert.equal(flagged.board.cells[10].flagged, true);
});

test('flags: toggle on hidden cells only', () => {
  let board = createBoard(COLS, ROWS);
  board = toggleFlag(board, 3);
  assert.equal(board.cells[3].flagged, true);
  board = toggleFlag(board, 3);
  assert.equal(board.cells[3].flagged, false);

  const opened = reveal(topRowMines(), 12).board;
  const after = toggleFlag(opened, 12);
  assert.equal(after.cells[12].flagged, false, 'an open cell cannot be flagged');
  assert.equal(after.cells[13].flagged, false);
  assert.equal(after.cells[13].revealed, true);
});

test('reveal: a mine ends the game and wins need every safe cell', () => {
  const board = topRowMines();
  assert.equal(isWon(board), false);
  const hit = reveal(board, 0);
  assert.equal(hit.hitMine, true);
  assert.equal(hit.board.cells[0].revealed, true);
  assert.equal(isWon(hit.board), false);

  let safe = board;
  for (let index = 0; index < COLS * ROWS; index += 1) {
    if (!safe.cells[index].mine) safe = reveal(safe, index).board;
  }
  assert.equal(isWon(safe), true);
});

test('payload: start shows 22 unique buttons and five rows', () => {
  const payload = minesPayload(gameState());
  const ids = checkPayload(payload, 'start');
  assert.equal(payload.components.length, 5);
  assert.equal(ids.size, 22, '20 cells plus flag mode and give up');
  for (let index = 0; index < 20; index += 1) assert.ok(ids.has(`mines:${MESSAGE}:${index}`));
  assert.ok(ids.has(`mines:${MESSAGE}:flag`));
  assert.ok(ids.has(`mines:${MESSAGE}:give`));
  assert.match(payload.embeds[0].data.description, /Mines left: \*\*4\*\*/);
  assert.match(payload.embeds[0].data.description, /Flag mode is off/);

  const buttons = payload.components[4].toJSON().components;
  assert.equal(buttons[0].label, 'Flag mode: off');
  assert.equal(buttons[1].label, 'Give up');
});

test('payload: mid game shows numbers, flags and flag mode', () => {
  let board = topRowMines();
  board = reveal(board, 12).board;
  board = toggleFlag(board, 4);
  const payload = minesPayload(gameState({ board, placed: true, flagMode: true }));
  checkPayload(payload, 'mid');

  const description = payload.embeds[0].data.description;
  assert.match(description, /Mines left: \*\*3\*\*/, 'four mines minus one flag');
  assert.match(description, /Flag mode is on/);

  const byId = new Map(payload.components.flatMap((row) => row.toJSON().components).map((button) => [button.custom_id, button]));
  assert.equal(byId.get(`mines:${MESSAGE}:12`).style, 3, 'an empty revealed cell is green');
  assert.equal(byId.get(`mines:${MESSAGE}:12`).disabled, true);
  assert.equal(byId.get(`mines:${MESSAGE}:9`).label, '1', 'a numbered cell shows its count');
  assert.equal(byId.get(`mines:${MESSAGE}:4`).emoji.name, '🚩');
  assert.equal(byId.get(`mines:${MESSAGE}:4`).disabled, false);
  assert.equal(payload.components[4].toJSON().components[0].label, 'Flag mode: on');
});

test('payload: won shows the time and disables everything', () => {
  let board = topRowMines();
  for (let index = 0; index < 20; index += 1) {
    if (!board.cells[index].mine) board = reveal(board, index).board;
  }
  const payload = minesPayload(gameState({ board, placed: true, phase: 'won', seconds: 12 }));
  checkPayload(payload, 'won');
  assert.match(payload.embeds[0].data.description, /12 seconds/);
  for (const row of payload.components) {
    assert.ok(row.toJSON().components.every((button) => button.disabled), 'all buttons are disabled');
  }
});

test('payload: lost shows the clicked mine and the others', () => {
  const board = topRowMines();
  const payload = minesPayload(gameState({ board, placed: true, phase: 'lost', mineIndex: 0 }));
  checkPayload(payload, 'lost');
  assert.match(payload.embeds[0].data.description, /You hit a mine/);

  const byId = new Map(payload.components.flatMap((row) => row.toJSON().components).map((button) => [button.custom_id, button]));
  assert.equal(byId.get(`mines:${MESSAGE}:0`).emoji.name, '💥');
  assert.equal(byId.get(`mines:${MESSAGE}:0`).style, 4);
  assert.equal(byId.get(`mines:${MESSAGE}:1`).emoji.name, '💣');
  assert.equal(byId.get(`mines:${MESSAGE}:1`).style, 2);
  for (const row of payload.components) {
    assert.ok(row.toJSON().components.every((button) => button.disabled));
  }
});

test('payload: timeout and giving up end the game', () => {
  const timeout = minesPayload(gameState({ board: topRowMines(), placed: true, phase: 'timeout' }));
  checkPayload(timeout, 'timeout');
  assert.match(timeout.embeds[0].data.description, /10 minutes/);
  for (const row of timeout.components) assert.ok(row.toJSON().components.every((button) => button.disabled));

  const gaveup = minesPayload(gameState({ board: topRowMines(), placed: true, phase: 'gaveup' }));
  checkPayload(gaveup, 'gaveup');
  assert.match(gaveup.embeds[0].data.description, /gave up/);
});

rmSync(dataDir, { recursive: true, force: true });
if (process.exitCode) process.exit(1);
console.log(`Minesweeper: ${passed} tests passed.`);
