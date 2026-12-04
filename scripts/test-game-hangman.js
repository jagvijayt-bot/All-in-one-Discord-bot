// Standalone Hangman checks: word logic, gallows, and every message payload against Discord's limits.
// Run with: node scripts/test-game-hangman.js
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

const hangman = await import('../src/games/hangman.js');
const { closeDatabase } = await import('../src/db.js');
const { applyGuess, gallows, maskWord, panelPayload, wrongLetters, LIVES } = hangman;

const make = (over = {}) => ({
  word: 'melon',
  guessed: [],
  wrong: 0,
  phase: 'playing',
  starter: '100000000000000001',
  winnerId: null,
  reason: null,
  guildId: null,
  channelId: '200000000000000001',
  messageId: '900000000000000001',
  message: null,
  timer: null,
  ...over,
});

// Every component and embed in a payload has to fit what Discord accepts.
function checkPayload(payload) {
  assert.deepEqual(payload.allowedMentions, { parse: [] }, 'never pings anyone');
  assert.ok(Array.isArray(payload.components) && payload.components.length >= 1 && payload.components.length <= 5, '1 to 5 action rows');
  const ids = new Set();
  for (const row of payload.components) {
    const json = row.toJSON();
    assert.ok(json.components.length >= 1 && json.components.length <= 5, '1 to 5 controls in a row');
    for (const component of json.components) {
      if (component.custom_id !== undefined) {
        assert.ok(component.custom_id.length >= 1 && component.custom_id.length <= 100, `custom id ${component.custom_id}`);
        assert.ok(!ids.has(component.custom_id), `custom id ${component.custom_id} is unique`);
        ids.add(component.custom_id);
      }
      if (component.label) assert.ok(component.label.length <= 80, 'button label');
      if (component.options) {
        assert.ok(component.options.length >= 1 && component.options.length <= 25, 'select options');
        for (const option of component.options) {
          assert.ok(option.label.length >= 1 && option.label.length <= 100, 'option label');
          assert.ok(option.value.length >= 1 && option.value.length <= 100, 'option value');
        }
      }
    }
  }
  for (const embed of payload.embeds) {
    const data = embed.data;
    assert.ok((data.title ?? '').length <= 256, 'embed title');
    assert.ok((data.description ?? '').length <= 4096, 'embed description');
  }
  return payload;
}

const allDisabled = (payload) => payload.components.every((row) => row.toJSON().components.every((c) => c.disabled));

await test('maskWord hides letters and shows repeated ones', () => {
  assert.equal(maskWord('melon', []), '_ _ _ _ _');
  assert.equal(maskWord('melon', ['M']), 'M _ _ _ _');
  assert.equal(maskWord('melon', ['M', 'E', 'L', 'O', 'N']), 'M E L O N');
  assert.equal(maskWord('apple', ['P']), '_ P P _ _', 'both copies of a repeated letter show');
  assert.equal(maskWord('melon', new Set(['o'])), '_ _ _ O _', 'a Set works too');
  assert.equal(maskWord('melon', ['z']), '_ _ _ _ _', 'wrong letters reveal nothing');
});

await test('gallows has seven stages and clamps outside 0..6', () => {
  const stages = new Set();
  for (let wrong = 0; wrong <= LIVES; wrong += 1) stages.add(gallows(wrong));
  assert.equal(stages.size, 7, 'seven different drawings');
  assert.ok(!gallows(0).includes('O'), 'nobody hangs at the start');
  assert.ok(gallows(6).includes('O') && gallows(6).includes('/ \\'), 'the last stage has the full body');
  assert.equal(gallows(-3), gallows(0), 'negative clamps to the first stage');
  assert.equal(gallows(99), gallows(6), 'too many clamps to the last stage');
  assert.equal(gallows(2), gallows(2.9), 'fractional wrong guesses round down');
});

await test('a correct letter fills every place it appears', () => {
  const before = make({ word: 'apple' });
  const { state, result } = applyGuess(before, 'P');
  assert.equal(result.type, 'letter');
  assert.equal(result.hit, true);
  assert.deepEqual(state.guessed, ['P']);
  assert.equal(state.wrong, 0);
  assert.equal(state.phase, 'playing');
  assert.equal(maskWord(state.word, state.guessed), '_ P P _ _');
  assert.deepEqual(before.guessed, [], 'the old state is untouched');
});

