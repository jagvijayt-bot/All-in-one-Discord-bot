// Standalone word scramble checks: mixing letters, answer matching, round timing and messages.
// Run with: node scripts/test-game-scramble.js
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
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

const scrambleGame = await import('../src/games/scramble.js');
const { randomWord, COMMON } = await import('../src/games/words.js');
const { closeDatabase } = await import('../src/db.js');
const {
  isAnswer, roundPayload, scramble, shouldStartRound, timeoutPayload, winnerPayload,
  MIN_MESSAGES, ROUND_MS,
} = scrambleGame;

const lettersOf = (text) => text.replace(/ /g, '');

function checkPayload(payload) {
  assert.deepEqual(payload.allowedMentions, { parse: [] }, 'never pings anyone');
  if (payload.content !== undefined && payload.content !== null) {
    assert.ok(String(payload.content).length <= 2000, 'message content');
  }
  for (const embed of payload.embeds ?? []) {
    const data = embed.data;
    assert.ok((data.title ?? '').length <= 256, 'embed title');
    assert.ok((data.description ?? '').length <= 4096, 'embed description');
  }
  return payload;
}

await test('scramble returns uppercase spaced letters and never the word', () => {
  const words = ['melon', 'planet', 'apple', 'letter', 'banana', 'forest', 'garden'];
  for (let i = 0; i < 40; i += 1) words.push(randomWord(COMMON, 5, 7));
  for (const word of words) {
    const out = scramble(word);
    assert.match(out, /^[A-Z]( [A-Z])+$/, `${word}: letters are uppercase and spaced`);
    assert.deepEqual([...lettersOf(out)].sort(), [...word.toUpperCase()].sort(), `${word}: same letters`);
    assert.notEqual(lettersOf(out), word.toUpperCase(), `${word}: reshuffled`);
  }
});

await test('scramble survives an unlucky random source', () => {
  assert.notEqual(lettersOf(scramble('melon', () => 0)), 'MELON');
  assert.notEqual(lettersOf(scramble('melon', () => 0.999)), 'MELON');
  assert.notEqual(lettersOf(scramble('aab', () => 0.5)), 'AAB');
  assert.equal(scramble('a'), 'A', 'one letter has nothing to mix');
  const out = scramble('apple', () => 0);
  assert.equal(out.length, 'A P P L E'.length);
});

await test('isAnswer trims spaces and ignores case', () => {
  assert.ok(isAnswer('planet', 'planet'));
  assert.ok(isAnswer('  PLANET ', 'planet'));
  assert.ok(isAnswer('\tPlanet\n', 'planet'));
  assert.ok(!isAnswer('planet.', 'planet'));
  assert.ok(!isAnswer('planets', 'planet'));
  assert.ok(!isAnswer('two words', 'planet'));
  assert.ok(!isAnswer('', 'planet'));
  assert.ok(!isAnswer('planet', ''));
  assert.ok(!isAnswer(null, 'planet'));
});

await test('shouldStartRound waits for time and messages', () => {
  const now = 1_800_000_000_000;
  const base = { now, everyMinutes: 30, messagesSince: MIN_MESSAGES };
  assert.equal(MIN_MESSAGES, 5);
  assert.ok(shouldStartRound({ ...base, lastRoundAt: now - 30 * 60_000 }), 'exactly the interval');
  assert.ok(!shouldStartRound({ ...base, lastRoundAt: now - 30 * 60_000 + 1 }), 'a moment too soon');
  assert.ok(!shouldStartRound({ ...base, lastRoundAt: now - 30 * 60_000, messagesSince: 4 }), 'not enough talk');
  assert.ok(shouldStartRound({ ...base, lastRoundAt: now - 45 * 60_000, messagesSince: 9 }));
  assert.ok(shouldStartRound({ ...base, lastRoundAt: 0, messagesSince: 5 }), 'the first round can start');
  assert.ok(!shouldStartRound({ ...base, lastRoundAt: 0, everyMinutes: 0 }), 'zero minutes is off');
  assert.ok(!shouldStartRound({ ...base, messagesSince: Number.NaN }), 'junk counts do not start rounds');
});

await test('round payload: scrambled letters, the rule and a minute on the clock', () => {
  const payload = checkPayload(roundPayload({ guildId: null, scrambled: 'T A N L E P', word: 'planet' }));
  assert.equal(ROUND_MS, 60_000);
  assert.equal(payload.content, '');
  assert.equal(payload.embeds.length, 1);
  const { title, description } = payload.embeds[0].data;
  assert.match(title, /Word scramble/);
  assert.ok(description.includes('T A N L E P'));
  assert.match(description, /First to type the word wins\. You have 60 seconds\./);
  assert.ok(!description.toLowerCase().includes('planet'), 'the answer is not in the round message');
});

await test('winner payload names the player and the XP', () => {
  const withXp = checkPayload(winnerPayload('300000000000000001', 'planet', 25));
  assert.equal(withXp.content, '<@300000000000000001> got it: **planet** and earns 25 XP');

  const noXp = checkPayload(winnerPayload('300000000000000002', 'planet', 0));
  assert.equal(noXp.content, '<@300000000000000002> got it: **planet**');
  assert.ok(!noXp.content.includes('XP'), 'no XP line when none is given');
});

await test('timeout payload shows the answer', () => {
  const payload = checkPayload(timeoutPayload('planet'));
  assert.equal(payload.content, "Time's up. The word was **planet**.");
});

await test('the command description fits Discord', () => {
  const { default: game } = scrambleGame;
  assert.equal(game.key, 'scramble');
  assert.ok(game.description.length >= 1 && game.description.length <= 100);
  assert.equal(typeof game.start, 'function');
  assert.equal(typeof game.register, 'function');
});

closeDatabase();
delete process.env.DATA_DIR;
rmSync(dataDir, { recursive: true, force: true });

console.log(`\nWord scramble: ${passed} tests passed.`);
