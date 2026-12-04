// Standalone verification suite for Phase 4 (Starboard, Schedules, Custom Commands).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageFlags, PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-phase4-'));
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

const { sql } = await import('../src/db.js');
const settings = await import('../src/settings.js');
const { UserError } = await import('../src/util.js');
const starboard = await import('../src/features/starboard.js');
const schedules = await import('../src/features/schedules.js');
const customcommands = await import('../src/features/customcommands.js');

// ---- Starboard ------------------------------------------------------------------------------

await test('starboard: emojiMatches handles default, unicode, variation selectors and custom emojis', () => {
  assert.equal(starboard.emojiMatches({ id: null, name: '⭐' }, ''), true);
  assert.equal(starboard.emojiMatches({ id: null, name: '⭐' }, undefined), true);
  assert.equal(starboard.emojiMatches({ id: null, name: '🔥' }, ''), false);
  assert.equal(starboard.emojiMatches({ id: null, name: '🔥' }, '🔥'), true);
  assert.equal(starboard.emojiMatches({ id: null, name: '❤' }, '❤️'), true);
  assert.equal(starboard.emojiMatches({ id: '100000000000000099', name: 'melon' }, ''), false);
  assert.equal(starboard.emojiMatches({ id: '100000000000000099', name: 'melon' }, '<:melon:100000000000000099>'), true);
  assert.equal(starboard.emojiMatches({ id: '100000000000000099', name: 'renamed' }, '<a:spark:100000000000000099>'), true);
  assert.equal(starboard.emojiMatches({ id: '100000000000000098', name: 'melon' }, '<:melon:100000000000000099>'), false);
});

await test('starboard: countValidStars filters bots and respects selfStar', async () => {
  const message = { author: { id: 'u1' } };
  const users = new Map([
    ['u1', { id: 'u1', bot: false }],
    ['u2', { id: 'u2', bot: false }],
    ['u3', { id: 'u3', bot: false }],
    ['b1', { id: 'b1', bot: true }],
  ]);
  const reaction = { users: { fetch: async () => users } };
  assert.equal(await starboard.countValidStars(reaction, message, { selfStar: false }), 2);
  assert.equal(await starboard.countValidStars(reaction, message, { selfStar: true }), 3);
});

