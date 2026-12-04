// Minesweeper: clear a 5 x 4 board without hitting one of four mines.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';

export const COLS = 5;
export const ROWS = 4;
export const MINES = 4;

const IDLE_MS = 10 * 60_000;
const BLANK = '\u200b';
const AROUND = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

const games = new Map(); // message id -> game

export function createBoard(cols, rows) {
  return {
    cols,
    rows,
    cells: Array.from({ length: cols * rows }, () => ({ mine: false, adjacent: 0, revealed: false, flagged: false })),
  };
}

const copy = (board) => ({ ...board, cells: board.cells.map((cell) => ({ ...cell })) });

function around(board, index) {
  const row = Math.floor(index / board.cols);
  const column = index % board.cols;
  const out = [];
  for (const [down, across] of AROUND) {
    const r = row + down;
    const c = column + across;
    if (r >= 0 && r < board.rows && c >= 0 && c < board.cols) out.push(r * board.cols + c);
  }
  return out;
}

// Puts `count` mines on random cells other than `safeIndex` and counts the neighbours of each cell.
export function placeMines(board, count, safeIndex, rng = Math.random) {
  const next = copy(board);
  const spots = next.cells.map((_, index) => index).filter((index) => index !== safeIndex);
  const total = Math.min(count, spots.length);
  for (let i = 0; i < total; i += 1) {
    const offset = Math.min(spots.length - i - 1, Math.floor(rng() * (spots.length - i)));
    const pick = i + offset;
    [spots[i], spots[pick]] = [spots[pick], spots[i]];
    next.cells[spots[i]].mine = true;
  }
  for (let index = 0; index < next.cells.length; index += 1) {
    next.cells[index].adjacent = around(next, index).filter((i) => next.cells[i].mine).length;
  }
  return next;
}

// Opens a cell and, for an empty one, its neighbours. Flagged cells are left alone.
export function reveal(board, index) {
  const next = copy(board);
  const cell = next.cells[index];
  if (!cell || cell.revealed || cell.flagged) return { board: next, hitMine: false };
  if (cell.mine) {
    cell.revealed = true;
    return { board: next, hitMine: true };
  }
  const queue = [index];
  while (queue.length) {
    const current = queue.pop();
    const open = next.cells[current];
    if (open.revealed || open.flagged) continue;
    open.revealed = true;
    if (open.adjacent === 0) {
      for (const neighbour of around(next, current)) {
        const cellNext = next.cells[neighbour];
        if (!cellNext.revealed && !cellNext.flagged) queue.push(neighbour);
      }
    }
  }
  return { board: next, hitMine: false };
}

export function toggleFlag(board, index) {
  const next = copy(board);
  const cell = next.cells[index];
  if (cell && !cell.revealed) cell.flagged = !cell.flagged;
  return next;
}

export function isWon(board) {
  return board.cells.every((cell) => cell.mine || cell.revealed);
}

function statusText(state) {
  const flags = state.board.cells.filter((cell) => cell.flagged).length;
  const left = Math.max(0, MINES - flags);
  if (state.phase === 'won') return `You cleared the board in ${state.seconds} ${state.seconds === 1 ? 'second' : 'seconds'}.\nMines left: **${left}**`;
  if (state.phase === 'lost') return `You hit a mine.\nMines left: **${left}**`;
  if (state.phase === 'gaveup') return `You gave up.\nMines left: **${left}**`;
  if (state.phase === 'timeout') return `Nobody played for 10 minutes. The game has ended.\nMines left: **${left}**`;
  return `Mines left: **${left}**\nClick a cell to open it. Flag mode is ${state.flagMode ? 'on' : 'off'}.`;
}

