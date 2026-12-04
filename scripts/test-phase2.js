// Standalone self-test for Phase 2 (Audit log, Export/Import, Embed builder).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ButtonStyle, PermissionFlagsBits as P } from 'discord.js';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-phase2-'));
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

const settings = await import('../src/settings.js');
const { UserError } = await import('../src/util.js');
const { ICONS } = await import('../src/icons.js');
const {
  diffSettings,
  recordAudit,
  listAudit,
  exportGuildSettings,
  stripGuildIds,
  importGuildSettings,
} = await import('../src/audit.js');
const {
  validateEmbedPayload,
  buildDiscordMessage,
  listTemplates,
  saveTemplate,
  deleteTemplate,
  listSentEmbeds,
  sendEmbed,
  editSentEmbed,
  MAX_TEMPLATES,
  MAX_SENT_EMBEDS,
} = await import('../src/features/embeds.js');

await test('audit: diffSettings handles nested objects, arrays, truncation and 50-entry cap', () => {
  assert.deepEqual(diffSettings({ a: 1, b: { c: true } }, { a: 1, b: { c: true } }), []);

  const before = {
    automod: { mentions: 5, words: ['alpha'], caps: false },
    welcome: { message: 'hi' },
  };
  const after = {
    automod: { mentions: 10, words: ['alpha', 'beta'], caps: true },
    welcome: { message: 'x'.repeat(250) },
  };
  const diffs = diffSettings(before, after);
  assert.deepEqual(
    diffs.find((d) => d.path === 'automod.mentions'),
    { path: 'automod.mentions', before: 5, after: 10 },
  );
  assert.deepEqual(
    diffs.find((d) => d.path === 'automod.words'),
    { path: 'automod.words', before: '1 item', after: '2 items' },
  );
  assert.deepEqual(
    diffs.find((d) => d.path === 'automod.caps'),
    { path: 'automod.caps', before: false, after: true },
  );
  const msgDiff = diffs.find((d) => d.path === 'welcome.message');
  assert.ok(msgDiff.after.length <= 160 && msgDiff.after.endsWith('…'));

  const sameLen = diffSettings({ arr: ['a', 'b', 'c'] }, { arr: ['a', 'x', 'c'] });
  assert.deepEqual(sameLen, [{ path: 'arr', before: '3 items', after: '3 items (1 changed)' }]);

  const bigBefore = {};
  const bigAfter = {};
  for (let i = 0; i < 80; i += 1) {
    bigBefore[`k${i}`] = i;
    bigAfter[`k${i}`] = i + 1;
  }
  assert.equal(diffSettings(bigBefore, bigAfter).length, 50, 'capped at 50 entries');
});

await test('audit: recordAudit, listAudit filtering/pagination, and 500-row pruning', () => {
  const guildA = '200000000000000001';
  const guildB = '200000000000000002';
  const user = { id: '300000000000000001', username: 'alice' };

  recordAudit(guildA, user, 'settings', 'Updated automod', [{ path: 'automod.mentions', before: 5, after: 8 }]);
  recordAudit(guildA, user, 'embeds', 'Sent welcome embed', null);
  recordAudit(guildA, user, 'import', 'Imported settings', [{ path: 'modules.automod', before: false, after: true }]);
  recordAudit(guildB, user, 'settings', 'Other guild change', null);

  const all = listAudit(guildA);
  assert.equal(all.total, 3);
  assert.equal(all.entries.length, 3);
  assert.equal(all.entries[0].action, 'import', 'newest first');
  assert.equal(all.entries[2].action, 'settings');
  assert.deepEqual(all.entries[2].diff, [{ path: 'automod.mentions', before: 5, after: 8 }]);
  assert.equal(all.entries[1].diff, null);

  const onlyEmbeds = listAudit(guildA, { action: 'embeds' });
  assert.equal(onlyEmbeds.total, 1);
  assert.equal(onlyEmbeds.entries[0].summary, 'Sent welcome embed');

  const paged = listAudit(guildA, { limit: 2, offset: 1 });
  assert.equal(paged.total, 3);
  assert.equal(paged.entries.length, 2);
  assert.equal(paged.entries[0].action, 'embeds');

  // Insert 515 more rows into guildA -> should prune to 500 total and leave guildB untouched.
  for (let i = 0; i < 515; i += 1) {
    recordAudit(guildA, user, 'settings', `Batch ${i}`);
  }
  const afterPrune = listAudit(guildA, { limit: 5, offset: 0 });
  assert.equal(afterPrune.total, 500);
  assert.equal(afterPrune.entries[0].summary, 'Batch 514', 'newest entry kept');
  const tail = listAudit(guildA, { limit: 5, offset: 499 });
  assert.equal(tail.entries[0].summary, 'Batch 15', 'oldest kept entry is #15 (515 - 500)');
  assert.equal(listAudit(guildB).total, 1, 'other guild untouched');
});

