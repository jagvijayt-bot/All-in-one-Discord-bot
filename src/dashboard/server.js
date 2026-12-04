// Web dashboard: Discord login, the settings API, and the dashboard app itself.
// Runs in the same process as the bot so it can read live server data.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { ChannelType, DiscordAPIError, PermissionFlagsBits as P } from 'discord.js';
import config from '../../config.js';
import { authorizeGuildRequest, isAllowed, isPrivate, makePass, readPass, resolveDashboardAccess } from '../access.js';
import { getAnalytics } from '../analytics.js';
import { addressKey, clientAddress, createLimiter, guardServer, isLoopback, isProxied } from './limits.js';
import { sanitizeCss } from './branding.js';
import { applyPermissionPlan, channelPermissions } from './permissions.js';
import { diffSettings, exportGuildSettings, importGuildSettings, listAudit, recordAudit } from '../audit.js';
import { applyPresence } from '../bot.js';
import { renderRankCard, renderWelcomeCard } from '../cards.js';
import { sql } from '../db.js';
import { clearLogs, getHealth, getLogs } from '../diagnostics.js';
import { formatEmoji, importGuildEmojis, installApplicationEmojis, SLOTS } from '../emojis.js';
import { defaults, getBot, getGuild, guildSchema, MODULES, patchBot, patchGuild, SettingsError } from '../settings.js';
import { brand, emojiFor, palette } from '../theme.js';
import {
  applyUpdate,
  checkForUpdates,
  dismissRollbackReport,
  getUpdaterState,
  handleWebhook,
  requestRestart,
  rescheduleUpdater,
} from '../updater.js';
import { dashboardPort, dashboardUrl, fill, givenRoleProblem, inviteUrl, memberVars, roleGrants, UserError } from '../util.js';
import { resolveFeedTarget, sendTestAlert, twitchConfigured } from '../features/alerts.js';
import { getCountingState } from '../features/counting.js';
import { syncGuildCommands, validateCustomCommands } from '../features/customcommands.js';
import { deleteTemplate, editSentEmbed, listSentEmbeds, listTemplates, saveTemplate, sendEmbed } from '../features/embeds.js';
import { inviteLeaderboard, syncGuildInvites } from '../features/invites.js';
import { leaderboard, levelInfo } from '../features/leveling.js';
import { publishMinecraftPanel } from '../features/minecraft.js';
import { createColorRoles, publishMenu } from '../features/rolemenus.js';
import { createSchedule, deleteSchedule, listSchedules, sendScheduleNow, updateSchedule } from '../features/schedules.js';
import { createStatsChannels, removeStatsChannels, validateStatsTemplates } from '../features/stats.js';
import { publishTicketPanel } from '../features/tickets.js';
import { sendWelcome } from '../features/welcome.js';
import { validateWorkflows } from '../features/workflows.js';
import { importMee6Levels } from '../mee6.js';
import { deleteTranscript, formatTranscriptText, getTranscript, listTranscripts } from '../ticket-store.js';

const API = 'https://discord.com/api/v10';
const SESSION_COOKIE = 'melon_session';
const STATE_COOKIE = 'melon_login';
const PASS_COOKIE = 'melon_pass';
const PASS_TTL = 30 * 86_400_000;
const SESSION_TTL = 7 * 86_400_000;
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const ICONS_FILE = fileURLToPath(new URL('../icons.js', import.meta.url));

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function readCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    try {
      out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // ignore malformed cookies
    }
  }
  return out;
}

function sameText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

