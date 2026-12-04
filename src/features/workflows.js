// Workflows: if something happens (a message, a join, a reaction or a schedule), check a few
// conditions, then run actions like posting a message, replying, sending a DM or changing a role.
// Set up on the dashboard. Workflows are plain JSON in the settings.
import { Events } from 'discord.js';
import { getGuild } from '../settings.js';
import { fill, givenRoleProblem, memberVars, UserError } from '../util.js';

export const TRIGGERS = ['message', 'join', 'reaction', 'schedule'];
export const CONDITION_TYPES = ['hasRole', 'lacksRole', 'channel', 'contains', 'accountAge'];
export const ACTION_TYPES = ['send', 'reply', 'dm', 'addRole', 'removeRole'];

const TRIGGER_LABEL = { message: 'a message is sent', join: 'a member joins', reaction: 'a reaction is added', schedule: 'on a schedule' };
const ACTION_LABEL = { send: 'post a message', reply: 'reply', dm: 'send a direct message', addRole: 'add a role', removeRole: 'remove a role' };
const CONDITION_LABEL = { hasRole: 'has a role', lacksRole: 'lacks a role', channel: 'is in a channel', contains: 'message contains', accountAge: 'account age' };

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// Plain-words checks the settings schema can't express (an action needs a channel, a reply needs a
// message trigger, and so on). Called before a dashboard save. Disabled workflows may be unfinished.
export function validateWorkflows(items) {
  if (!Array.isArray(items)) return;
  items.forEach((workflow, index) => {
    const name = text(workflow?.name);
    const label = `Workflow ${index + 1}${name ? ` (${name})` : ''}`;
    if (!workflow?.enabled) return;
    const trigger = TRIGGERS.includes(workflow.trigger) ? workflow.trigger : 'message';
    const conditions = Array.isArray(workflow.conditions) ? workflow.conditions : [];
    const actions = Array.isArray(workflow.actions) ? workflow.actions : [];

    if (!actions.length) throw new UserError(`${label}: add at least one action, or switch the workflow off.`);

    if (trigger === 'schedule') {
      if (conditions.length) throw new UserError(`${label}: a scheduled workflow has no member or message, so it can't use conditions.`);
      if (actions.some((action) => action?.type !== 'send')) {
        throw new UserError(`${label}: a scheduled workflow can only post a message to a channel. A direct message or a role change needs a member.`);
      }
    }
    if (trigger === 'join' && conditions.some((c) => c?.type === 'channel' || c?.type === 'contains')) {
      throw new UserError(`${label}: joining has no message or channel, so only role and account age conditions work with it.`);
    }
    if (trigger === 'reaction' && conditions.some((c) => c?.type === 'contains')) {
      throw new UserError(`${label}: a reaction has no message text, so "message contains" can't be checked.`);
    }
    if (trigger !== 'message' && actions.some((a) => a?.type === 'reply')) {
      throw new UserError(`${label}: a reply action only works when the trigger is a message.`);
    }

    for (const condition of conditions) {
      const what = CONDITION_LABEL[condition?.type] ?? 'condition';
      if ((condition?.type === 'hasRole' || condition?.type === 'lacksRole') && !condition.role) {
        throw new UserError(`${label}: pick the role for the "${what}" condition.`);
      }
      if (condition?.type === 'channel' && !condition.channel) {
        throw new UserError(`${label}: pick the channel for the "${what}" condition.`);
      }
      if (condition?.type === 'contains' && !text(condition.text)) {
        throw new UserError(`${label}: type the text the message must contain.`);
      }
    }

    for (const action of actions) {
      const what = ACTION_LABEL[action?.type] ?? 'action';
      if ((action?.type === 'send' || action?.type === 'reply' || action?.type === 'dm') && !text(action.message)) {
        throw new UserError(`${label}: write the message for the "${what}" action.`);
      }
      if (action?.type === 'send' && !action.channel) {
        throw new UserError(`${label}: pick the channel for the "post a message" action.`);
      }
      if ((action?.type === 'addRole' || action?.type === 'removeRole') && !action.role) {
        throw new UserError(`${label}: pick the role for the "${what}" action.`);
      }
    }
  });
}