await test('export/import: exportGuildSettings, stripGuildIds, dryRun, apply, and errors', () => {
  const srcGuild = '200000000000000010';
  const dstGuild = '200000000000000011';
  const chId = '400000000000000001';
  const roleId = '400000000000000002';
  const msgId = '400000000000000003';

  settings.patchGuild(srcGuild, {
    modules: { automod: true },
    automod: { mentions: 9, exemptRoles: [roleId], exemptChannels: [chId] },
    logging: { channel: chId, ignoredChannels: [chId] },
    welcome: { channel: chId, message: 'Hey {user}!', autoroles: [roleId] },
    leveling: { rewards: [{ level: 5, role: roleId }] },
    rolemenus: {
      menus: [{
        channel: chId,
        title: 'Colors',
        description: 'Pick one',
        messageId: msgId,
        roles: [{ role: roleId, label: 'Green', emoji: '🟢' }],
      }],
    },
    customcommands: {
      commands: [{ name: 'rules', description: 'Show rules', response: 'Be nice', allowedRoles: [roleId] }],
    },
    minecraft: {
      servers: [{ name: 'SMP', address: 'play.example.com', edition: 'java', channel: chId, messageId: msgId }],
    },
    alerts: {
      feeds: [{ platform: 'youtube', handle: '@melon', channelId: 'UC123456', channel: chId, pingRole: roleId }],
    },
  });

  const exported = exportGuildSettings(srcGuild);
  assert.equal(exported.format, 'melon-settings');
  assert.equal(exported.version, 1);
  assert.equal(typeof exported.exportedAt, 'number');
  assert.equal(exported.settings.automod.mentions, 9);

  // stripGuildIds must be pure and clear all Discord IDs while preserving non-ID data.
  const snapshotBeforeStrip = JSON.stringify(exported.settings);
  const stripped = stripGuildIds(exported.settings);
  assert.equal(JSON.stringify(exported.settings), snapshotBeforeStrip, 'stripGuildIds does not mutate input');
  assert.equal(stripped.logging.channel, null);
  assert.deepEqual(stripped.logging.ignoredChannels, []);
  assert.deepEqual(stripped.automod.exemptRoles, []);
  assert.equal(stripped.welcome.channel, null);
  assert.equal(stripped.welcome.message, 'Hey {user}!');
  assert.deepEqual(stripped.welcome.autoroles, []);
  assert.deepEqual(stripped.leveling.rewards, [{ level: 5, role: null }]);
  assert.equal(stripped.rolemenus.menus[0].channel, null);
  assert.equal(stripped.rolemenus.menus[0].messageId, null);
  assert.equal(stripped.rolemenus.menus[0].roles[0].role, null);
  assert.equal(stripped.rolemenus.menus[0].roles[0].label, 'Green');
  assert.deepEqual(stripped.customcommands.commands[0].allowedRoles, []);
  assert.equal(stripped.minecraft.servers[0].channel, null);
  assert.equal(stripped.minecraft.servers[0].messageId, null);
  assert.equal(stripped.minecraft.servers[0].address, 'play.example.com');
  assert.equal(stripped.alerts.feeds[0].channel, null);
  assert.equal(stripped.alerts.feeds[0].pingRole, null);
  assert.equal(stripped.alerts.feeds[0].channelId, 'UC123456', 'external YouTube channel ID is preserved');

  // Dry run with stripIds into dstGuild does not save to DB.
  const dry = importGuildSettings(dstGuild, exported, { stripIds: true, dryRun: true });
  assert.ok(dry.changes.length > 0);
  assert.equal(dry.settings.automod.mentions, 9);
  assert.equal(dry.settings.welcome.channel, null);
  assert.equal(settings.getGuild(dstGuild).automod.mentions, 5, 'dryRun did not modify stored settings');

  // Apply with stripIds into dstGuild persists.
  const applied = importGuildSettings(dstGuild, exported, { stripIds: true, dryRun: false });
  assert.equal(applied.settings.automod.mentions, 9);
  assert.equal(applied.settings.rolemenus.menus[0].messageId, null);
  assert.equal(applied.settings.minecraft.servers[0].messageId, null);
  assert.equal(settings.getGuild(dstGuild).automod.mentions, 9);

  // Raw partial settings object import works without wiping unrelated settings.
  const partial = importGuildSettings(dstGuild, { automod: { mentions: 12 } });
  assert.deepEqual(partial.changes, [{ path: 'automod.mentions', before: 9, after: 12 }]);
  assert.equal(settings.getGuild(dstGuild).welcome.message, 'Hey {user}!', 'unrelated setting kept');

  // Validation errors.
  assert.throws(() => importGuildSettings(dstGuild, null), UserError);
  assert.throws(() => importGuildSettings(dstGuild, []), UserError);
  assert.throws(() => importGuildSettings(dstGuild, {}), UserError);
  assert.throws(() => importGuildSettings(dstGuild, { format: 'wrong', settings: {} }), UserError);
  assert.throws(() => importGuildSettings(dstGuild, { format: 'melon-settings', version: 99, settings: { automod: { mentions: 5 } } }), UserError);
  assert.throws(() => importGuildSettings(dstGuild, { bogusKey: true }), settings.SettingsError);
  assert.throws(() => importGuildSettings(dstGuild, { automod: { mentions: 999 } }), settings.SettingsError);
});