async function discordGet(path, token) {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Discord ${path} answered ${res.status}`);
  return res.json();
}

// Only servers the user can manage are listed.
function canManage(guild) {
  const perms = BigInt(guild.permissions ?? 0);
  return guild.owner || (perms & P.Administrator) === P.Administrator || (perms & P.ManageGuild) === P.ManageGuild;
}

const CHANNEL_KINDS = {
  [ChannelType.GuildText]: 'text',
  [ChannelType.GuildAnnouncement]: 'announcement',
  [ChannelType.GuildForum]: 'forum',
  [ChannelType.GuildVoice]: 'voice',
  [ChannelType.GuildStageVoice]: 'stage',
  [ChannelType.GuildCategory]: 'category',
};

// Discord channel names: lowercase, dashes instead of spaces, at most 100 characters.
function channelName(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

function guildPayload(guild, access = null) {
  const me = guild.members.me;
  const count = (query, ...args) => sql(query).get(guild.id, ...args).count;
  const rawSettings = getGuild(guild.id);
  const settings = access && !access.manager ? { ...rawSettings, staff: { roles: [] } } : rawSettings;
  return {
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }),
      memberCount: guild.memberCount,
      premiumTier: guild.premiumTier,
      premiumSubscriptionCount: guild.premiumSubscriptionCount ?? 0,
    },
    channels: guild.channels.cache
      .filter((c) => CHANNEL_KINDS[c.type])
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map((c) => ({ id: c.id, name: c.name, kind: CHANNEL_KINDS[c.type], parentId: c.parentId })),
    roles: guild.roles.cache
      .filter((r) => r.id !== guild.id)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color ? r.hexColor : null, managed: r.managed, assignable: !r.managed && me.roles.highest.comparePositionTo(r) > 0 })),
    emojis: guild.emojis.cache.map((e) => ({ id: e.id, name: e.name, url: e.imageURL({ size: 64 }), code: formatEmoji(e) })),
    botPermissions: {
      manageGuild: me.permissions.has(P.ManageGuild),
      manageRoles: me.permissions.has(P.ManageRoles),
      manageChannels: me.permissions.has(P.ManageChannels),
      manageExpressions: me.permissions.has(P.ManageGuildExpressions),
      moderate: me.permissions.has([P.BanMembers, P.KickMembers, P.ModerateMembers]),
    },
    settings,
    ...(access ? { access: { manager: access.manager, pages: access.pages } } : {}),
    counting: getCountingState(guild.id),
    stats: {
      cases: count('SELECT COUNT(*) AS count FROM cases WHERE guild_id = ?'),
      ranked: count('SELECT COUNT(*) AS count FROM levels WHERE guild_id = ?'),
      tickets: count('SELECT COUNT(*) AS count FROM tickets WHERE guild_id = ?'),
      giveaways: count('SELECT COUNT(*) AS count FROM giveaways WHERE guild_id = ? AND ended = 0'),
    },
  };
}

const userName = (client, id) => client.users.cache.get(id)?.username ?? `Unknown (${id})`;

// What /healthz reports: no names, IDs or addresses.
function health(client) {
  const up = Boolean(client.isReady?.()) && client.ws?.status === 0;
  return { up, body: { status: up ? 'ok' : 'down', uptime: Math.round(process.uptime()) } };
}

// With the dashboard off, /healthz still answers, on this machine only (for Docker's health check).
function healthOnly(client) {
  const server = createServer((req, res) => {
    if (req.url !== '/healthz') return res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Error');
    const { up, body } = health(client);
    return res.writeHead(up ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
  });
  server.on('error', (error) => console.warn(`[dashboard] The health check could not start: ${error.message}`));
  return server.listen(dashboardPort(), '127.0.0.1');
}

export function startDashboard(client) {
  const secret = process.env.DISCORD_CLIENT_SECRET;
  const base = dashboardUrl();
  if (!secret || !base) {
    console.log('[dashboard] Off. Set DISCORD_CLIENT_SECRET and DASHBOARD_URL in .env to turn it on.');
    return healthOnly(client);
  }
  const origin = new URL(base).origin;
  const secure = base.startsWith('https://');
  const redirectUri = `${base}/auth/callback`;
  const cookie = (name, value, maxAgeMs) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`;

  const app = express();
  app.disable('x-powered-by');

  // Hidden by default: without a session or a pass cookie, every page answers a bare "Error", so
  // the address looks like a dead site. The bot hands out passes privately through /dashboard.
  const limiter = createLimiter();
  setInterval(() => limiter.sweep(), 60_000).unref();
  const hidden = (res) => {
    limiter.miss(res.locals.visitor);
    return res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Error');
  };
  const hasSession = (req) => {
    const token = readCookies(req)[SESSION_COOKIE];
    const row = token && sql('SELECT expires_at FROM sessions WHERE id = ?').get(sha256(token));
    return Boolean(row && row.expires_at > Date.now());
  };
  app.use((req, res, next) => {
    res.locals.visitor = addressKey(clientAddress(req));
    const wait = limiter.hit(res.locals.visitor, req.path);
    if (!wait) return next();
    return res.status(429).set({ 'Retry-After': String(wait), 'Cache-Control': 'no-store' }).type('text/plain').send('Too many requests');
  });
  app.use((req, res, next) => {
    if (req.path === '/healthz') {
      // Tunnel traffic also arrives from this machine, but carries the visitor's address in a header.
      if (!isLoopback(req.socket.remoteAddress) || isProxied(req)) return hidden(res);
      const { up, body } = health(client);
      return res.status(up ? 200 : 503).set('Cache-Control', 'no-store').json(body);
    }
    if (req.path.startsWith('/go/')) {
      const pass = readPass(req.path.slice(4));
      if (!pass) return hidden(res);
      const path = /^\/(?!\/)[\w\-/]*$/.test(pass.p) ? pass.p : '/';
      res.append('Set-Cookie', cookie(PASS_COOKIE, makePass('', PASS_TTL), PASS_TTL));
      return res.redirect(hasSession(req) ? path : `/auth/login?next=${encodeURIComponent(path)}`);
    }
    if ((req.method === 'POST' && req.path === '/webhooks/github') || hasSession(req) || readPass(readCookies(req)[PASS_COOKIE])) return next();
    return hidden(res);
  });
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://cdn.discordapp.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  // ---- Login with Discord -------------------------------------------------------------------
  app.get('/auth/login', (req, res) => {
    const state = randomBytes(16).toString('hex');
    const next = typeof req.query.next === 'string' && /^\/(?!\/)[\w\-/]*$/.test(req.query.next) ? req.query.next : '/';
    res.append('Set-Cookie', cookie(STATE_COOKIE, `${state}|${next}`, 600_000));
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({ client_id: client.application.id, redirect_uri: redirectUri, response_type: 'code', scope: 'identify guilds', state, prompt: 'none' });
    res.redirect(url.toString());
  });

  app.get('/auth/callback', async (req, res) => {
    const [expected, next = '/'] = (readCookies(req)[STATE_COOKIE] ?? '').split('|');
    res.append('Set-Cookie', cookie(STATE_COOKIE, '', 0));
    const { code, state } = req.query;
    if (typeof code !== 'string' || typeof state !== 'string' || !expected || !sameText(state, expected)) return res.redirect('/?error=login');

    const tokenRes = await fetch(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.application.id, client_secret: secret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
    });
    if (!tokenRes.ok) {
      console.warn(`[dashboard] Login failed: Discord answered ${tokenRes.status}. Check DISCORD_CLIENT_SECRET and that ${redirectUri} is listed under OAuth2 > Redirects in the Developer Portal.`);
      return res.redirect('/?error=login');
    }
    const { access_token: accessToken } = await tokenRes.json();
    const [user, guilds] = await Promise.all([discordGet('/users/@me', accessToken), discordGet('/users/@me/guilds', accessToken)]);
    // The access token is only needed for those two calls, so it is revoked straight away.
    fetch(`${API}/oauth2/token/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.application.id, client_secret: secret, token: accessToken }),
    }).catch(() => {});

    // Only managers or granted staff of allowed servers (and bot owners) get in. Anyone else gets
    // the bare error and loses the pass, so the site stays dark for them.
    const accessible = [];
    for (const g of guilds) {
      if (!isAllowed(g.id)) continue;
      if (canManage(g)) {
        accessible.push({ id: g.id, name: g.name, icon: g.icon, managed: true });
        continue;
      }
      const botGuild = client.guilds.cache.get(g.id);
      if (!botGuild || !getGuild(g.id).staff.roles.length) continue;
      const member = await botGuild.members.fetch(user.id).catch(() => null);
      if (member && resolveDashboardAccess(member).allowed) {
        accessible.push({ id: g.id, name: g.name, icon: g.icon, managed: false });
      }
    }
    if (!accessible.length && !client.owners.has(user.id)) {
      res.append('Set-Cookie', cookie(PASS_COOKIE, '', 0));
      return hidden(res);
    }

    const token = randomBytes(32).toString('base64url');
    sql('INSERT INTO sessions (id, user, guilds, expires_at) VALUES (?, ?, ?, ?)').run(
      sha256(token),
      JSON.stringify({ id: user.id, username: user.username, name: user.global_name ?? user.username, avatar: user.avatar }),
      JSON.stringify(accessible),
      Date.now() + SESSION_TTL,
    );
    res.append('Set-Cookie', cookie(SESSION_COOKIE, token, SESSION_TTL));
    return res.redirect(next);
  });

  app.post('/auth/logout', (req, res) => {
    const token = readCookies(req)[SESSION_COOKIE];
    if (token) sql('DELETE FROM sessions WHERE id = ?').run(sha256(token));
    res.append('Set-Cookie', cookie(SESSION_COOKIE, '', 0));
    res.status(204).end();
  });

  // ---- GitHub Push Webhook (optional, verified with UPDATE_WEBHOOK_SECRET) -------------------
  app.post('/webhooks/github', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    const result = handleWebhook({
      event: req.get('x-github-event') || '',
      rawBody,
      signature: req.get('x-hub-signature-256') || '',
    });
    if (result.status >= 400) return hidden(res);
    return res.status(result.status).json(result.body);
  });

  // ---- API ------------------------------------------------------------------------------------
  const api = express.Router();
  api.use(express.json({ limit: '256kb' }));

  // Every API call needs a session. Changes must be JSON from this site's own pages.
  api.use((req, res, next) => {
    if (req.method !== 'GET') {
      const from = req.get('origin');
      if (from && from !== origin) return res.status(403).json({ error: 'Blocked a request from another site.' });
      if (!req.is('application/json')) return res.status(415).json({ error: 'Send JSON.' });
    }
    const token = readCookies(req)[SESSION_COOKIE];
    const row = token && sql('SELECT * FROM sessions WHERE id = ?').get(sha256(token));
    if (!row || row.expires_at < Date.now()) return res.status(401).json({ error: 'Please sign in again.' });
    req.user = JSON.parse(row.user);
    req.userGuilds = JSON.parse(row.guilds);
    req.isOwner = client.owners.has(req.user.id);
    return next();
  });

  // Checked live on every request: the bot must be in the server and the user must have Manage Server or a granted staff role.
  api.param('guildId', async (req, res, next, guildId) => {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || !isAllowed(guildId)) return res.status(404).json({ error: "The bot isn't in that server." });
    const member = await guild.members.fetch(req.user.id).catch(() => null);
    const access = resolveDashboardAccess(member);
    if (!access.allowed) return res.status(403).json({ error: 'You need the Manage Server permission in that server.' });
    req.guild = guild;
    req.member = member;
    req.access = access;
    return next();
  });

  // Enforces granular per-page access on every /api/guilds/:guildId route (fail-closed for unmapped routes).
  api.use('/guilds/:guildId', (req, res, next) => {
    if (req.access?.manager) return next();
    const check = authorizeGuildRequest(req.access, req.method, req.path, {
      settings: getGuild(req.guild.id),
      body: req.body,
    });
    if (!check.ok) return res.status(403).json({ error: check.error });
    return next();
  });

  // Settings that hand out roles (join roles, level rewards, role menus) may only change if the
  // person saving could hand out every role in them, so Manage Server can't be turned into Admin.
  function checkRoleGrants(req, before, after) {
    const was = roleGrants(before);
    for (const [key, grant] of Object.entries(roleGrants(after))) {
      if (JSON.stringify(grant.who) === JSON.stringify(was[key]?.who)) continue;
      for (const id of grant.roles) {
        const role = req.guild.roles.cache.get(id);
        const problem = role && givenRoleProblem(role, req.member);
        if (problem) throw new UserError(problem);
      }
    }
  }

  const ownerOnly = (req, res, next) => (req.isOwner ? next() : res.status(403).json({ error: 'Only bot owners can change bot settings.' }));
  const busy = new Set(); // one emoji upload at a time per target

  let appEmojis = { at: 0, list: [] };
  async function applicationEmojis() {
    if (Date.now() - appEmojis.at > 60_000) {
      const fetched = await client.application.emojis.fetch().catch(() => null);
      appEmojis = { at: Date.now(), list: fetched ? fetched.map((e) => ({ id: e.id, name: e.name, url: e.imageURL({ size: 64 }), code: formatEmoji(e) })) : appEmojis.list };
    }
    return appEmojis.list;
  }

  api.get('/me', async (req, res) => {
    const upd = req.isOwner ? getUpdaterState() : null;
    res.json({
      user: { ...req.user, avatarUrl: req.user.avatar ? `https://cdn.discordapp.com/avatars/${req.user.id}/${req.user.avatar}.png?size=64` : null },
      owner: req.isOwner,
      bot: { id: client.user.id, name: client.user.username, avatarUrl: client.user.displayAvatarURL({ size: 128 }), invite: !isPrivate() || req.isOwner ? inviteUrl(client) : null },
      brand: brand(),
      dashboard: { name: getBot().dashboard.name, logo: getBot().dashboard.logo, accent: getBot().dashboard.accent },
      modules: MODULES,
      slots: SLOTS,
      defaults: defaults(guildSchema),
      botPalette: palette(null),
      botEmojis: Object.fromEntries(Object.keys(SLOTS).map((key) => [key, emojiFor(null, key)])),
      appEmojis: await applicationEmojis(),
      twitchConfigured: twitchConfigured(),
      update: upd?.lastCheck?.available && upd.lastCheck.latest
        ? { current: upd.current.label, latest: upd.lastCheck.latest.label, title: upd.lastCheck.latest.title }
        : null,
    });
  });

  api.get('/guilds', async (req, res) => {
    const byId = new Map();
    for (const g of req.userGuilds) {
      if (!isAllowed(g.id)) continue;
      if (!client.guilds.cache.has(g.id)) {
        if (g.managed !== false) {
          byId.set(g.id, {
            id: g.id,
            name: g.name,
            icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
            hasBot: false,
            manager: true,
            invite: !isPrivate() || req.isOwner ? inviteUrl(client, g.id) : null,
          });
        }
        continue;
      }
      byId.set(g.id, null);
    }

    for (const guild of client.guilds.cache.values()) {
      if (!isAllowed(guild.id)) continue;
      const inSession = byId.has(guild.id);
      const hasStaffRules = getGuild(guild.id).staff.roles.length > 0;
      if (!inSession && !hasStaffRules) continue;
      const member = await guild.members.fetch(req.user.id).catch(() => null);
      const access = resolveDashboardAccess(member);
      if (access.allowed) {
        byId.set(guild.id, {
          id: guild.id,
          name: guild.name,
          icon: guild.iconURL({ size: 128 }),
          hasBot: true,
          manager: access.manager,
          invite: !isPrivate() || req.isOwner ? inviteUrl(client, guild.id) : null,
        });
      } else {
        byId.delete(guild.id);
      }
    }

    const list = [...byId.values()].filter(Boolean);
    list.sort((a, b) => Number(b.hasBot) - Number(a.hasBot) || a.name.localeCompare(b.name));
    res.json(list);
  });

  api.get('/guilds/:guildId', (req, res) => res.json(guildPayload(req.guild, req.access)));

  api.get('/guilds/:guildId/analytics', (req, res) => {
    const days = Number.parseInt(req.query.days, 10);
    res.json(getAnalytics(req.guild, { days }));
  });

  api.patch('/guilds/:guildId/settings', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? { ...req.body } : req.body;
    if (body?.customcommands?.commands !== undefined) {
      body.customcommands = {
        ...body.customcommands,
        commands: validateCustomCommands(body.customcommands.commands, client.commands),
      };
    }
    if (body?.stats !== undefined) validateStatsTemplates(body.stats);
    if (body?.workflows?.items !== undefined) validateWorkflows(body.workflows.items);
    const before = getGuild(req.guild.id);
    checkRoleGrants(req, before, body);
    const settings = patchGuild(req.guild.id, body);
    const changes = diffSettings(before, settings);
    if (changes.length) {
      const summary = `Updated ${changes.length} setting${changes.length === 1 ? '' : 's'}`;
      recordAudit(req.guild.id, req.user, 'settings', summary, changes);
    }
    if (body?.customcommands !== undefined || body?.modules?.customcommands !== undefined) {
      await syncGuildCommands(req.guild, client.commands);
    }
    if (body?.modules?.invites === true) {
      await syncGuildInvites(req.guild).catch(() => {});
    }
    res.json({ settings: req.access?.manager ? settings : { ...settings, staff: { roles: [] } } });
  });

  // ---- Setup wizard and visual permission editor ----------------------------------------------
  // Creates a text channel for the first-run checklist. A plain UserError names the missing
  // permission, so the wizard can say what to fix instead of failing quietly.
  api.post('/guilds/:guildId/channels', async (req, res) => {
    const name = channelName(req.body?.name);
    if (!name) throw new UserError('Type a channel name, like welcome or mod-log.');
    if (!req.guild.members.me?.permissions?.has(P.ManageChannels)) {
      throw new UserError('The bot needs the Manage Channels permission to create a channel. Give its role that permission in Server Settings › Roles.');
    }
    const channel = await req.guild.channels.create({
      name,
      type: ChannelType.GuildText,
      reason: `Created from the dashboard by ${req.user.username}`,
    });
    recordAudit(req.guild.id, req.user, 'settings', `Created the channel #${channel.name}`);
    res.status(201).json({
      channel: { id: channel.id, name: channel.name, parentId: channel.parentId ?? null },
      channels: guildPayload(req.guild).channels,
    });
  });

  api.get('/guilds/:guildId/permissions', (req, res) => {
    const channelId = typeof req.query.channelId === 'string' ? req.query.channelId : '';
    if (!channelId) throw new UserError('Pick a channel first.');
    res.json(channelPermissions(req.guild, req.member, channelId));
  });

  api.put('/guilds/:guildId/permissions/:channelId', async (req, res) => {
    const channelId = req.params.channelId;
    const { applied, refused } = await applyPermissionPlan(req.guild, req.member, channelId, req.body?.roles ?? []);
    if (applied) {
      const name = req.guild.channels.cache.get(channelId)?.name ?? channelId;
      recordAudit(req.guild.id, req.user, 'settings', `Changed ${applied} permission${applied === 1 ? '' : 's'} in #${name}`);
    }
    res.json({ ...channelPermissions(req.guild, req.member, channelId), applied, refused });
  });

  // ---- Phase 2: Audit log, Export/Import & Embed builder --------------------------------------
  api.get('/guilds/:guildId/audit', (req, res) => {
    const action = typeof req.query.action === 'string' ? req.query.action : 'all';
    const limit = Number.parseInt(req.query.limit, 10) || 50;
    const offset = Number.parseInt(req.query.offset, 10) || 0;
    res.json(listAudit(req.guild.id, { action, limit, offset }));
  });

  api.get('/guilds/:guildId/export', (req, res) => {
    res.json(exportGuildSettings(req.guild.id));
  });

  api.post('/guilds/:guildId/import', async (req, res) => {
    const { payload, stripIds = false, dryRun = false } = req.body ?? {};
    const preview = importGuildSettings(req.guild.id, payload, { stripIds: Boolean(stripIds), dryRun: true });
    checkRoleGrants(req, getGuild(req.guild.id), preview.settings);
    const result = dryRun ? preview : importGuildSettings(req.guild.id, payload, { stripIds: Boolean(stripIds) });
    if (!dryRun) {
      recordAudit(
        req.guild.id,
        req.user,
        'import',
        `Imported settings (${result.changes.length} change${result.changes.length === 1 ? '' : 's'}${stripIds ? ', IDs stripped' : ''})`,
        result.changes,
      );
      if (result.changes.some((c) => c.path.startsWith('customcommands') || c.path === 'modules.customcommands')) {
        await syncGuildCommands(req.guild, client.commands).catch(() => {});
      }
      if (result.changes.some((c) => c.path === 'modules.invites' && c.after === true)) {
        await syncGuildInvites(req.guild).catch(() => {});
      }
    }
    res.json(result);
  });

  api.get('/guilds/:guildId/embeds', (req, res) => {
    res.json({ templates: listTemplates(req.guild.id), sent: listSentEmbeds(req.guild.id) });
  });

  api.post('/guilds/:guildId/embeds/templates', (req, res) => {
    const template = saveTemplate(req.guild.id, req.body ?? {});
    res.json({ template, templates: listTemplates(req.guild.id) });
  });

  api.delete('/guilds/:guildId/embeds/templates/:id', (req, res) => {
    deleteTemplate(req.guild.id, req.params.id);
    res.json({ deleted: true, templates: listTemplates(req.guild.id) });
  });

  api.post('/guilds/:guildId/embeds/send', async (req, res) => {
    const { channelId, payload, label } = req.body ?? {};
    const sent = await sendEmbed(req.guild, channelId, payload, label);
    recordAudit(req.guild.id, req.user, 'embeds', `Sent embed "${sent.label}" to #${req.guild.channels.cache.get(channelId)?.name ?? channelId}`);
    res.json({ sent, sentList: listSentEmbeds(req.guild.id) });
  });

  api.post('/guilds/:guildId/embeds/edit', async (req, res) => {
    const { channelId, messageId, payload } = req.body ?? {};
    const edited = await editSentEmbed(req.guild, { channelId, messageId }, payload);
    recordAudit(req.guild.id, req.user, 'embeds', `Edited embed message ${messageId}`);
    res.json({ edited, sent: listSentEmbeds(req.guild.id) });
  });

  // ---- Phase 3: Live PNG Card Previews --------------------------------------------------------
  const hexOr = (value, fallback) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback);

  api.get('/guilds/:guildId/cards/welcome.png', async (req, res) => {
    const saved = getGuild(req.guild.id).welcome;
    const baseColors = palette(req.guild.id);
    const colors = { ...baseColors, primary: hexOr(req.query.color, baseColors.primary) };
    const displayName = req.member.displayName ?? req.user.name;
    const vars = { ...memberVars(req.member), user: displayName, inviter: displayName, invites: 12 };
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.slice(0, 80) : saved.cardTitle;
    const rawSubtitle = typeof req.query.subtitle === 'string' ? req.query.subtitle.slice(0, 120) : saved.cardSubtitle;
    const style = ['minimal', 'accent', 'pixel'].includes(req.query.style) ? req.query.style : saved.cardStyle;
    const png = await renderWelcomeCard({
      username: req.member.displayName ?? req.user.name,
      memberCount: req.guild.memberCount,
      serverName: req.guild.name,
      title: fill(rawTitle, vars),
      subtitle: fill(rawSubtitle, vars),
      style,
      avatarUrl: req.member.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? null,
      colors,
    });
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).send(png);
  });

  api.get('/guilds/:guildId/cards/rank.png', async (req, res) => {
    const baseColors = palette(req.guild.id);
    const colors = { ...baseColors, primary: hexOr(req.query.color, baseColors.primary) };
    const png = await renderRankCard({
      username: req.member.displayName ?? req.user.name,
      rank: 1,
      level: 5,
      currentXp: 145,
      neededXp: 245,
      totalXp: 1120,
      avatarUrl: req.member.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? null,
      colors,
    });
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).send(png);
  });

  // ---- Phase 4: Scheduled Announcements -------------------------------------------------------
  api.get('/guilds/:guildId/schedules', (req, res) => {
    res.json(listSchedules(req.guild.id));
  });

  api.post('/guilds/:guildId/schedules', (req, res) => {
    const schedule = createSchedule(req.guild.id, req.body ?? {});
    recordAudit(req.guild.id, req.user, 'settings', `Created schedule "${schedule.name}"`);
    res.status(201).json(schedule);
  });

  api.patch('/guilds/:guildId/schedules/:id', (req, res) => {
    const schedule = updateSchedule(req.guild.id, req.params.id, req.body ?? {});
    recordAudit(req.guild.id, req.user, 'settings', `Updated schedule "${schedule.name}"`);
    res.json(schedule);
  });

  api.delete('/guilds/:guildId/schedules/:id', (req, res) => {
    const result = deleteSchedule(req.guild.id, req.params.id);
    recordAudit(req.guild.id, req.user, 'settings', `Deleted schedule #${req.params.id}`);
    res.json(result);
  });

  api.post('/guilds/:guildId/schedules/:id/send', async (req, res) => {
    res.json(await sendScheduleNow(req.guild, req.params.id));
  });

  // ---- Phase 5: Minecraft Panels & Social Alerts ----------------------------------------------
  api.post('/guilds/:guildId/minecraft/:index/publish', async (req, res) => {
    const servers = getGuild(req.guild.id).minecraft.servers;
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || !servers[index]) throw new UserError('That Minecraft server no longer exists. Save your changes and try again.');
    const messageId = await publishMinecraftPanel(req.guild, servers[index]);
    const next = servers.map((server, i) => (i === index ? { ...server, messageId } : server));
    res.json({ settings: patchGuild(req.guild.id, { minecraft: { servers: next } }) });
  });

  api.post('/guilds/:guildId/alerts/resolve', async (req, res) => {
    const { platform, handle } = req.body ?? {};
    res.json(await resolveFeedTarget(platform, handle));
  });

  api.post('/guilds/:guildId/alerts/:index/test', async (req, res) => {
    const feeds = getGuild(req.guild.id).alerts.feeds;
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || !feeds[index]) throw new UserError('That alert feed no longer exists. Save your changes and try again.');
    await sendTestAlert(req.guild, feeds[index]);
    res.json({ ok: true });
  });

  api.post('/guilds/:guildId/welcome/test', async (req, res) => {
    await sendWelcome(req.member);
    res.json({ ok: true });
  });

  api.post('/guilds/:guildId/stats/create', async (req, res) => {
    const result = await createStatsChannels(req.guild);
    recordAudit(req.guild.id, req.user, 'settings', 'Created or synced server stats channels');
    res.json({ ...result, channels: guildPayload(req.guild).channels });
  });

  api.post('/guilds/:guildId/stats/remove', async (req, res) => {
    const result = await removeStatsChannels(req.guild);
    recordAudit(req.guild.id, req.user, 'settings', 'Removed server stats channels');
    res.json({ ...result, channels: guildPayload(req.guild).channels });
  });

  // Creates color roles under the bot's role and adds a one-at-a-time dropdown menu for them.
  api.post('/guilds/:guildId/rolemenus/colors', async (req, res) => {
    const menus = getGuild(req.guild.id).rolemenus.menus;
    if (menus.length >= 20) throw new UserError('This server already has 20 role menus. Delete one first.');
    const menu = await createColorRoles(req.guild, req.member);
    recordAudit(req.guild.id, req.user, 'rolemenus', 'Created color roles and a color menu');
    res.json({ settings: patchGuild(req.guild.id, { rolemenus: { menus: [...menus, menu] } }) });
  });

  api.post('/guilds/:guildId/rolemenus/:index/publish', async (req, res) => {
    const menus = getGuild(req.guild.id).rolemenus.menus;
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || !menus[index]) throw new UserError('That role menu no longer exists. Save your changes and try again.');
    const messageId = await publishMenu(req.guild, menus[index], req.member);
    const next = menus.map((menu, i) => (i === index ? { ...menu, messageId } : menu));
    recordAudit(req.guild.id, req.user, 'rolemenus', `Published role menu "${menus[index].title}"`);
    res.json({ settings: patchGuild(req.guild.id, { rolemenus: { menus: next } }) });
  });

  // ---- Tickets v2: Panels & Transcript Viewer -------------------------------------------------
  api.post('/guilds/:guildId/tickets/panels/:index/publish', async (req, res) => {
    const panels = getGuild(req.guild.id).tickets.panels;
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || !panels[index]) throw new UserError('That ticket panel no longer exists. Save your changes and try again.');
    const messageId = await publishTicketPanel(req.guild, panels[index], index);
    const next = panels.map((panel, i) => (i === index ? { ...panel, messageId } : panel));
    recordAudit(req.guild.id, req.user, 'settings', `Published ticket panel "${panels[index].title}"`);
    res.json({ settings: patchGuild(req.guild.id, { tickets: { panels: next } }) });
  });

  api.get('/guilds/:guildId/tickets/transcripts', (req, res) => {
    const limit = Number.parseInt(req.query.limit, 10) || 50;
    const offset = Number.parseInt(req.query.offset, 10) || 0;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const category = typeof req.query.category === 'string' ? req.query.category : '';
    res.json(listTranscripts(req.guild.id, { limit, offset, q, category }));
  });

  api.get('/guilds/:guildId/tickets/transcripts/:id', (req, res) => {
    const transcript = getTranscript(req.guild.id, req.params.id);
    if (!transcript) return res.status(404).json({ error: 'Transcript not found.' });
    return res.json(transcript);
  });

  api.get('/guilds/:guildId/tickets/transcripts/:id/text', (req, res) => {
    const transcript = getTranscript(req.guild.id, req.params.id);
    if (!transcript) return res.status(404).json({ error: 'Transcript not found.' });
    const safeName = String(transcript.channelName || `ticket-${transcript.id}`).replace(/[^a-zA-Z0-9._-]/g, '-');
    res.set({
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeName}.txt"`,
      'Cache-Control': 'no-store',
    }).send(formatTranscriptText(transcript));
  });

  api.delete('/guilds/:guildId/tickets/transcripts/:id', (req, res) => {
    const result = deleteTranscript(req.guild.id, req.params.id);
    recordAudit(req.guild.id, req.user, 'settings', `Deleted ticket transcript #${req.params.id}`);
    res.json(result);
  });

  api.post('/guilds/:guildId/emojis/import', async (req, res) => {
    const keys = Array.isArray(req.body.slots) ? req.body.slots.filter((key) => Object.hasOwn(SLOTS, key)) : [];
    if (!keys.length) throw new UserError('Pick at least one emoji to import.');
    if (busy.has(req.guild.id)) throw new UserError('An emoji import is already running for this server.');
    busy.add(req.guild.id);
    try {
      const { emojis, error } = await importGuildEmojis(req.guild, palette(req.guild.id), keys);
      const settings = Object.keys(emojis).length ? patchGuild(req.guild.id, { appearance: { emojis } }) : getGuild(req.guild.id);
      res.json({ settings, imported: Object.values(emojis).filter(Boolean).length, error: error?.message ?? null, emojis: guildPayload(req.guild).emojis });
    } finally {
      busy.delete(req.guild.id);
    }
  });

  api.get('/guilds/:guildId/leaderboard', (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const rows = leaderboard(req.guild.id, 25, (page - 1) * 25);
    res.json(rows.map((row, i) => {
      const member = req.guild.members.cache.get(row.user_id);
      return {
        rank: (page - 1) * 25 + i + 1,
        userId: row.user_id,
        name: member?.displayName ?? userName(client, row.user_id),
        avatarUrl: member?.displayAvatarURL({ size: 64 }) ?? null,
        xp: row.xp,
        level: levelInfo(row.xp).level,
      };
    }));
  });

  const mee6Busy = new Set();
  api.post('/guilds/:guildId/import/mee6', async (req, res) => {
    if (mee6Busy.has(req.guild.id)) throw new UserError('A MEE6 import is already running for this server.');
    mee6Busy.add(req.guild.id);
    try {
      const summary = await importMee6Levels(req.guild.id);
      recordAudit(req.guild.id, req.user, 'import', `Imported MEE6 levels: ${summary.raised} raised, ${summary.kept} already higher`);
      res.json({ summary });
    } finally {
      mee6Busy.delete(req.guild.id);
    }
  });

  api.get('/guilds/:guildId/invites/leaderboard', (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(50, Number.parseInt(req.query.limit, 10) || 10));
    const rows = inviteLeaderboard(req.guild.id, limit, (page - 1) * limit);
    res.json(rows.map((row, i) => {
      const member = req.guild.members.cache.get(row.user_id);
      return {
        rank: (page - 1) * limit + i + 1,
        userId: row.user_id,
        name: member?.displayName ?? userName(client, row.user_id),
        avatarUrl: member?.displayAvatarURL?.({ size: 64 }) ?? client.users.cache.get(row.user_id)?.displayAvatarURL?.({ size: 64 }) ?? null,
        total: row.total,
        regular: row.regular,
        leaves: row.leaves,
        fakes: row.fakes,
      };
    }));
  });

  api.get('/guilds/:guildId/cases', (req, res) => {
    const rows = sql('SELECT * FROM cases WHERE guild_id = ? ORDER BY id DESC LIMIT 50').all(req.guild.id);
    res.json(rows.map((c) => ({
      id: c.id,
      action: c.action,
      user: userName(client, c.user_id),
      userId: c.user_id,
      moderator: userName(client, c.mod_id),
      reason: c.reason,
      duration: c.duration,
      active: Boolean(c.active),
      createdAt: c.created_at,
    })));
  });

  // Bot-wide settings (owners only).
  api.get('/bot', ownerOnly, (req, res) => {
    res.json({
      settings: getBot(),
      config: { brand: config.brand, colors: config.colors, presence: config.presence },
      stats: {
        servers: client.guilds.cache.size,
        members: client.guilds.cache.reduce((sum, g) => sum + g.memberCount, 0),
        uptime: client.uptime,
        ping: client.ws.ping,
      },
      updater: getUpdaterState(),
      health: getHealth(client),
      logs: getLogs({ limit: 100 }),
      webhookUrl: `${base}/webhooks/github`,
    });
  });

  api.patch('/bot', ownerOnly, (req, res) => {
    const settings = patchBot(req.body);
    if (req.body.presence) applyPresence(client);
    if (req.body.updater) rescheduleUpdater();
    res.json({ settings, updater: getUpdaterState() });
  });

  api.post('/bot/update/check', ownerOnly, async (req, res) => {
    const check = await checkForUpdates({ notify: false });
    res.json({ check, updater: getUpdaterState() });
  });

  api.post('/bot/update/apply', ownerOnly, async (req, res) => {
    const result = await applyUpdate({ force: Boolean(req.body?.force), trigger: 'dashboard' });
    res.json({ result, updater: getUpdaterState() });
  });

  api.post('/bot/update/dismiss-rollback', ownerOnly, (req, res) => {
    dismissRollbackReport();
    res.json({ updater: getUpdaterState() });
  });

  api.post('/bot/restart', ownerOnly, (req, res) => {
    res.json(requestRestart());
  });

  api.get('/bot/health', ownerOnly, (req, res) => {
    const level = typeof req.query.level === 'string' ? req.query.level : 'all';
    res.json({
      health: getHealth(client),
      logs: getLogs({ level, limit: 100 }),
      updater: getUpdaterState(),
    });
  });

  api.post('/bot/logs/clear', ownerOnly, (req, res) => {
    clearLogs();
    res.json({ logs: [], health: getHealth(client) });
  });

  api.post('/bot/emojis/install', ownerOnly, async (req, res) => {
    const keys = Array.isArray(req.body.slots) ? req.body.slots.filter((key) => Object.hasOwn(SLOTS, key)) : Object.keys(SLOTS);
    if (busy.has('app')) throw new UserError('The emoji pack is already being installed.');
    busy.add('app');
    try {
      const { emojis, error } = await installApplicationEmojis(client, palette(null), keys);
      const settings = Object.keys(emojis).length ? patchBot({ emojis }) : getBot();
      appEmojis.at = 0;
      res.json({ settings, installed: Object.values(emojis).filter(Boolean).length, error: error?.message ?? null, appEmojis: await applicationEmojis() });
    } finally {
      busy.delete('app');
    }
  });

  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));

  // Turns known problems into a readable message for the dashboard.
  api.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof SettingsError || error instanceof UserError) return res.status(400).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'That request was not valid JSON.' });
    if (error instanceof DiscordAPIError && error.code === 50013) return res.status(400).json({ error: 'The bot is missing a permission for that in this server.' });
    console.error(`[dashboard] ${req.method} ${req.originalUrl} failed:`, error);
    return res.status(500).json({ error: 'Something went wrong. The error was logged for the bot owner.' });
  });

  app.use('/api', api);

  // ---- The dashboard app ----------------------------------------------------------------------
  // Owner-added CSS, served as a normal same-origin stylesheet after the gate and cleaned of
  // anything that would load another site or escape the stylesheet.
  app.get('/custom.css', (req, res) => {
    res.set({ 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }).send(sanitizeCss(getBot().dashboard.css));
  });
  app.get('/icons.js', (req, res) => res.type('text/javascript').sendFile(ICONS_FILE));
  // The browser checks every file again (a quick 304 when unchanged). The file names stay the same
  // across updates, so a long cache would keep running the old dashboard after an update.
  app.use(express.static(PUBLIC_DIR, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path.startsWith('/auth/')) return next();
    return res.sendFile('index.html', { root: PUBLIC_DIR, headers: { 'Cache-Control': 'no-cache' } });
  });

  // Anything that slips through still looks like a dead site: no stack traces, no page.
  app.use((error, req, res, next) => {
    console.error(`[dashboard] ${req.method} ${req.path} failed:`, error);
    hidden(res);
  });

  // Expired sessions are removed hourly.
  const sweep = () => sql('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  sweep();
  setInterval(sweep, 3_600_000).unref();

  const port = dashboardPort();
  // With Cloudflare Tunnel the dashboard only listens on this machine, so IP:port answers nothing.
  const tunnel = Boolean(process.env.CLOUDFLARE_TUNNEL_TOKEN);
  const server = app.listen(port, tunnel ? '127.0.0.1' : '0.0.0.0', () =>
    console.log(`[dashboard] Listening on port ${port}${tunnel ? ' (this machine only, for the tunnel)' : ''}. Sign in with the link from /dashboard in your server.`),
  );
  return guardServer(server);
}
