// Automod: invite and link filter, banned words, mention and caps limits, spam, and a minimum
// account age for new members. Members with Manage Messages are never filtered.
import { Events, PermissionFlagsBits as P } from 'discord.js';
import { getGuild } from '../settings.js';
import { embed, note, theme } from '../theme.js';
import { truncate } from '../util.js';
import { sendLog } from './logging.js';
import { createCase, logCase } from './moderation.js';

const INVITE_RE = /(?:discord\.gg|discord(?:app)?\.com\/invite|dsc\.gg)\/[\w-]+/i;
const LINK_RE = /https?:\/\/([^\s/<>"]+)/gi;
const SPAM_WINDOW = 5_000;
const SPAM_LIMIT = 5;

const recent = new Map(); // "guild:user" -> message timestamps, for spam
const lastPunished = new Map(); // "guild:user" -> time of last warn/timeout, so a burst counts once

// One regex per banned-word list. Lists are frozen settings arrays, so they make stable keys.
const wordPatterns = new WeakMap();
function wordPattern(words) {
  let pattern = wordPatterns.get(words);
  if (!pattern) {
    const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
    wordPatterns.set(words, pattern);
  }
  return pattern;
}

function exempt(message, rules) {
  const member = message.member;
  if (!member || member.permissions.has(P.ManageMessages)) return true;
  const channelIds = [message.channelId, message.channel.parentId].filter(Boolean);
  if (channelIds.some((id) => rules.exemptChannels.includes(id))) return true;
  return member.roles.cache.some((role) => rules.exemptRoles.includes(role.id));
}

// Returns the reason a message breaks the rules, or null. `countSpam` is off for edits.
export function violation(message, rules, countSpam = true) {
  const content = message.content ?? '';
  if (rules.invites && INVITE_RE.test(content)) return 'Invite links are not allowed here.';
  if (rules.links) {
    for (const [, host] of content.matchAll(LINK_RE)) {
      const domain = host.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '');
      if (!rules.allowedDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) return 'Links are not allowed here.';
    }
  }
  if (rules.words.length && wordPattern(rules.words).test(content)) return 'That word is not allowed here.';
  if (rules.mentions && message.mentions.users.size + message.mentions.roles.size >= rules.mentions) {
    return 'Too many mentions in one message.';
  }
  if (rules.caps) {
    const letters = content.replace(/[^\p{L}]/gu, '');
    const upper = letters.replace(/[^\p{Lu}]/gu, '');
    if (letters.length >= 12 && upper.length / letters.length > 0.75) return "Please don't write in all caps.";
  }
  if (rules.spam && countSpam) {
    const key = `${message.guildId}:${message.author.id}`;
    const now = Date.now();
    const times = (recent.get(key) ?? []).filter((t) => now - t < SPAM_WINDOW);
    times.push(now);
    recent.set(key, times);
    if (times.length > SPAM_LIMIT) return 'Slow down, you are sending messages too fast.';
  }
  return null;
}

async function enforce(message, reason, rules) {
  const t = theme(message.guildId);
  const bot = message.client.user;
  await message.delete().catch(() => {});

  const key = `${message.guildId}:${message.author.id}`;
  if (Date.now() - (lastPunished.get(key) ?? 0) < 10_000) return; // already handled this burst: just delete
  lastPunished.set(key, Date.now());

  const warning = await message.channel
    .send({ content: `${message.author}`, embeds: [note(t, 'automod', reason, 'warning')], allowedMentions: { users: [message.author.id] } })
    .catch(() => null);
  setTimeout(() => warning?.delete().catch(() => {}), 6_000).unref();

  const caseReason = `Automod: ${reason}`;
  if (rules.action === 'warn') {
    const record = createCase(message.guildId, { userId: message.author.id, modId: bot.id, action: 'warn', reason: caseReason });
    await logCase(message.guild, record, message.author, bot);
  } else if (rules.action === 'timeout' && message.member?.moderatable) {
    const duration = rules.timeoutMinutes * 60_000;
    await message.member.timeout(duration, caseReason);
    const record = createCase(message.guildId, { userId: message.author.id, modId: bot.id, action: 'timeout', reason: caseReason, duration });
    await logCase(message.guild, record, message.author, bot);
  } else {
    await sendLog(message.guild, 'moderation', embed(t, {
      tone: 'warning',
      text: `${t.e('automod')} Deleted a message from ${message.author} in ${message.channel}: ${reason}\n>>> ${truncate(message.content || '*no text*', 1000)}`,
    }).setTimestamp());
  }
}

async function check(message, countSpam) {
  if (!message.inGuild() || message.author?.bot || message.webhookId) return;
  const settings = getGuild(message.guildId);
  if (!settings.modules.automod || exempt(message, settings.automod)) return;
  const reason = violation(message, settings.automod, countSpam);
  if (reason) await enforce(message, reason, settings.automod);
}

// True when the member's account is younger than the server allows.
export function tooYoung(member) {
  const settings = getGuild(member.guild.id);
  const days = settings.automod.minAccountAgeDays;
  return settings.modules.automod && days > 0 && !member.user.bot && Date.now() - member.user.createdTimestamp < days * 86_400_000;
}

export default {
  name: 'Automod',
  slot: 'automod',
  module: 'automod',
  commands: [],

  register(client) {
    const run = (message, countSpam) => check(message, countSpam).catch((error) => console.error('[automod]', error));
    client.on(Events.MessageCreate, (message) => run(message, true));
    client.on(Events.MessageUpdate, (before, after) => {
      if (!after.partial && before.content !== after.content) run(after, false);
    });

    client.on(Events.GuildMemberAdd, async (member) => {
      if (!tooYoung(member) || !member.kickable) return;
      const t = theme(member.guild.id);
      const days = getGuild(member.guild.id).automod.minAccountAgeDays;
      await member.send({ embeds: [note(t, 'automod', `Your account is too new to join **${member.guild.name}**. Accounts must be at least ${days} days old.`, 'warning')] }).catch(() => {});
      await member.kick(`Automod: account younger than ${days} days`).catch(() => {});
      await sendLog(member.guild, 'moderation', embed(t, {
        tone: 'warning',
        text: `${t.e('automod')} Kicked ${member.user} (${member.user.username}): account younger than ${days} days.`,
      }).setTimestamp());
    });

    // Forget spam history for people who stopped talking.
    setInterval(() => {
      const now = Date.now();
      for (const [key, times] of recent) if (now - times.at(-1) > SPAM_WINDOW) recent.delete(key);
      for (const [key, at] of lastPunished) if (now - at > 60_000) lastPunished.delete(key);
    }, 60_000).unref();
  },
};