await test('embeds: validateEmbedPayload and buildDiscordMessage', () => {
  const guildId = '200000000000000020';
  settings.patchGuild(guildId, { appearance: { colors: { primary: '#112233' } } });

  // Empty messages rejected.
  assert.throws(() => validateEmbedPayload({}), UserError);
  assert.throws(() => validateEmbedPayload({ content: '   ', embed: { color: '#ff0000', timestamp: true } }), UserError);

  // Content-only message succeeds and produces no embeds.
  const contentOnly = buildDiscordMessage(guildId, { content: 'Hello world' });
  assert.equal(contentOnly.content, 'Hello world');
  assert.equal(contentOnly.embeds.length, 0);
  assert.equal(contentOnly.components.length, 0);
  assert.deepEqual(contentOnly.allowedMentions, { parse: ['users', 'roles'] });

  // Full embed with default theme color fallback + link buttons.
  const built = buildDiscordMessage(guildId, {
    content: 'Check this out',
    embed: {
      title: 'Server Guide',
      url: 'https://example.com/guide',
      description: 'Read carefully.',
      color: null,
      authorName: 'Staff Team',
      authorIcon: 'https://cdn.discordapp.com/embed/avatars/0.png',
      footerText: 'Updated today',
      footerIcon: 'https://cdn.discordapp.com/embed/avatars/1.png',
      thumbnail: 'https://cdn.discordapp.com/embed/avatars/2.png',
      image: 'https://cdn.discordapp.com/embed/avatars/3.png',
      timestamp: true,
      fields: [{ name: 'Rule 1', value: 'Be nice', inline: true }],
    },
    buttons: [
      { label: 'Docs', url: 'https://example.com/docs' },
      { label: 'Support', url: 'https://example.com/support' },
    ],
  });

  assert.equal(built.embeds.length, 1);
  const data = built.embeds[0].toJSON();
  assert.equal(data.color, 0x112233, 'uses server primary theme color fallback');
  assert.equal(data.title, 'Server Guide');
  assert.equal(data.url, 'https://example.com/guide');
  assert.equal(data.author.name, 'Staff Team');
  assert.equal(data.footer.text, 'Updated today');
  assert.ok(data.timestamp);
  assert.equal(data.fields.length, 1);
  assert.equal(built.components.length, 1);
  const row = built.components[0].toJSON();
  assert.equal(row.components.length, 2);
  assert.equal(row.components[0].style, ButtonStyle.Link);
  assert.equal(row.components[0].url, 'https://example.com/docs');

  // Custom color overrides theme fallback.
  const customColor = buildDiscordMessage(guildId, { embed: { title: 'Hi', color: '#ABCDEF' } });
  assert.equal(customColor.embeds[0].toJSON().color, 0xabcdef);

  // Limit and format checks.
  assert.throws(() => validateEmbedPayload({ content: 'a'.repeat(2001) }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { title: 'a'.repeat(257) } }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { description: 'a'.repeat(4097) } }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { title: 'x', color: 'green' } }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { title: 'x', url: 'javascript:alert(1)' } }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { title: 'x', image: 'ftp://example.com/a.png' } }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { fields: [{ name: ' ', value: 'ok' }] } }), UserError);
  assert.throws(() => validateEmbedPayload({ embed: { fields: [{ name: 'ok', value: '' }] } }), UserError);
  assert.throws(() => validateEmbedPayload({
    embed: { fields: Array.from({ length: 26 }, (_, i) => ({ name: `F${i}`, value: 'v' })) },
  }), UserError);
  assert.throws(() => validateEmbedPayload({
    content: 'hi',
    buttons: Array.from({ length: 6 }, (_, i) => ({ label: `B${i}`, url: 'https://example.com' })),
  }), UserError);
  assert.throws(() => validateEmbedPayload({
    content: 'hi',
    buttons: [{ label: 'Bad', url: 'not-a-url' }],
  }), UserError);
  // Total 6000-char embed limit check.
  assert.throws(() => validateEmbedPayload({
    embed: {
      title: 't'.repeat(200),
      description: 'd'.repeat(4000),
      footerText: 'f'.repeat(1900),
    },
  }), UserError);
});