await test('starboard: post, serialize concurrent reactions, update count, removeBelow, cleanup', async () => {
  const guildId = '200000000000000001';
  const starChannelId = '200000000000000002';
  const srcChannelId = '200000000000000003';
  const ignoredChannelId = '200000000000000004';
  const msgId = '200000000000000010';

  settings.patchGuild(guildId, {
    modules: { starboard: true },
    starboard: {
      channel: starChannelId,
      emoji: '',
      threshold: 2,
      selfStar: false,
      allowNsfw: false,
      removeBelow: false,
      ignoredChannels: [ignoredChannelId],
    },
  });

  let seq = 0;
  const sentMessages = new Map();
  const deletedIds = [];
  const starChannel = {
    id: starChannelId,
    name: 'starboard',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      await new Promise((r) => setTimeout(r, 15));
      const id = `star-${++seq}`;
      const record = {
        id,
        payload,
        edits: [],
        async edit(next) {
          this.payload = next;
          this.edits.push(next);
          return this;
        },
        async delete() {
          deletedIds.push(id);
          sentMessages.delete(id);
        },
      };
      sentMessages.set(id, record);
      return record;
    },
    messages: {
      fetch: async (id) => sentMessages.get(id) ?? null,
      delete: async (id) => {
        deletedIds.push(id);
        sentMessages.delete(id);
      },
    },
  };

  const guild = {
    id: guildId,
    members: { me: {} },
    channels: { cache: new Map([[starChannelId, starChannel]]) },
  };
  starChannel.guild = guild;

  const makeReaction = (userList, overrides = {}) => {
    const map = new Map(userList.map((u) => [u.id, u]));
    return {
      partial: false,
      emoji: { id: null, name: '⭐' },
      users: { fetch: async () => map },
      message: {
        id: overrides.msgId ?? msgId,
        guildId,
        guild,
        channelId: overrides.channelId ?? srcChannelId,
        channel: { id: overrides.channelId ?? srcChannelId, name: 'general', nsfw: Boolean(overrides.nsfw) },
        content: 'Look at this awesome build!',
        createdTimestamp: 1_700_000_000_000,
        url: `https://discord.com/channels/${guildId}/${srcChannelId}/${msgId}`,
        author: { id: 'author1', username: 'builder', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
        member: { displayName: 'Builder' },
        attachments: new Map([['a1', { url: 'https://cdn.discordapp.com/attachments/1/2/pic.png', contentType: 'image/png', name: 'pic.png' }]]),
        embeds: [],
      },
    };
  };

  // Ignored channel & NSFW channel are skipped
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }, { id: 'u3' }], { channelId: ignoredChannelId, msgId: 'm-ign' }));
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }, { id: 'u3' }], { nsfw: true, msgId: 'm-nsfw' }));
  assert.equal(sentMessages.size, 0);

  // Below threshold (author self-star doesn't count -> only 1 valid)
  await starboard.handleReactionChange(makeReaction([{ id: 'author1' }, { id: 'u2' }]));
  assert.equal(sentMessages.size, 0);

  // Simultaneous reactions hitting threshold must serialize and only post ONCE
  const r2 = makeReaction([{ id: 'u2' }, { id: 'u3' }]);
  await Promise.all([starboard.handleReactionChange(r2), starboard.handleReactionChange(r2)]);
  assert.equal(sentMessages.size, 1, 'serialized reactions do not double-post');
  const post = sentMessages.get('star-1');
  assert.equal(post.payload.content, `⭐ **2** · <#${srcChannelId}>`);
  assert.equal(post.payload.embeds[0].data.author.name, 'Builder');
  assert.equal(post.payload.embeds[0].data.image.url, 'https://cdn.discordapp.com/attachments/1/2/pic.png');
  assert.equal(post.payload.embeds[0].data.footer.text, '#general');
  assert.equal(post.payload.components[0].components[0].data.label, 'Jump to message');
  assert.deepEqual(post.payload.allowedMentions, { parse: [] });

  const dbRow = () => sql('SELECT * FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?').get(guildId, msgId);
  assert.equal(dbRow().count, 2);

  // Another star updates count in place
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }, { id: 'u3' }, { id: 'u4' }]));
  assert.equal(sentMessages.size, 1);
  assert.equal(post.payload.content, `⭐ **3** · <#${srcChannelId}>`);
  assert.equal(dbRow().count, 3);

  // Drops below threshold with removeBelow = false and count = 1 -> edits count, keeps post
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }]));
  assert.equal(sentMessages.size, 1);
  assert.equal(post.payload.content, `⭐ **1** · <#${srcChannelId}>`);
  assert.equal(dbRow().count, 1);

  // Enable removeBelow -> drops below threshold deletes starboard message and DB row
  settings.patchGuild(guildId, { starboard: { removeBelow: true } });
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }]));
  assert.equal(sentMessages.size, 0);
  assert.deepEqual(deletedIds, ['star-1']);
  assert.equal(dbRow(), undefined);

  // Re-post then remove all reactions -> deletes starboard message and DB row
  settings.patchGuild(guildId, { starboard: { removeBelow: false } });
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }, { id: 'u3' }]));
  assert.equal(dbRow().star_message_id, 'star-2');
  await starboard.handleReactionRemoveAll({ id: msgId, guildId, guild });
  assert.equal(dbRow(), undefined);
  assert.ok(deletedIds.includes('star-2'));

  // Re-post then delete the starboard message directly -> handleMessageDelete cleans up DB row
  await starboard.handleReactionChange(makeReaction([{ id: 'u2' }, { id: 'u3' }]));
  assert.equal(dbRow().star_message_id, 'star-3');
  starboard.handleMessageDelete({ id: 'star-3', guildId });
  assert.equal(dbRow(), undefined);
});

// ---- Schedules ------------------------------------------------------------------------------

