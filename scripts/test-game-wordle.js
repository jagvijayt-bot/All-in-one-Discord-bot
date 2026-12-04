// Tests for the daily Wordle game: scoring, word picking, streaks, payloads and the SQLite flow.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageFlags } from 'discord.js';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'melon-test-'));

const wordle = await import('../src/games/wordle.js');
const { ANSWERS5 } = await import('../src/games/words.js');
const { closeDatabase, sql } = await import('../src/db.js');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n${error.stack ?? error}\n`);
  }
}

const statOf = (guildId, userId) =>
  sql('SELECT played, wins, streak, best_streak, last_win_day FROM wordle_stats WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);

const playOf = (guildId, userId, day) =>
  sql('SELECT guesses, done, solved FROM wordle_plays WHERE guild_id = ? AND user_id = ? AND day = ?')
    .get(guildId, userId, day);

const DAY_MS = 86_400_000;
const shiftDay = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

// Discord's limits for a message we send or update.
function checkPayload(payload, label) {
  if (payload.content !== undefined) assert.ok(payload.content.length <= 2000, `${label}: content over 2000`);
  const embeds = payload.embeds ?? [];
  assert.ok(embeds.length <= 10, `${label}: too many embeds`);
  for (const embed of embeds) {
    const data = embed.data ?? embed;
    assert.ok((data.title ?? '').length <= 256, `${label}: title over 256`);
    assert.ok((data.description ?? '').length <= 4096, `${label}: description over 4096`);
    assert.ok((data.fields ?? []).length <= 25, `${label}: too many fields`);
  }
  const rows = payload.components ?? [];
  assert.ok(rows.length <= 5, `${label}: over 5 action rows`);
  for (const row of rows) {
    const components = row.components ?? [];
    assert.ok(components.length <= 5, `${label}: over 5 buttons in a row`);
    for (const component of components) {
      const data = component.data ?? component;
      assert.ok(String(data.custom_id ?? data.customId ?? '').length <= 100, `${label}: customId over 100`);
      assert.ok(String(data.label ?? '').length <= 80, `${label}: label over 80`);
    }
  }
  assert.deepEqual(payload.allowedMentions, { parse: [] }, `${label}: must never ping`);
}

function fakeCommand(guildId, userId) {
  return {
    guildId,
    user: { id: userId },
    deferred: false,
    replied: false,
    payload: null,
    async reply(payload) {
      this.payload = payload;
    },
  };
}

function fakeButton(guildId, userId) {
  return {
    guildId,
    user: { id: userId },
    isModalSubmit: () => false,
    modal: null,
    async showModal(modal) {
      this.modal = modal;
    },
  };
}

function fakeSubmit(guildId, userId, word) {
  return {
    guildId,
    user: { id: userId },
    isModalSubmit: () => true,
    isFromMessage: () => true,
    updated: null,
    fields: {
      getTextInputValue: (id) => {
        assert.equal(id, 'word');
        return word;
      },
    },
    async update(payload) {
      this.updated = payload;
    },
  };
}

function fakeShare(guildId, userId) {
  return {
    guildId,
    user: { id: userId },
    isModalSubmit: () => false,
    payload: null,
    async reply(payload) {
      this.payload = payload;
    },
  };
}

const gid = '100000000000000201';
const uid = '200000000000000201';
const today = wordle.dayKey();
const answer = wordle.wordFor(gid, today);

await test('scoreGuess: repeated letters follow real Wordle rules', () => {
  assert.deepEqual(wordle.scoreGuess('babes', 'abbey'), ['y', 'y', 'g', 'g', 'b']);
  assert.deepEqual(wordle.scoreGuess('pppaa', 'apple'), ['b', 'g', 'g', 'y', 'b']);
  assert.deepEqual(wordle.scoreGuess('crane', 'crane'), ['g', 'g', 'g', 'g', 'g']);
  assert.deepEqual(wordle.scoreGuess('zzzzz', 'apple'), ['b', 'b', 'b', 'b', 'b']);
  assert.deepEqual(wordle.scoreGuess('eerie', 'there'), ['y', 'b', 'y', 'b', 'g']);
  assert.deepEqual(wordle.scoreGuess('allee', 'apple'), ['g', 'y', 'b', 'b', 'g'], 'one yellow per answer letter');
});

await test('wordFor: deterministic, per server and day, always an answer word', () => {
  assert.equal(wordle.wordFor(gid, '2026-01-01'), wordle.wordFor(gid, '2026-01-01'));
  const picks = new Set();
  for (let i = 0; i < 40; i += 1) {
    const word = wordle.wordFor(`1000000000000003${String(i).padStart(2, '0')}`, `2026-02-${String((i % 28) + 1).padStart(2, '0')}`);
    assert.ok(ANSWERS5.includes(word), `${word} is in answers5`);
    picks.add(word);
  }
  assert.ok(picks.size > 1, 'different servers and days get different words');
});

await test('dayKey and puzzleNumber use UTC', () => {
  assert.equal(wordle.dayKey(new Date('2026-01-01T23:59:59Z')), '2026-01-01');
  assert.equal(wordle.dayKey(new Date('2026-01-02T00:00:00Z')), '2026-01-02');
  assert.equal(wordle.puzzleNumber('2026-01-01'), 1);
  assert.equal(wordle.puzzleNumber('2026-01-02'), 2);
  assert.equal(wordle.puzzleNumber('2026-12-31'), 365);
});

await test('nextStreak: continues on consecutive days, restarts after a miss', () => {
  assert.deepEqual(wordle.nextStreak({ streak: 3, best_streak: 5, last_win_day: '2026-01-02' }, '2026-01-03'), { streak: 4, best_streak: 5 });
  assert.deepEqual(wordle.nextStreak({ streak: 4, best_streak: 4, last_win_day: '2026-01-02' }, '2026-01-03'), { streak: 5, best_streak: 5 }, 'a new best is saved');
  assert.deepEqual(wordle.nextStreak({ streak: 4, best_streak: 4, last_win_day: '2026-01-01' }, '2026-01-03'), { streak: 1, best_streak: 4 }, 'a missed day restarts');
  assert.deepEqual(wordle.nextStreak({ streak: 0, best_streak: 0, last_win_day: null }, '2026-01-03'), { streak: 1, best_streak: 1 });
  assert.deepEqual(wordle.nextStreak({ streak: 6, best_streak: 9, last_win_day: '2026-01-31' }, '2026-02-01'), { streak: 7, best_streak: 9 }, 'month boundary');
});

await test('start: a private board for today', async () => {
  const interaction = fakeCommand(gid, uid);
  await wordle.default.start(interaction);
  assert.equal(interaction.payload.flags, MessageFlags.Ephemeral, 'no spoilers in public');
  checkPayload(interaction.payload, 'start board');
  const embed = interaction.payload.embeds[0].data;
  assert.match(embed.title, new RegExp(`Wordle #${wordle.puzzleNumber(today)}`));
  assert.match(embed.description, /6 guesses left\./);
  assert.equal(interaction.payload.components[0].components[0].data.disabled, false, 'Guess is open');
  assert.equal(interaction.payload.components[0].components[1].data.disabled, true, 'Share waits for the finish');

  await assert.rejects(() => wordle.default.start(fakeCommand(null, uid)), /server/);
});

