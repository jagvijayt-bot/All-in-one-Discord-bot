// Button games: challenge another member to tic-tac-toe or Connect four and play on the message.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';
import hangman from '../games/hangman.js';
import wordle from '../games/wordle.js';
import minesweeper from '../games/minesweeper.js';
import g2048 from '../games/2048.js';
import memory from '../games/memory.js';
import battleship from '../games/battleship.js';
import blackjack from '../games/blackjack.js';
import highlow from '../games/highlow.js';
import scramble from '../games/scramble.js';

// Games in src/games each export { key, description, options?(subcommand), start(interaction),
// components: { prefix: handler }, register?(client) }. Their key is the /game subcommand.
const MORE = [wordle, hangman, scramble, minesweeper, g2048, memory, battleship, blackjack, highlow];

// How long the opponent has to accept, and each player has for a move.
const MOVE_MS = 120_000;

export const emptyTttBoard = () => Array(9).fill(0);
export const emptyConnectBoard = () => Array.from({ length: 6 }, () => Array(7).fill(0));

const TTT_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

// Cells hold 0 (empty), 1 (first player) or 2 (second player).
export function tttResult(board) {
  for (const [a, b, c] of TTT_LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return { winner: board[a], draw: false };
  }
  return { winner: null, draw: board.every(Boolean) };
}

// Drops a disc into `column` for `player` and returns the new board, or null when the column is full.
export function connectDrop(board, column, player) {
  if (!Number.isInteger(column) || column < 0 || column > 6) return null;
  for (let row = 5; row >= 0; row -= 1) {
    if (!board[row][column]) {
      const next = board.map((cells) => [...cells]);
      next[row][column] = player;
      return next;
    }
  }
  return null;
}

const DIRECTIONS = [[0, 1], [1, 0], [1, 1], [1, -1]];

export function connectResult(board) {
  for (let row = 0; row < 6; row += 1) {
    for (let column = 0; column < 7; column += 1) {
      const player = board[row][column];
      if (!player) continue;
      for (const [down, across] of DIRECTIONS) {
        let length = 1;
        while (length < 4) {
          const r = row + down * length;
          const c = column + across * length;
          if (r < 0 || r > 5 || c < 0 || c > 6 || board[r][c] !== player) break;
          length += 1;
        }
        if (length === 4) return { winner: player, draw: false };
      }
    }
  }
  return { winner: null, draw: board.every((cells) => cells.every(Boolean)) };
}

const LABELS = { tictactoe: 'Tic-tac-toe', connect4: 'Connect four' };

const games = new Map(); // message id -> game

const boardText = (board) =>
  board.map((cells) => cells.map((cell) => (cell === 1 ? '🔴' : cell === 2 ? '🟡' : '⚫')).join(' ')).join('\n');

const columnFull = (board, column) => board.every((cells) => cells[column]);

function statusText(state) {
  const [first, second] = state.players;
  const marks = state.kind === 'tictactoe' ? ['X', 'O'] : ['🔴', '🟡'];
  const header = `${marks[0]} <@${first}> · ${marks[1]} <@${second}>`;
  let status;
  if (state.phase === 'done') {
    if (state.outcome?.draw) status = "It's a draw. Nobody wins.";
    else if (state.loser !== undefined) status = `<@${state.players[state.loser]}> ran out of time. <@${state.players[1 - state.loser]}> wins!`;
    else status = `<@${state.players[state.outcome.winner - 1]}> wins!`;
  } else {
    status = `<@${state.players[state.turn]}>'s turn. You have 2 minutes.`;
  }
  const board = state.kind === 'connect4' ? `\n\n${boardText(state.board)}` : '';
  return `${header}\n${status}${board}`;
}

