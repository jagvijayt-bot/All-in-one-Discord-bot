// Who can use this bot and its dashboard.
//
// ALLOWED_GUILDS in .env lists the servers the bot may be in. It leaves any other server the
// moment it joins. Leave it empty to let anyone with the invite link add the bot.
//
// The dashboard hides itself: without a session or a pass it answers "Error" to every page, so
// its address looks like a dead site. Passes are signed links the bot sends privately (/dashboard).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Events, PermissionFlagsBits as P } from 'discord.js';
import { kv } from './db.js';
import { getGuild, STAFF_PAGE_KEYS } from './settings.js';
import { dashboardUrl } from './util.js';

export const allowedGuilds = () => new Set((process.env.ALLOWED_GUILDS ?? '').split(',').map((id) => id.trim()).filter(Boolean));
export const isPrivate = () => allowedGuilds().size > 0;
export const isAllowed = (guildId) => !isPrivate() || allowedGuilds().has(guildId);

// ---- Granular dashboard permissions ---------------------------------------------------------

const GRANTABLE_PAGES = new Set(STAFF_PAGE_KEYS);

// Maps top-level guild settings sections to the dashboard page that edits them.
// Sections omitted here (including `staff` and any future manager-only sections) fail closed.
export const SETTING_SECTION_PAGE = {
  appearance: 'appearance',
  moderation: 'moderation',
  automod: 'automod',
  logging: 'logging',
  welcome: 'welcome',
  leveling: 'leveling',
  music: 'music',
  tickets: 'tickets',
  tempvoice: 'tempvoice',
  autoresponder: 'autoresponder',
  autothreads: 'autothreads',
  events: 'events',
  invites: 'invites',
  rolemenus: 'rolemenus',
  suggestions: 'suggestions',
  starboard: 'starboard',
  customcommands: 'customcommands',
  minecraft: 'minecraft',
  alerts: 'alerts',
  counting: 'counting',
  games: 'games',
  stats: 'stats',
};

const MODULE_PAGE = {
  ...SETTING_SECTION_PAGE,
  schedules: 'schedules',
};

// Maps every staff-accessible /api/guilds/:guildId subpath to its page key.
// Unmapped routes (/export, /import, permission editor, or unknown routes) stay Manage-Server-only.
const ROUTE_PAGES = [
  [/^\/analytics$/, 'insights'],
  [/^\/audit$/, 'audit'],
  [/^\/embeds(?:\/templates(?:\/\d+)?|\/send|\/edit)?$/, 'embeds'],
  [/^\/cards\/welcome\.png$/, 'welcome'],
  [/^\/cards\/rank\.png$/, 'leveling'],
  [/^\/schedules(?:\/\d+(?:\/send)?)?$/, 'schedules'],
  [/^\/minecraft\/\d+\/publish$/, 'minecraft'],
  [/^\/alerts(?:\/resolve|\/\d+\/test)$/, 'alerts'],
  [/^\/welcome\/test$/, 'welcome'],
  [/^\/stats\/(?:create|remove)$/, 'stats'],
  [/^\/rolemenus\/(?:colors|\d+\/publish)$/, 'rolemenus'],
  [/^\/tickets\/(?:panels\/\d+\/publish|transcripts(?:\/\d+(?:\/text)?)?)$/, 'tickets'],
  [/^\/emojis\/import$/, 'appearance'],
  [/^\/leaderboard$/, 'leveling'],
  [/^\/invites\/leaderboard$/, 'invites'],
  [/^\/cases$/, 'moderation'],
];

export const isGuildManager = (member) => Boolean(member?.permissions?.has?.(P.ManageGuild));

function memberRoleIds(member) {
  if (!member?.roles) return [];
  if (member.roles.cache && typeof member.roles.cache.keys === 'function') {
    return [...member.roles.cache.keys()];
  }
  if (Array.isArray(member.roles)) return member.roles;
  return [];
}

// Resolves a guild member's dashboard permissions. Manage Server gets full access; otherwise
// roles configured under `settings.staff.roles` are combined (edit beats view).
export function resolveDashboardAccess(member, settings = null) {
  if (!member?.guild || !isAllowed(member.guild.id)) {
    return { allowed: false, manager: false, pages: {} };
  }
  if (isGuildManager(member)) {
    const pages = Object.fromEntries([...STAFF_PAGE_KEYS, 'staff'].map((key) => [key, 'edit']));
    return { allowed: true, manager: true, pages };
  }
  const rules = (settings ?? getGuild(member.guild.id))?.staff?.roles ?? [];
  if (!rules.length) return { allowed: false, manager: false, pages: {} };

  const roleSet = new Set(memberRoleIds(member));
  const pages = {};
  for (const rule of rules) {
    if (!rule?.role || rule.role === member.guild.id || !roleSet.has(rule.role)) continue;
    for (const entry of rule.pages ?? []) {
      if (!GRANTABLE_PAGES.has(entry?.page)) continue;
      if (entry.access === 'edit') pages[entry.page] = 'edit';
      else if (entry.access === 'view' && !pages[entry.page]) pages[entry.page] = 'view';
    }
  }
  return { allowed: Object.keys(pages).length > 0, manager: false, pages };
}

