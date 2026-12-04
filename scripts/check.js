// Self-check that runs without a Discord token: `npm run check`.
// Loads every feature, builds every slash command and tests the logic that is easy to get wrong.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const { hasScamLink, sweepSpam, violation } = await import('../src/features/automod.js');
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

await test('voice XP: who earns a minute', async () => {
  const { voiceEarners, voiceMinutes } = await import('../src/features/leveling.js');
  const settings = { ignoredChannels: [], ignoredRoles: [] };
  const member = (id, { bot = false, roles = [] } = {}) => ({ id, user: { bot }, roles: { cache: roles } });
  const state = (id, channelId, { member: options, ...rest } = {}) => ({
    member: member(id, options), channelId, deaf: false, selfDeaf: false, selfMute: false, ...rest,
  });
  const ids = (states) => states.map((s) => s.member.id).sort();

  assert.deepEqual(ids(voiceEarners([state('a', 'v1'), state('b', 'v1')], settings, null)), ['a', 'b']);
  assert.deepEqual(voiceEarners([state('a', 'v1')], settings, null), [], 'alone earns nothing');
  assert.deepEqual(voiceEarners([state('a', 'v1'), state('bot', 'v1', { member: { bot: true } })], settings, null), [], 'bots are not company');
  assert.deepEqual(voiceEarners([state('a', 'v1'), state('b', 'v1', { selfDeaf: true })], settings, null), [], 'a deafened member does not count');
  assert.deepEqual(voiceEarners([state('a', 'v1', { deaf: true }), state('b', 'v1')], settings, null), [], 'server deafened does not earn');
  assert.deepEqual(ids(voiceEarners([state('a', 'v1', { selfMute: true }), state('b', 'v1')], settings, null)), ['a', 'b'], 'self-muted still earns');
  assert.deepEqual(voiceEarners([state('a', 'afk'), state('b', 'afk')], settings, 'afk'), [], 'the AFK channel pays nothing');
  assert.deepEqual(voiceEarners([state('a', 'v1'), state('b', 'v1')], { ...settings, ignoredChannels: ['v1'] }, null), []);
  assert.deepEqual(voiceEarners([state('a', 'v1', { member: { roles: [{ id: 'r1' }] } }), state('b', 'v1')], { ...settings, ignoredRoles: ['r1'] }, null), [], 'ignored roles do not earn or count');
  assert.deepEqual(voiceEarners([state('a', 'v1'), state('b', 'v2')], settings, null), [], 'different channels are alone');
  assert.equal(voiceMinutes('100000000000000099', 'never-seen'), 0);
});

await test('games: tic-tac-toe wins and draws', async () => {
  const { emptyTttBoard, tttResult } = await import('../src/features/games.js');
  assert.deepEqual(tttResult(emptyTttBoard()), { winner: null, draw: false });
  assert.deepEqual(tttResult([1, 1, 1, 0, 0, 0, 0, 0, 0]), { winner: 1, draw: false }, 'top row');
  assert.deepEqual(tttResult([0, 0, 0, 0, 0, 0, 2, 2, 2]), { winner: 2, draw: false }, 'bottom row');
  assert.deepEqual(tttResult([2, 0, 0, 2, 0, 0, 2, 0, 0]), { winner: 2, draw: false }, 'column');
  assert.deepEqual(tttResult([1, 0, 0, 0, 1, 0, 0, 0, 1]), { winner: 1, draw: false }, 'diagonal');
  assert.deepEqual(tttResult([0, 0, 2, 0, 2, 0, 2, 0, 0]), { winner: 2, draw: false }, 'other diagonal');
  assert.deepEqual(tttResult([1, 2, 1, 1, 2, 2, 2, 1, 1]), { winner: null, draw: true });
  assert.deepEqual(tttResult([1, 2, 1, 1, 2, 2, 2, 1, 0]), { winner: null, draw: false }, 'one square left');
});

await test('games: Connect four drops, wins and draws', async () => {
  const { connectDrop, connectResult, emptyConnectBoard } = await import('../src/features/games.js');
  const at = (cells) => {
    const board = emptyConnectBoard();
    for (const [row, column, player] of cells) board[row][column] = player;
    return board;
  };

  const once = connectDrop(emptyConnectBoard(), 1, 1);
  assert.equal(once[5][1], 1, 'a disc falls to the bottom');
  assert.equal(connectDrop(once, 1, 2)[4][1], 2, 'the next one stacks on top');
  assert.equal(connectDrop(once, 7, 1), null, 'off the board');
  let full = emptyConnectBoard();
  for (let i = 0; i < 6; i += 1) full = connectDrop(full, 0, (i % 2) + 1);
  assert.equal(connectDrop(full, 0, 1), null, 'a full column takes no more discs');

  assert.deepEqual(connectResult(emptyConnectBoard()), { winner: null, draw: false });
  assert.equal(connectResult(at([[5, 0, 1], [5, 1, 1], [5, 2, 1], [5, 3, 1]])).winner, 1, 'horizontal');
  assert.equal(connectResult(at([[2, 3, 2], [3, 3, 2], [4, 3, 2], [5, 3, 2]])).winner, 2, 'vertical');
  assert.equal(connectResult(at([[2, 0, 1], [3, 1, 1], [4, 2, 1], [5, 3, 1]])).winner, 1, 'diagonal down');
  assert.equal(connectResult(at([[2, 3, 1], [3, 2, 1], [4, 1, 1], [5, 0, 1]])).winner, 1, 'diagonal up');
  assert.deepEqual(connectResult([
    [1, 1, 2, 2, 1, 1, 2],
    [2, 2, 1, 1, 2, 2, 1],
    [1, 1, 2, 2, 1, 1, 2],
    [2, 2, 1, 1, 2, 2, 1],
    [1, 1, 2, 2, 1, 1, 2],
    [2, 2, 1, 1, 2, 2, 1],
  ]), { winner: null, draw: true });
});

await test('giveaways: winners are distinct and capped', () => {
  const entries = ['a', 'b', 'c', 'd'];
  const winners = pickWinners(entries, 3);
  assert.equal(new Set(winners).size, 3);
  assert.ok(winners.every((w) => entries.includes(w)));
  assert.deepEqual(pickWinners([], 2), []);
  assert.equal(pickWinners(['a'], 5).length, 1);
});

await test('automod: scam links', () => {
  const list = new Set(['evil.com', 'steamcommunity-gift.ru']);
  assert.ok(hasScamLink('free nitro https://steamcommunity-gift.ru/claim', list));
  assert.ok(hasScamLink('HTTPS://Login.EVIL.com/x', list), 'subdomains and capitals');
  assert.ok(hasScamLink('go to evil.com now', list), 'without https');
  assert.ok(hasScamLink('visit www.evil.com/free', list), 'bare domain with www and path');
  assert.ok(!hasScamLink('https://notevil.com and evil.com.au', list), 'look-alike names are not matched');
  assert.ok(!hasScamLink('https://evil.com', new Set()), 'empty list blocks nothing');
});

await test('temporary roles: expiry', async () => {
  const { expireTempRoles } = await import('../src/features/temproles.js');
  const { sql } = await import('../src/db.js');
  const removed = [];
  const member = (id, fail) => ({ roles: { cache: { has: () => true }, remove: async (role) => { if (fail) throw new Error('Missing Permissions'); removed.push(`${id}:${role}`); } } });
  const members = { '200000000000000001': member('200000000000000001'), '200000000000000002': member('200000000000000002', true) };
  const guild = { members: { fetch: async (id) => members[id] ?? Promise.reject(new Error('Unknown Member')) } };
  const client = { guilds: { cache: new Map([['100000000000000005', guild]]) } };
  const add = (user, role, at) => sql('INSERT INTO temp_roles (guild_id, user_id, role_id, expires_at) VALUES (?, ?, ?, ?)').run('100000000000000005', user, role, at);
  add('200000000000000001', '300000000000000001', Date.now() - 1000); // due
  add('200000000000000001', '300000000000000002', Date.now() + 60_000); // not yet
  add('200000000000000002', '300000000000000001', Date.now() - 1000); // removal fails: retried
  add('200000000000000003', '300000000000000001', Date.now() - 1000); // member left: dropped
  await expireTempRoles(client);
  assert.deepEqual(removed, ['200000000000000001:300000000000000001']);
  const left = sql('SELECT user_id, role_id FROM temp_roles WHERE guild_id = ? ORDER BY user_id, role_id').all('100000000000000005').map((r) => `${r.user_id}:${r.role_id}`);
  assert.deepEqual(left, ['200000000000000001:300000000000000002', '200000000000000002:300000000000000001']);
});