await test('embeds: template CRUD and 25-template cap', () => {
  const guildId = '200000000000000021';
  const otherGuild = '200000000000000022';
  const sample = { embed: { title: 'Rules', description: 'Follow them' } };

  const created = saveTemplate(guildId, { name: 'Server rules', payload: sample });
  assert.ok(created.id > 0);
  assert.equal(listTemplates(guildId).length, 1);

  const updated = saveTemplate(guildId, {
    id: created.id,
    name: 'Updated rules',
    payload: { embed: { title: 'Rules v2', description: 'Still follow them' } },
  });
  assert.equal(updated.id, created.id);
  assert.equal(listTemplates(guildId)[0].name, 'Updated rules');
  assert.equal(listTemplates(guildId)[0].payload.embed.title, 'Rules v2');

  // Cross-guild isolation.
  assert.throws(() => saveTemplate(otherGuild, { id: created.id, name: 'Hijack', payload: sample }), UserError);
  assert.throws(() => deleteTemplate(otherGuild, created.id), UserError);

  // Fill up to 25 templates and verify 26th fails.
  for (let i = 1; i < MAX_TEMPLATES; i += 1) {
    saveTemplate(guildId, { name: `Template ${i}`, payload: sample });
  }
  assert.equal(listTemplates(guildId).length, MAX_TEMPLATES);
  assert.throws(() => saveTemplate(guildId, { name: 'One too many', payload: sample }), UserError);

  deleteTemplate(guildId, created.id);
  assert.equal(listTemplates(guildId).length, MAX_TEMPLATES - 1);
  assert.throws(() => deleteTemplate(guildId, created.id), UserError);
  assert.throws(() => saveTemplate(guildId, { name: '   ', payload: sample }), UserError);
});