// True when every condition holds for one event. `ctx` carries the member, channel, message text
// and the time, so schedule ticks (with no member) can share the same checks.
export function conditionsPass(conditions, ctx) {
  return (conditions ?? []).every((condition) => {
    const member = ctx.member;
    switch (condition?.type) {
      case 'hasRole':
        return Boolean(condition.role) && Boolean(member?.roles?.cache?.has(condition.role));
      case 'lacksRole':
        return Boolean(condition.role) && !member?.roles?.cache?.has(condition.role);
      case 'channel':
        return Boolean(condition.channel) && ctx.channelId === condition.channel;
      case 'contains': {
        const needle = text(condition.text).toLowerCase();
        return Boolean(needle) && String(ctx.content ?? '').toLowerCase().includes(needle);
      }
      case 'accountAge':
        return Boolean(member) && (ctx.now ?? Date.now()) - member.user.createdTimestamp >= Number(condition.days ?? 0) * 86_400_000;
      default:
        return false;
    }
  });
}

const CUSTOM_EMOJI = /^<(a?):(\w{2,32}):(\d{17,20})>$/;

// True when a reaction matches the configured emoji (a custom emoji, or a unicode one).
export function emojiMatches(code, emoji) {
  const wanted = text(code);
  if (!wanted) return true;
  const custom = CUSTOM_EMOJI.exec(wanted);
  if (custom) return emoji?.id === custom[3];
  return emoji?.name === wanted || String(emoji) === wanted;
}

// Whether one workflow's own trigger details match this event.
export function triggerPass(workflow, ctx) {
  if (workflow.trigger === 'message') {
    if (workflow.channel && ctx.channelId !== workflow.channel) return false;
    const needle = text(workflow.contains).toLowerCase();
    return !needle || String(ctx.content ?? '').toLowerCase().includes(needle);
  }
  if (workflow.trigger === 'reaction') {
    if (workflow.messageId && ctx.message?.id !== workflow.messageId) return false;
    return emojiMatches(workflow.emoji, ctx.emoji);
  }
  return true;
}

const cooldowns = new Map(); // "guild:workflow:user" -> last run time
const COOLDOWN_MS = 5_000;

// Loop protection: at most once per member per workflow every 5 seconds.
function ready(guildId, index, userId) {
  const key = `${guildId}:${index}:${userId}`;
  const now = Date.now();
  const previous = cooldowns.get(key) ?? 0;
  if (now - previous < COOLDOWN_MS) return false;
  cooldowns.set(key, now);
  return true;
}

const warn = (guildId, error) => console.warn(`[workflows] ${guildId}: ${error.message}`);

// Runs every action of one workflow. `ctx` has member, message, channelId and content.
export async function runActions(guild, workflow, ctx) {
  const { member, message } = ctx;
  for (const action of workflow.actions ?? []) {
    try {
      if (action.type === 'send') {
        const channel = guild.channels.cache.get(action.channel);
        if (channel?.isTextBased()) await channel.send(fill(action.message, ctx.vars ?? (member ? memberVars(member) : { server: guild.name })));
      } else if (action.type === 'reply') {
        if (message) await message.reply(fill(action.message, ctx.vars ?? memberVars(member)));
      } else if (action.type === 'dm') {
        if (member) await member.send(fill(action.message, ctx.vars ?? memberVars(member))).catch(() => {});
      } else if (action.type === 'addRole' || action.type === 'removeRole') {
        const role = guild.roles.cache.get(action.role);
        if (!role || !member) continue;
        const top = guild.members.me?.roles?.highest;
        const problem = givenRoleProblem(role) ?? (!top || top.comparePositionTo(role) <= 0 ? `The ${role.name} role is not below my own highest role.` : null);
        if (problem) {
          console.warn(`[workflows] ${guild.id}: skipped ${action.type} for ${role.name}: ${problem}`);
          continue;
        }
        const reason = `Workflow: ${workflow.name}`.slice(0, 512);
        if (action.type === 'addRole' && !member.roles.cache.has(role.id)) await member.roles.add(role, reason);
        if (action.type === 'removeRole' && member.roles.cache.has(role.id)) await member.roles.remove(role, reason);
      }
    } catch (error) {
      warn(guild.id, error);
    }
  }
}