await test('auto threads, role menu picks, event messages', async () => {
  const { threadName } = await import('../src/features/autothreads.js');
  const { planPicks } = await import('../src/features/rolemenus.js');
  const { eventMessage } = await import('../src/features/events.js');
  const member = { id: '1', displayName: 'Ana', user: { username: 'ana' }, guild: { name: 'S', memberCount: 5 } };
  assert.equal(threadName('{user.name}: {message}', { member, content: 'hey <@123> look <:smile:123456789012345678>\nhere' }), 'Ana: hey look :smile: here');
  assert.equal(threadName('{user}: {message}', { member, content: '' }), 'Ana', 'no text, no dangling colon');
  assert.equal(threadName('{message}', { member, content: '' }), 'Thread');
  assert.equal(threadName('{message}', { member, content: 'x'.repeat(300) }).length, 50);

  const menu = { single: true, roles: [{ role: 'A' }, { role: 'B' }, { role: 'C' }] };
  assert.deepEqual(planPicks(menu, new Set(['B']), ['A']), { add: ['A'], remove: ['B'] }, 'one at a time swaps');
  assert.deepEqual(planPicks(menu, new Set(['B']), ['B']), { add: [], remove: ['B'] }, 'picking it again removes it');
  assert.deepEqual(planPicks({ ...menu, single: false }, new Set(['B']), ['A', 'B']), { add: ['A'], remove: ['B'] }, 'toggles');

  const event = { name: 'Movie night', scheduledStartTimestamp: Date.now() + 3_600_000, channelId: '100000000000000008', url: 'https://discord.com/events/1/2', description: 'Bring snacks', coverImageURL: () => null };
  const settings = { role: '100000000000000009', createText: 'New event: **{event}**', remindText: '{event} starts {time}.', startText: 'Now!' };
  const msg = eventMessage('100000000000000010', settings, event, 'create');
  assert.equal(msg.content, '<@&100000000000000009> New event: **Movie night**');
  assert.deepEqual(msg.allowedMentions, { parse: [], roles: ['100000000000000009'] }, 'pings only the chosen role');
  assert.match(eventMessage('100000000000000010', { ...settings, role: null }, event, 'remind').content, /^Movie night starts <t:\d+:R>\.$/);
});

