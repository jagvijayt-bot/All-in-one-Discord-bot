// The dashboard: sign-in, server list, server pages and bot settings. Plain ES modules, no build.
import { alert, append, button, clone, discord, fid, getPath, h, icon, number, same, setPath } from '/ui.js';
import { BOT_PAGE, GROUPS, SECTIONS } from '/sections.js';

const root = document.getElementById('app');
const BY_KEY = new Map(SECTIONS.map((s) => [s.key, s]));
const READONLY_PAGES = new Set(['overview', 'insights', 'audit']);
const DEFAULT_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';
const ANCHOR_ICONS = { branding: 'tag', dashboard: 'layout-dashboard', status: 'activity', colors: 'palette', emojis: 'smile', pack: 'wand-sparkles', updates: 'download', health: 'terminal' };

const state = {
  me: null,
  guilds: [],
  path: location.pathname,
  ticket: 0, // bumps on every navigation so late responses for an old page are dropped
  guild: null, // { id, data }
  botData: null,
  store: null, // { saved, draft, path, labels }
  view: null, // the mounted page
  ui: {}, // per-page UI state that survives re-renders (open tab, chosen groups)
  busy: false,
  barError: null,
  nudged: false,
  savedFlash: false,
};
const el = {};

// ---- API ------------------------------------------------------------------------------------

