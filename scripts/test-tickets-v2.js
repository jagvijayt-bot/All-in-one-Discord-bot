// Standalone Tickets v2 test suite: transcript store, panels, intake modals, claim/unclaim, close & DM ratings.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ButtonStyle, ChannelType, ComponentType, PermissionFlagsBits as P, TextInputStyle } from 'discord.js';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-tickets-v2-'));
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

const { closeDatabase, sql } = await import('../src/db.js');
const { patchGuild } = await import('../src/settings.js');
const { UserError } = await import('../src/util.js');
const store = await import('../src/ticket-store.js');
const ticketsMod = await import('../src/features/tickets.js');
const ticketsFeature = ticketsMod.default;

function fakeCollection(entries) {
  const map = new Map(entries);
  map.last = () => {
    let last;
    for (const v of map.values()) last = v;
    return last;
  };
  map.some = (fn) => {
    for (const v of map.values()) if (fn(v)) return true;
    return false;
  };
  return map;
}

function makeFakeMember({ id, username, guild, roleIds = [], manageChannels = false, manageGuild = false, dmFails = false }) {
  const dmSent = [];
  const user = {
    id,
    username,
    bot: false,
    toString: () => `<@${id}>`,
    displayAvatarURL: () => `https://cdn.discordapp.com/avatars/${id}/avatar.png?size=64`,
    async send(payload) {
      if (dmFails) throw new Error('Cannot send messages to this user');
      dmSent.push(payload);
      return { id: `dm-${dmSent.length}`, payload };
    },
  };
  const perms = new Set();
  if (manageChannels) perms.add(P.ManageChannels);
  if (manageGuild) perms.add(P.ManageGuild);
  return {
    id,
    user,
    displayName: username,
    guild,
    dmSent,
    permissions: { has: (bit) => perms.has(bit) },
    roles: { cache: fakeCollection(roleIds.map((r) => [r, { id: r }])) },
    send: user.send.bind(user),
  };
}

function makeFakeGuild(id = '100000000000000001') {
  const channelsMap = fakeCollection([]);
  const rolesMap = fakeCollection([]);
  const membersMap = fakeCollection([]);
  let nextChannelNum = 1;

  const guild = {
    id,
    name: 'Test Server',
    memberCount: 42,
    roles: {
      everyone: { id },
      cache: rolesMap,
    },
    members: {
      me: { id: '999999999999999999' },
      cache: membersMap,
      async fetch(userId) {
        return membersMap.get(userId) ?? null;
      },
    },
    channels: {
      cache: channelsMap,
      async create(opts) {
        const chId = `20000000000000000${nextChannelNum++}`;
        const ch = makeFakeTextChannel(chId, opts.name, guild, opts);
        channelsMap.set(chId, ch);
        return ch;
      },
    },
  };
  return guild;
}

function makeFakeTextChannel(id, name, guild, createOpts = {}) {
  const sent = [];
  const storedMessages = new Map();
  let deletedReason = null;
  let msgSeq = 1;

  const channel = {
    id,
    name,
    type: ChannelType.GuildText,
    guild,
    guildId: guild.id,
    createOpts,
    sent,
    storedMessages,
    get deletedReason() {
      return deletedReason;
    },
    isTextBased: () => true,
    toString: () => `<#${id}>`,
    async send(payload) {
      const msgId = `3000000000000000${msgSeq++}`;
      const record = {
        id: msgId,
        embeds: payload.embeds ?? [],
        components: payload.components ?? [],
        content: payload.content ?? '',
        files: payload.files ?? [],
        edits: [],
        async edit(nextPayload) {
          this.edits.push(nextPayload);
          if (nextPayload.embeds) this.embeds = nextPayload.embeds;
          if (nextPayload.components) this.components = nextPayload.components;
          if (nextPayload.content !== undefined) this.content = nextPayload.content;
          return this;
        },
      };
      sent.push({ id: msgId, payload, record });
      storedMessages.set(msgId, record);
      return record;
    },
    async delete(reason) {
      deletedReason = reason;
    },
    permissionOverwrites: {
      edits: [],
      deletes: [],
      async edit(userId, perms) { this.edits.push({ userId, perms }); },
      async delete(userId) { this.deletes.push(userId); },
    },
    messages: {
      async fetch(arg) {
        if (typeof arg === 'string') {
          const found = storedMessages.get(arg);
          if (!found) throw new Error('Unknown Message');
          return found;
        }
        // Pagination fetch returns fake messages set on channel._history
        const items = channel._history ?? [];
        return fakeCollection(items.map((m) => [m.id, m]));
      },
    },
  };
  return channel;
}