function tttRows(state, done) {
  return [0, 3, 6].map((start) => new ActionRowBuilder().addComponents(
    [0, 1, 2].map((offset) => {
      const index = start + offset;
      const mark = state.board[index];
      return new ButtonBuilder()
        .setCustomId(`game:move:${state.messageId}:${index}`)
        .setLabel(mark === 1 ? 'X' : mark === 2 ? 'O' : '\u200b')
        .setStyle(mark === 1 ? ButtonStyle.Danger : mark === 2 ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(done || Boolean(mark));
    }),
  ));
}

function connectRows(state, done) {
  const columns = Array.from({ length: 7 }, (_, column) => new ButtonBuilder()
    .setCustomId(`game:drop:${state.messageId}:${column}`)
    .setLabel(String(column + 1))
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(done || columnFull(state.board, column)));
  return [
    new ActionRowBuilder().addComponents(columns.slice(0, 5)),
    new ActionRowBuilder().addComponents(columns.slice(5)),
  ];
}

function boardPayload(state) {
  const t = theme(state.guildId);
  const done = state.phase === 'done';
  return {
    content: '',
    embeds: [embed(t, { title: `${t.e('dice')} ${LABELS[state.kind]}`, text: statusText(state) })],
    components: state.kind === 'tictactoe' ? tttRows(state, done) : connectRows(state, done),
    allowedMentions: { parse: [] },
  };
}

function challengePayload(state) {
  const t = theme(state.guildId);
  const [challenger, opponent] = state.players;
  const label = LABELS[state.kind];
  let text = `<@${challenger}> challenged <@${opponent}> to **${label}**.\n<@${opponent}>, press **Accept** within 2 minutes to start.`;
  if (state.reason === 'declined') text = `<@${challenger}> challenged <@${opponent}> to **${label}**, but they declined.`;
  if (state.reason === 'expired') text = `<@${challenger}> challenged <@${opponent}> to **${label}**, but nobody answered in time.`;
  const done = state.phase === 'done';
  return {
    // Mentions inside embeds never notify, so the challenge pings the opponent in the message text.
    content: done ? '' : `<@${opponent}>`,
    embeds: [embed(t, { title: `${t.e('dice')} ${label}`, text })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`game:accept:${state.messageId}`).setLabel('Accept').setStyle(ButtonStyle.Success).setDisabled(done),
      new ButtonBuilder().setCustomId(`game:decline:${state.messageId}`).setLabel('Decline').setStyle(ButtonStyle.Danger).setDisabled(done),
    )],
    allowedMentions: done ? { parse: [] } : { users: [opponent] },
  };
}

// Re-arms the timeout: the opponent has 2 minutes to accept, then each player 2 minutes per move.
function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), MOVE_MS);
  state.timer.unref?.();
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  games.delete(state.messageId);
  const wasPending = state.phase === 'pending';
  state.phase = 'done';
  if (wasPending) state.reason = 'expired';
  else {
    state.reason = 'timeout';
    state.loser = state.turn;
  }
  state.message.edit(wasPending ? challengePayload(state) : boardPayload(state)).catch(() => {});
}

function findGame(interaction, id) {
  const state = games.get(id);
  if (!state || state.guildId !== interaction.guildId) {
    throw new UserError('This game has ended. Start a new one with `/game tictactoe` or `/game connect4`.');
  }
  return state;
}

function requireTurn(interaction, state) {
  if (!state.players.includes(interaction.user.id)) throw new UserError("This isn't your game.");
  if (state.phase !== 'playing') throw new UserError('This game has not started yet.');
  if (state.players[state.turn] !== interaction.user.id) throw new UserError("It's not your turn.");
}

function finish(state, outcome) {
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.phase = 'done';
  state.outcome = outcome;
}

async function afterMove(interaction, state, outcome) {
  if (outcome.winner || outcome.draw) finish(state, outcome);
  else {
    state.turn = 1 - state.turn;
    arm(state);
  }
  await interaction.update(boardPayload(state));
}

