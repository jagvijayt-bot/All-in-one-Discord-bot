// Battleship: place 3 ships on a 4x5 grid and sink the other player's fleet first.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { embed, note, reply, theme } from '../theme.js';
import { UserError } from '../util.js';

export const ROWS = 4;
export const COLS = 5;
export const GRID_SIZE = ROWS * COLS;
export const SHIP_LENGTHS = [3, 2, 2];

const ROW_LABELS = ['A', 'B', 'C', 'D'];
const MOVE_MS = 120_000;

const games = new Map(); // message id -> game state

export function cellLabel(index) {
  return `${ROW_LABELS[Math.floor(index / COLS)]}${(index % COLS) + 1}`;
}

// Places ships of lengths [3, 2, 2] horizontally or vertically on a 4x5 grid without overlap.
export function placeFleet(rng = Math.random) {
  const occupied = new Set();
  const ships = [];
  for (const length of SHIP_LENGTHS) {
    const candidates = [];
    for (let r = 0; r < ROWS; r += 1) {
      for (let c = 0; c <= COLS - length; c += 1) {
        const cells = Array.from({ length }, (_, i) => r * COLS + (c + i));
        if (cells.every((cell) => !occupied.has(cell))) candidates.push(cells);
      }
    }
    for (let r = 0; r <= ROWS - length; r += 1) {
      for (let c = 0; c < COLS; c += 1) {
        const cells = Array.from({ length }, (_, i) => (r + i) * COLS + c);
        if (cells.every((cell) => !occupied.has(cell))) candidates.push(cells);
      }
    }
    const pick = Math.max(0, Math.min(candidates.length - 1, Math.floor(rng() * candidates.length)));
    const cells = candidates[pick];
    for (const cell of cells) occupied.add(cell);
    ships.push({ length, cells });
  }
  return ships;
}

export function createBoard(rng = Math.random) {
  return {
    ships: placeFleet(rng),
    shots: Array(GRID_SIZE).fill(null),
  };
}

// Fires at `index` on `board`. Returns { result: 'miss'|'hit'|'sunk'|'repeat'|'invalid', index, ... }.
export function fire(board, index) {
  if (!Number.isInteger(index) || index < 0 || index >= GRID_SIZE) {
    return { result: 'invalid', index };
  }
  if (board.shots[index] !== null) {
    return { result: 'repeat', index };
  }
  const ship = board.ships.find((s) => s.cells.includes(index));
  if (!ship) {
    board.shots[index] = 'miss';
    return { result: 'miss', index };
  }
  board.shots[index] = 'hit';
  if (ship.cells.every((cell) => board.shots[cell] === 'hit')) {
    return { result: 'sunk', index, ship, length: ship.length };
  }
  return { result: 'hit', index, ship };
}

export function allSunk(board) {
  return board.ships.length > 0 && board.ships.every((ship) => ship.cells.every((cell) => board.shots[cell] === 'hit'));
}

function shipsLeft(board) {
  return board.ships.filter((ship) => !ship.cells.every((cell) => board.shots[cell] === 'hit')).length;
}