export function canViewPage(access, pageKey) {
  if (!access?.allowed) return false;
  if (access.manager) return true;
  if (!pageKey || !GRANTABLE_PAGES.has(pageKey)) return false;
  return access.pages?.[pageKey] === 'view' || access.pages?.[pageKey] === 'edit';
}

export function canEditPage(access, pageKey) {
  if (!access?.allowed) return false;
  if (access.manager) return true;
  if (!pageKey || !GRANTABLE_PAGES.has(pageKey)) return false;
  return access.pages?.[pageKey] === 'edit';
}

export function routePageKey(subpath) {
  const clean = String(subpath || '/').replace(/\/+$/, '') || '/';
  for (const [pattern, page] of ROUTE_PAGES) {
    if (pattern.test(clean)) return page;
  }
  return null;
}

export function settingsPatchAllowed(access, currentSettings, body) {
  if (!access?.allowed) return false;
  if (access.manager) return true;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  if (!keys.length) return false;

  for (const key of keys) {
    if (key === 'modules') {
      const modPatch = body.modules;
      if (!modPatch || typeof modPatch !== 'object' || Array.isArray(modPatch)) return false;
      const modKeys = Object.keys(modPatch);
      if (!modKeys.length) return false;
      const currentMods = currentSettings?.modules ?? {};
      let anyChanged = false;
      for (const mk of modKeys) {
        if (!Object.hasOwn(currentMods, mk)) return false;
        if (modPatch[mk] === currentMods[mk]) continue;
        anyChanged = true;
        const owningPage = Object.hasOwn(MODULE_PAGE, mk) ? MODULE_PAGE[mk] : null;
        if (!canEditPage(access, 'modules') && !(owningPage && canEditPage(access, owningPage))) {
          return false;
        }
      }
      if (!anyChanged && !canEditPage(access, 'modules')) return false;
      continue;
    }
    const page = Object.hasOwn(SETTING_SECTION_PAGE, key) ? SETTING_SECTION_PAGE[key] : null;
    if (!page || !canEditPage(access, page)) return false;
  }
  return true;
}

export function authorizeGuildRequest(access, method, subpath, { settings = null, body = null } = {}) {
  if (!access?.allowed) return { ok: false, error: 'You need the Manage Server permission in that server.' };
  if (access.manager) return { ok: true };

  const clean = String(subpath || '/').replace(/\/+$/, '') || '/';
  const verb = String(method || 'GET').toUpperCase();

  if (verb === 'GET' && clean === '/') return { ok: true };
  if (verb === 'PATCH' && clean === '/settings') {
    return settingsPatchAllowed(access, settings, body)
      ? { ok: true }
      : { ok: false, error: 'You do not have permission to change those settings.' };
  }

  const page = routePageKey(clean);
  if (!page) return { ok: false, error: 'You need the Manage Server permission for that.' };
  if (verb === 'GET') {
    return canViewPage(access, page)
      ? { ok: true }
      : { ok: false, error: 'You do not have permission to view this page.' };
  }
  return canEditPage(access, page)
    ? { ok: true }
    : { ok: false, error: 'You do not have permission to edit this page.' };
}

// Members who may open the dashboard for their server, and so may see links to it.
export const canOpenDashboard = (member, settings = null) => resolveDashboardAccess(member, settings).allowed;

async function leaveIfNotAllowed(guild) {
  if (isAllowed(guild.id)) return;
  console.log(`[access] Left ${guild.name} (${guild.id}): it is not in ALLOWED_GUILDS.`);
  await guild.leave().catch((error) => console.warn(`[access] Could not leave ${guild.id}: ${error.message}`));
}

export async function startAccess(client) {
  for (const guild of [...client.guilds.cache.values()]) await leaveIfNotAllowed(guild);
  client.on(Events.GuildCreate, (guild) => leaveIfNotAllowed(guild).catch((error) => console.warn(`[access] ${guild.id}: ${error.message}`)));
}

// ---- Signed passes --------------------------------------------------------------------------

function passKey() {
  let key = kv.get('dashboard:passKey');
  if (!key) {
    key = randomBytes(32).toString('base64url');
    kv.set('dashboard:passKey', key);
  }
  return key;
}

const sign = (text) => createHmac('sha256', passKey()).update(text).digest('base64url');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// A pass carries a dashboard path and an expiry time.
export function makePass(path, ttlMs) {
  const body = Buffer.from(JSON.stringify({ p: path, e: Date.now() + ttlMs })).toString('base64url');
  return `${body}.${sign(body)}`;
}

// The pass's { p, e } when it is genuine and not expired, else null.
export function readPass(pass) {
  const [body, sig, extra] = String(pass ?? '').split('.');
  if (!body || !sig || extra !== undefined || !same(sig, sign(body))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return typeof data.p === 'string' && data.e > Date.now() ? data : null;
  } catch {
    return null;
  }
}

// A private, one-hour link into the dashboard. Only send it in replies only the member can see.
export function dashboardLink(path = '/') {
  const base = dashboardUrl();
  return base ? `${base}/go/${makePass(path, 3_600_000)}` : null;
}
