// Every dashboard page: the settings form and the live Discord preview beside it.
// Previews use the bot's real message formats (see src/features/*) with the draft settings.
import {
  ago, alert, button, channelOptions, color, count, dcEmpty, discord, duration, emoji, fid, fill, group, h,
  icon, message, multi, number, pickEmoji, roleOptions, segmented, select, text, toggle, words,
} from '/ui.js';

export const GROUPS = ['Server', 'Safety', 'Community', 'Tools'];

export const MODULE_INFO = {
  moderation: ['gavel', 'Ban, kick, time out and warn members. Every action gets a numbered case.'],
  automod: ['shield-alert', 'Removes invites, links, banned words, mass mentions, caps and spam.'],
  logging: ['scroll-text', 'Posts deleted and edited messages, joins, leaves, role changes and bans to a channel.'],
  welcome: ['hand', 'Greets new members, gives join roles and says goodbye.'],
  leveling: ['chevrons-up', 'Members earn XP by chatting and unlock reward roles.'],
  music: ['music', 'Plays music in voice channels. Needs a Lavalink server.'],
  tickets: ['ticket', 'Members open private support channels with a button.'],
  giveaways: ['gift', 'Giveaways members enter with a button. Start one with /giveaway start.'],
  tempvoice: ['mic', 'Joining a lobby channel creates a voice room the member controls.'],
  autoresponder: ['message-square-text', 'Replies automatically when a message matches a trigger.'],
  rolemenus: ['mouse-pointer-click', 'Messages with buttons that give and remove roles.'],
  suggestions: ['lightbulb', 'Members post ideas with /suggest and vote on them.'],
  stickies: ['pin', 'Keeps a message at the bottom of a channel. Set one with /sticky create.'],
  fun: ['dices', '8ball, coinflip, roll, rock paper scissors and choose.'],
};

const TONES = [
  ['primary', 'Main', 'Most embeds'],
  ['success', 'Success', 'Confirmations, joins and unbans'],
  ['error', 'Error', 'Errors, bans, kicks and deleted messages'],
  ['warning', 'Warning', 'Warnings, timeouts and automod'],
  ['info', 'Info', 'Information'],
];

const ACTIONS = {
  ban: ['Ban', 'error'], unban: ['Unban', 'success'], kick: ['Kick', 'error'],
  timeout: ['Timeout', 'warning'], untimeout: ['Timeout removed', 'success'], warn: ['Warning', 'warning'],
};

// ---- Preview helpers ------------------------------------------------------------------------

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const member = (ctx, props) => message({ author: ctx.member, names: ctx.names, ...props });
const note = (ctx, slot, words_, tone = 'primary') => ({ color: ctx.color(tone), text: `${ctx.e(slot)} ${words_}` });
const where = (ctx, channelId, missing) => (channelId ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` } : { icon: 'triangle-alert', text: missing });
const me = (ctx) => `<@${ctx.me.user.id}>`;
const bar = (position, total, size = 14) => {
  const filled = Math.min(size - 1, Math.round((position / total) * (size - 1)));
  return `${'▬'.repeat(filled)}●${'▬'.repeat(size - 1 - filled)}`;
};

// What `messagePayload` in src/features/welcome.js sends for a template.
function templateMessage(ctx, template, asEmbed) {
  const filled = fill(template, ctx.vars);
  if (!asEmbed) return { content: filled };
  return { content: template.includes('{user}') ? me(ctx) : null, embeds: [{ color: ctx.color('primary'), text: filled, thumbnail: ctx.member.avatar }] };
}

// ---- Shared groups --------------------------------------------------------------------------

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  return alert('warn', 'power', `${ctx.me.modules[key].label} is off in this server. Switch it on next to the page title to use it.`);
}

export function colorsGroup(ctx, base, fallback) {
  return group('Colors', 'The stripe down the side of each embed. Empty fields use the default shown.',
    TONES.map(([tone, label, hint]) => color(ctx, `${base}.${tone}`, label, hint, fallback(tone))));
}

export function emojiGroup(ctx, base, { fallback, serverEmojis, appEmojis, intro }) {
  const { slots } = ctx.me;
  const groups = [...new Set(Object.values(slots).map((s) => s.group))];
  const current = groups.includes(ctx.ui.emojiTab) ? ctx.ui.emojiTab : groups[0];
  const show = (name) => {
    ctx.ui.emojiTab = name;
    ctx.refresh({ focus: `tab-${name}` });
  };
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Emoji groups',
    onkeydown: (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (step) show(groups[(groups.indexOf(current) + step + groups.length) % groups.length]);
    } },
  groups.map((name) => h('button', { type: 'button', role: 'tab', class: 'tab', id: `tab-${name}`, 'aria-selected': String(name === current), 'aria-controls': 'slot-panel', tabindex: name === current ? '0' : '-1', onclick: () => show(name) }, name)));
  const panel = h('div', { class: 'slots', id: 'slot-panel', role: 'tabpanel', 'aria-labelledby': `tab-${current}` },
    Object.entries(slots).filter(([, s]) => s.group === current).map(([key, s]) => {
      const path = `${base}.${key}`;
      const own = ctx.get(path);
      const id = fid(path);
      ctx.label(path, `${s.label} emoji`);
      return h('button', { type: 'button', class: 'slot', id, 'aria-label': `${s.label}: ${own ? 'custom emoji' : 'default emoji'}. Change it`,
        onclick: (e) => pickEmoji(e.currentTarget, { title: `${s.label} emoji`, serverEmojis, appEmojis, onPick: (code) => ctx.set(path, code, { refresh: true, focus: id }) }) },
      emoji(own || fallback(key)),
      h('span', { class: 'slot-text' }, h('span', { class: 'slot-label' }, s.label), h('span', { class: `slot-state${own ? ' custom' : ''}` }, own ? 'Custom' : 'Default')));
    }));
  return group('Emojis', intro, tabs, panel);
}

// Group checkboxes for picking which part of the emoji pack to upload.
function packPicker(ctx, chosen) {
  const { slots } = ctx.me;
  const groups = [...new Set(Object.values(slots).map((s) => s.group))];
  return h('div', { class: 'checks', role: 'group', 'aria-label': 'Emoji groups' }, groups.map((name) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', id: `pack-${name}`, checked: chosen.has(name), onchange: (e) => {
      if (e.target.checked) chosen.add(name);
      else chosen.delete(name);
      ctx.refresh({ focus: `pack-${name}` });
    } }),
    h('span', null, name), h('span', { class: 'check-count' }, String(Object.values(slots).filter((s) => s.group === name).length)))));
}
const packKeys = (ctx, chosen) => Object.entries(ctx.me.slots).filter(([, s]) => chosen.has(s.group)).map(([key]) => key);
const plural = (n, word) => `${number(n)} ${word}${n === 1 ? '' : 's'}`;

function importGroup(ctx) {
  const { data } = ctx;
  const chosen = (ctx.ui.packGroups ??= new Set(['Status']));
  const keys = packKeys(ctx, chosen);
  const limit = [50, 100, 150, 250][data.guild.premiumTier] ?? 50;
  const statics = data.emojis.filter((e) => !e.code.startsWith('<a:'));
  const replacing = keys.filter((key) => statics.some((e) => e.name === `ui_${key}`)).length;
  const free = limit - statics.length;
  let blocked = null;
  if (!data.botPermissions.manageExpressions) blocked = 'The bot needs the Manage Expressions permission to upload emojis.';
  else if (ctx.dirty()) blocked = 'Save or reset your changes first. The pack is drawn in your saved colors.';
  else if (keys.length - replacing > free) blocked = `That needs ${keys.length - replacing} free emoji slots and this server has ${free}.`;
  const run = async (e) => {
    e.currentTarget.disabled = true;
    ctx.toast(`Drawing and uploading ${plural(keys.length, 'emoji')}. This can take a minute.`, 'info', 'loader-circle');
    try {
      const res = await ctx.post('/emojis/import', { slots: keys });
      data.emojis = res.emojis;
      ctx.applySaved(res.settings);
      if (res.error) ctx.toast(`Imported ${res.imported} of ${keys.length}, then Discord refused one: ${res.error}`, 'error');
      else ctx.toast(`Imported ${plural(res.imported, 'emoji')}. The bot uses them in this server now.`, 'success');
    } catch (error) {
      ctx.toast(error.message, 'error');
      ctx.refresh();
    }
  };
  return group('Emoji pack', `Draws the bot's icon set in this server's colors and uploads it as server emojis named ui_…, then uses them here. Importing again replaces the old copies. ${free} of ${limit} emoji slots are free.`,
    h('div', { class: 'field field-stacked' },
      packPicker(ctx, chosen),
      h('div', { class: 'action-row' },
        button(`Import ${plural(keys.length, 'emoji')}`, { kind: 'primary', icon: 'wand-sparkles', disabled: !keys.length || Boolean(blocked), onclick: run }),
        blocked && h('p', { class: 'field-hint' }, blocked))));
}

function themePreview(ctx) {
  return [
    bot(ctx, { embeds: [note(ctx, 'success', 'Your suggestion was posted in #suggestions.', 'success')] }),
    bot(ctx, { embeds: [{ color: ctx.color('error'), title: `${ctx.e('ban')} Case #42 · Ban`, footer: 'User ID 400000000000000042', fields: [
      { name: 'User', value: '@spammer (spammer)', inline: true }, { name: 'Moderator', value: me(ctx), inline: true }, { name: 'Reason', value: 'Posting scam links' }] }] }),
    bot(ctx, { content: '@new_member', embeds: [note(ctx, 'automod', 'Invite links are not allowed here.', 'warning')] }),
    bot(ctx, { embeds: [{ color: ctx.color('primary'), title: `${ctx.e('music')} Now playing`, text: `**[Night Drive](https://example.com)**\nSynthwave Radio\n\n\`1:24\` ${bar(84, 225)} \`3:45\`` }],
      buttons: [['pause'], ['skip'], ['stop', 'danger'], ['loop'], ['shuffle']].map(([slot, style]) => ({ emoji: ctx.e(slot), style })) }),
    bot(ctx, { embeds: [note(ctx, 'error', 'You need the Manage Server permission for that.', 'error')] }),
  ];
}

