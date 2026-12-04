// Small helpers shared by features: durations, templates, moderation checks, links.
import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';

// Permissions requested in the invite link: what every feature needs, without Administrator.
export const INVITE_PERMISSIONS = new PermissionsBitField([
  P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.EmbedLinks, P.AttachFiles,
  P.ReadMessageHistory, P.AddReactions, P.UseExternalEmojis, P.ManageMessages, P.ManageChannels, P.ManageRoles,
  P.ManageGuildExpressions, P.KickMembers, P.BanMembers, P.ModerateMembers, P.ViewAuditLog, P.Connect, P.Speak,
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