await test('schedules: isValidTimeZone validates IANA zones', () => {
  assert.equal(schedules.isValidTimeZone('UTC'), true);
  assert.equal(schedules.isValidTimeZone('America/New_York'), true);
  assert.equal(schedules.isValidTimeZone('Asia/Kolkata'), true);
  assert.equal(schedules.isValidTimeZone('Not/A_Zone'), false);
  assert.equal(schedules.isValidTimeZone(''), false);
  assert.equal(schedules.isValidTimeZone('America/New York'), false);
});

await test('schedules: computeNextRun handles once, interval, daily, weekly across UTC and America/New_York', () => {
  const base = Date.UTC(2026, 0, 15, 13, 0, 0); // Thu 2026-01-15 13:00 UTC (08:00 EST)

  // once
  assert.equal(schedules.computeNextRun({ schedule_type: 'once', run_at: base + 60_000 }, base), base + 60_000);
  assert.equal(schedules.computeNextRun({ schedule_type: 'once', run_at: base - 1 }, base), null);
  assert.equal(schedules.computeNextRun({ schedule_type: 'once', run_at: base }, base), null);

  // interval
  assert.equal(schedules.computeNextRun({ schedule_type: 'interval', interval_minutes: 30 }, base), base + 30 * 60_000);
  assert.equal(schedules.computeNextRun({ schedule_type: 'interval', interval_minutes: 4 }, base), null);
  assert.equal(schedules.computeNextRun({ schedule_type: 'interval', interval_minutes: 43_201 }, base), null);

  // daily UTC: 14:30 same day vs 13:00 exact (advances to next day)
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'daily', time_of_day: '14:30', timezone: 'UTC' }, base),
    Date.UTC(2026, 0, 15, 14, 30, 0),
  );
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'daily', time_of_day: '13:00', timezone: 'UTC' }, base),
    Date.UTC(2026, 0, 16, 13, 0, 0),
  );

  // daily America/New_York winter (EST = UTC-5): 09:00 NY = 14:00 UTC
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'daily', time_of_day: '09:00', timezone: 'America/New_York' }, base),
    Date.UTC(2026, 0, 15, 14, 0, 0),
  );
  // daily America/New_York summer (EDT = UTC-4): 09:00 NY = 13:00 UTC
  const summer = Date.UTC(2026, 6, 15, 12, 0, 0); // Jul 15 2026 08:00 EDT
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'daily', time_of_day: '09:00', timezone: 'America/New_York' }, summer),
    Date.UTC(2026, 6, 15, 13, 0, 0),
  );

  // DST spring-forward day in NY: 2026-03-08, 03:30 EDT = 07:30 UTC
  const dstMorning = Date.UTC(2026, 2, 8, 6, 0, 0); // 01:00 EST
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'daily', time_of_day: '03:30', timezone: 'America/New_York' }, dstMorning),
    Date.UTC(2026, 2, 8, 7, 30, 0),
  );

  // weekly America/New_York: base is Thu 08:00 EST; ask for Mon(1) & Fri(5) at 09:00 -> Fri 2026-01-16 14:00 UTC
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'weekly', time_of_day: '09:00', days_of_week: [1, 5], timezone: 'America/New_York' }, base),
    Date.UTC(2026, 0, 16, 14, 0, 0),
  );
  // weekly wrapping across week boundary: ask for Wed(3) at 09:00 NY -> Wed 2026-01-21 14:00 UTC
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'weekly', time_of_day: '09:00', days_of_week: [3], timezone: 'America/New_York' }, base),
    Date.UTC(2026, 0, 21, 14, 0, 0),
  );
  // UTC date already Friday (00:30 UTC) while NY is still Thursday 19:30 EST -> Thu 20:00 NY = Fri 01:00 UTC
  const lateThuNy = Date.UTC(2026, 0, 16, 0, 30, 0);
  assert.equal(
    schedules.computeNextRun({ schedule_type: 'weekly', time_of_day: '20:00', days_of_week: [4], timezone: 'America/New_York' }, lateThuNy),
    Date.UTC(2026, 0, 16, 1, 0, 0),
  );
});

