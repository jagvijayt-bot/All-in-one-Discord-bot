// 2048: slide and merge tiles on a 4 x 4 board.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';
import { getBest, recordBest } from './records.js';

const SIZE = 4;
const IDLE_MS = 10 * 60_000;
const BLANK = '\u200b';
const DIRECTIONS = ['left', 'up', 'down', 'right'];

const games = new Map(); // message id -> game

export function addTile(board, rng = Math.random) {
  const next = [...board];
  const empty = next.map((value, index) => (value === 0 ? index : -1)).filter((index) => index >= 0);
  if (!empty.length) return next;
  const index = empty[Math.min(empty.length - 1, Math.floor(rng() * empty.length))];
  next[index] = rng() < 0.9 ? 2 : 4;
  return next;
}

export function newBoard(rng = Math.random) {
  return addTile(addTile(Array(SIZE * SIZE).fill(0), rng), rng);
}

export function slideRow(row) {
  const tiles = row.filter(Boolean);
  const out = [];
  let gained = 0;
  for (let i = 0; i < tiles.length; i += 1) {
    if (tiles[i] === tiles[i + 1]) {
      const value = tiles[i] * 2;
      out.push(value);
      gained += value;
      i += 1;
    } else {
      out.push(tiles[i]);
    }
  }
  while (out.length < row.length) out.push(0);
  return { row: out, gained };
}

export function move(board, dir) {
  const next = Array(board.length).fill(0);
  if (!DIRECTIONS.includes(dir)) return { board: [...board], gained: 0, moved: false };
  let gained = 0;
  for (let line = 0; line < SIZE; line += 1) {
    const indexes = dir === 'left' || dir === 'right'
      ? Array.from({ length: SIZE }, (_, i) => line * SIZE + i)
      : Array.from({ length: SIZE }, (_, i) => i * SIZE + line);
    const values = indexes.map((index) => board[index]);
    const forward = dir === 'left' || dir === 'up';
    const result = slideRow(forward ? values : [...values].reverse());
    gained += result.gained;
    const row = forward ? result.row : [...result.row].reverse();
    indexes.forEach((index, i) => { next[index] = row[i]; });
  }
  return { board: next, gained, moved: next.some((value, index) => value !== board[index]) };
}

export function canMove(board) {
  if (board.some((value) => value === 0)) return true;
  for (let row = 0; row < SIZE; row += 1) {
    for (let column = 0; column < SIZE; column += 1) {
      const value = board[row * SIZE + column];
      if (column + 1 < SIZE && board[row * SIZE + column + 1] === value) return true;
      if (row + 1 < SIZE && board[(row + 1) * SIZE + column] === value) return true;
    }
  }
  return false;
}

const boardText = (board) => {
  const lines = [];
  for (let row = 0; row < SIZE; row += 1) {
    lines.push(board.slice(row * SIZE, row * SIZE + SIZE).map((value) => (value ? String(value) : '.').padStart(5)).join(''));
  }
  return lines.join('\n');
};

function statusText(state) {
  const lines = [];
  if (state.phase === 'over') lines.push('Game over. No moves left.');
  else if (state.phase === 'ended') lines.push('Game ended.');
  else if (state.phase === 'timeout') lines.push('Nobody played for 10 minutes. The game has ended.');
  if (state.showMilestone) lines.push('You made 2048!');
  if (state.isNew && state.phase !== 'playing') lines.push('New best!');
  return lines.length ? `\n\n${lines.join('\n')}` : '';
}

// Exported so the self-check script can build every state of the message.
export function boardPayload(state) {
  const t = theme(state.guildId);
  const ended = state.phase !== 'playing';
  const text = `\`\`\`\n${boardText(state.board)}\n\`\`\`\nScore: **${state.score}** · Best: **${state.best}**${statusText(state)}`;
  const arrow = (dir, emoji) => new ButtonBuilder()
    .setCustomId(`g2048:${state.messageId}:${dir}`)
    .setEmoji(emoji)
    .setLabel(BLANK)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(ended);
  return {
    content: '',
    embeds: [embed(t, {
      tone: state.phase === 'over' ? 'error' : 'primary',
      title: `${t.e('dice')} 2048`,
      text,
    })],
    components: [new ActionRowBuilder().addComponents(
      arrow('left', '⬅️'),
      arrow('up', '⬆️'),
      arrow('down', '⬇️'),
      arrow('right', '➡️'),
      new ButtonBuilder()
        .setCustomId(`g2048:${state.messageId}:end`)
        .setLabel('End')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(ended),
    )],
    allowedMentions: { parse: [] },
  };
}

function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), IDLE_MS);
  state.timer.unref?.();
}

// Saves the score, marks the game over and removes it from the map. Exported for the self-check.
export function endGame(state, phase) {
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.timer = null;
  state.phase = phase;
  const { best, isNew } = recordBest(state.guildId, state.userId, '2048', state.score);
  state.best = best;
  state.isNew = isNew;
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  endGame(state, 'timeout');
  state.message.edit(boardPayload(state)).catch(() => {});
}

async function start(interaction) {
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const state = {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    board: newBoard(),
    score: 0,
    best: getBest(interaction.guildId, interaction.user.id, '2048'),
    phase: 'playing',
    made2048: false,
    showMilestone: false,
    isNew: false,
    messageId: null,
    message: null,
    timer: null,
  };
  // The game is keyed by the message, so the message has to exist before its buttons are built.
  const message = await interaction.channel.send({ content: BLANK, allowedMentions: { parse: [] } });
  state.messageId = message.id;
  state.message = message;
  games.set(message.id, state);
  await message.edit(boardPayload(state));
  arm(state);

  await reply(interaction, { embeds: [note(theme(interaction.guildId), 'dice', 'Game started. Use the arrows to slide.')] });
}

async function on2048(interaction, [id, action]) {
  const state = games.get(id);
  if (!state || state.guildId !== interaction.guildId) throw new UserError('This game has ended. Start a new one with `/game 2048`.');
  if (interaction.user.id !== state.userId) throw new UserError("This isn't your game.");
  if (state.phase !== 'playing') throw new UserError('This game has already ended.');

  if (action === 'end') {
    endGame(state, 'ended');
  } else {
    if (!DIRECTIONS.includes(action)) throw new UserError('That move is not part of the game.');
    const result = move(state.board, action);
    if (!result.moved) throw new UserError('Nothing moves that way.');
    state.board = addTile(result.board);
    state.score += result.gained;
    const reached = !state.made2048 && state.board.includes(2048);
    if (reached) state.made2048 = true;
    state.showMilestone = reached;
    if (canMove(state.board)) arm(state);
    else endGame(state, 'over');
  }

  await interaction.update(boardPayload(state));
}

export default {
  key: '2048',
  description: 'Slide and merge tiles to reach 2048',
  async start(interaction) {
    await start(interaction);
  },
  components: { g2048: on2048 },
};
