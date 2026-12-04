// The visual permission editor: which roles can do what in one channel.
// The curated list is small on purpose; Administrator and the other staff-level permissions can
// never be handed out here, and the same hierarchy rules as givenRoleProblem apply.
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { UserError } from '../util.js';

// The columns of the grid. Keys are discord.js permission names.
export const EDIT_PERMISSIONS = [
  { key: 'ViewChannel', label: 'View Channel' },
  { key: 'SendMessages', label: 'Send Messages' },
  { key: 'ReadMessageHistory', label: 'Read Message History' },
  { key: 'Connect', label: 'Connect' },
  { key: 'Speak', label: 'Speak' },
  { key: 'AddReactions', label: 'Add Reactions' },
  { key: 'AttachFiles', label: 'Attach Files' },
  { key: 'EmbedLinks', label: 'Embed Links' },
  { key: 'UseExternalEmojis', label: 'Use External Emojis' },
  { key: 'MentionEveryone', label: 'Mention Everyone' },
  { key: 'ManageMessages', label: 'Manage Messages' },
  { key: 'CreatePublicThreads', label: 'Create Threads' },
].map((permission) => ({ ...permission, flag: P[permission.key] }));

const EDIT_KEYS = new Set(EDIT_PERMISSIONS.map((permission) => permission.key));

// Staff-level permissions this editor must never grant.
export const BLOCKED_KEYS = new Set([
  'Administrator',
  'ManageGuild',
  'ManageRoles',
  'ManageChannels',
  'ManageWebhooks',
  'BanMembers',
  'KickMembers',
  'ModerateMembers',
]);

const CHANNEL_KINDS = {
  [ChannelType.GuildText]: 'text',
  [ChannelType.GuildAnnouncement]: 'announcement',
  [ChannelType.GuildForum]: 'forum',
  [ChannelType.GuildVoice]: 'voice',
  [ChannelType.GuildStageVoice]: 'stage',
  [ChannelType.GuildCategory]: 'category',
};

// Why this role may not be edited from the dashboard, or null. `position` values come from
// discord.js (higher means a stronger role). The server owner skips their own role check but the
// bot still needs a role above the target.
export function roleEditProblem({ name, position, selfPosition, botPosition, owner }) {
  if (!owner && position >= selfPosition) {
    return `You can only change roles below your own highest role, and ${name} is not.`;
  }
  if (position >= botPosition) {
    return `The bot's highest role needs to be above ${name}. Move the bot's role higher in Server Settings › Roles.`;
  }
  return null;
}

// Why one cell change is refused, or null. Only allowing a permission needs it to be one the
// person already has; taking a permission away is never an escalation.
export function cellProblem({ key, value, can }) {
  if (BLOCKED_KEYS.has(key) || !EDIT_KEYS.has(key)) return 'That permission cannot be changed from the dashboard.';
  if (value === 'allow' && !can) return "You don't have that permission yourself, so you cannot allow it.";
  return null;
}

// The current state of one permission for a role.
export function triState(overwrite, flag) {
  if (!overwrite) return 'neutral';
  if (overwrite.allow?.has(flag)) return 'allow';
  if (overwrite.deny?.has(flag)) return 'deny';
  return 'neutral';
}

// What the grid sends for one role: true (allow), false (deny) or null (neutral) per column.
// Adding a role to a channel of the wrong type is refused by Discord itself.
export function overwriteOptions(row) {
  const allow = new Set(Array.isArray(row?.allow) ? row.allow : []);
  const deny = new Set(Array.isArray(row?.deny) ? row.deny : []);
  return Object.fromEntries(EDIT_PERMISSIONS.map(({ key }) => [key, allow.has(key) ? true : deny.has(key) ? false : null]));
}

function channelSummary(channel, guild) {
  const parent = channel.parentId ? guild.channels.cache.get(channel.parentId) : null;
  return {
    id: channel.id,
    name: channel.name,
    kind: CHANNEL_KINDS[channel.type] ?? 'text',
    parent: parent ? { id: parent.id, name: parent.name } : null,
  };
}

function overwriteFor(channel, roleId) {
  const manager = channel.permissionOverwrites;
  return manager?.cache?.get(roleId) ?? manager?.get?.(roleId) ?? null;
}