// ---- Cases and leaderboard ------------------------------------------------------------------

export function casesTable(cases) {
  if (!cases.length) return h('p', { class: 'empty' }, 'No cases yet. They appear here when a moderator uses /ban, /kick, /timeout or /warn.');
  return h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
    h('thead', null, h('tr', null, ['Case', 'Action', 'Member', 'Moderator', 'Reason', 'When'].map((name, i) => h('th', { scope: 'col', class: i === 0 ? 'num' : null }, name)))),
    h('tbody', null, cases.map((c) => {
      const [label, tone] = ACTIONS[c.action] ?? [c.action, 'muted'];
      return h('tr', { class: c.active ? null : 'revoked' },
        h('td', { class: 'num' }, `#${c.id}`),
        h('td', { class: 'nowrap' }, h('span', { class: `badge badge-${tone}` }, label), !c.active && h('span', { class: 'revoked-tag' }, 'Revoked')),
        h('td', null, c.user),
        h('td', null, c.moderator),
        h('td', { class: 'case-reason' }, c.reason || 'No reason given', c.duration && h('span', { class: 'muted' }, ` · ${duration(c.duration)}`)),
        h('td', { class: 'nowrap muted', title: new Date(c.createdAt).toLocaleString() }, ago(c.createdAt)));
    }))));
}

function loader(ctx, title, intro, load) {
  const body = h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), 'Loading…');
  const section = h('section', { class: 'block' }, h('header', { class: 'block-head' }, h('h2', { class: 'pixel' }, title), intro && h('p', { class: 'group-intro' }, intro)), body);
  load(ctx).then((node) => body.replaceWith(node), (error) => body.replaceWith(alert('error', 'triangle-alert', error.message)));
  return section;
}

function leaderboard(ctx) {
  let page = 1;
  const rows = h('tbody');
  const more = button('Show more', { small: true });
  const add = (list) => {
    for (const r of list) {
      rows.append(h('tr', null,
        h('td', { class: 'num' }, `#${r.rank}`),
        h('td', null, h('span', { class: 'who' }, h('img', { class: 'avatar-sm', src: r.avatarUrl ?? 'https://cdn.discordapp.com/embed/avatars/0.png', alt: '', loading: 'lazy' }), r.name)),
        h('td', { class: 'num' }, number(r.level)),
        h('td', { class: 'num' }, number(r.xp))));
    }
    more.hidden = list.length < 25;
  };
  more.addEventListener('click', async () => {
    more.disabled = true;
    try {
      page += 1;
      add(await ctx.fetch(`/leaderboard?page=${page}`));
    } catch (error) {
      ctx.toast(error.message, 'error');
    }
    more.disabled = false;
  });
  return loader(ctx, 'Leaderboard', null, async () => {
    const first = await ctx.fetch('/leaderboard?page=1');
    if (!first.length) return h('p', { class: 'empty' }, 'Nobody has earned XP yet. Members earn it by chatting.');
    add(first);
    return h('div', null, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', { scope: 'col', class: 'num' }, 'Rank'), h('th', { scope: 'col' }, 'Member'), h('th', { scope: 'col', class: 'num' }, 'Level'), h('th', { scope: 'col', class: 'num' }, 'XP'))),
      rows)), h('div', { class: 'action-row' }, more));
  });
}

// ---- Server pages ---------------------------------------------------------------------------