await test('schedules: CRUD, validation, sendScheduleNow and runDueSchedules', async () => {
  const guildId = '300000000000000001';
  const channelId = '300000000000000002';

  // Validation errors
  assert.throws(() => schedules.createSchedule(guildId, { name: '', channel_id: channelId, content: 'hi', schedule_type: 'interval', interval_minutes: 10 }), UserError);
  assert.throws(() => schedules.createSchedule(guildId, { name: 'Bad', channel_id: 'not-an-id', content: 'hi', schedule_type: 'interval', interval_minutes: 10 }), UserError);
  assert.throws(() => schedules.createSchedule(guildId, { name: 'Bad', channel_id: channelId, content: '   ', schedule_type: 'interval', interval_minutes: 10 }), UserError);
  assert.throws(() => schedules.createSchedule(guildId, { name: 'Bad', channel_id: channelId, content: 'hi', schedule_type: 'interval', interval_minutes: 2 }), UserError);
  assert.throws(() => schedules.createSchedule(guildId, { name: 'Bad', channel_id: channelId, content: 'hi', schedule_type: 'daily', time_of_day: '09:00', timezone: 'Fake/Zone' }), UserError);
  assert.throws(() => schedules.createSchedule(guildId, { name: 'Bad', channel_id: channelId, content: 'hi', schedule_type: 'weekly', time_of_day: '09:00', days_of_week: [], timezone: 'UTC' }), UserError);
  assert.throws(() => schedules.createSchedule(guildId, { name: 'Bad', channel_id: channelId, content: 'hi', schedule_type: 'once', run_at: Date.now() - 5000 }), UserError);

  // Create interval schedule with embed
  const created = schedules.createSchedule(guildId, {
    name: 'Hourly hello',
    channel_id: channelId,
    content: 'Welcome to **{server}** ({count} members)!',
    embed: { title: 'Announcement · {server}' },
    schedule_type: 'interval',
    interval_minutes: 15,
  });
  assert.equal(created.enabled, true);
  assert.equal(created.embed.title, 'Announcement · {server}');
  assert.ok(created.next_run_at > Date.now());
  assert.equal(schedules.listSchedules(guildId).length, 1);

  // Partial update: pause then re-enable
  const paused = schedules.updateSchedule(guildId, created.id, { enabled: false });
  assert.equal(paused.enabled, false);
  assert.equal(paused.next_run_at, null);
  const resumed = schedules.updateSchedule(guildId, created.id, { enabled: true });
  assert.equal(resumed.enabled, true);
  assert.ok(resumed.next_run_at > Date.now());

  // Fake guild & channel for sending
  const sent = [];
  const channel = {
    id: channelId,
    name: 'announcements',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      sent.push(payload);
      return { id: `m-${sent.length}` };
    },
  };
  const guild = {
    id: guildId,
    name: 'Melon HQ',
    memberCount: 420,
    members: { me: {} },
    channels: { cache: new Map([[channelId, channel]]) },
  };

  // Send now
  const afterSend = await schedules.sendScheduleNow(guild, created.id);
  assert.ok(afterSend.last_run_at > 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].embeds[0].data.title, 'Announcement · Melon HQ');
  assert.equal(sent[0].embeds[0].data.description, 'Welcome to **Melon HQ** (420 members)!');
  assert.deepEqual(sent[0].allowedMentions, { parse: ['users', 'roles'] });

  // Create a 'once' schedule and force both due via runDueSchedules
  const once = schedules.createSchedule(guildId, {
    name: 'One-shot',
    channel_id: channelId,
    content: 'Plain text for {server}',
    schedule_type: 'once',
    run_at: Date.now() + 60_000,
  });
  const futureNow = Date.now() + 20 * 60_000;
  const fakeClient = { guilds: { cache: new Map([[guildId, guild]]) } };
  await schedules.runDueSchedules(fakeClient, futureNow);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].content, 'Plain text for Melon HQ');

  // 'once' is now disabled with next_run_at = null; interval advanced
  const all = schedules.listSchedules(guildId);
  const intervalAfter = all.find((s) => s.id === created.id);
  const onceAfter = all.find((s) => s.id === once.id);
  assert.equal(intervalAfter.enabled, true);
  assert.equal(intervalAfter.next_run_at, futureNow + 15 * 60_000);
  assert.equal(onceAfter.enabled, false);
  assert.equal(onceAfter.next_run_at, null);
  assert.equal(onceAfter.last_run_at, futureNow);

  // Delete
  schedules.deleteSchedule(guildId, once.id);
  assert.equal(schedules.listSchedules(guildId).length, 1);
  assert.throws(() => schedules.deleteSchedule(guildId, once.id), UserError);

  // Missing channel permissions throws UserError
  const lockedGuild = {
    id: guildId,
    name: 'Melon HQ',
    memberCount: 420,
    members: { me: {} },
    channels: {
      cache: new Map([[channelId, { ...channel, permissionsFor: () => ({ has: () => false }) }]]),
    },
  };
  await assert.rejects(schedules.sendScheduleNow(lockedGuild, created.id), UserError);

  // Enforces 25-per-guild limit
  const limitGuild = '300000000000000099';
  for (let i = 0; i < 25; i += 1) {
    schedules.createSchedule(limitGuild, {
      name: `Sched ${i + 1}`,
      channel_id: channelId,
      content: 'ping',
      schedule_type: 'interval',
      interval_minutes: 60,
    });
  }
  assert.throws(
    () => schedules.createSchedule(limitGuild, {
      name: 'Sched 26',
      channel_id: channelId,
      content: 'overflow',
      schedule_type: 'interval',
      interval_minutes: 60,
    }),
    UserError,
  );
});