await test('embeds: sendEmbed, editSentEmbed, permission checks and 50-sent pruning', async () => {
  const guildId = '200000000000000023';
  const botId = '500000000000000001';
  const otherUserId = '500000000000000002';
  const chId = '600000000000000001';
  const deniedChId = '600000000000000002';

  let seq = 100;
  const messages = new Map();

  function makeChannel(id, name, permsSet) {
    return {
      id,
      name,
      isTextBased: () => true,
      permissionsFor: () => ({
        has(flag) {
          return Array.isArray(flag) ? flag.every((f) => permsSet.has(f)) : permsSet.has(flag);
        },
      }),
      async send(payload) {
        const msgId = `700000000000000${++seq}`;
        const record = {
          id: msgId,
          author: { id: botId },
          payload,
          edits: [],
          async edit(next) {
            this.edits.push(next);
            this.payload = next;
            return this;
          },
        };
        messages.set(msgId, record);
        return record;
      },
      messages: {
        async fetch(msgId) {
          const found = messages.get(msgId);
          if (!found) throw new Error('Unknown Message');
          return found;
        },
      },
    };
  }

  const okChannel = makeChannel(chId, 'announcements', new Set([P.ViewChannel, P.SendMessages, P.EmbedLinks]));
  const deniedChannel = makeChannel(deniedChId, 'locked', new Set([P.ViewChannel]));

  const guild = {
    id: guildId,
    client: { user: { id: botId } },
    members: { me: { id: botId } },
    channels: {
      cache: new Map([
        [chId, okChannel],
        [deniedChId, deniedChannel],
      ]),
    },
  };

  // Missing channel and missing perms rejected.
  await assert.rejects(sendEmbed(guild, '999999999999999999', { content: 'hi' }), UserError);
  await assert.rejects(sendEmbed(guild, deniedChId, { content: 'hi' }), UserError);

  // Send embed and verify stored in sent_embeds.
  const sent = await sendEmbed(guild, chId, { embed: { title: 'Launch', description: 'We are live!' } }, 'Launch post');
  assert.equal(sent.channelId, chId);
  assert.equal(sent.label, 'Launch post');
  assert.equal(listSentEmbeds(guildId).length, 1);

  // Edit tracked embed.
  const edited = await editSentEmbed(
    guild,
    { channelId: chId, messageId: sent.messageId },
    { embed: { title: 'Launch v2', description: 'Updated info' } },
  );
  assert.equal(edited.updated, true);
  assert.equal(messages.get(sent.messageId).edits.length, 1);
  assert.equal(listSentEmbeds(guildId)[0].payload.embed.title, 'Launch v2');

  // Cannot edit another user's message.
  messages.set('700000000000009999', {
    id: '700000000000009999',
    author: { id: otherUserId },
    async edit() { return this; },
  });
  await assert.rejects(
    editSentEmbed(guild, { channelId: chId, messageId: '700000000000009999' }, { content: 'hijack' }),
    UserError,
  );

  // Missing message rejected.
  await assert.rejects(
    editSentEmbed(guild, { channelId: chId, messageId: '700000000000008888' }, { content: 'gone' }),
    UserError,
  );

  // Editing an untracked bot message still succeeds with updated: false.
  messages.set('700000000000007777', {
    id: '700000000000007777',
    author: { id: botId },
    edits: [],
    async edit(next) { this.edits.push(next); return this; },
  });
  const untracked = await editSentEmbed(guild, { channelId: chId, messageId: '700000000000007777' }, { content: 'edited old' });
  assert.equal(untracked.updated, false);
  assert.equal(messages.get('700000000000007777').edits.length, 1);

  // Pruning to newest 50 sent embeds.
  for (let i = 0; i < MAX_SENT_EMBEDS + 10; i += 1) {
    await sendEmbed(guild, chId, { content: `Post ${i}` }, `Post ${i}`);
  }
  const recent = listSentEmbeds(guildId);
  assert.equal(recent.length, MAX_SENT_EMBEDS);
  assert.equal(recent[0].label, `Post ${MAX_SENT_EMBEDS + 9}`);
});

await test('dashboard phase2.js: strict CSP and valid Lucide icons', () => {
  const src = readFileSync(new URL('../src/dashboard/public/pages/phase2.js', import.meta.url), 'utf8');
  assert.ok(!/\bstyle\s*=\s*['"]/i.test(src), 'no inline style attributes');
  assert.ok(!/\binnerHTML\b/.test(src), 'no innerHTML usage');
  assert.ok(!/\beval\s*\(/.test(src), 'no eval');

  // Verify every icon('...') and icon: '...' matches src/icons.js.
  const iconMatches = [
    ...src.matchAll(/\bicon\s*\(\s*'([a-z0-9-]+)'/g),
    ...src.matchAll(/\bicon\s*:\s*'([a-z0-9-]+)'/g),
    ...src.matchAll(/\bdcEmpty\s*\(\s*'([a-z0-9-]+)'/g),
    ...src.matchAll(/\balert\s*\(\s*'[^']+'\s*,\s*'([a-z0-9-]+)'/g),
  ];
  assert.ok(iconMatches.length > 0, 'found icon references');
  for (const [, name] of iconMatches) {
    assert.ok(Object.hasOwn(ICONS, name), `unknown icon "${name}" in phase2.js`);
  }
});

rmSync(dataDir, { recursive: true, force: true });
console.log(process.exitCode ? 'Some Phase 2 checks failed.' : `All ${passed} Phase 2 checks passed.`);
