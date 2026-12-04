// Custom commands: per-server native slash commands configured in the dashboard.
import { InteractionContextType, MessageFlags, PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';
import { getGuild, moduleOn } from '../settings.js';
import { embed, reply, theme } from '../theme.js';
import { fill, memberVars, UserError } from '../util.js';

const MAX_COMMANDS = 25;
const NAME_RE = /^[a-z0-9_-]{1,32}$/;
const cooldowns = new Map(); // "guildId:commandName:userId" -> expiresAtMs

function toReservedSet(reservedNames) {
  if (!reservedNames) return new Set();
  if (reservedNames instanceof Map) return new Set([...reservedNames.keys()].map((k) => String(k).toLowerCase()));
  return new Set([...reservedNames].map((k) => String(k).toLowerCase()));
}

// Validates a server's custom command list: valid Discord command names, no duplicates,
// and no collisions with Melon's built-in global slash commands.
export function validateCustomCommands(commands, reservedNames = new Set()) {
  if (!Array.isArray(commands)) throw new UserError('Custom commands must be a list.');
  if (commands.length > MAX_COMMANDS) throw new UserError(`You can have up to ${MAX_COMMANDS} custom commands.`);

  const reserved = toReservedSet(reservedNames);
  const seen = new Set();
  const normalized = [];

  for (const cmd of commands) {
    const raw = String(cmd?.name ?? '').trim();
    const name = raw.toLowerCase();
    if (!NAME_RE.test(name)) {
      throw new UserError(
        `Custom command "${raw || '(empty)'}" must be 1–32 characters using only lowercase letters, numbers, hyphens, or underscores.`,
      );
    }
    if (seen.has(name)) {
      throw new UserError(`Duplicate custom command "/${name}". Each command name must be unique.`);
    }
    if (reserved.has(name)) {
      throw new UserError(`"/${name}" is already a built-in command. Choose a different name.`);
    }
    seen.add(name);
    normalized.push({ ...cmd, name });
  }

  return normalized;
}

function commandEntryToJson(entry) {
  if (!entry) return null;
  const data = entry.command?.data ?? entry.data ?? entry;
  return typeof data?.toJSON === 'function' ? data.toJSON() : data;
}

// Syncs a guild's custom slash commands with Discord.
// In dev mode (DEV_GUILD_ID === guild.id), merges built-in commands so they are not wiped out.
export async function syncGuildCommands(guild, reservedCommandsMap) {
  const reservedMap = reservedCommandsMap ?? guild.client?.commands ?? new Map();
  const reservedNames = toReservedSet(reservedMap);
  const settings = getGuild(guild.id);

  const customBody = [];
  if (settings.modules.customcommands) {
    const seen = new Set();
    for (const cmd of settings.customcommands.commands) {
      const name = String(cmd.name ?? '').trim().toLowerCase();
      if (!NAME_RE.test(name) || seen.has(name) || reservedNames.has(name)) continue;
      seen.add(name);
      const description = String(cmd.description ?? '').trim().slice(0, 100) || 'Custom command';
      const builder = new SlashCommandBuilder()
        .setName(name)
        .setDescription(description)
        .setContexts(InteractionContextType.Guild);
      customBody.push(builder.toJSON());
    }
  }

  const devBody = process.env.DEV_GUILD_ID && process.env.DEV_GUILD_ID === guild.id
    ? [...reservedMap.values()].map(commandEntryToJson).filter(Boolean)
    : [];

  const body = [...devBody, ...customBody].slice(0, 100);
  await guild.commands.set(body);
  return body;
}

function memberHasRole(member, roleId) {
  if (!member?.roles) return false;
  if (typeof member.roles.cache?.has === 'function') return member.roles.cache.has(roleId);
  if (Array.isArray(member.roles)) return member.roles.includes(roleId);
  if (typeof member.roles.has === 'function') return member.roles.has(roleId);
  return false;
}

function memberCanBypassRoles(interaction) {
  if (typeof interaction.memberPermissions?.has === 'function' && interaction.memberPermissions.has(P.ManageGuild)) {
    return true;
  }
  if (typeof interaction.member?.permissions?.has === 'function' && interaction.member.permissions.has(P.ManageGuild)) {
    return true;
  }
  return false;
}

// Handles slash command interactions that are not in Melon's built-in global commands map.
// Returns true if handled, false if no matching custom command exists or the module is off.
export async function handleCustomInteraction(interaction) {
  if (!interaction?.guildId) return false;
  if (typeof interaction.inGuild === 'function' && !interaction.inGuild()) return false;
  if (!moduleOn(interaction.guildId, 'customcommands')) return false;

  const targetName = String(interaction.commandName ?? '').toLowerCase();
  const commands = getGuild(interaction.guildId).customcommands.commands;
  const cmd = commands.find((c) => String(c.name ?? '').trim().toLowerCase() === targetName);
  if (!cmd) return false;

  if (cmd.allowedRoles?.length > 0) {
    const allowed = memberCanBypassRoles(interaction)
      || cmd.allowedRoles.some((roleId) => memberHasRole(interaction.member, roleId));
    if (!allowed) {
      throw new UserError("You don't have the required role to use this command.");
    }
  }

  const userId = interaction.user?.id ?? interaction.member?.id;
  if (cmd.cooldown > 0 && userId) {
    const key = `${interaction.guildId}:${targetName}:${userId}`;
    const now = Date.now();
    const expiresAt = cooldowns.get(key) ?? 0;
    if (expiresAt > now) {
      const remaining = Math.ceil((expiresAt - now) / 1000);
      throw new UserError(`Please wait **${remaining}s** before using \`/${targetName}\` again.`);
    }
    cooldowns.set(key, now + cmd.cooldown * 1000);
  }

  const memberObj = interaction.member?.guild
    ? interaction.member
    : {
        id: interaction.member?.id ?? interaction.user?.id,
        displayName: interaction.member?.displayName ?? interaction.user?.displayName ?? interaction.user?.username ?? 'Member',
        user: interaction.member?.user ?? interaction.user ?? { username: 'Member' },
        guild: interaction.guild,
      };
  const vars = {
    ...memberVars(memberObj),
    channel: `<#${interaction.channelId}>`,
  };

  const text = fill(cmd.response, vars);
  const allowedMentions = { parse: ['users', 'roles'] };
  const payload = { allowedMentions };
  if (cmd.ephemeral) payload.flags = MessageFlags.Ephemeral;

  if (cmd.embed) {
    const t = theme(interaction.guildId);
    const title = cmd.embedTitle?.trim() ? fill(cmd.embedTitle.trim(), vars) : undefined;
    payload.embeds = [embed(t, { title, text })];
  } else {
    payload.content = text;
  }

  await reply(interaction, payload);
  return true;
}

export default {
  name: 'Custom commands',
  slot: 'message',
  module: 'customcommands',
  commands: [],

  register() {
    setInterval(() => {
      const now = Date.now();
      for (const [key, expiresAt] of cooldowns) {
        if (expiresAt <= now) cooldowns.delete(key);
      }
    }, 300_000).unref();
  },
};