await test('role grants: no admin roles, nothing above the person setting it up', async () => {
  const { PermissionFlagsBits: P, PermissionsBitField } = await import('discord.js');
  const { givenRoleProblem, roleGrants } = await import('../src/util.js');
  const guild = { ownerId: 'owner' };
  const role = (name, position, perms = []) => ({ name, position, guild, permissions: new PermissionsBitField(perms) });
  const member = (id, position) => ({ id, roles: { highest: { comparePositionTo: (r) => position - r.position } } });
  const mod = member('mod', 5);
  assert.match(givenRoleProblem(role('Admin', 1, [P.Administrator])), /Administrator/, 'admin roles are refused even with no member');
  assert.match(givenRoleProblem(role('Mods', 1, [P.ManageRoles]), member('owner', 9)), /Manage Roles/, 'even the owner');
  assert.match(givenRoleProblem(role('Staff', 5), mod), /below your own highest role/, 'same position is refused');
  assert.match(givenRoleProblem(role('VIP', 7), mod), /below your own highest role/);
  assert.equal(givenRoleProblem(role('Fan', 4, [P.SendMessages]), mod), null);
  assert.equal(givenRoleProblem(role('VIP', 7), member('owner', 1)), null, 'the server owner may hand out any safe role');

  const before = { welcome: { autoroles: ['111111111111111111'] }, rolemenus: { menus: [{ requiredRole: '222222222222222222', roles: [{ role: '333333333333333333' }] }] } };
  const same = roleGrants({ rolemenus: { menus: [{ requiredRole: '222222222222222222', title: 'New title', roles: [{ role: '333333333333333333', label: 'x' }] }] } });
  assert.deepEqual(same.menus.who, roleGrants(before).menus.who, 'renaming a menu does not count as a change');
  assert.notDeepEqual(roleGrants({ rolemenus: { menus: [{ requiredRole: null, roles: [{ role: '333333333333333333' }] }] } }).menus.who, roleGrants(before).menus.who, 'dropping the required role does');
  assert.deepEqual(Object.keys(roleGrants({ welcome: { channel: null } })), [], 'sections not sent are not checked');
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

await test('automod: bare links, word evasion and spam sweep', () => {
  const rules = settings.defaults(settings.guildSchema.automod);
  const msg = (content, userId = '2') => ({ content, guildId: '1', author: { id: userId }, mentions: { users: { size: 0 }, roles: { size: 0 } } });
  const linkRules = { ...rules, spam: false, invites: false, links: true };
  const allowGit = { ...linkRules, allowedDomains: ['github.com'] };

  for (const text of ['example.com', 'www.example.com/path', 'visit sub.example.io.', 'check bit.ly/abc', 'foo.co.uk']) {
    assert.match(violation(msg(text), linkRules), /Links/, `bare link blocked: ${text}`);
  }
  for (const text of ['github.com', 'docs.github.com/guide', 'www.github.com/guide', 'https://github.com/user/example.com']) {
    assert.equal(violation(msg(text), allowGit), null, `allowed domain passes: ${text}`);
  }
  assert.match(violation(msg('notgithub.com'), allowGit), /Links/, 'look-alike bare domain is blocked');

  for (const text of [
    'e.g.', 'i.e.', '1.5', 'v1.2.3', 'hello...world', 'hello...com', 'user@example.com', '/path/to/file.com', 'backup.com.txt',
    'README.md', 'main.rs', 'run.sh', 'file.js', 'app.py', 'a.zip', 'clip.mov', 'index.ts', 'data.json', 'notes.txt', 'pic.png', 'photo.jpg', 'anim.gif', 'setup.exe',
  ]) {
    assert.equal(violation(msg(text), linkRules), null, `not a link: ${text}`);
  }

  const badRules = { ...rules, spam: false, words: ['bad', 'badword', 'shit', 'ass', 'evil', 'boo'] };
  for (const text of ['b a d', 'you are B A D here', 'b.a.d', 'b-a-d', 'b_a_d', 'b@d', 'b4d', '$hit', '5h17', 'sh!t', '3v1l', 'b00', 'bad!', '$hit!', 'sh!t!', 'b.@.d!', '$ h i t']) {
    assert.match(violation(msg(text), badRules), /word/, `evasion caught: ${text}`);
  }
  for (const text of ['notbadwordish', 'class', 'c l a s s', 'c.l.a.s.s', 'cl@ss']) {
    assert.equal(violation(msg(text), badRules), null, `whole-word preserved: ${text}`);
  }

  const spam = { ...rules, invites: false };
  const now = Date.now();
  for (let i = 0; i < 5; i += 1) assert.equal(violation(msg('hi', 'u-sweep'), spam), null);
  assert.equal(sweepSpam(now), 0, 'fresh entries stay within the spam window');
  assert.match(violation(msg('hi', 'u-sweep'), spam), /Slow down/, 'still tracked after fresh sweep');
  assert.ok(sweepSpam(now + 6_000) >= 1, 'expired entries are dropped');
  assert.equal(sweepSpam(now + 6_000), 0, 'nothing left to drop after sweep');
  assert.equal(violation(msg('hi', 'u-sweep'), spam), null, 'user is forgiven once swept');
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
  const env = { DISCORD_CLIENT_SECRET: 'secret', DASHBOARD_URL: 'http://1.2.3.4:25565/', ALLOWED_GUILDS: '100000000000000001' };
  const good = { id: '1', flags: intentsOn, bot_public: false, redirect_uris: ['http://1.2.3.4:25565/auth/callback'] };
  assert.deepEqual(setupProblems({ ...good, redirect_uris: ['https://bot.example.com/auth/callback'] }, { ...env, DASHBOARD_URL: 'https://bot.example.com' }, 25565), { fatal: [], problems: [] });
  assert.deepEqual(setupProblems(good, env, 25565).problems.map((p) => p.slice(0, 32)), ['DASHBOARD_URL is plain http://, '], 'plain http on a public address warns');
  assert.deepEqual(setupProblems({ ...good, redirect_uris: ['http://localhost:3000/auth/callback'] }, { ...env, DASHBOARD_URL: 'http://localhost:3000' }, 3000).problems, [], 'http on this machine is fine');
  assert.match(setupProblems(good, { ...env, CLOUDFLARE_TUNNEL_TOKEN: 'x' }, 25565).problems[0], /tunnel's https:\/\/ address/);
  assert.equal(setupProblems({ id: '1', flags: 0 }, { ALLOWED_GUILDS: '100000000000000001' }, 3000).fatal.length, 2, 'both privileged intents off');
  const bad = setupProblems({ ...good, redirect_uris: [] }, env, 3000).problems;
  assert.ok(bad.some((p) => p.includes('http://1.2.3.4:25565/auth/callback')), 'names the missing redirect');
  assert.ok(bad.some((p) => p.includes('port 25565')), 'catches a port mismatch');
  assert.match(setupProblems(good, { ...env, DASHBOARD_URL: 'localhost:3000' }, 3000).problems[0], /full address/);
  assert.deepEqual(setupProblems(good, { ALLOWED_GUILDS: env.ALLOWED_GUILDS }, 3000).problems, [], 'no dashboard settings is not a problem');
  assert.match(setupProblems(good, {}, 3000).problems[0], /ALLOWED_GUILDS is empty/);
  assert.match(setupProblems(good, { ALLOWED_GUILDS: '100000000000000001, my server' }, 3000).fatal[0], /isn't a server ID: my server/, 'a typo stops the bot');
  assert.match(setupProblems({ ...good, bot_public: true }, env, 25565).problems[0], /Public Bot/);
});

await test('dashboard limits: windows, misses, proxy addresses, IPv6 /64', async () => {
  const { addressKey, clientAddress, createLimiter, isProxied } = await import('../src/dashboard/limits.js');
  let t = 0;
  const lim = createLimiter(() => t);
  for (let i = 0; i < 30; i++) assert.equal(lim.hit('a', '/auth/login'), 0);
  assert.equal(lim.hit('a', '/auth/login'), 60, 'the 31st sign-in in a minute waits for the window');
  assert.equal(lim.hit('a', '/api/guilds'), 0, 'other groups still work');
  assert.equal(lim.hit('b', '/go/x'), 0, 'other addresses are separate');
  t = 45_000;
  assert.equal(lim.hit('a', '/auth/login'), 15);
  t = 60_000;
  assert.equal(lim.hit('a', '/auth/login'), 0, 'a new minute starts fresh');
  for (let i = 0; i < 61; i++) lim.miss('c');
  assert.ok(lim.hit('c', '/') > 0, 'too many hidden answers block the address');
  t = 200_000;
  lim.sweep();
  assert.equal(lim.size, 0, 'old windows are swept');
  const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });
  assert.equal(clientAddress(req('9.9.9.9', { 'cf-connecting-ip': '1.1.1.1' })), '9.9.9.9', 'headers from outside are ignored');
  assert.equal(clientAddress(req('127.0.0.1', { 'cf-connecting-ip': '1.1.1.1' })), '1.1.1.1');
  assert.equal(clientAddress(req('::1', { 'x-forwarded-for': 'junk, 2.2.2.2' })), '2.2.2.2');
  assert.equal(clientAddress(req('127.0.0.1', { 'x-forwarded-for': 'not-an-ip' })), '127.0.0.1');
  assert.ok(isProxied(req('127.0.0.1', { 'cf-connecting-ip': '1.1.1.1' })) && !isProxied(req('127.0.0.1')));
  assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8::5'), '2001:db8:0:0::/64');
  assert.equal(addressKey('2001:0db8:0001:0002::1'), addressKey('2001:db8:1:2:ffff::9'), 'same /64, same key');
  assert.equal(addressKey('::ffff:1.2.3.4'), '1.2.3.4');
});

await test('access: allowed servers, private links, address scan', async () => {
  const access = await import('../src/access.js');
  const { addressMentions } = await import('../src/setup.js');
  const { sql } = await import('../src/db.js');
  const before = process.env.ALLOWED_GUILDS;
  process.env.ALLOWED_GUILDS = '';
  assert.ok(access.isAllowed('100000000000000009') && !access.isPrivate(), 'empty list: anyone');
  process.env.ALLOWED_GUILDS = '100000000000000001, 100000000000000002';
  assert.ok(access.isPrivate() && access.isAllowed('100000000000000002') && !access.isAllowed('100000000000000009'));
  const member = (guildId, manage) => ({ guild: { id: guildId }, permissions: { has: () => manage } });
  assert.ok(access.canOpenDashboard(member('100000000000000001', true)));
  assert.ok(!access.canOpenDashboard(member('100000000000000001', false)), 'needs Manage Server');
  assert.ok(!access.canOpenDashboard(member('100000000000000009', true)), 'not for other servers');
  process.env.ALLOWED_GUILDS = before ?? '';

  const pass = access.makePass('/servers/1', 60_000);
  assert.equal(access.readPass(pass).p, '/servers/1');
  assert.equal(access.readPass(pass.slice(0, -2) + (pass.endsWith('AA') ? 'BB' : 'AA')), null, 'a changed signature is refused');
  assert.equal(access.readPass(access.makePass('/x', -1)), null, 'expired');
  assert.equal(access.readPass('garbage'), null);

  sql('INSERT OR REPLACE INTO guild_settings (guild_id, data) VALUES (?, ?)').run('100000000000000077', JSON.stringify({ welcome: { message: 'Dashboard: http://9.8.7.6:25565' } }));
  assert.deepEqual(addressMentions('9.8.7.6'), ['the settings of server 100000000000000077']);
  assert.deepEqual(addressMentions('localhost'), []);
  sql('DELETE FROM guild_settings WHERE guild_id = ?').run('100000000000000077');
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

await test('counting: parse, sequence, reset, persistence and edit/delete notices', async () => {
  const counting = await import('../src/features/counting.js');
  assert.equal(counting.parseCount('1'), 1);
  assert.equal(counting.parseCount('  42 \n'), 42);
  assert.equal(counting.parseCount('0'), 0);
  assert.equal(counting.parseCount('-5'), -5);
  assert.equal(counting.parseCount('01'), null);
  assert.equal(counting.parseCount('1.5'), null);
  assert.equal(counting.parseCount('1 hi'), null);
  assert.equal(counting.parseCount('hello'), null);
  assert.equal(counting.parseCount(''), null);

  const gid = '100000000000000081';
  const cid = '200000000000000081';
  settings.patchGuild(gid, { modules: { counting: true }, counting: { channel: cid, resetOnWrong: true } });

  const sent = [];
  const channel = { id: cid, send: async (payload) => { sent.push(payload); } };
  const makeMsg = (id, authorId, content) => {
    const m = {
      id, guildId: gid, channelId: cid, content, author: { id: authorId, bot: false }, channel,
      reactions: [], deleted: false,
      react: async (emoji) => { m.reactions.push(emoji); },
      delete: async () => { m.deleted = true; },
    };
    return m;
  };

  // Non-number message is deleted without touching count.
  const chat = makeMsg('m0', 'u1', 'hello everyone');
  await counting.handleMessage(chat);
  assert.equal(chat.deleted, true);
  assert.equal(counting.getCountingState(gid).count, 0);

  // Correct sequence updates count and high score.
  const m1 = makeMsg('m1', 'u1', ' 1 ');
  await counting.handleMessage(m1);
  assert.deepEqual(m1.reactions, ['✅']);
  const m2 = makeMsg('m2', 'u2', '2');
  await counting.handleMessage(m2);
  assert.deepEqual(m2.reactions, ['✅']);

  // State persists in SQLite across cache clears (restart simulation).
  counting.clearCountingCache(gid);
  assert.deepEqual(counting.getCountingState(gid), { count: 2, highScore: 2, lastUserId: 'u2', lastMessageId: 'm2' });

  // Deleting the last number posts a notice with the next number.
  await counting.handleMessageDelete({ id: 'm2', guildId: gid, channelId: cid, channel });
  assert.match(sent.at(-1).content, /deleted their number.*next number is \*\*3\*\*/i);
  assert.deepEqual(sent.at(-1).allowedMentions, { parse: [] });

  // Editing the next last number posts a notice too.
  const m3 = makeMsg('m3', 'u1', '3');
  await counting.handleMessage(m3);
  await counting.handleMessageUpdate({ content: '3' }, { id: 'm3', guildId: gid, channelId: cid, content: '99', channel });
  assert.match(sent.at(-1).content, /edited their number.*next number is \*\*4\*\*/i);

  // Same user twice in a row counts as wrong and resets to 0 while preserving high score.
  const m4 = makeMsg('m4', 'u1', '4');
  await counting.handleMessage(m4);
  assert.deepEqual(m4.reactions, ['❌']);
  assert.match(sent.at(-1).content, /twice in a row/i);
  assert.match(sent.at(-1).content, /High score: \*\*3\*\*/);
  assert.deepEqual(counting.getCountingState(gid), { count: 0, highScore: 3, lastUserId: null, lastMessageId: null });

  // With resetOnWrong off, wrong number warns without resetting.
  settings.patchGuild(gid, { counting: { resetOnWrong: false } });
  await counting.handleMessage(makeMsg('m5', 'u1', '1'));
  const bad = makeMsg('m6', 'u2', '99');
  await counting.handleMessage(bad);
  assert.deepEqual(bad.reactions, ['❌']);
  assert.equal(counting.getCountingState(gid).count, 1);
  assert.match(sent.at(-1).content, /still \*\*2\*\*/);
});

await test('stats: format, counts, create, hand-deleted recovery, rename-only-when-changed, remove', async () => {
  const { ChannelType, PermissionFlagsBits: P, PermissionsBitField } = await import('discord.js');
  const stats = await import('../src/features/stats.js');
  assert.equal(stats.formatStatName('Members: {count}', 1284), 'Members: 1,284');
  assert.throws(() => stats.validateStatsTemplates({ counters: { members: { template: 'No placeholder' } } }), util.UserError);

  const gid = '100000000000000082';
  settings.patchGuild(gid, {
    modules: { stats: true },
    stats: {
      categoryName: 'Server stats',
      counters: {
        members: { enabled: true, template: 'Members: {count}', channelId: null },
        humans: { enabled: true, template: 'Humans: {count}', channelId: null },
        bots: { enabled: true, template: 'Bots: {count}', channelId: null },
        boosts: { enabled: true, template: 'Boosts: {count}', channelId: null },
        channels: { enabled: true, template: 'Channels: {count}', channelId: null },
        roles: { enabled: true, template: 'Roles: {count}', channelId: null },
      },
    },
  });

  let nextId = 800000000000000001n;
  const channels = new Map();
  const renames = [];
  const makeChannel = ({ name, type, parent, permissionOverwrites }) => {
    const id = String(nextId++);
    const ch = {
      id, name, type, parentId: parent ?? null, permissionOverwrites,
      isThread: () => false,
      setName: async (next) => { renames.push([id, ch.name, next]); ch.name = next; return ch; },
      setParent: async (p) => { ch.parentId = p; return ch; },
      delete: async () => { channels.delete(id); },
    };
    channels.set(id, ch);
    return ch;
  };
  const members = new Map([
    ['u1', { user: { bot: false } }],
    ['u2', { user: { bot: false } }],
    ['b1', { user: { bot: true } }],
  ]);
  const roles = new Map([[gid, { id: gid }], ['r1', { id: 'r1' }], ['r2', { id: 'r2' }]]);
  const guild = {
    id: gid,
    memberCount: 3,
    premiumSubscriptionCount: 4,
    members: { me: { id: 'bot1', permissions: new PermissionsBitField([]) }, cache: members, fetch: async () => members },
    channels: { cache: channels, create: async (opts) => makeChannel(opts) },
    roles: { cache: roles },
  };

  // Missing Manage Channels gives a plain UserError.
  await assert.rejects(() => stats.createStatsChannels(guild), util.UserError);

  // Grant Manage Channels and create all 6 counters.
  guild.members.me.permissions = new PermissionsBitField([P.ManageChannels]);
  const created = await stats.createStatsChannels(guild);
  assert.equal(created.created, 6);
  const saved = created.settings.stats;
  assert.ok(saved.categoryId && channels.has(saved.categoryId));
  const membersCh = channels.get(saved.counters.members.channelId);
  assert.equal(membersCh.type, ChannelType.GuildVoice);
  assert.equal(membersCh.name, 'Members: 3');
  assert.deepEqual(membersCh.permissionOverwrites[0], { id: gid, deny: [P.Connect] }, 'voice channel denies Connect for @everyone');
  assert.equal(channels.get(saved.counters.humans.channelId).name, 'Humans: 2');
  assert.equal(channels.get(saved.counters.bots.channelId).name, 'Bots: 1');
  assert.equal(channels.get(saved.counters.boosts.channelId).name, 'Boosts: 4');
  assert.equal(channels.get(saved.counters.roles.channelId).name, 'Roles: 2');

  // Update when nothing changed performs zero renames.
  renames.length = 0;
  // Sync channels counter first since 6 channels were created.
  await stats.updateGuildStats(guild);
  renames.length = 0;
  await stats.updateGuildStats(guild);
  assert.equal(renames.length, 0, 'does not rename unchanged channels');

  // Delete one channel by hand: update skips quietly, next create recreates it.
  channels.delete(saved.counters.bots.channelId);
  guild.memberCount = 5;
  await stats.updateGuildStats(guild);
  assert.equal(channels.get(saved.counters.members.channelId).name, 'Members: 5');
  assert.equal(channels.get(saved.counters.humans.channelId).name, 'Humans: 4');
  const synced = await stats.createStatsChannels(guild);
  assert.equal(synced.created, 1, 'recreates the hand-deleted channel');
  assert.ok(channels.has(synced.settings.stats.counters.bots.channelId));

  // Remove deletes channels and empty category, clearing IDs.
  const removed = await stats.removeStatsChannels(guild);
  assert.equal(removed.removed, 6);
  assert.equal(removed.settings.stats.categoryId, null);
  assert.equal(channels.size, 0);
});

await test('invites: diff, fake detection, stats, welcome lookup and role grants', async () => {
  const { PermissionFlagsBits: P, PermissionsBitField } = await import('discord.js');
  const inv = await import('../src/features/invites.js');
  const { messagePayload } = await import('../src/features/welcome.js');

  assert.ok(new PermissionsBitField(util.INVITE_PERMISSIONS).has(P.ManageGuild), 'Manage Server is in invite permissions');

  // Diff: normal invite increment
  const before = new Map([
    ['abc', { uses: 2, inviterId: '100', maxUses: 0 }],
    ['def', { uses: 5, inviterId: '200', maxUses: 0 }],
  ]);
  assert.deepEqual(
    inv.diffInvites(before, [{ code: 'abc', uses: 3, inviterId: '100' }, { code: 'def', uses: 5, inviterId: '200' }]),
    { kind: 'user', inviterId: '100', code: 'abc' },
  );
  // Diff: vanity URL
  assert.deepEqual(
    inv.diffInvites(before, [{ code: 'abc', uses: 2, inviterId: '100' }, { code: 'def', uses: 5, inviterId: '200' }], {
      vanity: { beforeCode: 'melon', beforeUses: 10, afterCode: 'melon', afterUses: 11 },
    }),
    { kind: 'vanity', inviterId: 'vanity', code: 'melon' },
  );
  // Diff: ambiguous (multiple candidates) -> unknown
  assert.deepEqual(
    inv.diffInvites(before, [{ code: 'abc', uses: 3, inviterId: '100' }, { code: 'def', uses: 6, inviterId: '200' }]),
    { kind: 'unknown', inviterId: 'unknown', code: null },
  );
  // Diff: no change -> unknown
  assert.deepEqual(
    inv.diffInvites(before, [{ code: 'abc', uses: 2, inviterId: '100' }, { code: 'def', uses: 5, inviterId: '200' }]),
    { kind: 'unknown', inviterId: 'unknown', code: null },
  );
  // Diff: single-use invite that expired on join
  const oneUseBefore = new Map([['once', { uses: 0, inviterId: '300', maxUses: 1 }]]);
  assert.deepEqual(inv.diffInvites(oneUseBefore, []), { kind: 'user', inviterId: '300', code: 'once' });
  // Diff: recently deleted single-use invite
  assert.deepEqual(
    inv.diffInvites(new Map(), [], { recentDeleted: [{ code: 'once2', uses: 0, inviterId: '301', maxUses: 1 }] }),
    { kind: 'user', inviterId: '301', code: 'once2' },
  );
  // Diff: no baseline cache -> unknown
  assert.deepEqual(inv.diffInvites(null, [{ code: 'abc', uses: 1, inviterId: '100' }]), { kind: 'unknown', inviterId: 'unknown', code: null });

  // Fake account detection
  const now = 1_700_000_000_000;
  assert.equal(inv.isFakeAccount(now - 3 * 86_400_000, now, 7), true);
  assert.equal(inv.isFakeAccount(now - 7 * 86_400_000, now, 7), false);
  assert.equal(inv.isFakeAccount(now - 1000, now, 0), false);

  // Welcome template variables ({inviter} renders plain display name, never a mention ping)
  assert.deepEqual(inv.inviteVars({ inviterId: '100', inviterName: 'Sam', total: 4 }), { inviter: 'Sam', invites: '4' });
  const guildWithMember = { members: { cache: new Map([['100', { displayName: 'Sammy' }]]) } };
  assert.deepEqual(inv.inviteVars({ inviterId: '100', total: 4 }, guildWithMember), { inviter: 'Sammy', invites: '4' });
  assert.deepEqual(inv.inviteVars({ inviterId: '100', total: 4 }), { inviter: 'someone', invites: '4' }, 'falls back to plain text without pinging');
  assert.deepEqual(inv.inviteVars({ inviterId: 'vanity', total: 9 }), { inviter: 'a vanity link', invites: '9' });
  assert.deepEqual(inv.inviteVars(null), { inviter: 'someone', invites: '0' });
  const fakeMember = {
    id: '500', displayName: 'Alex', user: { username: 'alex', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
    guild: { id: '100000000000000090', name: 'Test', memberCount: 10 },
    toString: () => '<@500>',
  };
  const welcomeMsg = messagePayload(fakeMember, 'Welcome {user}, invited by {inviter} ({invites} invites)!', false, inv.inviteVars({ inviterId: '100', inviterName: 'Sam', total: 4 }));
  assert.equal(welcomeMsg.content, 'Welcome <@500>, invited by Sam (4 invites)!');
  assert.ok(!welcomeMsg.content.includes('<@100>'), '{inviter} must not ping the inviter');

  // Storage, stats formula (total = regular - leaves - fakes), leaderboard, reset
  const gid = '100000000000000091';
  settings.patchGuild(gid, { modules: { invites: true }, invites: { fakeAgeDays: 7, rewards: [{ invites: 3, role: '300000000000000003' }] } });
  inv.recordJoin(gid, 'm1', { inviterId: 'u1', code: 'c1', fake: false });
  inv.recordJoin(gid, 'm2', { inviterId: 'u1', code: 'c1', fake: false });
  inv.recordJoin(gid, 'm3', { inviterId: 'u1', code: 'c1', fake: true });
  inv.recordJoin(gid, 'm4', { inviterId: 'u2', code: 'c2', fake: false });
  inv.recordJoin(gid, 'm5', { inviterId: 'vanity', code: 'melon', fake: false });
  inv.recordLeave(gid, 'm2'); // real member left -> leaves = 1
  inv.recordLeave(gid, 'm3'); // fake member left -> still counted only in fakes, not double-penalized
  assert.deepEqual(inv.getStats(gid, 'u1'), { total: 1, regular: 3, leaves: 1, fakes: 1 });
  assert.deepEqual(inv.getStats(gid, 'u2'), { total: 1, regular: 1, leaves: 0, fakes: 0 });
  const board = inv.inviteLeaderboard(gid, 10);
  assert.deepEqual(board.map((r) => r.user_id), ['u1', 'u2'], 'vanity/unknown excluded, ties broken by regular desc');
  inv.resetInvites(gid, 'u1');
  assert.deepEqual(inv.getStats(gid, 'u1'), { total: 0, regular: 0, leaves: 0, fakes: 0 });
  assert.equal(inv.getStats(gid, 'u2').total, 1);
  inv.resetInvites(gid);
  assert.equal(inv.inviteLeaderboard(gid, 10).length, 0);

  // Welcome coordination: resolves both before and after, and times out cleanly
  const waiter = inv.waitForJoinInvite(gid, 'm99', 500);
  inv.finishJoinInvite(gid, 'm99', { inviterId: 'u1', inviterName: 'Sam', total: 5 });
  assert.deepEqual(await waiter, { inviterId: 'u1', inviterName: 'Sam', total: 5 });
  assert.deepEqual(await inv.waitForJoinInvite(gid, 'm99', 500), { inviterId: 'u1', inviterName: 'Sam', total: 5 }, 'cached for late callers');
  assert.equal(await inv.waitForJoinInvite(gid, 'never-arrives', 30), null, 'timeout resolves null without hanging');

  // Role grants include invites.rewards, and applyRewards enforces givenRoleProblem()
  const grants = util.roleGrants({ invites: { rewards: [{ invites: 5, role: '300000000000000003' }] } });
  assert.deepEqual(grants.inviteRewards, { who: [[5, '300000000000000003']], roles: ['300000000000000003'] });

  const safeRole = { id: '300000000000000003', name: 'Recruiter', position: 2, managed: false, permissions: new PermissionsBitField([]), guild: { ownerId: 'owner' } };
  const adminRole = { id: '300000000000000001', name: 'Admin', position: 3, managed: false, permissions: new PermissionsBitField([P.Administrator]), guild: { ownerId: 'owner' } };
  settings.patchGuild(gid, {
    invites: {
      rewards: [
        { invites: 1, role: safeRole.id },
        { invites: 2, role: adminRole.id },
      ],
      stackRewards: true,
    },
  });
  const addedRoles = [];
  const rewardMember = {
    guild: {
      id: gid,
      members: { me: { roles: { highest: { comparePositionTo: (r) => 7 - r.position } } } },
      roles: { cache: new Map([[safeRole.id, safeRole], [adminRole.id, adminRole]]) },
    },
    roles: {
      cache: new Map(),
      add: async (ids) => { addedRoles.push(...ids); },
      remove: async () => {},
    },
  };
  await inv.applyRewards(rewardMember, 5);
  assert.deepEqual(addedRoles, [safeRole.id], 'applyRewards grants safe role and skips Administrator role');

  // Invite join logging goes to log channel with allowedMentions disabled when logging + invites.log are on
  const logged = [];
  const logChannel = { isTextBased: () => true, send: async (payload) => { logged.push(payload); } };
  settings.patchGuild(gid, { modules: { logging: true, invites: true }, logging: { channel: '400000000000000008' }, invites: { log: true, fakeAgeDays: 7 } });
  const joinedMember = {
    id: '501',
    user: { username: 'newbie', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png', toString: () => '<@501>' },
    guild: { id: gid, channels: { cache: new Map([['400000000000000008', logChannel]]) } },
  };
  await inv.logJoin(joinedMember, { kind: 'user', inviterId: '100', code: 'melon', total: 3, fake: true });
  assert.equal(logged.length, 1);
  assert.deepEqual(logged[0].allowedMentions, { parse: [] });
  assert.match(logged[0].embeds[0].data.fields[0].value, /<@100>.*melon/);
  assert.match(logged[0].embeds[0].data.fields[1].value, /New account/);
  settings.patchGuild(gid, { invites: { log: false } });
  await inv.logJoin(joinedMember, { kind: 'vanity', inviterId: 'vanity', code: 'melon', total: 1, fake: false });
  assert.equal(logged.length, 1, 'does not log when invites.log is off');
});

await test('workflows: schema, validation, conditions and emoji matching', async () => {
  const { conditionsPass, emojiMatches, triggerPass, validateWorkflows } = await import('../src/features/workflows.js');
  const blank = (overrides = {}) => ({
    name: 'Welcome boost',
    enabled: true,
    trigger: 'message',
    channel: null,
    contains: '',
    messageId: null,
    emoji: '',
    interval: 15,
    conditions: [],
    actions: [{ type: 'send', channel: '400000000000000001', message: 'Hi {user.name}', role: null }],
    ...overrides,
  });
  const gid = '100000000000000095';
  const saved = settings.patchGuild(gid, { workflows: { items: [blank()] } });
  assert.equal(saved.workflows.items.length, 1);
  assert.equal(saved.workflows.items[0].actions[0].message, 'Hi {user.name}', 'list items keep their values');
  assert.equal(saved.workflows.items[0].enabled, true);

  assert.throws(() => settings.patchGuild(gid, { workflows: { items: Array.from({ length: 26 }, () => blank()) } }), /up to 25/);
  assert.throws(() => settings.patchGuild(gid, { workflows: { items: [blank({ name: 'x'.repeat(81) })] } }), /80 characters/);
  assert.throws(() => settings.patchGuild(gid, { workflows: { items: [blank({ trigger: 'timer' })] } }), /must be one of/);
  assert.throws(() => settings.patchGuild(gid, { workflows: { items: [blank({ conditions: Array.from({ length: 11 }, () => ({})) })] } }), /up to 10/);
  assert.throws(() => settings.patchGuild(gid, { workflows: { items: [blank({ actions: Array.from({ length: 11 }, () => ({})) })] } }), /up to 10/);
  assert.throws(() => settings.patchGuild(gid, { workflows: { items: [blank({ emoji: '@everyone' })] } }), /emoji/);
  assert.throws(() => settings.patchGuild(gid, { workflows: { items: [blank({ actions: [{ type: 'send', message: 'x'.repeat(2001) }] })] } }), /2000 characters/);

  assert.throws(() => validateWorkflows([blank({ trigger: 'join', actions: [{ type: 'reply', message: 'Hi' }] })]), /only works when the trigger is a message/);
  assert.throws(() => validateWorkflows([blank({ actions: [{ type: 'send', channel: null, message: 'Hi' }] })]), /pick the channel/);
  assert.throws(() => validateWorkflows([blank({ actions: [{ type: 'send', channel: '1', message: '  ' }] })]), /write the message/);
  assert.throws(() => validateWorkflows([blank({ actions: [{ type: 'addRole', role: null }] })]), /pick the role/);
  assert.throws(() => validateWorkflows([blank({ trigger: 'schedule', actions: [{ type: 'dm', message: 'Hi' }] })]), /only post a message/);
  assert.throws(() => validateWorkflows([blank({ trigger: 'schedule', conditions: [{ type: 'contains', text: 'x' }] })]), /can't use conditions/);
  assert.throws(() => validateWorkflows([blank({ trigger: 'join', conditions: [{ type: 'channel', channel: '1' }] })]), /no message or channel/);
  assert.throws(() => validateWorkflows([blank({ trigger: 'reaction', conditions: [{ type: 'contains', text: 'x' }] })]), /no message text/);
  assert.throws(() => validateWorkflows([blank({ actions: [] })]), /at least one action/);
  assert.doesNotThrow(() => validateWorkflows([blank({ enabled: false, trigger: 'join', actions: [{ type: 'reply' }] })]), 'unfinished drafts can be saved');
  assert.doesNotThrow(() => validateWorkflows([blank()]));

  const member = { user: { createdTimestamp: 0 }, roles: { cache: { has: (id) => id === 'R1' } } };
  const ctx = { member, channelId: 'C1', content: 'Hello HELP me', now: 10 * 86_400_000 };
  assert.ok(conditionsPass([], ctx), 'no conditions always pass');
  assert.ok(conditionsPass([{ type: 'hasRole', role: 'R1' }], ctx));
  assert.ok(!conditionsPass([{ type: 'hasRole', role: 'R2' }], ctx));
  assert.ok(conditionsPass([{ type: 'lacksRole', role: 'R2' }], ctx));
  assert.ok(!conditionsPass([{ type: 'lacksRole', role: 'R1' }], ctx));
  assert.ok(conditionsPass([{ type: 'channel', channel: 'C1' }], ctx));
  assert.ok(!conditionsPass([{ type: 'channel', channel: 'C2' }], ctx));
  assert.ok(conditionsPass([{ type: 'contains', text: 'help' }], ctx), 'contains ignores case');
  assert.ok(!conditionsPass([{ type: 'contains', text: 'nope' }], ctx));
  assert.ok(conditionsPass([{ type: 'accountAge', days: 10 }], ctx), 'exactly N days old passes');
  assert.ok(!conditionsPass([{ type: 'accountAge', days: 11 }], ctx));
  assert.ok(!conditionsPass([{ type: 'hasRole', role: 'R1' }], { ...ctx, member: null }), 'schedule ticks have no member');

  assert.ok(triggerPass({ trigger: 'message', channel: 'C1', contains: 'help' }, ctx));
  assert.ok(!triggerPass({ trigger: 'message', channel: 'C2', contains: '' }, ctx));
  assert.ok(!triggerPass({ trigger: 'message', channel: null, contains: 'nope' }, ctx));
  const message = { id: '900000000000000001' };
  const reaction = { ...ctx, message, emoji: { id: '123456789012345678', name: 'party' } };
  assert.ok(triggerPass({ trigger: 'reaction', messageId: message.id, emoji: '<:party:123456789012345678>' }, reaction));
  assert.ok(!triggerPass({ trigger: 'reaction', messageId: '900000000000000002', emoji: '' }, reaction));
  assert.ok(emojiMatches('', { name: 'anything' }), 'an empty emoji means any reaction');
  assert.ok(emojiMatches('👍', { name: '👍' }));
  assert.ok(!emojiMatches('👍', { name: '👎' }));
  assert.ok(!emojiMatches('<:party:123456789012345678>', { id: '999999999999999999', name: 'party' }));

  const grants = util.roleGrants({ workflows: { items: [{ enabled: true, trigger: 'join', conditions: [], actions: [{ type: 'addRole', role: '300000000000000003' }, { type: 'removeRole', role: '300000000000000004' }, { type: 'dm', role: null }] }] } });
  assert.deepEqual(grants.workflows.roles, ['300000000000000003', '300000000000000004']);
  assert.notDeepEqual(
    util.roleGrants({ workflows: { items: [{ enabled: true, trigger: 'join', conditions: [{ type: 'accountAge', days: 30 }], actions: [{ type: 'addRole', role: '300000000000000003' }] }] } }).workflows.who,
    grants.workflows.who,
    'changing a condition changes who gets the role',
  );
});

await test('MEE6 import: sample parsing, level mapping, only raises, stops at an empty page', async () => {
  const { fetchMee6Page, importMee6Levels, mee6LevelXp, mee6Xp, parseMee6Page } = await import('../src/mee6.js');
  const { sql } = await import('../src/db.js');
  const sample = JSON.parse(readFileSync(new URL('./fixtures/mee6-leaderboard.json', import.meta.url), 'utf8'));
  const parsed = parseMee6Page(sample);
  assert.equal(parsed.players.length, 3);
  assert.equal(parsed.guild.name, 'Example Server');
  assert.throws(() => parseMee6Page({ nope: true }), /unexpected/);

  assert.equal(mee6LevelXp(0, 0), 0);
  assert.equal(mee6LevelXp(1, 0), xpToNext(0));
  assert.equal(mee6LevelXp(1, 0.5), xpToNext(0) + Math.round(0.5 * xpToNext(1)));
  assert.equal(mee6LevelXp(2, 0), xpToNext(0) + xpToNext(1));
  assert.equal(mee6LevelXp(2, 1), xpToNext(0) + xpToNext(1) + xpToNext(2), 'progress 1 reaches the next level');
  assert.equal(mee6Xp({ level: 1, detailed_xp: [50, 100, 178] }), mee6LevelXp(1, 0.5));
  assert.equal(mee6Xp({ level: 1, detailed_xp: [0, 0] }), mee6LevelXp(1, 0), 'a missing denominator gives no progress');

  const gid = '100000000000000097';
  const pages = [
    {
      page: 0,
      guild: { id: gid, name: 'Test' },
      players: [
        { id: '200000000000000101', level: 1, detailed_xp: [50, 100, 178] },
        { id: '200000000000000102', level: 1, detailed_xp: [0, 100, 100] },
        { id: '200000000000000103', level: 0, detailed_xp: [10, 100, 10] },
        { id: '200000000000000103', level: 0, detailed_xp: [10, 100, 10] },
        { id: 'not-a-discord-id', level: 5, detailed_xp: [0, 100, 0] },
      ],
    },
    { page: 1, guild: { id: gid, name: 'Test' }, players: [] },
  ];
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const body = pages[urls.length - 1] ?? { players: [] };
    return { status: 200, ok: true, json: async () => body };
  };
  sql('INSERT INTO levels (guild_id, user_id, xp) VALUES (?, ?, ?)').run(gid, '200000000000000101', 9_000_000);
  const summary = await importMee6Levels(gid, { fetchImpl, delay: 0 });
  assert.equal(summary.pages, 2, 'reads until an empty page');
  assert.equal(urls.length, 2);
  assert.match(urls[0], /limit=1000/, 'asks MEE6 for 1000 players per page');
  assert.equal(summary.players, 5);
  assert.equal(summary.raised, 2);
  assert.equal(summary.kept, 1, 'existing higher XP is kept');
  assert.equal(summary.skipped, 2, 'a duplicate and a bad ID are skipped');
  const xp = (id) => sql('SELECT xp FROM levels WHERE guild_id = ? AND user_id = ?').get(gid, id)?.xp;
  assert.equal(xp('200000000000000101'), 9_000_000, 'never lowered');
  assert.equal(xp('200000000000000102'), xpToNext(0), 'level 1 with no progress');
  assert.equal(xp('200000000000000103'), 10, 'level 0 keeps progress inside the level');

  const noData = await importMee6Levels(gid, { fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({ players: [] }) }), delay: 0 });
  assert.equal(noData.pages, 1);
  assert.equal(noData.raised, 0);

  await assert.rejects(() => fetchMee6Page(gid, 0, async () => ({ status: 404, ok: false })), /no leaderboard/);
  await assert.rejects(() => fetchMee6Page(gid, 0, async () => ({ status: 403, ok: false })), /private/);
  await assert.rejects(() => fetchMee6Page(gid, 0, async () => ({ status: 500, ok: false })), /error \(500\)/);
  await assert.rejects(() => fetchMee6Page(gid, 0, async () => { throw new Error('offline'); }), /Couldn't reach/);
});

await test('analytics: daily aggregation, flush, live 5-minute messages and 90-day pruning', async () => {
  const analytics = await import('../src/analytics.js');
  const { sql } = await import('../src/db.js');
  analytics.resetAnalyticsMemory();
  const gid = '100000000000000097';
  const dayMs = 86_400_000;
  const now = Date.UTC(2026, 11, 4, 12, 0, 0);

  // Record across today, yesterday, 89 days ago (kept), and 95 days ago (pruned).
  analytics.record(gid, 'messages', 3, now - 60_000);
  analytics.record(gid, 'messages', 2, now - 10_000);
  analytics.record(gid, 'messages', 4, now - 400_000); // older than 5m: in daily count, not in 5m window
  analytics.record(gid, 'joins', 2, now);
  analytics.record(gid, 'leaves', 1, now);
  analytics.record(gid, 'voiceMinutes', 15, now);
  analytics.record(gid, 'commands', 5, now);
  analytics.record(gid, 'messages', 10, now - dayMs);
  analytics.record(gid, 'joins', 1, now - 89 * dayMs);
  analytics.record(gid, 'messages', 99, now - 95 * dayMs);

  // Before flush: DB has 0 rows, live series still includes unflushed counts and 5m counter works.
  assert.equal(sql('SELECT COUNT(*) AS c FROM analytics_daily WHERE guild_id = ?').get(gid).c, 0);
  assert.equal(analytics.recentMessageCount(gid, now), 5);
  const beforeFlush = analytics.getDailySeries(gid, 7, now);
  assert.equal(beforeFlush.series.length, 7);
  assert.equal(beforeFlush.totals.messages, 19);
  assert.equal(beforeFlush.series.at(-1).messages, 9);

  // Flush writes to SQLite and clears pending buffer; subsequent increments accumulate on top.
  assert.equal(analytics.flushAnalytics(), 4);
  assert.equal(analytics.flushAnalytics(), 0);
  analytics.record(gid, 'messages', 1, now);
  analytics.flushAnalytics();

  const rowToday = sql('SELECT * FROM analytics_daily WHERE guild_id = ? AND day = ?').get(gid, analytics.dayKey(now));
  assert.equal(rowToday.messages, 10);
  assert.equal(rowToday.joins, 2);
  assert.equal(rowToday.leaves, 1);
  assert.equal(rowToday.voice_minutes, 15);
  assert.equal(rowToday.commands, 5);

  // Prune removes rows strictly older than 90 days while keeping 89-day-old data.
  assert.equal(analytics.pruneAnalytics(now, 90), 1);
  const oldRow = sql('SELECT * FROM analytics_daily WHERE guild_id = ? AND day = ?').get(gid, analytics.dayKey(now - 95 * dayMs));
  const keptRow = sql('SELECT * FROM analytics_daily WHERE guild_id = ? AND day = ?').get(gid, analytics.dayKey(now - 89 * dayMs));
  assert.equal(oldRow, undefined);
  assert.equal(keptRow.joins, 1);

  const fakeGuild = {
    id: gid,
    memberCount: 42,
    voiceStates: {
      cache: new Map([
        ['u1', { channelId: 'c1', member: { user: { bot: false } } }],
        ['u2', { channelId: 'c1', member: { user: { bot: true } } }],
        ['u3', { channelId: null, member: { user: { bot: false } } }],
      ]),
    },
  };
  const snap = analytics.getAnalytics(fakeGuild, { days: 7, now });
  assert.equal(snap.days, 7);
  assert.deepEqual(snap.now, { members: 42, inVoice: 1, messagesLast5m: 6 });
  assert.equal(snap.totals.messages, 20);
  analytics.resetAnalyticsMemory();
});

await test('staff access: permission resolver, fail-closed routes and settings patch scoping', async () => {
  const access = await import('../src/access.js');
  const gid = '100000000000000098';
  const beforeAllowed = process.env.ALLOWED_GUILDS;
  process.env.ALLOWED_GUILDS = gid;

  // Schema rejects ungrantable page keys like 'staff' or 'bot'.
  assert.throws(() => settings.patchGuild(gid, { staff: { roles: [{ role: '300000000000000001', pages: [{ page: 'staff', access: 'edit' }] }] } }), /must be one of/);
  assert.throws(() => settings.patchGuild(gid, { staff: { roles: [{ role: '300000000000000001', pages: [{ page: 'bot', access: 'view' }] }] } }), /must be one of/);

  const saved = settings.patchGuild(gid, {
    staff: {
      roles: [
        { role: '300000000000000010', pages: [{ page: 'insights', access: 'view' }, { page: 'moderation', access: 'view' }] },
        { role: '300000000000000011', pages: [{ page: 'moderation', access: 'edit' }, { page: 'automod', access: 'edit' }] },
      ],
    },
  });

  const makeMember = (manage, roleIds = []) => ({
    guild: { id: gid },
    permissions: { has: () => manage },
    roles: { cache: new Map(roleIds.map((r) => [r, { id: r }])) },
  });

  // Manager has full access to every page and every route (including export/import/staff/unmapped).
  const mgr = access.resolveDashboardAccess(makeMember(true), saved);
  assert.equal(mgr.allowed, true);
  assert.equal(mgr.manager, true);
  assert.equal(access.canViewPage(mgr, 'staff'), true);
  assert.equal(access.canEditPage(mgr, 'staff'), true);
  assert.equal(access.authorizeGuildRequest(mgr, 'GET', '/export').ok, true);
  assert.equal(access.authorizeGuildRequest(mgr, 'POST', '/permissions').ok, true);

  // Staff member with view-only role.
  const viewerMember = makeMember(false, ['300000000000000010']);
  assert.equal(access.canOpenDashboard(viewerMember), true);
  const viewer = access.resolveDashboardAccess(viewerMember, saved);
  assert.equal(viewer.allowed, true);
  assert.equal(viewer.manager, false);
  assert.equal(access.canViewPage(viewer, 'insights'), true);
  assert.equal(access.canViewPage(viewer, 'moderation'), true);
  assert.equal(access.canEditPage(viewer, 'moderation'), false);
  assert.equal(access.canViewPage(viewer, 'automod'), false);
  assert.equal(access.canViewPage(viewer, 'staff'), false);
  assert.equal(access.authorizeGuildRequest(viewer, 'GET', '/').ok, true);
  assert.equal(access.authorizeGuildRequest(viewer, 'GET', '/analytics').ok, true);
  assert.equal(access.authorizeGuildRequest(viewer, 'GET', '/cases').ok, true);
  assert.equal(access.authorizeGuildRequest(viewer, 'GET', '/audit').ok, false);
  assert.equal(access.authorizeGuildRequest(viewer, 'GET', '/export').ok, false);
  assert.equal(access.authorizeGuildRequest(viewer, 'POST', '/import').ok, false);
  assert.equal(access.authorizeGuildRequest(viewer, 'GET', '/permissions').ok, false);
  assert.equal(access.authorizeGuildRequest(viewer, 'PATCH', '/settings', { settings: saved, body: { moderation: { requireReason: true } } }).ok, false);

  // Union of two staff roles: edit beats view on moderation; automod edit allowed; touching logging or staff rejects whole request.
  const editor = access.resolveDashboardAccess(makeMember(false, ['300000000000000010', '300000000000000011']), saved);
  assert.equal(access.canViewPage(editor, 'insights'), true);
  assert.equal(access.canEditPage(editor, 'moderation'), true);
  assert.equal(access.canEditPage(editor, 'automod'), true);
  assert.equal(access.authorizeGuildRequest(editor, 'PATCH', '/settings', { settings: saved, body: { automod: { caps: true } } }).ok, true);
  assert.equal(access.authorizeGuildRequest(editor, 'PATCH', '/settings', {
    settings: saved,
    body: { modules: { ...saved.modules, automod: !saved.modules.automod } },
  }).ok, true, 'editor may toggle their own page module');
  assert.equal(access.authorizeGuildRequest(editor, 'PATCH', '/settings', {
    settings: saved,
    body: { modules: { ...saved.modules, logging: !saved.modules.logging } },
  }).ok, false, 'editor may not toggle another page module');
  assert.equal(access.authorizeGuildRequest(editor, 'PATCH', '/settings', {
    settings: saved,
    body: { automod: { caps: true }, logging: { voice: true } },
  }).ok, false, 'mixed allowed + disallowed settings PATCH is rejected as a whole');
  assert.equal(access.authorizeGuildRequest(editor, 'PATCH', '/settings', {
    settings: saved,
    body: { staff: { roles: [] } },
  }).ok, false, 'staff can never edit staff permissions');
  assert.equal(access.authorizeGuildRequest(editor, 'POST', '/welcome/test').ok, false);

  // Member with neither Manage Server nor a granted staff role is refused.
  const nobody = makeMember(false, ['300000000000000099']);
  assert.equal(access.canOpenDashboard(nobody), false);
  assert.equal(access.resolveDashboardAccess(nobody, saved).allowed, false);

  process.env.ALLOWED_GUILDS = beforeAllowed ?? '';
});

await test('dashboard: custom CSS is stripped of outside loads and escapes', async () => {
  const { CSS_LIMIT, sanitizeCss } = await import('../src/dashboard/branding.js');
  const dirty = [
    '@import url("https://evil.example/x.css");',
    '.a { background: url(https://cdn.discordapp.com/emojis/1.png) no-repeat; }',
    '.b { background: url(https://evil.example/x.png); }',
    '.c { background: url(//evil.example/x.png); }',
    '.d { background: url("/assets/x.png"); }',
    '.e { background: url(data:image/png;base64,AAAA); }',
    '.f { width: expression(alert(1)); }',
    '.g { color: red; }</style><script>alert(1)</script>',
    '.h { background: url(javascript:alert(1)); }',
    '.i { background: url(/\\evil.example/x.png); }',
  ].join('\n');
  const out = sanitizeCss(dirty);
  assert.ok(!/@import/i.test(out), 'no @import');
  assert.ok(!/evil\.example/.test(out), 'no outside host, even after a backslash');
  assert.ok(!/expression\s*\(/i.test(out), 'no expression()');
  assert.ok(!/<\/style/i.test(out), 'no </style');
  assert.ok(!/javascript:/i.test(out), 'no javascript:');
  assert.ok(out.includes('url(https://cdn.discordapp.com/emojis/1.png)'), 'CDN images stay');
  assert.ok(out.includes("url(\"/assets/x.png\")"), 'same-origin paths stay');
  assert.ok(out.includes('color: red'), 'normal rules stay');
  assert.equal(sanitizeCss(''), '');
  assert.equal(sanitizeCss(null), '');
  assert.ok(sanitizeCss('x'.repeat(CSS_LIMIT + 5000)).length <= CSS_LIMIT, 'length is capped');
});

await test('dashboard: permission editor refuses escalation and locked roles', async () => {
  const { PermissionFlagsBits: P, PermissionsBitField } = await import('discord.js');
  const { BLOCKED_KEYS, EDIT_PERMISSIONS, cellProblem, overwriteOptions, roleEditProblem, triState } = await import('../src/dashboard/permissions.js');

  assert.ok(EDIT_PERMISSIONS.some((p) => p.key === 'ViewChannel' && p.label === 'View Channel'));
  assert.equal(EDIT_PERMISSIONS.length, 12, 'twelve curated columns');
  for (const key of EDIT_PERMISSIONS.map((p) => p.key)) assert.ok(!BLOCKED_KEYS.has(key), `${key} is not a staff permission`);

  const base = { name: 'Member', position: 2, selfPosition: 5, botPosition: 7, owner: false };
  assert.equal(roleEditProblem(base), null);
  assert.match(roleEditProblem({ ...base, name: 'Moderator', position: 5 }), /below your own highest role/, 'equal to the editor is refused');
  assert.match(roleEditProblem({ ...base, name: 'Admin', position: 9 }), /below your own highest role/);
  assert.match(roleEditProblem({ ...base, name: 'Member', botPosition: 2 }), /bot's highest role/, 'the bot must be above the role');
  assert.match(roleEditProblem({ ...base, name: 'Admin', position: 9, owner: true }), /bot's highest role/, 'even the owner cannot go above the bot');
  assert.equal(roleEditProblem({ ...base, name: 'Admin', position: 9, owner: true, botPosition: 10 }), null);

  assert.equal(cellProblem({ key: 'SendMessages', value: 'allow', can: true }), null);
  assert.match(cellProblem({ key: 'SendMessages', value: 'allow', can: false }), /don't have that permission/, 'no allowing what you lack');
  assert.equal(cellProblem({ key: 'SendMessages', value: 'deny', can: false }), null, 'denying never needs the permission');
  assert.equal(cellProblem({ key: 'SendMessages', value: 'neutral', can: false }), null);
  for (const key of BLOCKED_KEYS) assert.match(cellProblem({ key, value: 'allow', can: true }), /cannot be changed/, `${key} refused`);
  assert.match(cellProblem({ key: 'NotAPermission', value: 'allow', can: true }), /cannot be changed/);

  const options = overwriteOptions({ allow: ['ViewChannel', 'ManageMessages'], deny: ['SendMessages'] });
  assert.equal(options.ViewChannel, true);
  assert.equal(options.ManageMessages, true);
  assert.equal(options.SendMessages, false);
  assert.equal(options.Speak, null);
  assert.deepEqual(Object.keys(options).length, EDIT_PERMISSIONS.length);

  const overwrite = (allow, deny) => ({ allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) });
  assert.equal(triState(undefined, P.ViewChannel), 'neutral');
  assert.equal(triState(overwrite([P.ViewChannel], [P.SendMessages]), P.ViewChannel), 'allow');
  assert.equal(triState(overwrite([P.ViewChannel], [P.SendMessages]), P.SendMessages), 'deny');
  assert.equal(triState(overwrite([], []), P.Speak), 'neutral');
  assert.equal(triState(overwrite([P.ViewChannel | P.SendMessages], []), P.SendMessages), 'allow', 'combined bitfields');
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
const gameTests = readdirSync(scriptsDir).filter((f) => /^test-game-.+\.js$/.test(f)).sort();
for (const file of ['test-phase1.js', 'test-phase2.js', 'test-phase3.js', 'test-phase4.js', 'test-phase5.js', 'test-tickets-v2.js', 'test-tickets-v2-ui.js', ...gameTests]) {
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
