// Dashboard pages for Counting channel and Server stats channels.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, no inline scripts or styles.
import { alert, button, channelOptions, dcEmpty, fill, group, h, icon, message, number, select, text, toggle } from '/ui.js';

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const member = (ctx, props) => message({ author: ctx.member, names: ctx.names, ...props });
const where = (ctx, channelId, missing) => (channelId ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` } : { icon: 'triangle-alert', text: missing });
const fact = (label, value) => h('div', null, h('dt', null, label), h('dd', { class: 'mono' }, value));

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  return alert('warn', 'power', `${ctx.me.modules[key].label} is off in this server. Switch it on next to the page title to use it.`);
}

// ---- Counting channel -----------------------------------------------------------------------

export const countingPage = {
  key: 'counting', module: 'counting', label: 'Counting', icon: 'hash', group: 'Community',
  intro: 'Members count up one number at a time in one channel. Messages that are not plain integers are deleted, nobody can count twice in a row, and deleted or edited last numbers are announced.',
  form(ctx) {
    const state = ctx.data.counting ?? { count: 0, highScore: 0 };
    return [
      moduleOff(ctx, 'counting'),
      h('dl', { class: 'facts' },
        fact('Current count', number(state.count)),
        fact('Next number', number(state.count + 1)),
        fact('High score', number(state.highScore))),
      group(null, null,
        select(ctx, 'counting.channel', 'Counting channel', 'Non-number messages in this channel are deleted automatically (needs Manage Messages).', channelOptions(ctx.data, ['text']), { none: 'Off', refresh: true }),
        toggle(ctx, 'counting.resetOnWrong', 'Reset count on wrong number', 'When on, a wrong number or counting twice in a row resets the count to 0. When off, the bot warns and keeps the count.', { refresh: true })),
    ];
  },
  preview(ctx) {
    const c = ctx.get('counting');
    if (!c.channel) return dcEmpty('hash', 'Pick a channel to turn counting on.');
    const me = `<@${ctx.me.user.id}>`;
    // Mirrors evaluateCount() and tamperNotice() in src/features/counting.js.
    const wrongText = c.resetOnWrong
      ? `${me} ruined it at **42** (expected **43**). Count reset to **0** (next number is **1**). High score: **42**.`
      : `${me} sent the wrong number. The next number is still **43**.`;
    return [
      member(ctx, { where: where(ctx, c.channel), content: '42', reactions: [{ emoji: '✅', count: 1 }] }),
      member(ctx, { content: '44', reactions: [{ emoji: '❌', count: 1 }] }),
      bot(ctx, { content: wrongText, footnote: c.resetOnWrong ? 'Count resets to 0' : 'Count stays at 42' }),
      bot(ctx, { content: `${me} deleted their number (**42**). The next number is **43**.`, footnote: 'When the last number is deleted or edited' }),
    ];
  },
};

// ---- Server stats channels ------------------------------------------------------------------

const STAT_COUNTERS = [
  { key: 'members', label: 'Members', hint: 'Total members in the server.', placeholder: 'Members: {count}' },
  { key: 'humans', label: 'Humans', hint: 'Members excluding bots.', placeholder: 'Humans: {count}' },
  { key: 'bots', label: 'Bots', hint: 'Bot accounts in the server.', placeholder: 'Bots: {count}' },
  { key: 'boosts', label: 'Boosts', hint: 'Current server boost count.', placeholder: 'Boosts: {count}' },
  { key: 'channels', label: 'Channels', hint: 'Channels in the server, excluding categories.', placeholder: 'Channels: {count}' },
  { key: 'roles', label: 'Roles', hint: 'Server roles, excluding @everyone.', placeholder: 'Roles: {count}' },
];

// Mirrors formatStatName() in src/features/stats.js.
function formatStatName(template, value) {
  const count = Number(value ?? 0).toLocaleString('en-US');
  return fill(String(template || '{count}'), { count }).replace(/\s+/g, ' ').trim().slice(0, 100) || count;
}

function sampleCounts(ctx) {
  const members = ctx.data.guild.memberCount ?? 0;
  const bots = members > 0 ? Math.min(members, 6) : 0;
  const humans = Math.max(0, members - bots);
  const boosts = ctx.data.guild.premiumSubscriptionCount ?? 0;
  const channels = ctx.data.channels.filter((c) => c.kind !== 'category').length;
  const roles = ctx.data.roles.length;
  return { members, humans, bots, boosts, channels, roles };
}

export const statsPage = {
  key: 'stats', module: 'stats', label: 'Server stats', icon: 'chart-column', group: 'Tools',
  intro: 'Locked voice channels in a Server stats category that display live server counts. Channels update every 10 minutes and only rename when a count changes.',
  form(ctx) {
    const s = ctx.get('stats');
    const busy = Boolean(ctx.ui.statsBusy);
    const channelIds = new Set(ctx.data.channels.map((c) => c.id));
    const enabledCounters = STAT_COUNTERS.filter(({ key }) => s.counters[key]?.enabled);
    const activeCount = enabledCounters.filter(({ key }) => s.counters[key]?.channelId && channelIds.has(s.counters[key].channelId)).length;
    const anyStored = Boolean(s.categoryId) || STAT_COUNTERS.some(({ key }) => Boolean(s.counters[key]?.channelId));
    const anyExisting = (s.categoryId && channelIds.has(s.categoryId)) || STAT_COUNTERS.some(({ key }) => s.counters[key]?.channelId && channelIds.has(s.counters[key].channelId));
    const missingCount = enabledCounters.filter(({ key }) => s.counters[key]?.channelId && !channelIds.has(s.counters[key].channelId)).length;

    let statusText = 'No stats channels created yet.';
    if (anyExisting) {
      statusText = `${activeCount} of ${enabledCounters.length} enabled counter channel${enabledCounters.length === 1 ? '' : 's'} active.`;
      if (missingCount > 0) statusText += ` ${missingCount} deleted by hand — sync to recreate.`;
    } else if (anyStored) {
      statusText = 'Previous stats channels were deleted in Discord. Click Create channels to recreate them.';
    }

    const createBlocked = busy || ctx.dirty() || !enabledCounters.length || !ctx.data.botPermissions.manageChannels;
    const removeBlocked = busy || !ctx.data.botPermissions.manageChannels;

    const runCreate = async () => {
      ctx.ui.statsBusy = true;
      ctx.refresh();
      try {
        const res = await ctx.post('/stats/create', {});
        if (res.channels) ctx.data.channels = res.channels;
        ctx.applySaved(res.settings);
        const parts = [];
        if (res.created) parts.push(`created ${res.created}`);
        if (res.updated) parts.push(`updated ${res.updated}`);
        if (res.removed) parts.push(`removed ${res.removed}`);
        ctx.toast(parts.length ? `Server stats channels synced (${parts.join(', ')}).` : 'Server stats channels are already up to date.', 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        ctx.ui.statsBusy = false;
        ctx.refresh();
      }
    };

    const runRemove = async () => {
      ctx.ui.statsBusy = true;
      ctx.refresh();
      try {
        const res = await ctx.post('/stats/remove', {});
        if (res.channels) ctx.data.channels = res.channels;
        ctx.applySaved(res.settings);
        ctx.toast('Removed server stats channels.', 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        ctx.ui.statsBusy = false;
        ctx.refresh();
      }
    };

    return [
      moduleOff(ctx, 'stats'),
      !ctx.data.botPermissions.manageChannels && alert('warn', 'triangle-alert', 'The bot needs the Manage Channels permission in this server to create, update or remove stats channels.'),
      group('Channels', 'Create the category and locked voice channels in Discord once you pick your counters below.',
        text(ctx, 'stats.categoryName', 'Category name', 'Name of the category that holds the stats voice channels.', { max: 100, required: true, placeholder: 'Server stats' }),
        h('div', { class: 'field field-stacked' },
          h('p', { class: 'field-hint' }, statusText),
          h('div', { class: 'action-row' },
            button(busy ? 'Working…' : (anyExisting ? 'Sync channels' : 'Create channels'), { kind: 'primary', icon: anyExisting ? 'refresh-cw' : 'plus', disabled: createBlocked, onclick: runCreate }),
            anyStored && button('Remove channels', { kind: 'ghost', icon: 'trash-2', disabled: removeBlocked, onclick: runRemove }),
            ctx.dirty() && h('p', { class: 'field-hint' }, 'Save your changes before creating or syncing channels.'),
            !ctx.dirty() && !enabledCounters.length && h('p', { class: 'field-hint' }, 'Turn on at least one counter below first.')))),
      group('Counters', 'Each enabled counter gets its own locked voice channel. Every template must include {count}.',
        ...STAT_COUNTERS.flatMap(({ key, label, hint, placeholder }) => {
          const on = s.counters[key]?.enabled;
          return [
            toggle(ctx, `stats.counters.${key}.enabled`, label, hint, { refresh: true }),
            on && text(ctx, `stats.counters.${key}.template`, `${label} template`, null, { max: 100, required: true, tokens: ['count'], placeholder }),
          ];
        })),
    ];
  },
  preview(ctx) {
    const s = ctx.get('stats');
    const enabled = STAT_COUNTERS.filter(({ key }) => s.counters[key]?.enabled);
    if (!enabled.length) return dcEmpty('chart-column', 'Turn on at least one counter to preview the stats channels.');
    const counts = sampleCounts(ctx);
    return h('div', { class: 'dc dc-sidebar' },
      h('p', { class: 'dc-category' }, icon('chevron-down', 'icon icon-xs'), s.categoryName || 'Server stats'),
      ...enabled.map(({ key }) => h('p', { class: 'dc-channel' },
        icon('volume-2', 'icon icon-xs'),
        h('span', null, formatStatName(s.counters[key].template, counts[key])),
        h('span', { class: 'dc-limit', title: 'Connect denied for @everyone' }, icon('lock', 'icon icon-xs')))));
  },
};
