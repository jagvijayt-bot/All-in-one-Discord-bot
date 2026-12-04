// Self-check that runs without a Discord token: `npm run check`.
// Loads every feature, builds every slash command and tests the logic that is easy to get wrong.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-check-'));
process.env.DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

const { collect } = await import('../src/bot.js');
const settings = await import('../src/settings.js');
const util = await import('../src/util.js');
const { theme, palette, emojiFor } = await import('../src/theme.js');
const { SLOTS, renderSlot, glyphColor } = await import('../src/emojis.js');
const { ICONS } = await import('../src/icons.js');
const { levelInfo, xpToNext } = await import('../src/features/leveling.js');
const { pickWinners } = await import('../src/features/giveaways.js');
const { violation } = await import('../src/features/automod.js');
const { matches } = await import('../src/features/autoresponder.js');
const { parsePosition } = await import('../src/features/music.js');

await test('commands build and stay under the Discord limit', () => {
  const { commands } = collect();
  assert.ok(commands.size > 0 && commands.size <= 100, `${commands.size} commands`);
  for (const { command } of commands.values()) {
    const json = command.data.toJSON();
    assert.match(json.name, /^[\da-z_-]{1,32}$/);
    assert.ok(json.description.length >= 1 && json.description.length <= 100, `/${json.name} description length`);
    assert.equal(typeof command.run, 'function', `/${json.name} has run()`);
  }
  console.log(`  ${commands.size} slash commands`);
});

await test('settings: defaults, partial updates and validation', () => {
  const id = '100000000000000001';
  const fresh = settings.getGuild(id);
  assert.equal(fresh.automod.mentions, 5);
  assert.equal(fresh.modules.automod, false);
  const next = settings.patchGuild(id, { automod: { mentions: 8 }, leveling: { rewards: [{ level: 3 }] } });
  assert.equal(next.automod.mentions, 8);
  assert.equal(next.automod.invites, true, 'untouched keys keep their value');
  assert.deepEqual(next.leveling.rewards, [{ level: 3, role: null }], 'list items are completed with defaults');
  assert.throws(() => settings.patchGuild(id, { automod: { mentions: 51 } }), /automod\.mentions/);
  assert.throws(() => settings.patchGuild(id, { nope: true }), /not a setting/);
  assert.throws(() => settings.patchGuild(id, JSON.parse('{"__proto__": {"x": 1}}')), /not a setting/);
  assert.throws(() => settings.patchGuild(id, { welcome: { channel: 'abc' } }), /Discord ID/);
  assert.throws(() => settings.patchGuild(id, { appearance: { emojis: { success: '@everyone' } } }), /emoji/);
  assert.throws(() => settings.patchGuild(id, { autoresponder: { rules: [{ trigger: ' ', response: 'x' }] } }), /cannot be empty/);
  assert.throws(() => { next.automod.mentions = 1; }, TypeError, 'settings are frozen');
  assert.equal(settings.getGuild(id).automod.mentions, 8, 'saved to the database');
});

await test('theme: server > bot > config precedence', () => {
  const id = '100000000000000002';
  settings.patchBot({ colors: { primary: '#123456' } });
  assert.equal(palette(id).primary, '#123456');
  settings.patchGuild(id, { appearance: { colors: { primary: '#ABCDEF' }, emojis: { success: '<:ok:100000000000000003>' } } });
  assert.equal(palette(id).primary, '#abcdef');
  assert.equal(theme(id).colors.primary, 0xabcdef);
  assert.equal(emojiFor(id, 'success'), '<:ok:100000000000000003>');
  assert.equal(emojiFor(id, 'error'), SLOTS.error.unicode);
  settings.patchBot({ colors: { primary: null } });
});

await test('util: durations, clock and templates', () => {
  assert.equal(util.parseDuration('1h30m'), 5_400_000);
  assert.equal(util.parseDuration('10 m'), 600_000);
  assert.equal(util.parseDuration('0m'), null);
  assert.equal(util.parseDuration('abc'), null);
  assert.equal(util.parseDuration(''), null);
  assert.equal(util.formatDuration(93_784_000), '1d 2h');
  assert.equal(util.formatDuration(0), '0s');
  assert.equal(util.clock(225_000), '3:45');
  assert.equal(util.clock(3_725_000), '1:02:05');
  assert.equal(util.fill('Hi {user}, {missing}', { user: 'Ana' }), 'Hi Ana, {missing}');
  assert.equal(util.fill('{constructor}', {}), '{constructor}');
});