async function api(path, { method = 'GET', body } = {}) {
  const init = { method, headers: { Accept: 'application/json' } };
  if (method !== 'GET') {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new Error("Couldn't reach the dashboard. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    signIn();
    throw Object.assign(new Error('Please sign in again.'), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `The request failed (${res.status}).`), { status: res.status });
  return data;
}

// ---- Sign-in and fatal errors ---------------------------------------------------------------

const credit = () => h('p', { class: 'credit' },
  h('img', { src: '/melon.svg', alt: '', width: 16, height: 16 }),
  h('span', null, 'Built on ', h('a', { href: 'https://github.com/jagvijayt-bot/All-in-one-Discord-bot', target: '_blank', rel: 'noopener' }, 'Melon'), ' by ', h('a', { href: 'https://melondev.shop', target: '_blank', rel: 'noopener' }, 'melondev.shop')));

function signIn() {
  state.ticket += 1;
  const failed = new URLSearchParams(location.search).get('error') === 'login';
  if (failed) history.replaceState(null, '', location.pathname);
  document.title = 'Sign in';
  root.replaceChildren(h('main', { class: 'signin' },
    h('div', { class: 'signin-panel' },
      h('h1', { class: 'pixel' }, 'Dashboard'),
      h('p', { class: 'signin-text' }, 'Sign in with Discord to open the dashboard for servers where you have Manage Server or a staff dashboard role.'),
      failed && alert('error', 'triangle-alert', 'Discord sign-in did not finish. Please try again.'),
      h('a', { class: 'btn btn-primary btn-large', href: `/auth/login?next=${encodeURIComponent(location.pathname)}` }, h('span', null, 'Sign in with Discord'))),
    credit()));
}

function fatal(message) {
  root.replaceChildren(h('main', { class: 'signin' }, h('div', { class: 'signin-panel' },
    h('h1', { class: 'pixel' }, 'Dashboard'),
    alert('error', 'triangle-alert', message),
    button('Try again', { kind: 'primary', icon: 'refresh-cw', onclick: () => location.reload() }))));
}

// ---- Shell ----------------------------------------------------------------------------------

function shell() {
  el.rail = h('nav', { class: 'rail', 'aria-label': 'Servers' });
  el.side = h('nav', { class: 'side', 'aria-label': 'Pages' });
  el.main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
  el.title = h('p', { class: 'topbar-title' });
  el.menu = button(null, { kind: 'ghost', icon: 'menu', aria: 'Open navigation', onclick: () => setNav(true) });
  el.menu.setAttribute('aria-expanded', 'false');
  el.layout = h('div', { class: 'layout' },
    h('header', { class: 'topbar' }, el.menu, el.title),
    el.rail, el.side, el.main,
    h('div', { class: 'scrim', onclick: () => setNav(false) }));
  el.toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  root.replaceChildren(h('a', { class: 'skip', href: '#main' }, 'Skip to content'), el.layout, el.toasts);
}

function setNav(open) {
  el.layout.classList.toggle('nav-open', open);
  el.menu.setAttribute('aria-expanded', String(open));
  if (open) el.side.querySelector('a, button')?.focus();
}

// Dashboard branding set by a bot owner in Bot settings.
const hexColor = (value) => (/^#[0-9a-f]{6}$/i.test(value ?? '') ? value.toLowerCase() : null);
const mix = (color, toward, amount) => {
  const channel = (hex, i) => Number.parseInt(hex.slice(i, i + 2), 16);
  const out = [1, 3, 5].map((i) => Math.round(channel(color, i) + (channel(toward, i) - channel(color, i)) * amount));
  return `#${out.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
};
const readableInk = (color) => {
  const channel = (i) => {
    const v = Number.parseInt(color.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.4 ? '#07100a' : '#ece8dd';
};

function applyBrand() {
  const dash = state.me.dashboard ?? {};
  const accent = hexColor(dash.accent);
  const style = document.documentElement.style;
  if (accent) {
    style.setProperty('--accent', accent);
    style.setProperty('--accent-hover', mix(accent, readableInk(accent) === '#07100a' ? '#000000' : '#ffffff', 0.16));
    style.setProperty('--accent-ink', readableInk(accent));
  }
}
const dashName = () => state.me?.dashboard?.name || state.me?.brand?.name || 'Dashboard';
const dashLogo = () => state.me?.dashboard?.logo || state.me?.bot?.avatarUrl;

const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => Array.from(w)[0]).join('').slice(0, 4);
const guildIcon = (g, cls) => (g.icon ? h('img', { class: cls, src: g.icon, alt: '' }) : h('span', { class: `${cls} initials` }, initials(g.name)));

function renderRail() {
  const current = state.guild?.id;
  el.rail.replaceChildren(
    h('a', { class: 'rail-item', href: '/', title: 'Your servers', 'aria-label': 'Your servers', 'aria-current': state.path === '/' ? 'page' : null },
      h('img', { class: 'rail-icon', src: dashLogo(), alt: '' })),
    h('span', { class: 'rail-sep', 'aria-hidden': 'true' }),
    ...state.guilds.filter((g) => g.hasBot).map((g) => h('a', { class: 'rail-item', href: `/servers/${g.id}`, title: g.name, 'aria-label': g.name, 'aria-current': g.id === current ? 'page' : null }, guildIcon(g, 'rail-icon'))),
    state.me.bot.invite && h('a', { class: 'rail-item rail-add', href: state.me.bot.invite, target: '_blank', rel: 'noopener', title: 'Add the bot to a server', 'aria-label': 'Add the bot to a server (opens Discord)' },
      h('span', { class: 'rail-icon' }, icon('plus'))),
    h('span', { class: 'rail-fill' }),
    state.me.owner && h('a', { class: 'rail-item', href: '/bot', title: 'Bot settings', 'aria-label': 'Bot settings', 'aria-current': state.path === '/bot' ? 'page' : null },
      h('span', { class: 'rail-icon' }, icon('settings'))),
  );
}

const navLink = (href, iconName, label, badge) => h('a', { class: 'nav-link', href, 'aria-current': href === state.path ? 'page' : null },
  iconName && icon(iconName), h('span', null, label), badge && h('span', { class: 'nav-badge' }, badge));
const navGroup = (title, links) => h('div', { class: 'nav-group' }, h('p', { class: 'nav-group-title' }, title), h('div', { class: 'nav-links' }, links));

function canViewPage(key) {
  const access = state.guild?.data?.access;
  if (!access) return true;
  if (access.manager) return true;
  const page = BY_KEY.get(key);
  if (page?.managerOnly) return false;
  return access.pages?.[key] === 'view' || access.pages?.[key] === 'edit';
}

function canEditPage(key) {
  const access = state.guild?.data?.access;
  if (!access) return true;
  if (access.manager) return true;
  const page = BY_KEY.get(key);
  if (page?.managerOnly) return false;
  return access.pages?.[key] === 'edit';
}

function renderSide(kind) {
  const { me } = state;
  // The sidebar is rebuilt on every page change; keep its scroll while staying in the same place.
  const sideKey = kind === 'server' ? `server:${state.guild.id}` : kind;
  const keepScroll = el.sideKey === sideKey ? el.side.querySelector('.side-nav')?.scrollTop ?? 0 : 0;
  el.sideKey = sideKey;
  let head;
  let nav;
  if (kind === 'server') {
    const id = state.guild.id;
    const data = state.guild.data;
    const name = data?.guild.name ?? state.guilds.find((g) => g.id === id)?.name ?? 'Server';
    const saved = state.store?.saved;
    const isManager = data?.access?.manager !== false;
    head = h('div', { class: 'side-head' }, h('div', { class: 'side-head-text' },
      h('h2', { class: 'side-title' }, name),
      h('p', { class: 'side-sub' }, data ? `${number(data.guild.memberCount)} members${isManager ? '' : ' · Staff'}` : 'Loading…')));
    nav = data
      ? GROUPS.map((group) => {
        const visible = SECTIONS.filter((s) => s.group === group && canViewPage(s.key));
        if (!visible.length) return null;
        return navGroup(group, visible.map((s) => {
          let badge = null;
          if (saved && s.module && !saved.modules[s.module]) badge = 'Off';
          else if (!isManager && !READONLY_PAGES.has(s.key) && data.access?.pages?.[s.key] === 'view') badge = 'View';
          return navLink(s.key === 'overview' ? `/servers/${id}` : `/servers/${id}/${s.key}`, s.icon, s.label, badge);
        }));
      }).filter(Boolean)
      : [];
  } else {
    head = h('div', { class: 'side-head' }, h('img', { class: 'side-avatar', src: dashLogo(), alt: '' }),
      h('div', { class: 'side-head-text' }, h('h2', { class: 'side-title' }, dashName()), h('p', { class: 'side-sub' }, 'Dashboard')));
    nav = kind === 'bot'
      ? [navGroup('Bot settings', BOT_PAGE.anchors.map(([id, label]) => navLink(`#${id}`, ANCHOR_ICONS[id], label)))]
      : [navGroup('Dashboard', [navLink('/', 'house', 'Your servers'), me.owner && navLink('/bot', 'settings', 'Bot settings')])];
  }
  el.side.replaceChildren(head, h('div', { class: 'side-nav' }, nav), h('div', { class: 'side-foot' },
    h('div', { class: 'account' },
      h('img', { class: 'account-avatar', src: me.user.avatarUrl ?? DEFAULT_AVATAR, alt: '' }),
      h('div', { class: 'account-text' }, h('p', { class: 'account-name' }, me.user.name), h('p', { class: 'account-sub' }, me.user.username)),
      button(null, { kind: 'ghost', icon: 'log-out', aria: 'Sign out', title: 'Sign out', onclick: signOut })),
    credit()));
  el.side.querySelector('.side-nav').scrollTop = keepScroll;
}

async function signOut() {
  if (dirty() && !confirm('Sign out and lose your unsaved changes?')) return;
  state.store = null;
  await fetch('/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  location.assign('/');
}

// ---- Toasts and the save bar ----------------------------------------------------------------

let toastTimer;
function toast(message, tone = 'info', iconName) {
  clearTimeout(toastTimer);
  const name = iconName ?? { success: 'check', error: 'triangle-alert', info: 'info' }[tone];
  const node = h('div', { class: `toast toast-${tone}` },
    icon(name, `icon${name === 'loader-circle' ? ' spin' : ''}`),
    h('p', null, message),
    button(null, { kind: 'ghost', small: true, icon: 'x', aria: 'Dismiss', onclick: () => node.remove() }));
  el.toasts.replaceChildren(node);
  if (tone !== 'error' && name !== 'loader-circle') toastTimer = setTimeout(() => node.remove(), 6000);
}

const dirty = () => Boolean(state.store) && !same(state.store.saved, state.store.draft);

function savebar() {
  el.barText = h('p', { class: 'savebar-text', 'aria-live': 'polite' });
  el.barReset = button('Reset', { kind: 'ghost', onclick: reset });
  el.barSave = button('Save changes', { kind: 'primary', onclick: save });
  el.bar = h('div', { class: 'savebar', role: 'region', 'aria-label': 'Unsaved changes', hidden: true }, el.barText, el.barReset, el.barSave);
  return el.bar;
}

function updateBar() {
  if (!el.bar?.isConnected) return;
  const changed = dirty();
  el.bar.hidden = !changed && !state.barError && !state.savedFlash;
  el.bar.classList.toggle('is-error', Boolean(state.barError));
  el.bar.classList.toggle('is-saved', !changed && state.savedFlash);
  let message = 'You have unsaved changes.';
  let iconName = 'pencil';
  if (state.barError) [message, iconName] = [state.barError, 'triangle-alert'];
  else if (!changed && state.savedFlash) [message, iconName] = ['Saved. The bot uses the new settings now.', 'check'];
  else if (state.nudged) [message, iconName] = ['Save or reset your changes before you leave this page.', 'hand'];
  el.barText.replaceChildren(icon(iconName), h('span', null, message));
  el.barReset.hidden = !changed;
  el.barSave.hidden = !changed;
  el.barSave.disabled = state.busy;
  el.barSave.querySelector('span').textContent = state.busy ? 'Saving…' : 'Save changes';
}

function nudge() {
  if (!el.bar) return;
  state.nudged = true;
  updateBar();
  el.bar.classList.remove('nudge');
  void el.bar.offsetWidth; // restart the animation
  el.bar.classList.add('nudge');
  el.barSave.focus();
}

function reset() {
  state.store.draft = clone(state.store.saved);
  state.barError = null;
  state.nudged = false;
  paint();
}

// "automod.mentions: must be…" becomes "Mention limit: must be…" using the labels the fields registered.
function friendly(message) {
  const match = /^([\w.[\]]+): (.*)$/.exec(message);
  if (!match) return message;
  const label = state.store.labels.get(match[1].replace(/\[(\d+)\]/g, (_, n) => `.${n - 1}`));
  return label ? `${label}: ${match[2]}` : message;
}

let savedTimer;
async function save() {
  const { store, view } = state;
  if (state.busy || !dirty()) return;
  if (view.form && !view.form.reportValidity()) return;
  const body = Object.fromEntries(Object.keys(store.draft).filter((key) => !same(store.draft[key], store.saved[key])).map((key) => [key, store.draft[key]]));
  state.busy = true;
  state.barError = null;
  updateBar();
  try {
    const res = await api(store.path, { method: 'PATCH', body });
    store.saved = res.settings;
    store.draft = clone(res.settings);
    if (view.page === BOT_PAGE) {
      if (res.updater) state.botData.updater = res.updater;
      Object.assign(state.me, await api('/me'));
    }
    state.busy = false;
    state.nudged = false;
    state.savedFlash = true;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => {
      state.savedFlash = false;
      updateBar();
    }, 2500);
    renderSide(view.page === BOT_PAGE ? 'bot' : 'server');
    paint();
  } catch (error) {
    state.busy = false;
    if (error.status !== 401) state.barError = friendly(error.message);
    updateBar();
  }
}

// ---- Pages ----------------------------------------------------------------------------------

function createCtx(page) {
  const { me, store } = state;
  const data = state.guild?.data ?? null;
  const isBot = page === BOT_PAGE;
  const isManager = isBot ? true : Boolean(data?.access?.manager ?? true);
  const readOnly = isBot ? false : !canEditPage(page.key);
  const channels = new Map(data?.channels.map((c) => [c.id, c.name]));
  const roles = new Map(data?.roles.map((r) => [r.id, r.name]));
  return {
    me,
    data,
    botData: state.botData,
    ui: state.ui,
    isManager,
    readOnly,
    canView: canViewPage,
    canEdit: canEditPage,
    get: (path) => getPath(state.store.draft, path),
    set(path, value, { refresh = false, focus } = {}) {
      if (readOnly) return;
      setPath(state.store.draft, path, value);
      state.barError = null;
      if (refresh) paint({ focus });
      else {
        paintPreview();
        updateBar();
      }
    },
    label(path, text) {
      store.labels.set(path, text);
      return fid(path);
    },
    color: (tone) => (isBot ? state.store.draft.colors[tone] ?? state.botData.config.colors[tone] : state.store.draft.appearance.colors[tone] ?? me.botPalette[tone]),
    e: (slot) => (isBot ? state.store.draft.emojis[slot] || me.slots[slot].unicode : state.store.draft.appearance.emojis[slot] || me.botEmojis[slot]),
    channel: (id) => (id ? channels.get(id) ?? null : null),
    role: (id) => (id ? roles.get(id) ?? null : null),
    bot: { name: me.bot.name, avatar: dashLogo(), bot: true },
    member: { name: me.user.name, avatar: me.user.avatarUrl ?? DEFAULT_AVATAR },
    vars: { user: `<@${me.user.id}>`, 'user.name': me.user.name, 'user.tag': me.user.username, 'user.id': me.user.id, server: data?.guild.name ?? 'your server', count: data?.guild.memberCount ?? 1, inviter: me.user.name, invites: 12 },
    names: { users: { [me.user.id]: me.user.name }, channels: Object.fromEntries(channels), roles: Object.fromEntries(roles) },
    dirty,
    refresh: (options) => paint(options),
    href: (key) => `/servers/${data.guild.id}${key === 'overview' ? '' : `/${key}`}`,
    fetch: (path) => api(isBot ? path : `/guilds/${data.guild.id}${path}`),
    post: (path, body) => api(isBot ? path : `/guilds/${data.guild.id}${path}`, { method: 'POST', body }),
    patch: (path, body) => api(isBot ? path : `/guilds/${data.guild.id}${path}`, { method: 'PATCH', body }),
    put: (path, body) => api(isBot ? path : `/guilds/${data.guild.id}${path}`, { method: 'PUT', body }),
    del: (path) => api(isBot ? path : `/guilds/${data.guild.id}${path}`, { method: 'DELETE', body: {} }),
    applySaved(settings) {
      state.store.saved = settings;
      state.store.draft = clone(settings);
      if (!isBot) renderSide('server');
      paint();
    },
    toast,
  };
}

function pageHead(page, ctx) {
  const overview = page.key === 'overview';
  const title = overview ? ctx.data.guild.name : page.label;
  const items = [h('div', { class: 'page-title' },
    overview ? guildIcon(ctx.data.guild, 'title-icon') : icon(page.icon, 'icon icon-title'),
    h('h1', { class: overview ? 'title-server' : 'pixel' }, title))];
  if (page.module) {
    const on = ctx.get(`modules.${page.module}`);
    items.push(h('label', { class: 'module-switch', for: 'module-switch' },
      h('span', { class: 'module-state' }, on ? 'On' : 'Off'),
      h('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'module-switch', checked: on, disabled: ctx.readOnly, 'aria-label': `${page.label} module`,
        onchange: (e) => ctx.set(`modules.${page.module}`, e.target.checked, { refresh: true, focus: 'module-switch' }) })));
  }
  if (page.intro) items.push(h('p', { class: 'page-intro' }, page.intro));
  if (ctx.readOnly && !READONLY_PAGES.has(page.key)) {
    items.push(h('div', { class: 'page-readonly-banner' },
      alert('info', 'eye', 'View-only access. You can review these settings, but only managers or editors can make changes.')));
  }
  return items;
}