const fact = (label, value) => h('div', null, h('dt', null, label), h('dd', { class: 'mono' }, value));

const overview = {
  key: 'overview', label: 'Overview', icon: 'layout-dashboard', group: 'Server',
  render(ctx) {
    const { guild, stats, botPermissions: p, settings } = ctx.data;
    const perms = [
      [p.moderate, 'Ban, kick and time out members', 'For moderation commands and automod timeouts.'],
      [p.manageRoles, 'Manage roles', 'For join roles, level rewards and role menus.'],
      [p.manageChannels, 'Manage channels', 'For tickets, temporary voice rooms, /lock and /slowmode.'],
      [p.manageExpressions, 'Manage expressions', 'For the emoji pack and /emoji add.'],
    ];
    const missing = perms.filter(([has]) => !has).length;
    return [
      h('dl', { class: 'facts' },
        fact('Members', number(guild.memberCount)),
        fact('Cases', number(stats.cases)),
        fact('Members with XP', number(stats.ranked)),
        fact('Open tickets', number(stats.tickets)),
        fact('Running giveaways', number(stats.giveaways))),
      h('div', { class: 'overview-grid' },
        group('Permissions', missing ? `The bot is missing ${plural(missing, 'permission')}. Give its role ${missing === 1 ? 'it' : 'them'} in Server Settings › Roles.` : 'The bot has every permission it needs.',
          perms.map(([has, name, why]) => h('div', { class: 'check-row' },
            h('span', { class: has ? 'check-ok' : 'check-missing' }, icon(has ? 'check' : 'triangle-alert')),
            h('div', null, h('p', { class: 'check-name' }, name, h('span', { class: 'check-state' }, has ? 'Allowed' : 'Missing')), h('p', { class: 'field-hint' }, why))))),
        group('Modules', null, h('ul', { class: 'module-list' }, Object.entries(ctx.me.modules).map(([key, m]) => {
          const on = settings.modules[key];
          return h('li', null, h('a', { class: 'module-link', href: ctx.href(SECTION_KEYS.has(key) ? key : 'modules') },
            icon(MODULE_INFO[key][0]), h('span', null, m.label), h('span', { class: `state ${on ? 'state-on' : 'state-off'}` }, on ? 'On' : 'Off')));
        })))),
      loader(ctx, 'Latest cases', null, async () => {
        const cases = await ctx.fetch('/cases');
        return h('div', null, casesTable(cases.slice(0, 8)), cases.length > 8 && h('p', { class: 'more-link' }, h('a', { href: ctx.href('moderation') }, `All ${cases.length} recent cases`)));
      }),
    ];
  },
};

const appearance = {
  key: 'appearance', label: 'Appearance', icon: 'palette', group: 'Server',
  intro: 'The colors and emojis the bot uses in this server. Anything left on default follows the bot-wide settings.',
  form: (ctx) => [
    colorsGroup(ctx, 'appearance.colors', (tone) => ctx.me.botPalette[tone]),
    emojiGroup(ctx, 'appearance.emojis', {
      fallback: (key) => ctx.me.botEmojis[key],
      serverEmojis: ctx.data.emojis,
      appEmojis: ctx.me.appEmojis,
      intro: 'Pick any emoji from this server or the bot, or paste one. Bots can use emojis from servers they are in.',
    }),
    importGroup(ctx),
  ],
  preview: (ctx) => themePreview(ctx),
};

const modules = {
  key: 'modules', label: 'Modules', icon: 'sliders-horizontal', group: 'Server',
  intro: 'Switch whole features on or off for this server. Commands of a module that is off tell members it is turned off.',
  form: (ctx) => group(null, null, Object.entries(ctx.me.modules).map(([key, m]) => {
    const path = `modules.${key}`;
    const id = ctx.label(path, m.label);
    return h('div', { class: 'field module-row' },
      h('span', { class: 'module-icon' }, icon(MODULE_INFO[key][0])),
      h('div', { class: 'field-text' }, h('label', { class: 'field-label', for: id }, m.label), h('p', { class: 'field-hint', id: `${id}-hint` }, MODULE_INFO[key][1])),
      h('div', { class: 'field-control field-inline' },
        SECTION_KEYS.has(key) && h('a', { class: 'btn btn-ghost btn-small', href: ctx.href(key) }, 'Settings'),
        h('input', { type: 'checkbox', role: 'switch', class: 'switch', id, checked: ctx.get(path), 'aria-describedby': `${id}-hint`, onchange: (e) => ctx.set(path, e.target.checked) })));
  })),
};

const moderation = {
  key: 'moderation', module: 'moderation', label: 'Moderation', icon: 'gavel', group: 'Safety',
  intro: 'Moderators use /ban, /kick, /timeout, /warn, /purge, /lock and /slowmode. Every punishment gets a numbered case.',
  form: (ctx) => [moduleOff(ctx, 'moderation'), group(null, null,
    toggle(ctx, 'moderation.dmOnAction', 'Message members when they are punished', 'They get a DM with the reason and duration just before it happens.'),
    toggle(ctx, 'moderation.requireReason', 'Require a reason', 'Moderators must give a reason for every ban, kick, timeout and warning.'))],
  preview(ctx) {
    const log = ctx.get('logging.modChannel') || ctx.get('logging.channel');
    return [
      bot(ctx, { where: where(ctx, log, 'No log channel. Pick one on the Logging page.'), embeds: [{ color: ctx.color('warning'), title: `${ctx.e('timeout')} Case #12 · Timeout`, footer: 'User ID 400000000000000042', fields: [
        { name: 'User', value: '@spammer (spammer)', inline: true }, { name: 'Moderator', value: me(ctx), inline: true }, { name: 'Duration', value: '1h', inline: true }, { name: 'Reason', value: 'Spamming in #general' }] }] }),
      ctx.get('moderation.dmOnAction') && bot(ctx, { where: { icon: 'message-square', text: 'Direct message to the member' }, embeds: [{ color: ctx.color('warning'), text: `${ctx.e('timeout')} You were timed out in **${ctx.vars.server}**.`, fields: [
        { name: 'Reason', value: 'Spamming in #general' }, { name: 'Duration', value: '1h' }] }] }),
    ];
  },
  extra: (ctx) => loader(ctx, 'Recent cases', 'The last 50. Revoked warnings stay listed, struck through.', async () => casesTable(await ctx.fetch('/cases'))),
};