// ---- Custom commands ------------------------------------------------------------------------

await test('customcommands: validateCustomCommands catches invalid names, duplicates, and reserved collisions', () => {
  const reserved = new Set(['help', 'ban', 'ping']);
  const ok = customcommands.validateCustomCommands([
    { name: 'Rules', description: 'Show rules', response: 'Be nice' },
    { name: 'mc-ip', description: 'Server IP', response: 'play.example.com' },
  ], reserved);
  assert.deepEqual(ok.map((c) => c.name), ['rules', 'mc-ip']);

  assert.throws(() => customcommands.validateCustomCommands([{ name: 'bad name' }], reserved), UserError);
  assert.throws(() => customcommands.validateCustomCommands([{ name: 'hello!' }], reserved), UserError);
  assert.throws(() => customcommands.validateCustomCommands([{ name: '' }], reserved), UserError);
  assert.throws(() => customcommands.validateCustomCommands([{ name: 'a'.repeat(33) }], reserved), UserError);
  assert.throws(() => customcommands.validateCustomCommands([{ name: 'FAQ' }, { name: 'faq' }], reserved), UserError);
  assert.throws(() => customcommands.validateCustomCommands([{ name: 'help' }], reserved), UserError);
});

await test('customcommands: syncGuildCommands respects module toggle and DEV_GUILD_ID merge', async () => {
  const guildId = '400000000000000001';
  settings.patchGuild(guildId, {
    modules: { customcommands: true },
    customcommands: {
      commands: [
        { name: 'rules', description: 'Server rules', response: 'Rule 1' },
        { name: 'ping', description: 'Collides with built-in', response: 'Should be skipped' },
      ],
    },
  });

  const reservedMap = new Map([
    ['ping', { command: { data: new SlashCommandBuilder().setName('ping').setDescription('Bot ping') } }],
  ]);

  let lastSet = null;
  const guild = {
    id: guildId,
    commands: { set: async (body) => { lastSet = body; } },
  };

  // Production mode (DEV_GUILD_ID unset)
  const prevDev = process.env.DEV_GUILD_ID;
  delete process.env.DEV_GUILD_ID;
  await customcommands.syncGuildCommands(guild, reservedMap);
  assert.deepEqual(lastSet.map((c) => c.name), ['rules']);

  // Dev mode: preserves built-in commands alongside custom commands
  process.env.DEV_GUILD_ID = guildId;
  await customcommands.syncGuildCommands(guild, reservedMap);
  assert.deepEqual(lastSet.map((c) => c.name), ['ping', 'rules']);

  // Module off: custom commands cleared, dev built-in still preserved
  settings.patchGuild(guildId, { modules: { customcommands: false } });
  await customcommands.syncGuildCommands(guild, reservedMap);
  assert.deepEqual(lastSet.map((c) => c.name), ['ping']);

  delete process.env.DEV_GUILD_ID;
  await customcommands.syncGuildCommands(guild, reservedMap);
  assert.deepEqual(lastSet, []);
  if (prevDev !== undefined) process.env.DEV_GUILD_ID = prevDev;
});