function cellButton(state, index) {
  const cell = state.board.cells[index];
  const ended = state.phase !== 'playing';
  const button = new ButtonBuilder().setCustomId(`mines:${state.messageId}:${index}`);
  if (state.phase === 'lost' && cell.mine) {
    return button
      .setEmoji(index === state.mineIndex ? '💥' : '💣')
      .setLabel(BLANK)
      .setStyle(index === state.mineIndex ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setDisabled(true);
  }
  if (cell.revealed) {
    if (cell.adjacent === 0) return button.setLabel(BLANK).setStyle(ButtonStyle.Success).setDisabled(true);
    return button.setLabel(String(cell.adjacent)).setStyle(ButtonStyle.Primary).setDisabled(true);
  }
  if (cell.flagged) return button.setEmoji('🚩').setLabel(BLANK).setStyle(ButtonStyle.Danger).setDisabled(ended);
  return button.setLabel(BLANK).setStyle(ButtonStyle.Secondary).setDisabled(ended);
}

// Exported so the self-check script can build every state of the message.
export function minesPayload(state) {
  const t = theme(state.guildId);
  const ended = state.phase !== 'playing';
  const rows = [];
  for (let row = 0; row < state.board.rows; row += 1) {
    const buttons = [];
    for (let column = 0; column < state.board.cols; column += 1) buttons.push(cellButton(state, row * state.board.cols + column));
    rows.push(new ActionRowBuilder().addComponents(buttons));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mines:${state.messageId}:flag`)
      .setLabel(`Flag mode: ${state.flagMode ? 'on' : 'off'}`)
      .setStyle(state.flagMode ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(ended),
    new ButtonBuilder()
      .setCustomId(`mines:${state.messageId}:give`)
      .setLabel('Give up')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(ended),
  ));
  return {
    content: '',
    embeds: [embed(t, {
      tone: state.phase === 'lost' ? 'error' : 'primary',
      title: `${t.e('dice')} Minesweeper`,
      text: statusText(state),
    })],
    components: rows,
    allowedMentions: { parse: [] },
  };
}

function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), IDLE_MS);
  state.timer.unref?.();
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.timer = null;
  state.phase = 'timeout';
  state.message.edit(minesPayload(state)).catch(() => {});
}

function finish(state, phase) {
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.timer = null;
  state.phase = phase;
}

async function start(interaction) {
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const state = {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    board: createBoard(COLS, ROWS),
    placed: false,
    flagMode: false,
    phase: 'playing',
    startedAt: null,
    seconds: 0,
    mineIndex: -1,
    messageId: null,
    message: null,
    timer: null,
  };
  // The game is keyed by the message, so the message has to exist before its buttons are built.
  const message = await interaction.channel.send({ content: BLANK, allowedMentions: { parse: [] } });
  state.messageId = message.id;
  state.message = message;
  games.set(message.id, state);
  await message.edit(minesPayload(state));
  arm(state);

  await reply(interaction, { embeds: [note(theme(interaction.guildId), 'dice', 'Game started. Open a cell when you are ready.')] });
}

async function onMines(interaction, [id, action]) {
  const state = games.get(id);
  if (!state || state.guildId !== interaction.guildId) throw new UserError('This game has ended. Start a new one with `/game minesweeper`.');
  if (interaction.user.id !== state.userId) throw new UserError("This isn't your game.");
  if (state.phase !== 'playing') throw new UserError('This game has already ended.');

  if (action === 'flag') {
    state.flagMode = !state.flagMode;
  } else if (action === 'give') {
    finish(state, 'gaveup');
  } else {
    const index = Number(action);
    const cell = state.board.cells[index];
    if (!Number.isInteger(index) || !cell) throw new UserError('That cell is not on the board.');
    if (cell.revealed) throw new UserError('That cell is already open.');
    if (state.flagMode) {
      state.board = toggleFlag(state.board, index);
    } else {
      if (cell.flagged) throw new UserError('Unflag that cell before opening it.');
      if (!state.placed) {
        state.board = placeMines(state.board, MINES, index);
        state.placed = true;
        state.startedAt = Date.now();
      }
      const result = reveal(state.board, index);
      state.board = result.board;
      if (result.hitMine) {
        state.mineIndex = index;
        finish(state, 'lost');
      } else if (isWon(state.board)) {
        state.seconds = Math.max(0, Math.round((Date.now() - state.startedAt) / 1000));
        finish(state, 'won');
      }
    }
  }

  if (state.phase === 'playing') arm(state);
  await interaction.update(minesPayload(state));
}

export default {
  key: 'minesweeper',
  description: 'Clear the board without hitting a mine',
  async start(interaction) {
    await start(interaction);
  },
  components: { mines: onMines },
};