const automod = {
  key: 'automod', module: 'automod', label: 'Automod', icon: 'shield-alert', group: 'Safety',
  intro: 'Deletes rule-breaking messages as they are sent or edited. Members with Manage Messages are never checked.',
  form(ctx) {
    const a = ctx.get('automod');
    return [moduleOff(ctx, 'automod'),
      group('Filters', null,
        toggle(ctx, 'automod.invites', 'Server invites', 'Delete discord.gg invite links.'),
        toggle(ctx, 'automod.links', 'Links', 'Delete messages with links.', { refresh: true }),
        a.links && words(ctx, 'automod.allowedDomains', 'Allowed sites', 'One domain per line. Subdomains are allowed too, so github.com also allows docs.github.com.', { placeholder: 'youtube.com\ngithub.com', rows: 3 }),
        words(ctx, 'automod.words', 'Banned words', 'One per line. Only whole words match, so "ass" does not catch "class".', { placeholder: 'one word per line' }),
        count(ctx, 'automod.mentions', 'Mention limit', 'Delete messages that mention more people or roles than this. 0 turns it off.', { min: 0, max: 50 }),
        toggle(ctx, 'automod.caps', 'All caps', 'Delete messages of 12 or more letters that are mostly capitals.'),
        toggle(ctx, 'automod.spam', 'Spam', 'Delete the 6th message a member sends within 5 seconds.')),
      group('Punishment', null,
        segmented(ctx, 'automod.action', 'After deleting', 'Warnings and timeouts create a case.', [['delete', 'Only delete'], ['warn', 'Warn'], ['timeout', 'Time out']], { refresh: true }),
        a.action === 'timeout' && count(ctx, 'automod.timeoutMinutes', 'Timeout length', null, { min: 1, max: 40_320, unit: 'minutes' }),
        count(ctx, 'automod.minAccountAgeDays', 'Minimum account age', 'Kick accounts younger than this when they join. 0 turns it off.', { min: 0, max: 365, unit: 'days' })),
      group('Exceptions', null,
        multi(ctx, 'automod.exemptRoles', 'Ignored roles', 'Members with any of these roles are not checked.', roleOptions(ctx.data)),
        multi(ctx, 'automod.exemptChannels', 'Ignored channels', null, channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice']))),
    ];
  },
  preview(ctx) {
    const a = ctx.get('automod');
    const rule = [
      [a.invites, 'Come hang out: discord.gg/abc123', 'Invite links are not allowed here.'],
      [a.links, 'free stuff https://example.com', 'Links are not allowed here.'],
      [a.words.length > 0, `you are a ${a.words[0] ?? ''}`, 'That word is not allowed here.'],
      [a.mentions > 0, Array.from({ length: Math.min(a.mentions, 6) }, (_, i) => `@user${i + 1}`).join(' '), 'Too many mentions in one message.'],
      [a.caps, 'WHY IS NOBODY ANSWERING ME', "Please don't write in all caps."],
      [a.spam, 'spam spam spam', 'Slow down, you are sending messages too fast.'],
    ].find(([on]) => on);
    const items = [];
    if (!rule) items.push(dcEmpty('shield', 'Every filter is off, so automod has nothing to delete.'));
    else {
      items.push(member(ctx, { content: rule[1], footnote: 'Deleted by automod' }));
      items.push(bot(ctx, { content: me(ctx), embeds: [note(ctx, 'automod', rule[2], 'warning')], footnote: 'Removed after 6 seconds' }));
    }
    if (a.minAccountAgeDays > 0) {
      items.push(bot(ctx, { where: { icon: 'message-square', text: 'Direct message to a new account' }, embeds: [note(ctx, 'automod', `Your account is too new to join **${ctx.vars.server}**. Accounts must be at least ${a.minAccountAgeDays} days old.`, 'warning')] }));
    }
    return items;
  },
};

const logging = {
  key: 'logging', module: 'logging', label: 'Logging', icon: 'scroll-text', group: 'Safety',
  intro: 'Keeps a record of what happens in the server. Only admins should be able to see the log channels.',
  form: (ctx) => [moduleOff(ctx, 'logging'),
    group('Channels', null,
      select(ctx, 'logging.channel', 'Log channel', 'Where every event goes.', channelOptions(ctx.data)),
      select(ctx, 'logging.modChannel', 'Moderation log', 'Cases, bans and automod go here instead, if set.', channelOptions(ctx.data), { none: 'Same as the log channel' })),
    group('Events', null,
      toggle(ctx, 'logging.messages', 'Messages', 'Deleted, edited and bulk deleted messages.'),
      toggle(ctx, 'logging.members', 'Joins and leaves'),
      toggle(ctx, 'logging.moderation', 'Moderation', 'Cases, bans, unbans and automod actions.'),
      toggle(ctx, 'logging.roles', 'Members', 'Nickname and role changes.'),
      toggle(ctx, 'logging.voice', 'Voice', 'Joining, leaving and moving between voice channels.'),
      multi(ctx, 'logging.ignoredChannels', 'Ignored channels', 'Message events from these channels are not logged.', channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice'])))],
  preview(ctx) {
    const l = ctx.get('logging');
    if (!l.channel && !l.modChannel) return dcEmpty('scroll-text', 'Pick a log channel to start logging.');
    const at = where(ctx, l.channel, 'No log channel');
    const items = [
      l.messages && bot(ctx, { where: at, embeds: [{ color: ctx.color('error'), text: `${ctx.e('purge')} **Message deleted** in #general\n\nhas anyone seen the patch notes`, author: { name: ctx.member.name, icon: ctx.member.avatar } }] }),
      l.members && bot(ctx, { where: at, embeds: [{ color: ctx.color('success'), text: `${ctx.e('join')} ${me(ctx)} (${ctx.me.user.username}) **joined** · member #${number(ctx.vars.count)}`, footer: `ID ${ctx.me.user.id}` }] }),
      l.moderation && bot(ctx, { where: where(ctx, l.modChannel || l.channel, 'No log channel'), embeds: [{ color: ctx.color('error'), text: `${ctx.e('ban')} @spammer (spammer) **was banned** by ${me(ctx)}` }] }),
    ].filter(Boolean);
    return items.length ? items : dcEmpty('scroll-text', 'Every event is switched off.');
  },
};

const MEMBER_TOKENS = ['user', 'user.name', 'user.tag', 'server', 'count'];

const welcome = {
  key: 'welcome', module: 'welcome', label: 'Welcome', icon: 'hand', group: 'Community',
  intro: 'Greets new members, gives them roles and posts a goodbye when they leave.',
  form(ctx) {
    const w = ctx.get('welcome');
    const blocked = ctx.dirty() ? 'Save your changes first.' : !w.channel ? 'Pick a welcome channel first.' : null;
    const test = async (e) => {
      e.currentTarget.disabled = true;
      try {
        await ctx.post('/welcome/test', {});
        ctx.toast(`Sent a test welcome to #${ctx.channel(w.channel)}, as if you just joined.`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      }
      ctx.refresh();
    };
    return [moduleOff(ctx, 'welcome'),
      group('Welcome message', null,
        select(ctx, 'welcome.channel', 'Channel', null, channelOptions(ctx.data), { none: 'Off' }),
        text(ctx, 'welcome.message', 'Message', 'Placeholders are filled in for each member.', { multiline: true, max: 2000, tokens: MEMBER_TOKENS }),
        toggle(ctx, 'welcome.embed', 'Send as an embed', "Shows the member's avatar. Welcome and goodbye messages both use this."),
        text(ctx, 'welcome.dm', 'Private message', 'Sent to new members in their DMs. Leave empty to send none.', { multiline: true, max: 2000, tokens: MEMBER_TOKENS, placeholder: 'Read #rules to get started!' }),
        h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
          button('Send a test', { icon: 'message-square', disabled: Boolean(blocked), onclick: test }),
          h('p', { class: 'field-hint' }, blocked ?? 'Posts the welcome message for you in the welcome channel.')))),
      group('Goodbye message', null,
        select(ctx, 'welcome.leaveChannel', 'Channel', null, channelOptions(ctx.data), { none: 'Off' }),
        text(ctx, 'welcome.leaveMessage', 'Message', null, { multiline: true, max: 2000, tokens: MEMBER_TOKENS })),
      group('Join roles', 'Roles above the bot\'s own role can\'t be given, so they are greyed out.',
        multi(ctx, 'welcome.autoroles', 'Roles for new members', 'Given when they join, or once they accept the rules if the server uses membership screening.', roleOptions(ctx.data, { assignable: true }), { max: 10 }),
        multi(ctx, 'welcome.botRoles', 'Roles for new bots', null, roleOptions(ctx.data, { assignable: true }), { max: 5 })),
    ];
  },
  preview(ctx) {
    const w = ctx.get('welcome');
    return [
      w.channel ? bot(ctx, { where: where(ctx, w.channel), ...templateMessage(ctx, w.message, w.embed) }) : dcEmpty('hand', 'The welcome message is off. Pick a channel to turn it on.'),
      w.dm.trim() && bot(ctx, { where: { icon: 'message-square', text: 'Direct message to the new member' }, ...templateMessage(ctx, w.dm, w.embed) }),
      w.leaveChannel && bot(ctx, { where: where(ctx, w.leaveChannel), ...templateMessage(ctx, w.leaveMessage, w.embed) }),
    ];
  },
};

const leveling = {
  key: 'leveling', module: 'leveling', label: 'Leveling', icon: 'chevrons-up', group: 'Community',
  intro: 'Members earn XP for chatting. /rank shows progress and /leaderboard the top members.',
  form(ctx) {
    const l = ctx.get('leveling');
    const roles = roleOptions(ctx.data, { assignable: true });
    return [moduleOff(ctx, 'leveling'),
      group('Level-up message', null,
        segmented(ctx, 'leveling.announce', 'Announce in', null, [['current', 'Same channel'], ['channel', 'One channel'], ['dm', 'DM'], ['off', 'Nowhere']], { refresh: true }),
        l.announce === 'channel' && select(ctx, 'leveling.channel', 'Channel', null, channelOptions(ctx.data)),
        l.announce !== 'off' && text(ctx, 'leveling.message', 'Message', null, { multiline: true, rows: 2, max: 1000, tokens: [...MEMBER_TOKENS, 'level'] })),
      group('XP', null,
        count(ctx, 'leveling.xpMin', 'Least XP per message', null, { min: 1, max: 500 }),
        count(ctx, 'leveling.xpMax', 'Most XP per message', 'Each message gives a random amount between the two.', { min: 1, max: 500 }),
        count(ctx, 'leveling.cooldown', 'Cooldown', 'Messages sent sooner than this after the last rewarded one give no XP.', { min: 0, max: 3600, unit: 'seconds' }),
        multi(ctx, 'leveling.ignoredChannels', 'No XP in these channels', null, channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice'])),
        multi(ctx, 'leveling.ignoredRoles', 'No XP for these roles', null, roleOptions(ctx.data))),
      group('Reward roles', 'Roles given when a member reaches a level.',
        l.rewards.map((r, i) => h('div', { class: 'item item-reward' },
          count(ctx, `leveling.rewards.${i}.level`, 'Level', null, { min: 1, max: 1000, compact: true }),
          select(ctx, `leveling.rewards.${i}.role`, 'Role', null, roles, { none: 'Pick a role', compact: true }),
          button(null, { kind: 'ghost', icon: 'trash-2', aria: `Remove the level ${r.level} reward`, onclick: () => ctx.set('leveling.rewards', l.rewards.filter((_, j) => j !== i), { refresh: true }) }))),
        h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
          button('Add a reward', { icon: 'plus', disabled: l.rewards.length >= 50, onclick: () => ctx.set('leveling.rewards', [...l.rewards, { level: (l.rewards.at(-1)?.level ?? 0) + 5, role: null }], { refresh: true, focus: fid(`leveling.rewards.${l.rewards.length}.level`) }) }))),
        l.rewards.length > 0 && toggle(ctx, 'leveling.stackRewards', 'Keep earlier rewards', 'When off, members only keep the role for their highest reward.')),
    ];
  },
  preview(ctx) {
    const l = ctx.get('leveling');
    if (l.announce === 'off') return dcEmpty('chevrons-up', 'Level-ups are not announced. Members can still check /rank.');
    const at = { current: { text: 'In the channel where they chatted' }, dm: { icon: 'message-square', text: 'Direct message to the member' } }[l.announce] ?? where(ctx, l.channel, 'Pick a channel');
    return [
      member(ctx, { content: 'gg everyone, that was a close one' }),
      bot(ctx, { where: at, embeds: [{ color: ctx.color('primary'), text: `${ctx.e('level')} ${fill(l.message, { ...ctx.vars, level: 5 })}` }] }),
    ];
  },
  extra: (ctx) => leaderboard(ctx),
};

const rolemenus = {
  key: 'rolemenus', module: 'rolemenus', label: 'Role menus', icon: 'mouse-pointer-click', group: 'Community',
  intro: 'Messages with buttons. Clicking a button gives the role, clicking again takes it away.',
  form(ctx) {
    const menus = ctx.get('rolemenus.menus');
    const roles = roleOptions(ctx.data, { assignable: true });
    const publish = async (i, e) => {
      e.currentTarget.disabled = true;
      try {
        const res = await ctx.post(`/rolemenus/${i}/publish`, {});
        ctx.applySaved(res.settings);
        ctx.toast(`Posted the menu in #${ctx.channel(menus[i].channel)}.`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
        ctx.refresh();
      }
    };
    return [moduleOff(ctx, 'rolemenus'),
      ...menus.map((menu, i) => {
        const base = `rolemenus.menus.${i}`;
        const blocked = ctx.dirty() ? 'Save your changes first.' : !menu.channel ? 'Pick a channel first.' : !menu.roles.some((r) => r.role) ? 'Add a role first.' : null;
        return group(menu.title || `Menu ${i + 1}`, menu.messageId ? 'Posted. Publishing again updates the same message.' : 'Not posted yet.',
          select(ctx, `${base}.channel`, 'Channel', null, channelOptions(ctx.data)),
          text(ctx, `${base}.title`, 'Title', null, { max: 256, required: true }),
          text(ctx, `${base}.description`, 'Description', null, { multiline: true, rows: 2, max: 2000 }),
          menu.roles.map((r, j) => h('div', { class: 'item item-role' },
            select(ctx, `${base}.roles.${j}.role`, `Button ${j + 1} role`, null, roles, { none: 'Pick a role', compact: true, refresh: true }),
            text(ctx, `${base}.roles.${j}.label`, 'Label', null, { max: 80, placeholder: ctx.role(r.role) ?? 'Role name', compact: true }),
            emojiButton(ctx, `${base}.roles.${j}.emoji`),
            button(null, { kind: 'ghost', icon: 'trash-2', aria: `Remove button ${j + 1}`, onclick: () => ctx.set(`${base}.roles`, menu.roles.filter((_, k) => k !== j), { refresh: true }) }))),
          h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
            button('Add a button', { icon: 'plus', disabled: menu.roles.length >= 25, onclick: () => ctx.set(`${base}.roles`, [...menu.roles, { role: null, label: '', emoji: '' }], { refresh: true, focus: fid(`${base}.roles.${menu.roles.length}.role`) }) }),
            button(menu.messageId ? 'Update the message' : 'Post the menu', { kind: 'primary', icon: 'upload', disabled: Boolean(blocked), onclick: (e) => publish(i, e) }),
            button('Delete menu', { kind: 'ghost', icon: 'trash-2', onclick: () => ctx.set('rolemenus.menus', menus.filter((_, k) => k !== i), { refresh: true }) }),
            blocked && h('p', { class: 'field-hint' }, blocked))));
      }),
      h('div', { class: 'action-row' }, button('New role menu', { icon: 'plus', disabled: menus.length >= 20, onclick: () => ctx.set('rolemenus.menus', [...menus, { channel: null, title: 'Pick your roles', description: 'Click a button to add or remove a role.', messageId: null, roles: [] }], { refresh: true }) }),
        menus.length === 0 && h('p', { class: 'field-hint' }, 'No role menus yet.')),
    ];
  },
  preview(ctx) {
    const menus = ctx.get('rolemenus.menus');
    if (!menus.length) return dcEmpty('mouse-pointer-click', 'Create a menu to see it here.');
    return menus.slice(0, 3).map((menu) => bot(ctx, {
      where: where(ctx, menu.channel, 'No channel picked'),
      embeds: [{ color: ctx.color('primary'), title: menu.title, text: menu.description }],
      buttons: menu.roles.filter((r) => r.role).map((r) => ({ label: r.label || ctx.role(r.role) || 'Role', emoji: r.emoji })),
    }));
  },
};

// A small emoji button for role menu buttons (stores a unicode or custom emoji code).
function emojiButton(ctx, path) {
  const id = ctx.label(path, 'Emoji');
  const value = ctx.get(path);
  return h('div', { class: 'field field-stacked field-compact' },
    h('div', { class: 'field-text' }, h('span', { class: 'field-label', id: `${id}-label` }, 'Emoji')),
    h('div', { class: 'field-control' }, h('button', { type: 'button', class: 'emoji-pick', id, 'aria-label': value ? 'Change the emoji' : 'Add an emoji',
      onclick: (e) => pickEmoji(e.currentTarget, { title: 'Button emoji', serverEmojis: ctx.data.emojis, appEmojis: ctx.me.appEmojis, onPick: (code) => ctx.set(path, code, { refresh: true, focus: id }) }) },
    value ? emoji(value) : icon('smile'))));
}

const suggestions = {
  key: 'suggestions', module: 'suggestions', label: 'Suggestions', icon: 'lightbulb', group: 'Community',
  intro: 'Members post ideas with /suggest. The bot adds vote reactions so everyone can weigh in.',
  form: (ctx) => [moduleOff(ctx, 'suggestions'), group(null, null,
    select(ctx, 'suggestions.channel', 'Suggestions channel', null, channelOptions(ctx.data)),
    toggle(ctx, 'suggestions.threads', 'Open a thread for each suggestion', 'Keeps the discussion out of the channel.'))],
  preview(ctx) {
    const s = ctx.get('suggestions');
    if (!s.channel) return dcEmpty('lightbulb', 'Pick a channel so /suggest has somewhere to post.');
    return bot(ctx, {
      where: where(ctx, s.channel),
      embeds: [{ color: ctx.color('primary'), author: { name: ctx.me.user.username, icon: ctx.member.avatar }, title: `${ctx.e('suggestion')} Suggestion`, text: 'A movie night every Friday, with a vote on the film.' }],
      reactions: [{ emoji: ctx.e('upvote'), count: 12 }, { emoji: ctx.e('downvote'), count: 2 }],
      footnote: s.threads ? 'A thread opens under it for the discussion.' : null,
    });
  },
};

const autoresponder = {
  key: 'autoresponder', module: 'autoresponder', label: 'Auto responses', icon: 'message-square-text', group: 'Community',
  intro: 'The bot answers when a message matches a trigger. Each rule waits 3 seconds per channel before it answers again.',
  form(ctx) {
    const rules = ctx.get('autoresponder.rules');
    return [moduleOff(ctx, 'autoresponder'),
      ...rules.map((rule, i) => {
        const base = `autoresponder.rules.${i}`;
        return group(rule.trigger ? `“${rule.trigger}”` : `Rule ${i + 1}`, null,
          text(ctx, `${base}.trigger`, 'Trigger', null, { max: 100, required: true, placeholder: 'how do i join' }),
          segmented(ctx, `${base}.match`, 'Matches when the message', null, [['contains', 'Contains it'], ['word', 'Has the word'], ['starts', 'Starts with it'], ['exact', 'Is exactly it']]),
          text(ctx, `${base}.response`, 'Response', null, { multiline: true, rows: 3, max: 2000, required: true, tokens: [...MEMBER_TOKENS, 'channel'] }),
          toggle(ctx, `${base}.reply`, 'Reply to the message', 'When off, the bot posts a normal message instead.'),
          h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
            button('Delete rule', { kind: 'ghost', icon: 'trash-2', onclick: () => ctx.set('autoresponder.rules', rules.filter((_, k) => k !== i), { refresh: true }) }))));
      }),
      h('div', { class: 'action-row' }, button('Add a rule', { icon: 'plus', disabled: rules.length >= 50, onclick: () => ctx.set('autoresponder.rules', [...rules, { trigger: '', match: 'contains', response: '', reply: true }], { refresh: true, focus: fid(`autoresponder.rules.${rules.length}.trigger`) }) }),
        rules.length === 0 && h('p', { class: 'field-hint' }, 'No rules yet.')),
    ];
  },
  preview(ctx) {
    const rules = ctx.get('autoresponder.rules').filter((r) => r.trigger.trim() && r.response.trim());
    if (!rules.length) return dcEmpty('message-square-text', 'Add a rule with a trigger and a response to see it here.');
    return rules.slice(0, 2).flatMap((rule) => [
      member(ctx, { content: rule.match === 'exact' || rule.match === 'starts' ? rule.trigger : `hey, ${rule.trigger}?` }),
      bot(ctx, { content: fill(rule.response, { ...ctx.vars, channel: '<#0>' }), footnote: rule.reply ? 'Sent as a reply' : null }),
    ]);
  },
};