await test('leveling: XP curve', () => {
  assert.equal(xpToNext(0), 100);
  assert.deepEqual(levelInfo(0), { level: 0, current: 0, needed: 100 });
  assert.equal(levelInfo(99).level, 0);
  assert.equal(levelInfo(100).level, 1);
  assert.equal(levelInfo(100 + 155).level, 2);
});

await test('giveaways: winners are distinct and capped', () => {
  const entries = ['a', 'b', 'c', 'd'];
  const winners = pickWinners(entries, 3);
  assert.equal(new Set(winners).size, 3);
  assert.ok(winners.every((w) => entries.includes(w)));
  assert.deepEqual(pickWinners([], 2), []);
  assert.equal(pickWinners(['a'], 5).length, 1);
});

await test('automod: rules', () => {
  const rules = settings.defaults(settings.guildSchema.automod);
  const msg = (content, mentions = 0) => ({ content, guildId: '1', author: { id: '2' }, mentions: { users: { size: mentions }, roles: { size: 0 } } });
  const quiet = { ...rules, spam: false };
  assert.match(violation(msg('join discord.gg/abc'), quiet), /Invite/);
  assert.equal(violation(msg('hello there'), quiet), null);
  assert.match(violation(msg('https://evil.example/x'), { ...quiet, links: true }), /Links/);
  assert.equal(violation(msg('https://docs.github.com/x'), { ...quiet, links: true, allowedDomains: ['github.com'] }), null);
  assert.match(violation(msg('you are a Badword!'), { ...quiet, words: ['badword'] }), /word/);
  assert.equal(violation(msg('notbadwordish'), { ...quiet, words: ['badword'] }), null);
  assert.match(violation(msg('hi', 5), quiet), /mentions/);
  assert.match(violation(msg('WHY IS EVERYONE SHOUTING'), { ...quiet, caps: true }), /caps/);
  const spam = { ...rules, invites: false };
  const hits = Array.from({ length: 6 }, () => violation(msg('x'), spam));
  assert.equal(hits.filter(Boolean).length, 1, 'the 6th message in 5 seconds is spam');
});

await test('autoresponder: match modes', () => {
  assert.ok(matches({ trigger: 'Hello', match: 'exact' }, ' hello '));
  assert.ok(!matches({ trigger: 'hello', match: 'exact' }, 'hello there'));
  assert.ok(matches({ trigger: 'hel', match: 'starts' }, 'Hello'));
  assert.ok(matches({ trigger: 'cat', match: 'word' }, 'a cat!'));
  assert.ok(!matches({ trigger: 'cat', match: 'word' }, 'concatenate'));
  assert.ok(matches({ trigger: 'c++', match: 'contains' }, 'I like c++'));
});

await test('music: seek positions', () => {
  assert.equal(parsePosition('1:30'), 90_000);
  assert.equal(parsePosition('1:02:03'), 3_723_000);
  assert.equal(parsePosition('90s'), 90_000);
  assert.equal(parsePosition('2m'), 120_000);
  assert.equal(parsePosition('soon'), null);
});

await test('emoji pack: every slot has an icon and renders', () => {
  for (const [key, slot] of Object.entries(SLOTS)) {
    assert.ok(ICONS[slot.icon], `${key} uses missing icon ${slot.icon}`);
    assert.match(key, /^\w{2,29}$/, `${key} fits in an emoji name with the ui_ prefix`);
  }
  const png = renderSlot('success', palette());
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47], 'PNG signature');
  assert.equal(glyphColor('#ffd60a'), '#111418', 'light tiles get a dark glyph');
  assert.equal(glyphColor('#2ea043'), '#ffffff');
});