await test('guess button opens a five-letter modal', async () => {
  const interaction = fakeButton(gid, '200000000000000202');
  await wordle.default.components.wordle(interaction, ['guess']);
  const modal = interaction.modal;
  assert.equal(modal.data.custom_id, 'wordle:guess');
  assert.ok(modal.data.title.length <= 45);
  assert.equal(modal.components.length, 1);
  const input = modal.components[0].components[0].data;
  assert.equal(input.custom_id, 'word');
  assert.equal(input.min_length, 5);
  assert.equal(input.max_length, 5);
  assert.equal(input.required, true);
});

await test('guessing: validation, colors, persistence, finish and share', async () => {
  const wrong = ANSWERS5.find((word) => word !== answer);

  const first = fakeSubmit(gid, uid, wrong.toUpperCase());
  await wordle.default.components.wordle(first, ['guess']);
  assert.ok(first.updated, 'the private board is updated');
  checkPayload(first.updated, 'board after one guess');
  const description = first.updated.embeds[0].data.description;
  assert.match(description, /5 guesses left\./);
  assert.ok(description.includes(`\`${[...wrong.toUpperCase()].join(' ')}\``), 'letters are shown spaced');
  assert.equal((description.match(/[🟩🟨⬛]{5}/gu) ?? []).length, 1);
  assert.equal(JSON.parse(playOf(gid, uid, today).guesses).length, 1, 'saved in SQLite');

  await assert.rejects(() => wordle.default.components.wordle(fakeSubmit(gid, uid, wrong), ['guess']), /already guessed/);
  await assert.rejects(() => wordle.default.components.wordle(fakeSubmit(gid, uid, 'zzzzz'), ['guess']), /word list/);
  await assert.rejects(() => wordle.default.components.wordle(fakeSubmit(gid, uid, 'four'), ['guess']), /five letters/);
  await assert.rejects(() => wordle.default.components.wordle(fakeSubmit(gid, uid, '12345'), ['guess']), /five letters/);

  const win = fakeSubmit(gid, uid, answer);
  await wordle.default.components.wordle(win, ['guess']);
  const finished = win.updated.embeds[0].data.description;
  assert.match(finished, /Solved in 2\/6\./);
  assert.equal(win.updated.components[0].components[0].data.disabled, true, 'Guess closes');
  assert.equal(win.updated.components[0].components[1].data.disabled, false, 'Share opens');
  checkPayload(win.updated, 'finished board');

  const stats = statOf(gid, uid);
  assert.deepEqual(
    { played: stats.played, wins: stats.wins, streak: stats.streak, best: stats.best_streak, last: stats.last_win_day },
    { played: 1, wins: 1, streak: 1, best: 1, last: today },
  );

  await assert.rejects(() => wordle.default.components.wordle(fakeSubmit(gid, uid, wrong), ['guess']), /finished/);

  const share = fakeShare(gid, uid);
  await wordle.default.components.wordle(share, ['share']);
  checkPayload(share.payload, 'share');
  assert.equal(share.payload.flags, undefined, 'share is public');
  assert.equal(share.payload.embeds, undefined, 'share is plain text');
  const lines = share.payload.content.split('\n');
  assert.equal(lines[0], `<@${uid}> Wordle #${wordle.puzzleNumber(today)}  2/6`);
  assert.equal(lines.length, 4);
  for (const line of lines.slice(1, 3)) assert.match(line, /^[🟩🟨⬛]{5}$/u, 'squares only');
  assert.equal(lines[3], '🔥 streak 1');
  assert.ok(!share.payload.content.includes(answer.toUpperCase()), 'the answer is not leaked');
  assert.ok(!share.payload.content.includes(wrong.toUpperCase()), 'the guess is not leaked');
});