async function runWorkflows(guild, trigger, ctx) {
  const settings = getGuild(guild.id);
  if (!settings.modules.workflows) return;
  for (const [index, workflow] of settings.workflows.items.entries()) {
    if (!workflow.enabled || workflow.trigger !== trigger) continue;
    try {
      if (!triggerPass(workflow, ctx)) continue;
      if (!conditionsPass(workflow.conditions, ctx)) continue;
      if (ctx.userId && !ready(guild.id, index, ctx.userId)) continue;
      await runActions(guild, workflow, ctx);
    } catch (error) {
      warn(guild.id, error);
    }
  }
}

async function onMessage(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || message.system || !message.member) return;
  await runWorkflows(message.guild, 'message', {
    member: message.member,
    userId: message.author.id,
    channelId: message.channelId,
    content: message.content,
    message,
    now: Date.now(),
  });
}

async function onJoin(member) {
  if (member.user.bot) return;
  await runWorkflows(member.guild, 'join', { member, userId: member.id, channelId: null, content: '', now: Date.now() });
}

async function onReaction(client, reaction, user) {
  if (user.bot) return;
  try {
    if (reaction.partial) await reaction.fetch();
    const message = reaction.message?.partial ? await reaction.message.fetch() : reaction.message;
    if (!message?.guildId) return;
    const guild = message.guild ?? client.guilds.cache.get(message.guildId);
    if (!guild) return;
    const member = message.member ?? (await guild.members.fetch(user.id).catch(() => null));
    if (!member) return;
    await runWorkflows(guild, 'reaction', {
      member,
      userId: user.id,
      channelId: message.channelId,
      content: message.content,
      message,
      emoji: reaction.emoji,
      now: Date.now(),
    });
  } catch (error) {
    warn(reaction.message?.guildId ?? 'unknown', error);
  }
}

// Scheduled workflows: a plain timer, checked once a minute. Every schedule waits one full
// interval after the bot starts (or after it is switched on), so a restart does not spam.
function startSchedules(client) {
  const lastRun = new Map();
  const tick = async () => {
    const now = Date.now();
    for (const guild of client.guilds.cache.values()) {
      const settings = getGuild(guild.id);
      if (!settings.modules.workflows) continue;
      for (const [index, workflow] of settings.workflows.items.entries()) {
        if (!workflow.enabled || workflow.trigger !== 'schedule') continue;
        const key = `${guild.id}:${index}`;
        const interval = Math.max(5, Number(workflow.interval) || 15) * 60_000;
        const previous = lastRun.get(key);
        if (previous === undefined) {
          lastRun.set(key, now);
          continue;
        }
        if (now - previous < interval) continue;
        lastRun.set(key, now);
        if (!conditionsPass(workflow.conditions, { now })) continue;
        await runActions(guild, workflow, { member: null, message: null, channelId: null, content: '', now, vars: { server: guild.name } });
      }
    }
  };
  setInterval(() => tick().catch((error) => console.warn('[workflows] schedule:', error)), 60_000).unref();
  setInterval(() => {
    const cutoff = Date.now() - 60_000;
    for (const [key, at] of cooldowns) if (at < cutoff) cooldowns.delete(key);
  }, 600_000).unref();
}

export default {
  name: 'Workflows',
  slot: 'settings',
  module: 'workflows',
  commands: [],

  register(client) {
    client.on(Events.MessageCreate, (message) => onMessage(message).catch((error) => warn(message.guildId ?? 'unknown', error)));
    client.on(Events.GuildMemberAdd, (member) => onJoin(member).catch((error) => warn(member.guild.id, error)));
    client.on(Events.MessageReactionAdd, (reaction, user) => onReaction(client, reaction, user).catch((error) => warn(reaction.message?.guildId ?? 'unknown', error)));
    client.once(Events.ClientReady, () => startSchedules(client));
  },
};