async function start(interaction, kind) {
  const opponent = interaction.options.getUser('opponent', true);
  if (opponent.id === interaction.user.id) throw new UserError("You can't play against yourself.");
  if (opponent.bot) throw new UserError('Pick a real person to play against.');
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const state = {
    kind,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    players: [interaction.user.id, opponent.id],
    turn: 0,
    phase: 'pending',
    board: kind === 'tictactoe' ? emptyTttBoard() : emptyConnectBoard(),
    messageId: null,
    message: null,
    timer: null,
    reason: null,
    loser: undefined,
    outcome: null,
  };
  // The game is keyed by the message, so the message has to exist before its buttons are built.
  // The first send carries the ping: edits never notify anyone.
  const message = await interaction.channel.send({ content: `<@${opponent.id}>`, allowedMentions: { users: [opponent.id] } });
  state.messageId = message.id;
  state.message = message;
  games.set(message.id, state);
  await message.edit(challengePayload(state));
  arm(state);

  const t = theme(interaction.guildId);
  await reply(interaction, {
    embeds: [note(t, 'dice', `Challenge sent to <@${opponent.id}>.`)],
    allowedMentions: { parse: [] },
  });
}

async function accept(interaction, id) {
  const state = findGame(interaction, id);
  if (state.phase !== 'pending') throw new UserError('This game has already started.');
  if (interaction.user.id !== state.players[1]) throw new UserError('Only the person who was challenged can accept.');
  state.phase = 'playing';
  state.turn = 0;
  arm(state);
  await interaction.update(boardPayload(state));
}

async function decline(interaction, id) {
  const state = findGame(interaction, id);
  if (state.phase !== 'pending') throw new UserError('This game has already started.');
  if (interaction.user.id !== state.players[1]) throw new UserError('Only the person who was challenged can decline.');
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.phase = 'done';
  state.reason = 'declined';
  await interaction.update(challengePayload(state));
}

async function move(interaction, id, index) {
  const state = findGame(interaction, id);
  if (state.kind !== 'tictactoe') return;
  requireTurn(interaction, state);
  if (!Number.isInteger(index) || index < 0 || index > 8) return;
  if (state.board[index]) throw new UserError('That square is already taken.');
  state.board[index] = state.turn + 1;
  await afterMove(interaction, state, tttResult(state.board));
}

async function drop(interaction, id, column) {
  const state = findGame(interaction, id);
  if (state.kind !== 'connect4') return;
  requireTurn(interaction, state);
  const next = connectDrop(state.board, column, state.turn + 1);
  if (!next) throw new UserError('That column is full. Pick another one.');
  state.board = next;
  await afterMove(interaction, state, connectResult(state.board));
}

async function onGame(interaction, [action, id, extra]) {
  if (action === 'accept') await accept(interaction, id);
  else if (action === 'decline') await decline(interaction, id);
  else if (action === 'move') await move(interaction, id, Number(extra));
  else if (action === 'drop') await drop(interaction, id, Number(extra));
}

const game = {
  data: new SlashCommandBuilder()
    .setName('game')
    .setDescription('Play a game')
    .addSubcommand((s) => s.setName('tictactoe').setDescription('Play tic-tac-toe')
      .addUserOption((o) => o.setName('opponent').setDescription('Who you want to play').setRequired(true)))
    .addSubcommand((s) => s.setName('connect4').setDescription('Play Connect four')
      .addUserOption((o) => o.setName('opponent').setDescription('Who you want to play').setRequired(true))),
  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    const more = MORE.find((g) => g.key === sub);
    await (more ? more.start(interaction) : start(interaction, sub));
  },
};
for (const g of MORE) game.data.addSubcommand((s) => (g.options ?? ((x) => x))(s.setName(g.key).setDescription(g.description)));

export default {
  name: 'Games',
  slot: 'dice',
  module: 'games',
  commands: [game],
  components: Object.assign({ game: onGame }, ...MORE.map((g) => g.components)),
  register(client) {
    for (const g of MORE) g.register?.(client);
  },
};