function lockReadOnly(container) {
  if (!container) return;
  container.classList.add('is-readonly');
  for (const node of container.querySelectorAll('input, select, textarea, button')) {
    if (node.getAttribute('role') === 'tab' || node.hasAttribute('data-readonly-ok')) continue;
    node.disabled = true;
  }
}

function paintPreview() {
  const { view } = state;
  if (!view?.stage) return;
  const items = [view.page.preview(view.ctx)].flat(Infinity).filter(Boolean);
  const loose = items.every((node) => node.matches('.dc-msg, .dc-empty'));
  view.stage.replaceChildren();
  append(view.stage, loose ? [discord(items)] : items);
}

function paint({ focus } = {}) {
  const { view } = state;
  if (!view) return;
  const active = focus ?? document.activeElement?.id;
  const scroll = el.main.scrollTop;
  view.head.replaceChildren();
  append(view.head, pageHead(view.page, view.ctx));
  if (view.page.render) {
    view.body.replaceChildren();
    append(view.body, [view.page.render(view.ctx)]);
    if (view.ctx.readOnly && !READONLY_PAGES.has(view.page.key)) lockReadOnly(view.body);
  } else {
    view.form.replaceChildren();
    append(view.form, [view.page.form(view.ctx)]);
    if (view.ctx.readOnly && !READONLY_PAGES.has(view.page.key)) lockReadOnly(view.form);
    paintPreview();
  }
  updateBar();
  el.main.scrollTop = scroll;
  const target = active && document.getElementById(active);
  if (target) {
    target.focus({ preventScroll: true });
    if (focus) target.scrollIntoView({ block: 'nearest' }); // e.g. a row that was just added
  }
}