// Everything the page needs for one channel: the roles (with whether they can be edited) and the
// current allow/neutral/deny state of every cell.
export function channelPermissions(guild, member, channelId) {
  const channel = guild.channels.cache.get(channelId);
  if (!channel) throw new UserError("That channel no longer exists. Pick another one.");
  const everyoneId = guild.id;
  const owner = member.id === guild.ownerId;
  const selfPosition = member.roles?.highest?.position ?? 0;
  const bot = guild.members?.me;
  const botPosition = bot?.roles?.highest?.position ?? 0;
  const roles = [...guild.roles.cache.values()]
    .sort((a, b) => b.position - a.position)
    .map((role) => {
      const problem = roleEditProblem({ name: role.name, position: role.position, selfPosition, botPosition, owner });
      return {
        id: role.id,
        name: role.name,
        color: role.color ? role.hexColor : null,
        position: role.position,
        everyone: role.id === everyoneId,
        editable: !problem,
        reason: problem,
      };
    });
  const cells = {};
  for (const role of roles) {
    const overwrite = overwriteFor(channel, role.id);
    cells[role.id] = Object.fromEntries(EDIT_PERMISSIONS.map(({ key, flag }) => [key, triState(overwrite, flag)]));
  }
  return {
    channel: channelSummary(channel, guild),
    roles,
    cells,
    permissions: EDIT_PERMISSIONS.map(({ key, label }) => ({ key, label })),
    self: {
      owner,
      manageRoles: Boolean(member.permissions?.has(P.ManageRoles)),
      manageChannels: Boolean(member.permissions?.has(P.ManageChannels)),
    },
    bot: { manageRoles: Boolean(bot?.permissions?.has(P.ManageRoles)), position: botPosition },
  };
}

// Applies the changed cells. Every refused cell is skipped with a plain reason, the rest are
// written to Discord. Returns how many cells changed and the refusals.
export async function applyPermissionPlan(guild, member, channelId, rows) {
  const owner = member.id === guild.ownerId;
  const self = member.permissions;
  if (!owner && !(self?.has(P.ManageRoles) && self?.has(P.ManageChannels))) {
    throw new UserError('You need the Manage Roles and Manage Channels permissions to change channel permissions.');
  }
  const bot = guild.members?.me;
  if (!bot?.permissions?.has(P.ManageRoles)) {
    throw new UserError('The bot needs the Manage Roles permission to change channel permissions.');
  }
  const channel = guild.channels.cache.get(channelId);
  if (!channel) throw new UserError("That channel no longer exists. Pick another one.");
  if (!Array.isArray(rows)) throw new UserError('Pick a channel first.');
  const selfPosition = member.roles?.highest?.position ?? 0;
  const botPosition = bot.roles?.highest?.position ?? 0;
  const actor = member.user?.username ?? member.id;
  const refused = [];
  let applied = 0;
  for (const row of rows) {
    const role = guild.roles.cache.get(row?.id);
    if (!role) continue;
    const roleProblem = roleEditProblem({ name: role.name, position: role.position, selfPosition, botPosition, owner });
    if (roleProblem) {
      refused.push({ roleId: role.id, role: role.name, permission: null, label: 'Any change', reason: roleProblem });
      continue;
    }
    const wanted = overwriteOptions(row);
    const current = overwriteFor(channel, role.id);
    const options = {};
    for (const { key, label, flag } of EDIT_PERMISSIONS) {
      const state = wanted[key] === true ? 'allow' : wanted[key] === false ? 'deny' : 'neutral';
      if (state === triState(current, flag)) continue;
      const problem = cellProblem({ key, value: state, can: Boolean(self?.has(flag)) });
      if (problem) {
        refused.push({ roleId: role.id, role: role.name, permission: key, label, reason: problem });
        continue;
      }
      options[key] = wanted[key];
    }
    if (!Object.keys(options).length) continue;
    await channel.permissionOverwrites.edit(role.id, options, { reason: `Dashboard permission editor: ${actor}` });
    applied += Object.keys(options).length;
  }
  return { applied, refused };
}