const music = {
  key: 'music', module: 'music', label: 'Music', icon: 'music', group: 'Tools',
  intro: 'Members queue songs with /play. Music needs a Lavalink server: see the README to set one up.',
  form: (ctx) => [moduleOff(ctx, 'music'), group(null, null,
    select(ctx, 'music.djRole', 'DJ role', 'If set, only DJs and members with Manage Server can skip, stop or change the queue, unless they are alone with the bot.', roleOptions(ctx.data), { none: 'Anyone' }),
    count(ctx, 'music.defaultVolume', 'Starting volume', null, { min: 1, max: 150, unit: '%' }),
    count(ctx, 'music.maxQueue', 'Queue limit', null, { min: 1, max: 5000, unit: 'songs' }),
    toggle(ctx, 'music.announce', 'Post "Now playing"', 'A message with controls each time a song starts.'))],
  preview(ctx) {
    const m = ctx.get('music');
    return [
      m.announce ? bot(ctx, {
        embeds: [{ color: ctx.color('primary'), title: `${ctx.e('music')} Now playing`, text: `**[Night Drive](https://example.com)**\nSynthwave Radio\n\n\`0:00\` ${bar(0, 225)} \`3:45\`` }],
        buttons: [['pause'], ['skip'], ['stop', 'danger'], ['loop'], ['shuffle']].map(([slot, style]) => ({ emoji: ctx.e(slot), style })),
      }) : dcEmpty('music', 'Songs start without a message.'),
      bot(ctx, { embeds: [note(ctx, 'volume', `Volume set to **${m.defaultVolume}%**.`)], footnote: 'Reply to /volume' }),
    ];
  },
};