function mountPage(page) {
  state.ui = {};
  state.barError = null;
  state.nudged = false;
  state.savedFlash = false;
  const ctx = createCtx(page);
  const head = h('header', { class: 'page-head' });
  const form = page.render ? null : h('form', { class: 'form', onsubmit: (e) => {
    e.preventDefault();
    save();
  } });
  const stage = page.preview ? h('div', { class: 'stage-body' }) : null;
  const body = page.render
    ? h('div', { class: 'page-body' })
    : h('div', { class: `page-grid${stage ? '' : ' single'}` }, form, stage && h('aside', { class: 'stage', 'aria-label': 'Preview' },
      h('div', { class: 'stage-head' }, h('h2', { class: 'pixel' }, 'In Discord'), h('p', { class: 'stage-sub' }, 'Example messages with your settings')),
      stage));
  state.view = { page, ctx, head, form, stage, body };
  el.main.replaceChildren(h('div', { class: 'page' }, head, body, page.extra?.(ctx)), !ctx.readOnly && savebar());
  paint({ focus: null });
  el.main.scrollTop = 0;
  el.title.textContent = ctx.data?.guild.name ?? page.label;
}

function loading() {
  state.view = null;
  el.main.replaceChildren(h('div', { class: 'page page-loading' }, icon('loader-circle', 'icon spin'), h('span', null, 'Loading…')));
}