await test('guessing the same letter again is a repeat with no cost', () => {
  const start = make();
  const { state: after } = applyGuess(start, 'M');
  const { state, result } = applyGuess(after, 'm');
  assert.deepEqual(result, { type: 'repeat', letter: 'M' });
  assert.deepEqual(state.guessed, ['M']);
  assert.equal(state.wrong, 0);
});

await test('all letters revealed wins the game', () => {
  let state = make();
  for (const letter of ['M', 'E', 'L', 'O']) {
    const result = applyGuess(state, letter);
    state = result.state;
    assert.equal(state.phase, 'playing', `${letter} is not the last letter`);
  }
  const last = applyGuess(state, 'N');
  assert.equal(last.result.type, 'letter');
  assert.equal(last.state.phase, 'won');
  assert.equal(last.state.wrong, 0);
  assert.equal(maskWord(last.state.word, last.state.guessed), 'M E L O N');
});

await test('a wrong letter costs one life and six wrong letters lose', () => {
  const once = applyGuess(make(), 'Z');
  assert.equal(once.result.hit, false);
  assert.equal(once.state.wrong, 1);
  assert.equal(once.state.phase, 'playing');
  assert.deepEqual(wrongLetters(once.state), ['Z']);

  let state = make();
  for (const letter of ['B', 'C', 'D', 'F', 'G']) state = applyGuess(state, letter).state;
  assert.equal(state.wrong, 5);
  assert.equal(state.phase, 'playing');
  const lost = applyGuess(state, 'H');
  assert.equal(lost.state.wrong, 6);
  assert.equal(lost.state.phase, 'lost');
});

await test('guessing the whole word wins at once', () => {
  const { state, result } = applyGuess(make(), '  MeLoN ');
  assert.equal(result.type, 'word');
  assert.equal(result.correct, true);
  assert.equal(state.phase, 'won');
  assert.equal(state.wrong, 0);
  assert.equal(maskWord(state.word, state.guessed), 'M E L O N');
});

await test('a wrong whole word costs one life, and the sixth ends the game', () => {
  const once = applyGuess(make(), 'lemon');
  assert.equal(once.result.type, 'word');
  assert.equal(once.result.correct, false);
  assert.equal(once.state.wrong, 1);
  assert.equal(once.state.phase, 'playing');

  let state = make({ wrong: 5 });
  const lost = applyGuess(state, 'lemons');
  assert.equal(lost.state.wrong, 6);
  assert.equal(lost.state.phase, 'lost');
  state = make({ wrong: 5 });
  assert.equal(applyGuess(state, 'melon').state.phase, 'won', 'the right word still wins');
});

await test('nonsense and guesses after the end are ignored', () => {
  assert.equal(applyGuess(make(), '1').result.type, 'invalid');
  assert.equal(applyGuess(make(), 'two words').result.type, 'invalid');
  assert.equal(applyGuess(make(), '').result.type, 'invalid');
  assert.equal(applyGuess(make({ phase: 'won' }), 'M').result.type, 'over');
  assert.equal(applyGuess(make({ phase: 'lost' }), 'M').result.type, 'over');
});