function makeFakeInteraction({ guild, channel, member, user, customId = '', values = [], modalFields = {} }) {
  const u = user ?? member.user;
  const calls = { replies: [], edits: [], updates: [], followUps: [], modals: [], deferred: false };
  const interaction = {
    guild: guild ?? null,
    guildId: guild?.id ?? null,
    channel: channel ?? null,
    channelId: channel?.id ?? null,
    member: member ?? null,
    user: u,
    customId,
    values,
    deferred: false,
    replied: false,
    calls,
    client: {
      users: {
        cache: fakeCollection([[u.id, u]]),
        async fetch(uid) {
          return guild?.members?.cache?.get(uid)?.user ?? (uid === u.id ? u : null);
        },
      },
    },
    fields: {
      getTextInputValue(key) {
        if (!Object.hasOwn(modalFields, key)) throw new Error(`Missing field ${key}`);
        return modalFields[key];
      },
    },
    inGuild: () => Boolean(guild),
    async deferReply(opts) {
      this.deferred = true;
      calls.deferred = opts ?? true;
    },
    async reply(payload) {
      this.replied = true;
      calls.replies.push(payload);
      return payload;
    },
    async editReply(payload) {
      this.replied = true;
      calls.edits.push(payload);
      return payload;
    },
    async followUp(payload) {
      calls.followUps.push(payload);
      return payload;
    },
    async update(payload) {
      this.replied = true;
      calls.updates.push(payload);
      return payload;
    },
    async showModal(modal) {
      this.replied = true;
      calls.modals.push(modal);
      return modal;
    },
  };
  return interaction;
}