export function renderBoard(board, { showShips = false } = {}) {
  const shipCells = new Set(board.ships.flatMap((s) => s.cells));
  const sunk = new Set(
    board.ships
      .filter((s) => s.cells.every((c) => board.shots[c] === 'hit'))
      .flatMap((s) => s.cells),
  );
  const lines = ['` ` 1️⃣2️⃣3️⃣4️⃣5️⃣'];
  for (let r = 0; r < ROWS; r += 1) {
    let line = `\`${ROW_LABELS[r]}\` `;
    for (let c = 0; c < COLS; c += 1) {
      const i = r * COLS + c;
      if (sunk.has(i)) line += '❌';
      else if (board.shots[i] === 'hit') line += '💥';
      else if (showShips && shipCells.has(i)) line += '🚢';
      else if (board.shots[i] === 'miss') line += '⚪';
      else line += '🟦';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function createBattleshipState({
  guildId,
  channelId = null,
  players,
  messageId = null,
  phase = 'pending',
  boards = [createBoard(), createBoard()],
}) {
  return {
    guildId,
    channelId,
    players,
    turn: 0,
    phase,
    boards,
    ready: [false, false],
    lastEvent: null,
    messageId,
    message: null,
    timer: null,
    reason: null,
    winner: undefined,
    loser: undefined,
  };
}

export function challengePayload(state) {
  const t = theme(state.guildId);
  const [challenger, opponent] = state.players;
  let text = `<@${challenger}> challenged <@${opponent}> to **Battleship**.\n<@${opponent}>, press **Accept** within 2 minutes to start.`;
  if (state.reason === 'declined') text = `<@${challenger}> challenged <@${opponent}> to **Battleship**, but they declined.`;
  if (state.reason === 'expired') text = `<@${challenger}> challenged <@${opponent}> to **Battleship**, but nobody answered in time.`;
  const done = state.phase === 'done';
  return {
    content: done ? '' : `<@${opponent}>`,
    embeds: [embed(t, { title: `${t.e('dice')} Battleship`, text })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bship:accept:${state.messageId}`).setLabel('Accept').setStyle(ButtonStyle.Success).setDisabled(done),
      new ButtonBuilder().setCustomId(`bship:decline:${state.messageId}`).setLabel('Decline').setStyle(ButtonStyle.Danger).setDisabled(done),
    )],
    allowedMentions: done ? { parse: [] } : { users: [opponent] },
  };
}

export function setupPayload(state) {
  const t = theme(state.guildId);
  const [p0, p1] = state.players;
  const done = state.phase === 'done';
  let status = 'Both players: set up your fleet. You have 2 minutes.';
  if (done) {
    if (state.reason === 'forfeit') status = `<@${state.players[state.loser]}> forfeited. <@${state.players[1 - state.loser]}> wins!`;
    else if (state.reason === 'setup-timeout') status = `<@${state.players[state.loser]}> didn't ready up in time. <@${state.players[1 - state.loser]}> wins!`;
    else status = 'Nobody finished setting up in time. Game expired.';
  }
  const readiness = [
    `<@${p0}>: ${state.ready[0] ? 'Ready' : 'Setting up...'}`,
    `<@${p1}>: ${state.ready[1] ? 'Ready' : 'Setting up...'}`,
  ].join('\n');

  return {
    content: '',
    embeds: [embed(t, { title: `${t.e('dice')} Battleship`, text: `<@${p0}> vs <@${p1}>\n${status}\n\n${readiness}` })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bship:setup:${state.messageId}`).setLabel('Set up my fleet').setStyle(ButtonStyle.Primary).setDisabled(done),
      new ButtonBuilder().setCustomId(`bship:forfeit:${state.messageId}`).setLabel('Forfeit').setStyle(ButtonStyle.Danger).setDisabled(done),
    )],
    allowedMentions: { parse: [] },
  };
}

export function fleetSetupPayload(state, playerIndex) {
  const t = theme(state.guildId);
  const locked = state.ready[playerIndex] || state.phase !== 'setup';
  const noteText = state.phase === 'playing'
    ? 'Both fleets are ready. Battle started!'
    : state.ready[playerIndex]
      ? 'Your fleet is locked in. Waiting for the other player...'
      : 'Ships: lengths 3, 2, 2. Press **Shuffle** to re-roll or **Ready** to lock it in.';
  const grid = renderBoard(state.boards[playerIndex], { showShips: true });
  return {
    embeds: [embed(t, { title: `${t.e('dice')} Your fleet`, text: `${noteText}\n\n${grid}` })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bship:shuffle:${state.messageId}`).setLabel('Shuffle').setStyle(ButtonStyle.Secondary).setDisabled(locked),
      new ButtonBuilder().setCustomId(`bship:ready:${state.messageId}`).setLabel('Ready').setStyle(ButtonStyle.Success).setDisabled(locked),
    )],
    allowedMentions: { parse: [] },
  };
}

export function myFleetPayload(state, playerIndex) {
  const t = theme(state.guildId);
  const board = state.boards[playerIndex];
  const grid = renderBoard(board, { showShips: true });
  const text = `Ships remaining: **${shipsLeft(board)}/${SHIP_LENGTHS.length}**\n🟦 water · 🚢 ship · ⚪ miss · 💥 hit · ❌ sunk\n\n${grid}`;
  return {
    embeds: [embed(t, { title: `${t.e('dice')} My fleet`, text })],
    allowedMentions: { parse: [] },
  };
}

function playRows(state, done) {
  const targetBoard = state.boards[1 - state.turn];
  const rows = [];
  for (let r = 0; r < ROWS; r += 1) {
    const buttons = [];
    for (let c = 0; c < COLS; c += 1) {
      const index = r * COLS + c;
      const shot = targetBoard.shots[index];
      const btn = new ButtonBuilder().setCustomId(`bship:fire:${state.messageId}:${index}`);
      if (shot === 'hit') {
        btn.setEmoji('💥').setStyle(ButtonStyle.Danger).setDisabled(true);
      } else if (shot === 'miss') {
        btn.setEmoji('⚪').setStyle(ButtonStyle.Secondary).setDisabled(true);
      } else {
        btn.setLabel(cellLabel(index)).setStyle(ButtonStyle.Secondary).setDisabled(done);
      }
      buttons.push(btn);
    }
    rows.push(new ActionRowBuilder().addComponents(buttons));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bship:fleet:${state.messageId}`).setLabel('My fleet').setStyle(ButtonStyle.Primary).setDisabled(done),
    new ButtonBuilder().setCustomId(`bship:forfeit:${state.messageId}`).setLabel('Forfeit').setStyle(ButtonStyle.Danger).setDisabled(done),
  ));
  return rows;
}

export function playPayload(state) {
  const t = theme(state.guildId);
  const [p0, p1] = state.players;
  const done = state.phase === 'done';

  let status;
  if (done) {
    if (state.reason === 'win') status = `<@${state.players[state.winner]}> sank the entire fleet and wins!`;
    else if (state.reason === 'forfeit') status = `<@${state.players[state.loser]}> forfeited. <@${state.players[1 - state.loser]}> wins!`;
    else status = `<@${state.players[state.loser]}> ran out of time. <@${state.players[1 - state.loser]}> wins!`;
  } else {
    status = `<@${state.players[state.turn]}>'s turn — target <@${state.players[1 - state.turn]}>'s waters. You have 2 minutes.`;
  }

  const lines = [`<@${p0}> vs <@${p1}>`];
  if (state.lastEvent) lines.push(state.lastEvent);
  lines.push(status);
  lines.push('');
  lines.push(`<@${p0}>'s waters — **${shipsLeft(state.boards[0])}/${SHIP_LENGTHS.length}** ships left`);
  lines.push(renderBoard(state.boards[0], { showShips: false }));
  lines.push('');
  lines.push(`<@${p1}>'s waters — **${shipsLeft(state.boards[1])}/${SHIP_LENGTHS.length}** ships left`);
  lines.push(renderBoard(state.boards[1], { showShips: false }));

  return {
    content: '',
    embeds: [embed(t, { title: `${t.e('dice')} Battleship`, text: lines.join('\n') })],
    components: playRows(state, done),
    allowedMentions: { parse: [] },
  };
}

function arm(state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => expire(state), MOVE_MS);
  state.timer.unref?.();
}

function expire(state) {
  if (games.get(state.messageId) !== state) return;
  games.delete(state.messageId);
  clearTimeout(state.timer);
  const prevPhase = state.phase;
  state.phase = 'done';
  if (prevPhase === 'pending') {
    state.reason = 'expired';
    state.message.edit(challengePayload(state)).catch(() => {});
    return;
  }
  if (prevPhase === 'setup') {
    if (state.ready[0] && !state.ready[1]) {
      state.reason = 'setup-timeout';
      state.loser = 1;
    } else if (state.ready[1] && !state.ready[0]) {
      state.reason = 'setup-timeout';
      state.loser = 0;
    } else {
      state.reason = 'setup-expired';
    }
    state.message.edit(setupPayload(state)).catch(() => {});
    return;
  }
  state.reason = 'timeout';
  state.loser = state.turn;
  state.message.edit(playPayload(state)).catch(() => {});
}

function findGame(interaction, id) {
  const state = games.get(id);
  if (!state || state.guildId !== interaction.guildId) {
    throw new UserError('This game has ended. Start a new one with `/game battleship`.');
  }
  return state;
}

function requirePlayer(interaction, state) {
  const index = state.players.indexOf(interaction.user.id);
  if (index === -1) throw new UserError("This isn't your game.");
  return index;
}

async function start(interaction) {
  const opponent = interaction.options.getUser('opponent', true);
  if (opponent.id === interaction.user.id) throw new UserError("You can't play against yourself.");
  if (opponent.bot) throw new UserError('Pick a real person to play against.');
  if (!interaction.channel?.isTextBased()) throw new UserError('Play this in a regular text channel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const state = createBattleshipState({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    players: [interaction.user.id, opponent.id],
    phase: 'pending',
  });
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
  state.phase = 'setup';
  state.boards = [createBoard(), createBoard()];
  state.ready = [false, false];
  arm(state);
  await interaction.update(setupPayload(state));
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

async function openSetup(interaction, id) {
  const state = findGame(interaction, id);
  const idx = requirePlayer(interaction, state);
  if (state.phase !== 'setup') throw new UserError('Fleet setup has already finished.');
  await interaction.reply({ ...fleetSetupPayload(state, idx), flags: MessageFlags.Ephemeral });
}

async function shuffleFleet(interaction, id) {
  const state = findGame(interaction, id);
  const idx = requirePlayer(interaction, state);
  if (state.phase !== 'setup') throw new UserError('Fleet setup has already finished.');
  if (state.ready[idx]) throw new UserError('Your fleet is already locked in.');
  state.boards[idx] = createBoard();
  await interaction.update(fleetSetupPayload(state, idx));
}

async function readyFleet(interaction, id) {
  const state = findGame(interaction, id);
  const idx = requirePlayer(interaction, state);
  if (state.phase !== 'setup') throw new UserError('Fleet setup has already finished.');
  if (state.ready[idx]) throw new UserError('Your fleet is already locked in.');
  state.ready[idx] = true;

  if (state.ready[0] && state.ready[1]) {
    state.phase = 'playing';
    state.turn = 0;
    state.lastEvent = null;
    arm(state);
    await interaction.update(fleetSetupPayload(state, idx));
    await state.message.edit(playPayload(state)).catch(() => {});
    return;
  }

  await interaction.update(fleetSetupPayload(state, idx));
  await state.message.edit(setupPayload(state)).catch(() => {});
}

async function onFire(interaction, id, index) {
  const state = findGame(interaction, id);
  const idx = requirePlayer(interaction, state);
  if (state.phase !== 'playing') throw new UserError('This game has not started yet.');
  if (idx !== state.turn) throw new UserError("It's not your turn.");
  if (!Number.isInteger(index) || index < 0 || index >= GRID_SIZE) return;

  const targetBoard = state.boards[1 - state.turn];
  const outcome = fire(targetBoard, index);
  if (outcome.result === 'repeat') throw new UserError('You already fired at that square.');
  if (outcome.result === 'invalid') return;

  const shooter = state.players[state.turn];
  const coord = cellLabel(index);
  if (outcome.result === 'miss') state.lastEvent = `<@${shooter}> fired at **${coord}**: Miss.`;
  else if (outcome.result === 'hit') state.lastEvent = `<@${shooter}> fired at **${coord}**: Hit!`;
  else state.lastEvent = `<@${shooter}> fired at **${coord}**: Sunk a ship of ${outcome.length}!`;

  if (allSunk(targetBoard)) {
    games.delete(state.messageId);
    clearTimeout(state.timer);
    state.phase = 'done';
    state.reason = 'win';
    state.winner = state.turn;
  } else {
    state.turn = 1 - state.turn;
    arm(state);
  }
  await interaction.update(playPayload(state));
}

async function showMyFleet(interaction, id) {
  const state = findGame(interaction, id);
  const idx = requirePlayer(interaction, state);
  await interaction.reply({ ...myFleetPayload(state, idx), flags: MessageFlags.Ephemeral });
}

async function onForfeit(interaction, id) {
  const state = findGame(interaction, id);
  const idx = requirePlayer(interaction, state);
  if (state.phase !== 'setup' && state.phase !== 'playing') throw new UserError('This game has already ended.');
  const wasSetup = state.phase === 'setup';
  games.delete(state.messageId);
  clearTimeout(state.timer);
  state.phase = 'done';
  state.reason = 'forfeit';
  state.loser = idx;
  await interaction.update(wasSetup ? setupPayload(state) : playPayload(state));
}

async function onBattleship(interaction, [action, id, extra]) {
  if (action === 'accept') await accept(interaction, id);
  else if (action === 'decline') await decline(interaction, id);
  else if (action === 'setup') await openSetup(interaction, id);
  else if (action === 'shuffle') await shuffleFleet(interaction, id);
  else if (action === 'ready') await readyFleet(interaction, id);
  else if (action === 'fire') await onFire(interaction, id, Number(extra));
  else if (action === 'fleet') await showMyFleet(interaction, id);
  else if (action === 'forfeit') await onForfeit(interaction, id);
}

export default {
  key: 'battleship',
  description: 'Sink the other fleet before they sink yours',
  options: (sub) => sub.addUserOption((o) => o.setName('opponent').setDescription('Who you want to play').setRequired(true)),
  start,
  components: { bship: onBattleship },
};