function problem(message, ...actions) {
  state.view = null;
  el.main.replaceChildren(h('div', { class: 'page' }, alert('error', 'triangle-alert', message), h('div', { class: 'action-row' }, actions)));
}

function homePage() {
  state.ticket += 1;
  state.guild = null;
  state.store = null;
  state.view = null;
  renderRail();
  renderSide('home');
  el.title.textContent = 'Your servers';
  document.title = `${dashName()} dashboard`;
  const list = state.guilds;
  const upd = state.me.owner ? state.me.update : null;
  el.main.replaceChildren(h('div', { class: 'page' },
    h('header', { class: 'page-head' },
      h('div', { class: 'page-title' }, icon('house', 'icon icon-title'), h('h1', { class: 'pixel' }, 'Your servers')),
      h('p', { class: 'page-intro' }, 'Servers you can open in the dashboard. Open one to view or change its settings.')),
    upd && h('div', { class: 'home-banner' }, alert('info', 'download',
      'Update available: ', h('code', { class: 'mono' }, upd.current), ' → ', h('code', { class: 'mono' }, upd.latest),
      upd.title ? ` — ${upd.title}. ` : '. ',
      h('a', { href: '/bot#updates' }, 'Open Updates'))),
    list.length
      ? h('ul', { class: 'server-list' }, list.map((g) => h('li', { class: 'server-row' },
        guildIcon(g, 'server-icon'),
        h('div', { class: 'server-text' }, h('p', { class: 'server-name' }, g.name), h('p', { class: 'server-sub' }, g.hasBot ? (g.manager === false ? 'Staff access' : 'Bot added') : 'Bot not added yet')),
        g.hasBot
          ? h('a', { class: 'btn btn-secondary', href: `/servers/${g.id}`, 'aria-label': `Open ${g.name}` }, h('span', null, 'Open'), icon('chevron-right'))
          : g.invite && h('a', { class: 'btn btn-primary', href: g.invite, target: '_blank', rel: 'noopener', 'aria-label': `Add the bot to ${g.name} (opens Discord)` }, icon('plus'), h('span', null, 'Add bot')))))
      : h('p', { class: 'empty' }, "You don't have access to any servers yet. You need the Manage Server permission or a staff dashboard role in a server."),
    h('p', { class: 'fine' }, 'Just added the bot? Reload this page. Missing a server? Sign out and back in to refresh the list.')));
}

