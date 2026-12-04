// Small helpers shared by features: durations, templates, moderation checks, links.
import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';

// Permissions requested in the invite link: what every feature needs, without Administrator.
export const INVITE_PERMISSIONS = new PermissionsBitField([
  P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.EmbedLinks, P.AttachFiles,
  P.ReadMessageHistory, P.AddReactions, P.UseExternalEmojis, P.ManageMessages, P.ManageChannels, P.ManageRoles,
  P.ManageGuild, P.ManageGuildExpressions, P.KickMembers, P.BanMembers, P.ModerateMembers, P.ViewAuditLog, P.Connect, P.Speak,
  P.MoveMembers,
]).bitfield;

export function inviteUrl(client, guildId) {
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', client.application.id);
  url.searchParams.set('scope', 'bot applications.commands');
  url.searchParams.set('permissions', INVITE_PERMISSIONS.toString());
  if (guildId) {
    url.searchParams.set('guild_id', guildId);
    url.searchParams.set('disable_guild_select', 'true');
  }
  return url.toString();
}

// Public dashboard link, or null when the dashboard is not configured.
export const dashboardUrl = (path = '') =>
  process.env.DASHBOARD_URL ? `${process.env.DASHBOARD_URL.replace(/\/+$/, '')}${path}` : null;

// The dashboard's port: PORT, else Pterodactyl's SERVER_PORT, else 3000.
export const dashboardPort = () => Number(process.env.PORT || process.env.SERVER_PORT || 3000);

// Permissions a role the bot hands out (role menus, join roles, level rewards) may never carry,
// since anyone who clicks the menu, joins or levels up would get them.
const DANGEROUS = [
  ['Administrator', P.Administrator], ['Manage Server', P.ManageGuild], ['Manage Roles', P.ManageRoles],
  ['Manage Channels', P.ManageChannels], ['Manage Webhooks', P.ManageWebhooks], ['Ban Members', P.BanMembers],
  ['Kick Members', P.KickMembers], ['Timeout Members', P.ModerateMembers],
];

// Why the bot must not hand out `role`, or null when it may. With `member` (the person setting it
// up), roles at or above their own highest role are refused too, unless they own the server.
export function givenRoleProblem(role, member = null) {
  const perm = DANGEROUS.find(([, flag]) => role.permissions.has(flag));
  if (perm) return `The ${role.name} role has the ${perm[0]} permission, so the bot won't hand it out. Remove that permission from the role first.`;
  if (member && member.id !== role.guild.ownerId && member.roles.highest.comparePositionTo(role) <= 0) {
    return `You can only hand out roles below your own highest role, and ${role.name} isn't.`;
  }
  return null;
}

// For each feature that hands out roles and is present in a (partial) settings object: `who`, the
// part that decides who gets which role, and `roles`, the role IDs handed out.
export function roleGrants(s) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const ids = (value) => list(value).filter((id) => typeof id === 'string');
  const out = {};
  if (s?.welcome?.autoroles !== undefined) out.autoroles = { who: ids(s.welcome.autoroles), roles: ids(s.welcome.autoroles) };
  if (s?.welcome?.botRoles !== undefined) out.botRoles = { who: ids(s.welcome.botRoles), roles: ids(s.welcome.botRoles) };
  if (s?.leveling?.rewards !== undefined) {
    const rewards = list(s.leveling.rewards);
    out.rewards = { who: rewards.map((r) => [r?.level, r?.role]), roles: ids(rewards.map((r) => r?.role)) };
  }
  if (s?.invites?.rewards !== undefined) {
    const rewards = list(s.invites.rewards);
    out.inviteRewards = { who: rewards.map((r) => [r?.invites, r?.role]), roles: ids(rewards.map((r) => r?.role)) };
  }
  if (s?.rolemenus?.menus !== undefined) {
    const menus = list(s.rolemenus.menus);
    const roles = (m) => list(m?.roles).map((r) => r?.role);
    out.menus = { who: menus.map((m) => [m?.requiredRole ?? null, Boolean(m?.single), roles(m)]), roles: ids(menus.flatMap(roles)) };
  }
  if (s?.workflows?.items !== undefined) {
    const items = list(s.workflows.items);
    const roleActions = (w) => list(w?.actions).filter((a) => a?.type === 'addRole' || a?.type === 'removeRole');
    out.workflows = {
      who: items.map((w) => [w?.enabled, w?.trigger, w?.conditions, roleActions(w).map((a) => [a?.type, a?.role])]),
      roles: ids(items.flatMap((w) => roleActions(w).map((a) => a?.role))),
    };
  }
  return out;
}

// Reason stored in the Discord audit log, naming the moderator who used the command.
export const auditReason = (user, reason) => `${user.username}: ${reason || 'No reason given'}`.slice(0, 512);

// Thrown for expected problems ("that user isn't in the server"). The command router shows the
// message to the user instead of logging it as a crash.
export class UserError extends Error {}

export const ID_RE = /^\d{17,20}$/;

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

// "10m", "1h30m", "2d" -> milliseconds. Returns null for anything else.
export function parseDuration(input) {
  const text = String(input ?? '').toLowerCase().replace(/\s+/g, '');
  if (!/^(\d+[smhdw])+$/.test(text)) return null;
  let ms = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+)([smhdw])/g)) ms += Number(amount) * UNITS[unit];
  return ms > 0 && Number.isSafeInteger(ms) ? ms : null;
}

// 93784000 -> "1d 2h". Shows the two largest units.
export function formatDuration(ms) {
  let rest = Math.round(ms / 1000);
  const parts = [];
  for (const [unit, size] of [['d', 86_400], ['h', 3_600], ['m', 60], ['s', 1]]) {
    if (rest >= size) {
      parts.push(`${Math.floor(rest / size)}${unit}`);
      rest %= size;
    }
  }
  return parts.slice(0, 2).join(' ') || '0s';
}

// 225000 -> "3:45", 3725000 -> "1:02:05"
export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export const truncate = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// Replaces {name} placeholders. Unknown placeholders are left as they are.
export const fill = (template, vars) =>
  template.replace(/\{([\w.]+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match));

export const memberVars = (member) => ({
  user: `<@${member.id}>`,
  'user.name': member.displayName ?? member.user.username,
  'user.tag': member.user.username,
  'user.id': member.id,
  server: member.guild.name,
  count: member.guild.memberCount,
});

// Why `actor` may not moderate `target`, or null when the action is allowed.
// Checks the moderator's role position, and the bot's unless the action is bot-side only (warns).
export function moderationBlock(actor, target, verb, { botActs = true } = {}) {
  const { guild } = actor;
  const me = guild.members.me;
  if (target.id === actor.id) return `You can't ${verb} yourself.`;
  if (target.id === guild.ownerId) return `You can't ${verb} the server owner.`;
  if (target.id === me.id) return `I can't ${verb} myself.`;
  if (actor.id !== guild.ownerId && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    return `**${target.user.username}** has a role equal to or higher than yours.`;
  }
  if (botActs && me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    return `My highest role needs to be above **${target.user.username}**'s highest role.`;
  }
  return null;
}

export const progressBar = (position, duration, size = 14) => {
  if (!duration) return '▬'.repeat(size);
  const filled = Math.min(size - 1, Math.round((position / duration) * (size - 1)));
  return `${'▬'.repeat(filled)}●${'▬'.repeat(size - 1 - filled)}`;
};