await test('setup check: intents, dashboard redirect and port', async () => {
  const { setupProblems } = await import('../src/setup.js');
  const intentsOn = (1 << 15) | (1 << 19); // the "limited" flags bots under 100 servers get
  const env = { DISCORD_CLIENT_SECRET: 'secret', DASHBOARD_URL: 'http://1.2.3.4:25565/' };
  const good = { id: '1', flags: intentsOn, redirect_uris: ['http://1.2.3.4:25565/auth/callback'] };
  assert.deepEqual(setupProblems(good, env, 25565), { fatal: [], problems: [] });
  assert.equal(setupProblems({ id: '1', flags: 0 }, {}, 3000).fatal.length, 2, 'both privileged intents off');
  const bad = setupProblems({ ...good, redirect_uris: [] }, env, 3000).problems;
  assert.ok(bad.some((p) => p.includes('http://1.2.3.4:25565/auth/callback')), 'names the missing redirect');
  assert.ok(bad.some((p) => p.includes('port 25565')), 'catches a port mismatch');
  assert.match(setupProblems(good, { ...env, DASHBOARD_URL: 'localhost:3000' }, 3000).problems[0], /full address/);
  assert.deepEqual(setupProblems(good, {}, 3000).problems, [], 'no dashboard settings is not a problem');
});

await test('sticky: create, repost only when buried, replace, remove', async () => {
  const sticky = await import('../src/features/sticky.js');
  const { sql } = await import('../src/db.js');
  let n = 0;
  const channel = {
    id: '100000000000000010', guildId: '100000000000000011', lastMessageId: null, guild: { members: { me: {} } },
    sent: [], deleted: [],
    permissionsFor: () => ({ has: () => true }),
    async send(payload) { const m = { id: `m${++n}`, payload }; this.sent.push(m); this.lastMessageId = m.id; return m; },
  };
  channel.messages = { delete: async (id) => { channel.deleted.push(id); } };
  const row = () => sql('SELECT * FROM stickies WHERE channel_id = ?').get(channel.id);

  await sticky.create(channel, 'Read the rules');
  assert.equal(row().message_id, 'm1');
  assert.equal(channel.sent[0].payload.embeds[0].data.description, 'Read the rules');
  assert.deepEqual(channel.sent[0].payload.allowedMentions, { parse: [] }, 'never pings');
  await sticky.repost(channel);
  assert.equal(channel.sent.length, 1, 'no repost while the sticky is the last message');
  channel.lastMessageId = 'someone-else';
  await sticky.repost(channel);
  assert.equal(row().message_id, 'm2');
  assert.deepEqual(channel.deleted, ['m1'], 'old copy deleted');
  await sticky.create(channel, 'New rules');
  assert.equal(row().content, 'New rules');
  assert.deepEqual(channel.deleted, ['m1', 'm2'], 'replacing deletes the previous sticky');
  await sticky.remove(channel);
  assert.equal(row(), undefined);
  assert.deepEqual(channel.deleted, ['m1', 'm2', 'm3']);
  await assert.rejects(sticky.remove(channel), util.UserError);
  await sticky.repost(channel);
  assert.equal(channel.sent.length, 3, 'nothing posts after removal');
});

rmSync(dataDir, { recursive: true, force: true });

await test('updater: local excluded files are kept', async () => {
  const { excludedNames, PRESERVE_ENTRIES } = await import('../src/rollback.js');
  const dir = mkdtempSync(join(tmpdir(), 'melon-exclude-'));
  const file = join(dir, 'exclude');
  writeFileSync(file, '# comment\n\nnotes.md\n/private-dir/\n*.log\n!keep.md\nsub/file.txt\n  spaced.txt  \r\n');
  assert.deepEqual(excludedNames(file), ['notes.md', 'private-dir', 'spaced.txt']);
  assert.deepEqual(excludedNames(join(dir, 'missing')), []);
  for (const name of ['.env', '.git', 'data', 'node_modules']) assert.ok(PRESERVE_ENTRIES.has(name), name);
  rmSync(dir, { recursive: true, force: true });
});

const scriptsDir = fileURLToPath(new URL('.', import.meta.url));
for (const file of ['test-phase1.js', 'test-phase2.js', 'test-phase3.js', 'test-phase4.js', 'test-phase5.js', 'test-tickets-v2.js', 'test-tickets-v2-ui.js']) {
  const res = spawnSync(process.execPath, [join(scriptsDir, file)], { encoding: 'utf8' });
  if (res.status !== 0) {
    console.error(`FAIL ${file}\n${res.stderr || res.stdout}`);
    process.exitCode = 1;
  } else {
    passed += 1;
    const summary = res.stdout.trim().split('\n').at(-1);
    if (summary) console.log(`  ${file}: ${summary}`);
  }
}

console.log(process.exitCode ? 'Some checks failed.' : `All ${passed} checks passed.`);