const tickets = {
  key: 'tickets', module: 'tickets', label: 'Tickets', icon: 'ticket', group: 'Tools',
  intro: 'Post the open-ticket button with /ticket panel in any channel. Each ticket is a private channel for the member and your support team.',
  form: (ctx) => [moduleOff(ctx, 'tickets'), group(null, null,
    select(ctx, 'tickets.category', 'Category', 'New ticket channels are created here.', channelOptions(ctx.data, ['category']), { none: 'No category' }),
    multi(ctx, 'tickets.supportRoles', 'Support team', 'These roles can see every ticket. Members with Manage Channels always can.', roleOptions(ctx.data), { max: 10 }),
    select(ctx, 'tickets.logChannel', 'Transcript channel', 'Closed tickets are saved here as a text file.', channelOptions(ctx.data), { none: 'Off' }),
    text(ctx, 'tickets.message', 'First message', 'Posted in each new ticket.', { multiline: true, max: 2000, tokens: MEMBER_TOKENS }),
    count(ctx, 'tickets.limit', 'Open tickets per member', null, { min: 1, max: 5 }))],
  preview(ctx) {
    const t = ctx.get('tickets');
    const staff = t.supportRoles.map((id) => `<@&${id}>`).join(' ');
    return [
      bot(ctx, { where: { icon: 'hash', text: 'Posted with /ticket panel' }, embeds: [{ color: ctx.color('primary'), title: `${ctx.e('ticket')} Need help?`, text: 'Click the button below to open a private ticket with the team.', footer: ctx.me.brand.footer }],
        buttons: [{ label: 'Open ticket', emoji: ctx.e('ticket'), style: 'primary' }] }),
      bot(ctx, { where: { text: `#ticket-${ctx.me.user.username.toLowerCase().replace(/[^a-z0-9-]/g, '')}` }, content: `${me(ctx)}${staff ? ` ${staff}` : ''}`,
        embeds: [{ color: ctx.color('primary'), title: `${ctx.e('ticket')} Ticket`, text: fill(t.message, ctx.vars) }],
        buttons: [{ label: 'Close ticket', emoji: ctx.e('lock'), style: 'danger' }] }),
    ];
  },
};