async function serverPage(id, key) {
  const ticket = ++state.ticket;
  if (state.guild?.id !== id || !state.guild.data) {
    state.guild = { id, data: null };
    state.store = null;
    renderRail();
    renderSide('server');
    loading();
    try {
      const data = await api(`/guilds/${id}`);
      if (ticket !== state.ticket) return;
      state.guild.data = data;
      state.store = { saved: data.settings, draft: clone(data.settings), path: `/guilds/${id}/settings`, labels: new Map() };
    } catch (error) {
      if (ticket !== state.ticket || error.status === 401) return;
      state.guild = null;
      const invite = state.guilds.find((g) => g.id === id)?.invite;
      if (error.status === 404 && invite) return problem(error.message, h('a', { class: 'btn btn-primary', href: invite, target: '_blank', rel: 'noopener' }, icon('plus'), h('span', null, 'Add the bot')));
      return problem(error.message, h('a', { class: 'btn btn-secondary', href: '/' }, h('span', null, 'Back to your servers')));
    }
  }
  let page = BY_KEY.get(key);
  if (!page || !canViewPage(page.key)) {
    page = SECTIONS.find((s) => canViewPage(s.key)) ?? null;
    if (!page) {
      renderRail();
      renderSide('server');
      return problem('You do not have access to any dashboard pages in this server.', h('a', { class: 'btn btn-secondary', href: '/' }, h('span', null, 'Back to your servers')));
    }
  }
  const wanted = page.key === 'overview' ? `/servers/${id}` : `/servers/${id}/${page.key}`;
  if (location.pathname !== wanted) history.replaceState(null, '', wanted);
  state.path = wanted;
  renderRail();
  renderSide('server');
  mountPage(page);
  document.title = `${page.label} · ${state.guild.data.guild.name}`;
}