await test('start payload: three rows, five lives, full letter menus', () => {
  const payload = checkPayload(panelPayload(make()));
  assert.equal(payload.components.length, 3);
  const [first, second, third] = payload.components.map((row) => row.toJSON());
  assert.equal(first.components[0].type, 3, 'row 1 is a select menu');
  assert.equal(second.components[0].type, 3, 'row 2 is a select menu');
  assert.equal(first.components[0].options.length, 13, 'A to M');
  assert.equal(second.components[0].options.length, 13, 'N to Z');
  assert.equal(first.components[0].placeholder, 'Pick a letter (A–M)');
  assert.equal(second.components[0].placeholder, 'Pick a letter (N–Z)');
  assert.equal(third.components.length, 2, 'two buttons');
  assert.deepEqual(third.components.map((c) => c.label), ['Guess the word', 'Give up']);
  assert.ok(!allDisabled(payload), 'controls are usable');
  const text = payload.embeds[0].data.description;
  assert.match(text, /```/);
  assert.match(text, /_ _ _ _ _/);
  assert.match(text, /Lives left: \*\*6\*\* of \*\*6\*\*/);
  assert.match(text, /Wrong letters: none yet/);
});

await test('middle payload: wrong letters and missing menu options', () => {
  const payload = checkPayload(panelPayload(make({ guessed: ['M', 'Z'], wrong: 1 })));
  const [first, second] = payload.components.map((row) => row.toJSON());
  assert.ok(!first.components[0].options.some((o) => o.value === 'M'), 'a guessed letter leaves the menu');
  assert.equal(first.components[0].options.length, 12);
  const text = payload.embeds[0].data.description;
  assert.match(text, /M _ _ _ _/);
  assert.match(text, /Wrong letters: Z/);
  assert.match(text, /Lives left: \*\*5\*\* of \*\*6\*\*/);
});

await test('exhausted letter half is disabled with a placeholder option', () => {
  const guessed = [...'ABCDEFGHIJKLM'];
  const payload = checkPayload(panelPayload(make({ guessed, wrong: 2 })));
  const first = payload.components[0].toJSON().components[0];
  assert.equal(first.disabled, true);
  assert.equal(first.options.length, 1);
  assert.deepEqual(
    { label: first.options[0].label, value: first.options[0].value },
    { label: 'No letters left', value: 'none' },
  );
  assert.match(payload.embeds[0].data.description, /M E L _ _/, 'guessed letters are shown');
});

await test('win payload names the winner, reveals the word and disables everything', () => {
  const payload = checkPayload(panelPayload(make({
    guessed: ['M', 'E', 'L', 'O', 'N'],
    phase: 'won',
    winnerId: '300000000000000001',
    reason: 'letter',
  })));
  const text = payload.embeds[0].data.description;
  assert.match(text, /<@300000000000000001> found the last letter/);
  assert.match(text, /MELON/);
  assert.ok(allDisabled(payload), 'all controls are disabled');
  assert.equal(payload.embeds[0].data.color, 0x2ea043, 'success tone');
});

await test('word win payload says the word was guessed', () => {
  const payload = checkPayload(panelPayload(make({
    guessed: ['M', 'E', 'L', 'O', 'N'],
    phase: 'won',
    winnerId: '300000000000000002',
    reason: 'word',
  })));
  assert.match(payload.embeds[0].data.description, /<@300000000000000002> guessed the word: \*\*MELON\*\*/);
});

await test('loss payloads show the word for out of lives, give up and timeout', () => {
  const lost = checkPayload(panelPayload(make({ wrong: 6, phase: 'lost', reason: 'letters' })));
  assert.match(lost.embeds[0].data.description, /Out of lives\. The word was \*\*MELON\*\*\./);
  assert.ok(allDisabled(lost));

  const gaveUp = checkPayload(panelPayload(make({ phase: 'lost', reason: 'giveup' })));
  assert.match(gaveUp.embeds[0].data.description, /<@100000000000000001> gave up/);

  const timedOut = checkPayload(panelPayload(make({ wrong: 2, phase: 'lost', reason: 'timeout' })));
  assert.match(timedOut.embeds[0].data.description, /Five minutes passed with no guesses/);
  assert.match(timedOut.embeds[0].data.description, /MELON/);
  assert.equal(timedOut.embeds[0].data.color, 0xe5484d, 'error tone');
});

await test('the command description fits Discord', () => {
  const { default: game } = hangman;
  assert.equal(game.key, 'hangman');
  assert.ok(game.description.length >= 1 && game.description.length <= 100);
  assert.equal(typeof game.start, 'function');
  assert.equal(typeof game.components.hangman, 'function');
});

closeDatabase();
delete process.env.DATA_DIR;
rmSync(dataDir, { recursive: true, force: true });

console.log(`\nHangman: ${passed} tests passed.`);