const tempvoice = {
  key: 'tempvoice', module: 'tempvoice', label: 'Temp voice', icon: 'mic', group: 'Tools',
  intro: 'Joining the lobby creates a voice room for the member. They manage it with /voice, and it is deleted once empty.',
  form: (ctx) => [moduleOff(ctx, 'tempvoice'), group(null, null,
    select(ctx, 'tempvoice.lobby', 'Lobby channel', 'The voice channel members join to get a room.', channelOptions(ctx.data, ['voice', 'stage']), { none: 'Off' }),
    select(ctx, 'tempvoice.category', 'Category', 'Rooms are created here. Its permissions are copied to each room.', channelOptions(ctx.data, ['category']), { none: "The lobby's category" }),
    text(ctx, 'tempvoice.name', 'Room name', null, { max: 100, required: true, tokens: ['user', 'user.name', 'user.tag'] }),
    count(ctx, 'tempvoice.limit', 'Member limit', '0 means no limit. Owners can change it with /voice limit.', { min: 0, max: 99 }))],
  preview(ctx) {
    const v = ctx.get('tempvoice');
    if (!v.lobby) return dcEmpty('mic', 'Pick a lobby channel to turn temp voice on.');
    const room = fill(v.name, { ...ctx.vars, user: ctx.member.name }).slice(0, 100);
    const category = ctx.channel(v.category) ?? ctx.channel(ctx.data.channels.find((c) => c.id === v.lobby)?.parentId) ?? 'Voice';
    return h('div', { class: 'dc dc-sidebar' },
      h('p', { class: 'dc-category' }, icon('chevron-down', 'icon icon-xs'), category),
      h('p', { class: 'dc-channel' }, icon('volume-2', 'icon icon-xs'), h('span', null, ctx.channel(v.lobby) ?? 'lobby')),
      h('p', { class: 'dc-channel dc-channel-new' }, icon('volume-2', 'icon icon-xs'), h('span', null, room), v.limit > 0 && h('span', { class: 'dc-limit' }, `01/${String(v.limit).padStart(2, '0')}`)),
      h('p', { class: 'dc-voice-user' }, h('img', { src: ctx.member.avatar, alt: '' }), ctx.member.name));
  },
};