await test('share is refused before the puzzle is finished', async () => {
  await assert.rejects(
    () => wordle.default.components.wordle(fakeShare(gid, '200000000000000203'), ['share']),
    /Finish today's puzzle/,
  );
});

await test('a loss reveals the word to that member and clears the streak', async () => {
  const player = '200000000000000204';
  const wrongs = ANSWERS5.filter((word) => word !== answer).slice(0, 6);
  let last;
  for (const word of wrongs) {
    last = fakeSubmit(gid, player, word);
    await wordle.default.components.wordle(last, ['guess']);
  }
  const description = last.updated.embeds[0].data.description;
  assert.match(description, /Out of guesses\./);
  assert.ok(description.includes(answer.toUpperCase()), 'the word is shown privately');
  assert.equal(last.updated.components[0].components[0].data.disabled, true);
  checkPayload(last.updated, 'lost board');

  const stats = statOf(gid, player);
  assert.deepEqual(
    { played: stats.played, wins: stats.wins, streak: stats.streak, best: stats.best_streak, last: stats.last_win_day },
    { played: 1, wins: 0, streak: 0, best: 0, last: null },
  );

  const share = fakeShare(gid, player);
  await wordle.default.components.wordle(share, ['share']);
  assert.match(share.payload.content, /X\/6/);
  assert.match(share.payload.content, /🔥 streak 0/);
});