async function botPage() {
  const ticket = ++state.ticket;
  state.guild = null;
  state.store = null;
  renderRail();
  renderSide('bot');
  loading();
  try {
    state.botData = await api('/bot');
  } catch (error) {
    if (ticket === state.ticket && error.status !== 401) problem(error.message);
    return;
  }
  if (ticket !== state.ticket) return;
  state.store = { saved: state.botData.settings, draft: clone(state.botData.settings), path: '/bot', labels: new Map() };
  mountPage(BOT_PAGE);
  document.title = `Bot settings · ${dashName()}`;
}

function route() {
  state.path = location.pathname;
  el.layout.classList.remove('nav-open');
  const match = /^\/servers\/(\d{17,20})(?:\/([a-z]+))?\/?$/.exec(state.path);
  if (match) return serverPage(match[1], match[2] ?? 'overview');
  if (state.path === '/bot' && state.me.owner) return botPage();
  if (state.path !== '/') history.replaceState(null, '', '/');
  state.path = '/';
  return homePage();
}

function go(path) {
  if (path === location.pathname) return;
  if (dirty()) return nudge();
  history.pushState(null, '', path);
  route();
}

// ---- Wiring ---------------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || !el.layout || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.getAttribute('href').startsWith('#')) {
    el.layout.classList.remove('nav-open');
    return;
  }
  const url = new URL(a.href);
  if (a.target || url.origin !== location.origin || /^\/(auth|api)\//.test(url.pathname)) return;
  e.preventDefault();
  go(url.pathname);
});

window.addEventListener('popstate', () => {
  // Jumping to a section on the same page (#health) is not a page change.
  if (location.pathname === state.path) return;
  if (dirty()) {
    history.pushState(null, '', state.path);
    nudge();
    return;
  }
  route();
});

window.addEventListener('beforeunload', (e) => {
  if (dirty()) e.preventDefault();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && el.layout?.classList.contains('nav-open')) {
    setNav(false);
    el.menu.focus();
  }
});

async function boot() {
  try {
    state.me = await api('/me');
    state.guilds = await api('/guilds');
  } catch (error) {
    if (error.status !== 401) fatal(error.message);
    return;
  }
  applyBrand();
  shell();
  route();
}

boot();