await test('customcommands: handleCustomInteraction renders placeholders, roles, embeds, ephemeral, and cooldowns', async () => {
  const guildId = '400000000000000002';
  const vipRole = '400000000000000099';
  const channelId = '400000000000000050';

  settings.patchGuild(guildId, {
    modules: { customcommands: true },
    customcommands: {
      commands: [
        {
          name: 'vip',
          description: 'VIP info',
          response: 'Hi {user} ({user.name}) in {channel} of {server} (#{count})',
          embed: true,
          embedTitle: 'VIP for {user.tag}',
          ephemeral: true,
          allowedRoles: [vipRole],
          cooldown: 30,
        },
        {
          name: 'ip',
          description: 'Server IP',
          response: 'Join **{server}** now!',
          embed: false,
          embedTitle: '',
          ephemeral: false,
          allowedRoles: [],
          cooldown: 0,
        },
      ],
    },
  });

  const makeInteraction = ({ commandName, userId = 'u1', username = 'alice', roles = [], isAdmin = false }) => {
    const replies = [];
    const guild = { id: guildId, name: 'MelonCraft', memberCount: 77 };
    return {
      replies,
      guildId,
      guild,
      channelId,
      commandName,
      inGuild: () => true,
      user: { id: userId, username },
      memberPermissions: { has: (perm) => isAdmin && perm === P.ManageGuild },
      member: {
        id: userId,
        displayName: `${username.toUpperCase()}`,
        user: { username },
        guild,
        roles: { cache: new Set(roles) },
      },
      async reply(payload) {
        replies.push(payload);
      },
    };
  };

  // Unknown command returns false
  assert.equal(await customcommands.handleCustomInteraction(makeInteraction({ commandName: 'nope' })), false);

  // Role check blocks user without role
  await assert.rejects(
    customcommands.handleCustomInteraction(makeInteraction({ commandName: 'vip', userId: 'u1', roles: [] })),
    UserError,
  );

  // User with allowed role succeeds, embed + ephemeral + placeholders filled
  const okInt = makeInteraction({ commandName: 'vip', userId: 'u1', username: 'alice', roles: [vipRole] });
  assert.equal(await customcommands.handleCustomInteraction(okInt), true);
  assert.equal(okInt.replies.length, 1);
  assert.equal(okInt.replies[0].flags, MessageFlags.Ephemeral);
  assert.equal(okInt.replies[0].embeds[0].data.title, 'VIP for alice');
  assert.equal(okInt.replies[0].embeds[0].data.description, `Hi <@u1> (ALICE) in <#${channelId}> of MelonCraft (#77)`);
  assert.deepEqual(okInt.replies[0].allowedMentions, { parse: ['users', 'roles'] });

  // Immediate repeat triggers cooldown UserError with remaining seconds
  await assert.rejects(
    customcommands.handleCustomInteraction(makeInteraction({ commandName: 'vip', userId: 'u1', roles: [vipRole] })),
    (err) => err instanceof UserError && /\d+s/.test(err.message),
  );

  // ManageGuild bypasses role restriction & has its own independent cooldown bucket
  const adminInt = makeInteraction({ commandName: 'vip', userId: 'admin1', username: 'boss', roles: [], isAdmin: true });
  assert.equal(await customcommands.handleCustomInteraction(adminInt), true);

  // Plain text command
  const plainInt = makeInteraction({ commandName: 'ip', userId: 'u2', username: 'bob' });
  assert.equal(await customcommands.handleCustomInteraction(plainInt), true);
  assert.equal(plainInt.replies[0].content, 'Join **MelonCraft** now!');
  assert.equal(plainInt.replies[0].flags, undefined);

  // Module off returns false
  settings.patchGuild(guildId, { modules: { customcommands: false } });
  assert.equal(await customcommands.handleCustomInteraction(makeInteraction({ commandName: 'ip', userId: 'u3' })), false);
});

rmSync(dataDir, { recursive: true, force: true });
console.log(process.exitCode ? 'Phase 4 checks failed.' : `All ${passed} Phase 4 checks passed.`);