await test('streaks continue from yesterday and restart after a missed day', async () => {
  const yesterday = shiftDay(today, -1);
  const twoDaysAgo = shiftDay(today, -2);
  const continuing = '200000000000000205';
  const missed = '200000000000000206';
  sql(
    `INSERT INTO wordle_stats (guild_id, user_id, played, wins, streak, best_streak, last_win_day)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(gid, continuing, 4, 4, 2, 4, yesterday);
  sql(
    `INSERT INTO wordle_stats (guild_id, user_id, played, wins, streak, best_streak, last_win_day)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(gid, missed, 4, 4, 4, 4, twoDaysAgo);

  await wordle.default.components.wordle(fakeSubmit(gid, continuing, answer), ['guess']);
  const continued = statOf(gid, continuing);
  assert.deepEqual(
    { played: continued.played, wins: continued.wins, streak: continued.streak, best: continued.best_streak, last: continued.last_win_day },
    { played: 5, wins: 5, streak: 3, best: 4, last: today },
  );

  await wordle.default.components.wordle(fakeSubmit(gid, missed, answer), ['guess']);
  const restarted = statOf(gid, missed);
  assert.deepEqual(
    { played: restarted.played, wins: restarted.wins, streak: restarted.streak, best: restarted.best_streak, last: restarted.last_win_day },
    { played: 5, wins: 5, streak: 1, best: 4, last: today },
  );
});

await test('leaderboard: top ten by streak then wins, plus the viewer', async () => {
  const payload = wordle.leaderboardPayload(gid, uid, today);
  checkPayload(payload, 'leaderboard');
  const text = payload.embeds[0].data.description;
  assert.ok(text.includes(`<@${uid}>`), 'the viewer appears in the top');
  assert.match(text, /\*\*You\*\* · played 1 · won 100% · streak 1 · best 1/);
  assert.ok(text.indexOf('200000000000000205') < text.indexOf('200000000000000206'), 'a live streak outranks a reset one');

  const crowd = '100000000000000207';
  for (let i = 0; i < 12; i += 1) {
    sql(
      `INSERT INTO wordle_stats (guild_id, user_id, played, wins, streak, best_streak, last_win_day)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(crowd, `2000000000000004${String(i).padStart(2, '0')}`, 5, 5, 12 - i, 12 - i, today);
  }
  const board = wordle.leaderboardPayload(crowd, '200000000000000499', today);
  checkPayload(board, 'crowded leaderboard');
  const boardText = board.embeds[0].data.description;
  assert.equal((boardText.match(/^\d+\. /gm) ?? []).length, 10, 'only the top ten');
  assert.match(boardText, /\*\*You\*\* · played 0 · won 0% · streak 0 · best 0/);

  const stale = '100000000000000208';
  sql(
    `INSERT INTO wordle_stats (guild_id, user_id, played, wins, streak, best_streak, last_win_day)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(stale, '200000000000000501', 9, 9, 9, 9, '2020-01-01');
  const staleBoard = wordle.leaderboardPayload(stale, '200000000000000501', today);
  assert.match(staleBoard.embeds[0].data.description, /streak 0 · best 9/, 'an old streak counts as zero');
});

await test('leaderboard button answers privately', async () => {
  const interaction = fakeCommand(gid, uid);
  await wordle.default.components.wordle(interaction, ['leaderboard']);
  assert.equal(interaction.payload.flags, MessageFlags.Ephemeral);
  checkPayload(interaction.payload, 'leaderboard button');
});

closeDatabase();
rmSync(process.env.DATA_DIR, { recursive: true, force: true });

if (failed) {
  console.error(`Wordle: ${failed} test${failed === 1 ? '' : 's'} failed.`);
  process.exitCode = 1;
} else {
  console.log(`Wordle: ${passed} tests passed.`);
}