try {
  await test('feature contract & slash command builder', () => {
    assert.equal(ticketsFeature.name, 'Tickets');
    assert.equal(ticketsFeature.module, 'tickets');
    assert.deepEqual(ticketsFeature.allowDMComponents, ['ticket']);
    assert.equal(typeof ticketsFeature.components.ticket, 'function');
    assert.equal(typeof ticketsFeature.register, 'function');

    const cmdJson = ticketsFeature.commands[0].data.toJSON();
    assert.equal(cmdJson.name, 'ticket');
    const subNames = cmdJson.options.map((o) => o.name);
    for (const expected of ['panel', 'close', 'claim', 'unclaim', 'add', 'remove']) {
      assert.ok(subNames.includes(expected), `missing /ticket ${expected}`);
    }
    const panelOptNames = cmdJson.options.find((o) => o.name === 'panel').options.map((o) => o.name);
    assert.ok(panelOptNames.includes('panel'), '/ticket panel supports saved panel option');
  });

  await test('serializeMessages: structure, ordering, attachments, embeds & 500 cap', () => {
    const newer = {
      id: 'm2',
      author: { id: 'u2', username: 'staff', bot: false, displayAvatarURL: () => 'https://cdn.discordapp.com/a/2.png' },
      content: 'Looking into it now',
      createdTimestamp: 1_700_000_002_000,
      attachments: fakeCollection([
        ['a1', { name: 'shot.PNG', url: 'https://cdn.discordapp.com/attachments/1/shot.PNG', contentType: 'image/png' }],
        ['a2', { name: 'logs.txt', url: 'https://cdn.discordapp.com/attachments/1/logs.txt', contentType: 'text/plain' }],
      ]),
      embeds: [{ title: 'Status', description: 'Investigating', color: 0x5865f2, fields: [{ name: 'Ticket', value: '#42', inline: true }] }],
    };
    const older = {
      id: 'm1',
      author: { id: 'u1', username: 'alice', bot: true },
      content: 'Help please',
      createdAt: new Date(1_700_000_001_000),
      attachments: [{ name: 'photo.webp', url: 'https://cdn.discordapp.com/attachments/1/photo.webp?ex=1' }],
      embeds: [],
    };

    const out = store.serializeMessages([newer, older]);
    assert.equal(out.length, 2);
    assert.equal(out[0].id, 'm1', 'sorted oldest first');
    assert.equal(out[0].bot, true);
    assert.equal(out[0].attachments[0].isImage, true, 'detects image by extension');
    assert.equal(out[1].id, 'm2');
    assert.equal(out[1].authorAvatar, 'https://cdn.discordapp.com/a/2.png');
    assert.equal(out[1].attachments[0].isImage, true);
    assert.equal(out[1].attachments[1].isImage, false);
    assert.deepEqual(out[1].embeds[0], {
      title: 'Status',
      description: 'Investigating',
      color: 0x5865f2,
      fields: [{ name: 'Ticket', value: '#42', inline: true }],
    });

    // Idempotency
    assert.deepEqual(store.serializeMessages(out), out);

    // 500 message cap
    const many = Array.from({ length: 540 }, (_, i) => ({
      id: `bulk-${i}`,
      author: { id: 'u1', username: 'alice', bot: false },
      content: `msg ${i}`,
      createdTimestamp: 1_700_000_000_000 + i * 1000,
    }));
    const capped = store.serializeMessages(many);
    assert.equal(capped.length, 500);
    assert.equal(capped[0].id, 'bulk-0');
    assert.equal(capped[499].id, 'bulk-499');
  });

  await test('formatTranscriptText: header, Q&A, rating & message lines', () => {
    const text = store.formatTranscriptText({
      id: 7,
      channelId: 'ch1',
      channelName: 'billing-alice',
      categoryName: 'Billing',
      userId: 'u1',
      username: 'alice',
      claimedBy: 'u2',
      claimedByName: 'bob',
      closedBy: 'u2',
      closedByName: 'bob',
      openedAt: 1_700_000_000_000,
      closedAt: 1_700_003_660_000,
      rating: 5,
      answers: [{ question: 'Order ID', answer: 'ORD-991' }],
      messages: [
        {
          id: 'm1',
          authorId: 'u1',
          authorName: 'alice',
          authorAvatar: null,
          bot: false,
          content: 'Double charge',
          timestamp: 1_700_000_010_000,
          attachments: [{ name: 'inv.pdf', url: 'https://cdn.example/inv.pdf', isImage: false }],
          embeds: [{ title: 'Receipt', description: '$10', color: null, fields: [] }],
        },
      ],
    });
    assert.match(text, /Channel: #billing-alice/);
    assert.match(text, /Category: Billing/);
    assert.match(text, /Opened by: alice \(u1\)/);
    assert.match(text, /Claimed by: bob \(u2\)/);
    assert.match(text, /Closed by: bob \(u2\)/);
    assert.match(text, /Duration: 1h 1m/);
    assert.match(text, /Rating: 5\/5/);
    assert.match(text, /Q: Order ID/);
    assert.match(text, /A: ORD-991/);
    assert.match(text, /\[2023-11-14T22:13:30\.000Z\] alice: Double charge \[embed: Receipt — \$10\] \[files: https:\/\/cdn\.example\/inv\.pdf\]/);
  });

  await test('ticket-store: save, list, filter, search, stats, get, delete & ratings', () => {
    const g1 = '111111111111111111';
    const g2 = '222222222222222222';

    // Insert one open ticket in g1 so stats.open reflects it
    sql('INSERT INTO tickets (channel_id, guild_id, user_id, created_at) VALUES (?, ?, ?, ?)').run('open-ch-1', g1, 'u9', Date.now());

    const t1 = store.saveTranscript({
      guildId: g1,
      channelId: 'c1',
      channelName: 'billing-alice',
      categoryName: 'Billing',
      userId: 'u1',
      username: 'alice',
      claimedBy: 's1',
      claimedByName: 'mod1',
      closedBy: 's1',
      closedByName: 'mod1',
      openedAt: 1000,
      closedAt: 5000,
      answers: [{ question: 'Order', answer: 'ORD-100' }],
      messages: [{ id: '1', authorId: 'u1', authorName: 'alice', content: 'Refund please', timestamp: 2000 }],
    });
    const t2 = store.saveTranscript({
      guildId: g1,
      channelId: 'c2',
      channelName: 'tech-bob',
      categoryName: 'Technical',
      userId: 'u2',
      username: 'bob',
      closedBy: 's1',
      closedByName: 'mod1',
      openedAt: 6000,
      closedAt: 9000,
      messages: [{ id: '2', authorId: 'u2', authorName: 'bob', content: 'App crashes on launch', timestamp: 7000 }],
    });
    const t3 = store.saveTranscript({
      guildId: g1,
      channelId: 'c3',
      channelName: 'billing-carol',
      categoryName: 'Billing',
      userId: 'u3',
      username: 'carol',
      closedBy: 's2',
      closedByName: 'mod2',
      openedAt: 10000,
      closedAt: 12000,
      messages: [],
    });
    const otherGuild = store.saveTranscript({
      guildId: g2,
      channelId: 'cx',
      channelName: 'other',
      categoryName: 'Other',
      userId: 'ux',
      username: 'xavier',
      closedBy: 'sx',
      closedByName: 'modx',
      openedAt: 1000,
      closedAt: 2000,
      messages: [],
    });

    assert.equal(typeof t1.id, 'number');
    assert.ok(t2.id > t1.id);

    // Before ratings: averageRating is null
    const initial = store.listTranscripts(g1);
    assert.equal(initial.total, 3);
    assert.equal(initial.transcripts.length, 3);
    assert.equal(initial.transcripts[0].id, t3.id, 'newest first');
    assert.equal('messages' in initial.transcripts[0], false, 'list omits messages');
    assert.equal('messages_json' in initial.transcripts[0], false, 'list omits messages_json');
    assert.deepEqual(initial.stats, {
      open: 1,
      closed: 3,
      averageRating: null,
      ratedCount: 0,
      categories: ['Billing', 'Technical'],
    });

    // Ratings: valid, wrong user, out of range
    const r1 = store.recordRating(t1.id, 'u1', 5);
    assert.deepEqual(r1, {
      id: t1.id,
      guildId: g1,
      channelName: 'billing-alice',
      categoryName: 'Billing',
      rating: 5,
      claimedBy: 's1',
    });
    store.recordRating(t2.id, 'u2', 4);
    store.recordRating(t3.id, 'u3', 4);

    assert.throws(() => store.recordRating(t1.id, 'wrong-user', 5), UserError);
    assert.throws(() => store.recordRating(t1.id, 'u1', 0), UserError);
    assert.throws(() => store.recordRating(t1.id, 'u1', 6), UserError);
    assert.throws(() => store.recordRating(t1.id, 'u1', 3.5), UserError);
    assert.throws(() => store.recordRating(999999, 'u1', 5), UserError);

    // Stats with ratings: (5 + 4 + 4) / 3 = 4.333... -> 4.3
    const withRatings = store.listTranscripts(g1);
    assert.equal(withRatings.stats.averageRating, 4.3);
    assert.equal(withRatings.stats.ratedCount, 3);

    // Category filter
    const billingOnly = store.listTranscripts(g1, { category: 'Billing' });
    assert.equal(billingOnly.total, 2);
    assert.ok(billingOnly.transcripts.every((r) => r.categoryName === 'Billing'));

    // Search q (by username, answer, message body)
    assert.equal(store.listTranscripts(g1, { q: 'ORD-100' }).total, 1);
    assert.equal(store.listTranscripts(g1, { q: 'crashes' }).total, 1);
    assert.equal(store.listTranscripts(g1, { q: 'CAROL' }).total, 1);
    assert.equal(store.listTranscripts(g1, { limit: 1, offset: 1 }).transcripts[0].id, t2.id);

    // getTranscript & guild scoping
    const full = store.getTranscript(g1, t1.id);
    assert.equal(full.messages.length, 1);
    assert.equal(full.answers[0].answer, 'ORD-100');
    assert.equal(full.rating, 5);
    assert.equal(store.getTranscript(g2, t1.id), null, 'cannot read other guild transcript');

    // getTranscriptById (for DM rating lookups)
    const meta = store.getTranscriptById(t1.id);
    assert.equal(meta.guildId, g1);
    assert.equal(meta.rating, 5);
    assert.equal('messages' in meta, false);

    // deleteTranscript
    assert.throws(() => store.deleteTranscript(g2, t1.id), UserError);
    assert.deepEqual(store.deleteTranscript(g1, t3.id), { deleted: true });
    assert.throws(() => store.deleteTranscript(g1, t3.id), UserError);
    assert.equal(store.getTranscript(g1, t3.id), null);
    assert.ok(store.getTranscript(g2, otherGuild.id), 'other guild untouched');
  });

  await test('ticket-store: 200-row pruning per guild', () => {
    assert.equal(store.MAX_TRANSCRIPTS_PER_GUILD, 200);
    const pruneGuild = '333333333333333333';
    const safeGuild = '444444444444444444';
    const safeRow = store.saveTranscript({
      guildId: safeGuild,
      channelId: 'safe-1',
      channelName: 'safe-1',
      userId: 'u1',
      username: 'u1',
      closedBy: 's1',
      closedByName: 's1',
      openedAt: 1000,
      closedAt: 2000,
      messages: [],
    });

    const ids = [];
    for (let i = 0; i < 205; i += 1) {
      const rec = store.saveTranscript({
        guildId: pruneGuild,
        channelId: `c-${i}`,
        channelName: `ticket-${i}`,
        userId: 'u1',
        username: 'alice',
        closedBy: 's1',
        closedByName: 'staff',
        openedAt: 1000 + i,
        closedAt: 2000 + i,
        messages: [],
      });
      ids.push(rec.id);
    }

    const listed = store.listTranscripts(pruneGuild, { limit: 200 });
    assert.equal(listed.total, 200);
    assert.equal(listed.stats.closed, 200);
    assert.equal(store.getTranscript(pruneGuild, ids[0]), null, 'oldest row pruned');
    assert.equal(store.getTranscript(pruneGuild, ids[4]), null, '5th oldest row pruned');
    assert.ok(store.getTranscript(pruneGuild, ids[5]), '6th row kept');
    assert.ok(store.getTranscript(pruneGuild, ids[204]), 'newest row kept');
    assert.ok(store.getTranscript(safeGuild, safeRow.id), 'other guild unaffected by pruning');
  });

  await test('buildPanelPayload & publishTicketPanel: buttons, select & validation', async () => {
    const guild = makeFakeGuild('555555555555555555');
    const panelCh = makeFakeTextChannel('555555555555555556', 'support', guild);
    guild.channels.cache.set(panelCh.id, panelCh);

    // Validation errors
    assert.throws(() => ticketsMod.buildPanelPayload(guild.id, { title: 'Help', types: [] }, 0), UserError);
    assert.throws(() => ticketsMod.buildPanelPayload(guild.id, { title: 'Help', types: [{ label: '   ' }] }, 0), UserError);
    await assert.rejects(
      ticketsMod.publishTicketPanel(guild, { channel: null, title: 'Help', types: [{ label: 'Support' }] }, 0),
      UserError,
    );
    await assert.rejects(
      ticketsMod.publishTicketPanel(guild, { channel: panelCh.id, title: 'Help', types: [] }, 0),
      UserError,
    );

    // Buttons style
    const btnPanel = {
      channel: panelCh.id,
      title: 'Support Desk',
      description: 'Choose a category',
      style: 'buttons',
      types: [
        { label: 'General', description: 'General questions', emoji: '💬', buttonStyle: 'primary' },
        { label: 'Billing', description: 'Invoices & refunds', emoji: '💳', buttonStyle: 'success' },
        { label: 'Report', emoji: '🚨', buttonStyle: 'danger' },
        { label: 'Other', buttonStyle: 'secondary' },
      ],
    };
    const btnPayload = ticketsMod.buildPanelPayload(guild.id, btnPanel, 2);
    const btnRow = btnPayload.components[0].toJSON();
    assert.equal(btnRow.components.length, 4);
    assert.equal(btnRow.components[0].custom_id, 'ticket:open:2:0');
    assert.equal(btnRow.components[0].style, ButtonStyle.Primary);
    assert.equal(btnRow.components[1].custom_id, 'ticket:open:2:1');
    assert.equal(btnRow.components[1].style, ButtonStyle.Success);
    assert.equal(btnRow.components[2].style, ButtonStyle.Danger);
    assert.equal(btnRow.components[3].style, ButtonStyle.Secondary);

    // Select dropdown style
    const selPanel = {
      channel: panelCh.id,
      title: 'Help Menu',
      description: 'Pick one below',
      style: 'select',
      types: [
        { label: 'Bug Report', description: 'Report an issue', emoji: '🐛' },
        { label: 'Partnership', description: 'Work with us' },
      ],
    };
    const selPayload = ticketsMod.buildPanelPayload(guild.id, selPanel, 1);
    const selRow = selPayload.components[0].toJSON();
    assert.equal(selRow.components.length, 1);
    assert.equal(selRow.components[0].type, ComponentType.StringSelect);
    assert.equal(selRow.components[0].custom_id, 'ticket:select:1');
    assert.equal(selRow.components[0].options.length, 2);
    assert.equal(selRow.components[0].options[0].value, '0');
    assert.equal(selRow.components[0].options[0].description, 'Report an issue');
    assert.equal(selRow.components[1], undefined);

    // publishTicketPanel: send fresh -> edit existing -> fallback fresh when deleted
    const firstId = await ticketsMod.publishTicketPanel(guild, btnPanel, 0);
    assert.equal(panelCh.sent.length, 1);

    const editedId = await ticketsMod.publishTicketPanel(guild, { ...btnPanel, messageId: firstId, title: 'Updated Desk' }, 0);
    assert.equal(editedId, firstId, 'edits existing panel in place');
    assert.equal(panelCh.storedMessages.get(firstId).edits.length, 1);

    panelCh.storedMessages.delete(firstId);
    const freshId = await ticketsMod.publishTicketPanel(guild, { ...btnPanel, messageId: firstId }, 0);
    assert.notEqual(freshId, firstId, 'falls back to posting fresh if deleted');
    assert.equal(panelCh.sent.length, 2);
  });

  await test('buildIntakeModal: short & paragraph inputs and validation', () => {
    assert.throws(() => ticketsMod.buildIntakeModal(0, 0, { label: 'Support', questions: [] }), UserError);

    const modal = ticketsMod.buildIntakeModal(1, 2, {
      label: 'Bug Report',
      questions: [
        { label: 'Short summary', placeholder: 'e.g. Crash on login', required: true, long: false },
        { label: 'Steps to reproduce', placeholder: '1. Open app...', required: false, long: true },
      ],
    });
    const json = modal.toJSON();
    assert.equal(json.custom_id, 'ticket:modal:1:2');
    assert.ok(json.title.length <= 45);
    assert.equal(json.components.length, 2);
    assert.equal(json.components[0].components[0].custom_id, 'q:0');
    assert.equal(json.components[0].components[0].style, TextInputStyle.Short);
    assert.equal(json.components[0].components[0].required, true);
    assert.equal(json.components[0].components[0].placeholder, 'e.g. Crash on login');
    assert.equal(json.components[1].components[0].custom_id, 'q:1');
    assert.equal(json.components[1].components[0].style, TextInputStyle.Paragraph);
    assert.equal(json.components[1].components[0].required, false);
  });

  await test('e2e: intake modal -> open -> claim/claimLock/unclaim -> close -> transcript & DM rating', async () => {
    const guildId = '666666666666666661';
    const guild = makeFakeGuild(guildId);
    const defaultCat = { id: '666666666666666662', type: ChannelType.GuildCategory, name: 'Default Tickets' };
    const billingCat = { id: '666666666666666663', type: ChannelType.GuildCategory, name: 'Billing Tickets' };
    const logCh = makeFakeTextChannel('666666666666666664', 'ticket-logs', guild);
    guild.channels.cache.set(defaultCat.id, defaultCat);
    guild.channels.cache.set(billingCat.id, billingCat);
    guild.channels.cache.set(logCh.id, logCh);

    const supportRoleId = '666666666666666670';
    const billingRoleId = '666666666666666671';
    guild.roles.cache.set(supportRoleId, { id: supportRoleId, name: 'Support' });
    guild.roles.cache.set(billingRoleId, { id: billingRoleId, name: 'Billing Team' });

    const opener = makeFakeMember({ id: '700000000000000001', username: 'alice_dev', guild });
    const billingStaff = makeFakeMember({ id: '700000000000000002', username: 'staff_bill', guild, roleIds: [billingRoleId] });
    const otherStaff = makeFakeMember({ id: '700000000000000003', username: 'staff_gen', guild, roleIds: [supportRoleId] });
    const adminStaff = makeFakeMember({ id: '700000000000000004', username: 'admin_mgr', guild, manageChannels: true });
    const randomUser = makeFakeMember({ id: '700000000000000005', username: 'outsider', guild });

    for (const m of [opener, billingStaff, otherStaff, adminStaff, randomUser]) {
      guild.members.cache.set(m.id, m);
    }

    patchGuild(guildId, {
      tickets: {
        category: defaultCat.id,
        supportRoles: [supportRoleId],
        logChannel: logCh.id,
        limit: 1,
        ratings: true,
        claimLock: true,
        panels: [
          {
            channel: logCh.id,
            title: 'Help Desk',
            description: 'Pick a category',
            style: 'select',
            types: [
              {
                label: 'Billing',
                description: 'Payments & invoices',
                emoji: '💳',
                buttonStyle: 'success',
                category: billingCat.id,
                supportRoles: [billingRoleId],
                message: 'Welcome to Billing, {user}!',
                questions: [
                  { label: 'Order ID', placeholder: 'ORD-123', required: true, long: false },
                  { label: 'Issue details', placeholder: 'Describe it', required: true, long: true },
                ],
              },
            ],
          },
        ],
      },
    });

    // 1. Clicking select option with questions shows intake modal
    const selectIx = makeFakeInteraction({ guild, channel: logCh, member: opener, customId: 'ticket:select:0', values: ['0'] });
    await ticketsFeature.components.ticket(selectIx, ['select', '0']);
    assert.equal(selectIx.calls.modals.length, 1);
    assert.equal(selectIx.calls.modals[0].toJSON().custom_id, 'ticket:modal:0:0');

    // 2. Submitting modal creates private ticket channel with category overrides + Q&A embed
    const modalIx = makeFakeInteraction({
      guild,
      channel: logCh,
      member: opener,
      customId: 'ticket:modal:0:0',
      modalFields: { 'q:0': 'ORD-777', 'q:1': 'Charged twice for Melon Pro' },
    });
    await ticketsFeature.components.ticket(modalIx, ['modal', '0', '0']);

    const ticketRow = sql('SELECT * FROM tickets WHERE guild_id = ? AND user_id = ?').get(guildId, opener.id);
    assert.ok(ticketRow, 'ticket inserted in DB');
    assert.equal(ticketRow.category_name, 'Billing');
    assert.ok(ticketRow.panel_message_id, 'opening message ID saved');
    assert.deepEqual(JSON.parse(ticketRow.answers_json), [
      { question: 'Order ID', answer: 'ORD-777' },
      { question: 'Issue details', answer: 'Charged twice for Melon Pro' },
    ]);

    const ticketCh = guild.channels.cache.get(ticketRow.channel_id);
    assert.equal(ticketCh.name, 'billing-alice-dev');
    assert.equal(ticketCh.createOpts.parent, billingCat.id, 'uses category override');
    const openingEmbed = ticketCh.sent[0].payload.embeds[0].toJSON();
    assert.match(openingEmbed.title, /Billing ticket/);
    assert.match(openingEmbed.description, /Welcome to Billing/);
    assert.equal(openingEmbed.fields.find((f) => f.name === 'Status').value, 'Unclaimed');
    assert.equal(openingEmbed.fields.find((f) => f.name === 'Order ID').value, 'ORD-777');
    assert.equal(ticketCh.sent[0].payload.components[0].toJSON().components[0].custom_id, 'ticket:claim');

    // 3. Open ticket limit enforced
    const limitIx = makeFakeInteraction({ guild, channel: logCh, member: opener, customId: 'ticket:open' });
    await assert.rejects(ticketsFeature.components.ticket(limitIx, ['open']), UserError);

    // 4. Non-staff cannot claim
    const badClaimIx = makeFakeInteraction({ guild, channel: ticketCh, member: randomUser, customId: 'ticket:claim' });
    await assert.rejects(ticketsFeature.components.ticket(badClaimIx, ['claim']), UserError);

    // 5. Category-specific support role staff claims ticket -> updates DB & edits opening message
    const claimIx = makeFakeInteraction({ guild, channel: ticketCh, member: billingStaff, customId: 'ticket:claim' });
    await ticketsFeature.components.ticket(claimIx, ['claim']);
    assert.equal(sql('SELECT claimed_by FROM tickets WHERE channel_id = ?').get(ticketCh.id).claimed_by, billingStaff.id);
    const openingRecord = ticketCh.storedMessages.get(ticketRow.panel_message_id);
    assert.equal(openingRecord.edits.length, 1);
    const claimedEmbed = openingRecord.embeds[0].toJSON();
    assert.equal(claimedEmbed.fields.find((f) => f.name === 'Claimed by').value, `<@${billingStaff.id}>`);
    assert.equal(openingRecord.components[0].toJSON().components[0].custom_id, 'ticket:unclaim');

    // 6. claimLock=true blocks another regular staff member from reclaiming or unclaiming
    const hijackClaimIx = makeFakeInteraction({ guild, channel: ticketCh, member: otherStaff, customId: 'ticket:claim' });
    await assert.rejects(ticketsFeature.components.ticket(hijackClaimIx, ['claim']), UserError);
    const hijackUnclaimIx = makeFakeInteraction({ guild, channel: ticketCh, member: otherStaff, customId: 'ticket:unclaim' });
    await assert.rejects(ticketsFeature.components.ticket(hijackUnclaimIx, ['unclaim']), UserError);

    // 7. ManageChannels staff CAN override claimLock to unclaim, then billingStaff reclaims
    const adminUnclaimIx = makeFakeInteraction({ guild, channel: ticketCh, member: adminStaff, customId: 'ticket:unclaim' });
    await ticketsFeature.components.ticket(adminUnclaimIx, ['unclaim']);
    assert.equal(sql('SELECT claimed_by FROM tickets WHERE channel_id = ?').get(ticketCh.id).claimed_by, null);
    assert.equal(openingRecord.embeds[0].toJSON().fields.find((f) => f.name === 'Status').value, 'Unclaimed');
    assert.equal(openingRecord.components[0].toJSON().components[0].custom_id, 'ticket:claim');

    // Reclaim so transcript records claimedBy
    const reclaimIx = makeFakeInteraction({ guild, channel: ticketCh, member: billingStaff, customId: 'ticket:claim' });
    await ticketsFeature.components.ticket(reclaimIx, ['claim']);

    // 8. Close ticket -> saves transcript, logs with View transcript button, DMs rating prompt
    ticketCh._history = [
      { id: 'msg-2', author: billingStaff.user, content: 'Refund processed!', createdTimestamp: Date.now() + 2000, attachments: [], embeds: [] },
      { id: 'msg-1', author: opener.user, content: 'Please check ORD-777', createdTimestamp: Date.now() + 1000, attachments: [], embeds: [] },
    ];

    const prevDash = process.env.DASHBOARD_URL;
    process.env.DASHBOARD_URL = 'https://panel.melon.test/';
    try {
      const confirmIx = makeFakeInteraction({ guild, channel: ticketCh, member: billingStaff, customId: 'ticket:confirm' });
      await ticketsFeature.components.ticket(confirmIx, ['confirm']);
    } finally {
      if (prevDash === undefined) delete process.env.DASHBOARD_URL;
      else process.env.DASHBOARD_URL = prevDash;
    }

    assert.equal(sql('SELECT * FROM tickets WHERE channel_id = ?').get(ticketCh.id), undefined, 'active ticket removed');

    const listed = store.listTranscripts(guildId);
    assert.equal(listed.total, 1);
    const savedId = listed.transcripts[0].id;
    const savedFull = store.getTranscript(guildId, savedId);
    assert.equal(savedFull.categoryName, 'Billing');
    assert.equal(savedFull.claimedBy, billingStaff.id);
    assert.equal(savedFull.claimedByName, 'staff_bill');
    assert.equal(savedFull.messages.length, 2);
    assert.equal(savedFull.messages[0].id, 'msg-1', 'oldest message first');

    // Log channel received summary + .txt attachment + View transcript link button
    assert.equal(logCh.sent.length, 1);
    const logPayload = logCh.sent[0].payload;
    assert.equal(logPayload.files.length, 1);
    assert.equal(logPayload.files[0].name, 'billing-alice-dev.txt');
    const linkBtn = logPayload.components[0].toJSON().components[0];
    assert.equal(linkBtn.style, ButtonStyle.Link);
    assert.equal(linkBtn.label, 'View transcript');
    assert.equal(linkBtn.url, `https://panel.melon.test/servers/${guildId}/tickets?transcript=${savedId}`);

    // Opener received DM rating prompt with 5 buttons
    assert.equal(opener.dmSent.length, 1);
    const rateButtons = opener.dmSent[0].components[0].toJSON().components;
    assert.equal(rateButtons.length, 5);
    assert.equal(rateButtons[0].custom_id, `ticket:rate:${savedId}:1`);
    assert.equal(rateButtons[0].label, '⭐ 1');
    assert.equal(rateButtons[4].custom_id, `ticket:rate:${savedId}:5`);
    assert.equal(rateButtons[4].label, '⭐ 5');

    // 9. DM rating click (no guild / guildId === null!) records rating and updates DM
    const dmRateIx = makeFakeInteraction({
      guild: null,
      channel: null,
      member: null,
      user: opener.user,
      customId: `ticket:rate:${savedId}:5`,
    });
    await ticketsFeature.components.ticket(dmRateIx, ['rate', String(savedId), '5']);
    assert.equal(dmRateIx.calls.updates.length, 1);
    assert.deepEqual(dmRateIx.calls.updates[0].components, [], 'rating buttons removed');
    assert.match(dmRateIx.calls.updates[0].embeds[0].toJSON().description, /5\/5/);
    assert.equal(store.getTranscript(guildId, savedId).rating, 5);

    // Wrong user clicking rating button in DM gets rejected
    const badDmRateIx = makeFakeInteraction({
      guild: null,
      channel: null,
      member: null,
      user: randomUser.user,
      customId: `ticket:rate:${savedId}:1`,
    });
    await assert.rejects(ticketsFeature.components.ticket(badDmRateIx, ['rate', String(savedId), '1']), UserError);
  });

  await test('e2e: legacy ticket:open & close without logChannel and with closed DMs', async () => {
    const guildId = '888888888888888881';
    const guild = makeFakeGuild(guildId);
    const lobbyCh = makeFakeTextChannel('888888888888888882', 'lobby', guild);
    guild.channels.cache.set(lobbyCh.id, lobbyCh);

    const opener = makeFakeMember({ id: '800000000000000001', username: 'closed_dm_user', guild, dmFails: true });
    guild.members.cache.set(opener.id, opener);

    patchGuild(guildId, { tickets: { logChannel: null, ratings: true, claimLock: false } });

    const openIx = makeFakeInteraction({ guild, channel: lobbyCh, member: opener, customId: 'ticket:open' });
    await ticketsFeature.components.ticket(openIx, ['open']);

    const row = sql('SELECT * FROM tickets WHERE guild_id = ? AND user_id = ?').get(guildId, opener.id);
    assert.ok(row);
    assert.equal(row.category_name, null);
    const ch = guild.channels.cache.get(row.channel_id);
    assert.equal(ch.name, 'ticket-closed-dm-user');

    // Close without logChannel and with failing DMs -> still saves transcript cleanly without throwing
    const closeIx = makeFakeInteraction({ guild, channel: ch, member: opener, customId: 'ticket:confirm' });
    await ticketsFeature.components.ticket(closeIx, ['confirm']);

    const { transcripts, total } = store.listTranscripts(guildId);
    assert.equal(total, 1);
    assert.equal(transcripts[0].channelName, 'ticket-closed-dm-user');
    assert.equal(transcripts[0].categoryName, null);
  });
} finally {
  closeDatabase();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(process.exitCode ? 'Some Tickets v2 tests failed.' : `All ${passed} Tickets v2 tests passed.`);