export const SECTIONS = [overview, appearance, modules, moderation, automod, logging, welcome, leveling, rolemenus, suggestions, autoresponder, music, tickets, tempvoice];
export const SECTION_KEYS = new Set(SECTIONS.map((s) => s.key));

// ---- Bot-wide settings (owners) -------------------------------------------------------------

const PRESENCE = { online: ['Online', '#23a55a'], idle: ['Idle', '#f0b232'], dnd: ['Do not disturb', '#f23f43'], invisible: ['Invisible', '#80848e'] };
const ACTIVITY = { Playing: 'Playing ', Listening: 'Listening to ', Watching: 'Watching ', Competing: 'Competing in ', Custom: '' };

function installGroup(ctx) {
  const chosen = (ctx.ui.installGroups ??= new Set(Object.values(ctx.me.slots).map((s) => s.group)));
  const keys = packKeys(ctx, chosen);
  const blocked = ctx.dirty() ? 'Save or reset your changes first. The pack is drawn in your saved colors.' : null;
  const run = async (e) => {
    e.currentTarget.disabled = true;
    ctx.toast(`Drawing and uploading ${plural(keys.length, 'emoji')}. This can take a few minutes.`, 'info', 'loader-circle');
    try {
      const res = await ctx.post('/bot/emojis/install', { slots: keys });
      ctx.me.appEmojis = res.appEmojis;
      ctx.applySaved(res.settings);
      if (res.error) ctx.toast(`Installed ${res.installed} of ${keys.length}, then Discord refused one: ${res.error}`, 'error');
      else ctx.toast(`Installed ${plural(res.installed, 'emoji')}. Every server without its own emojis uses them now.`, 'success');
    } catch (error) {
      ctx.toast(error.message, 'error');
      ctx.refresh();
    }
  };
  return group('Emoji pack', 'Draws the icon set in the bot-wide colors and uploads it as app emojis. App emojis work in every server and use none of their emoji slots. Installing again replaces the old copies.',
    h('div', { class: 'field field-stacked' },
      packPicker(ctx, chosen),
      h('div', { class: 'action-row' },
        button(`Install ${plural(keys.length, 'emoji')}`, { kind: 'primary', icon: 'wand-sparkles', disabled: !keys.length || Boolean(blocked), onclick: run }),
        blocked && h('p', { class: 'field-hint' }, blocked))));
}

export const BOT_PAGE = {
  key: 'bot', label: 'Bot settings', icon: 'bot',
  intro: 'Branding, status, colors and emojis for the whole bot. Servers can still pick their own colors and emojis on their Appearance page.',
  anchors: [['branding', 'Branding'], ['status', 'Status'], ['colors', 'Colors'], ['emojis', 'Emojis'], ['pack', 'Emoji pack']],
  form(ctx) {
    const cfg = ctx.botData.config;
    const stats = ctx.botData.stats;
    const withId = (id, node) => {
      node.id = id;
      return node;
    };
    return [
      h('dl', { class: 'facts' },
        fact('Servers', number(stats.servers)),
        fact('Members', number(stats.members)),
        fact('Uptime', duration(stats.uptime ?? 0)),
        fact('Gateway ping', stats.ping >= 0 ? `${stats.ping} ms` : '…')),
      withId('branding', group('Branding', 'Empty fields use config.js, shown greyed out.',
        text(ctx, 'brand.name', 'Name', 'Shown in /help, /botinfo and this dashboard.', { max: 32, placeholder: cfg.brand.name }),
        text(ctx, 'brand.footer', 'Footer', 'The small line under /help and ticket panels.', { max: 100, placeholder: cfg.brand.footer }),
        text(ctx, 'brand.website', 'Website', null, { type: 'url', max: 200, pattern: 'https?://.+', placeholder: cfg.brand.website || 'https://' }),
        text(ctx, 'brand.support', 'Support server', 'An invite link, shown as a button under /help.', { type: 'url', max: 200, pattern: 'https?://.+', placeholder: cfg.brand.support || 'https://discord.gg/' }))),
      withId('status', group('Status', 'What members see under the bot\'s name. Changes apply as soon as you save.',
        select(ctx, 'presence.status', 'Online status', null, Object.entries(PRESENCE).map(([value, [label]]) => ({ value, label })), { none: `From config.js (${PRESENCE[cfg.presence.status]?.[0] ?? cfg.presence.status})`, empty: '' }),
        select(ctx, 'presence.type', 'Activity', null, Object.keys(ACTIVITY).map((value) => ({ value, label: value === 'Custom' ? 'Custom status' : value })), { none: `From config.js (${cfg.presence.type})`, empty: '' }),
        text(ctx, 'presence.text', 'Activity text', null, { max: 128, placeholder: cfg.presence.text }))),
      withId('colors', colorsGroup(ctx, 'colors', (tone) => cfg.colors[tone])),
      withId('emojis', emojiGroup(ctx, 'emojis', {
        fallback: (key) => ctx.me.slots[key].unicode,
        serverEmojis: [],
        appEmojis: ctx.me.appEmojis,
        intro: 'The default for every server. Pick an app emoji or paste any emoji.',
      })),
      withId('pack', installGroup(ctx)),
    ];
  },
  preview(ctx) {
    const cfg = ctx.botData.config;
    const status = ctx.get('presence.status') || cfg.presence.status;
    const type = ctx.get('presence.type') || cfg.presence.type;
    const activity = ctx.get('presence.text') || cfg.presence.text;
    const name = ctx.get('brand.name') || cfg.brand.name;
    const footer = ctx.get('brand.footer') || cfg.brand.footer;
    const links = [['Website', ctx.get('brand.website') || cfg.brand.website], ['Support', ctx.get('brand.support') || cfg.brand.support]].filter(([, url]) => url);
    return [
      h('div', { class: 'dc dc-member' },
        h('span', { class: 'dc-member-avatar' }, h('img', { src: ctx.bot.avatar, alt: '' }), h('span', { class: 'dc-status', style: { '--status': PRESENCE[status]?.[1] ?? '#80848e' }, title: PRESENCE[status]?.[0] })),
        h('span', null, h('span', { class: 'dc-member-name' }, ctx.bot.name, h('span', { class: 'dc-tag' }, 'APP')), activity && h('span', { class: 'dc-member-activity' }, `${ACTIVITY[type] ?? ''}${activity}`))),
      discord(
        bot(ctx, { embeds: [{ color: ctx.color('primary'), title: `${name} commands`, text: 'Type `/` and pick a command. Server admins can change every setting in the dashboard.', footer }],
          buttons: [['Dashboard'], ...links].map(([label]) => ({ label, link: true })) }),
        ...themePreview(ctx).slice(1, 4)),
    ];
  },
};
