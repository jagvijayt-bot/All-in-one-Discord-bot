// Automod: invite and link filter, banned words, mention and caps limits, spam, and a minimum
// account age for new members. Members with Manage Messages are never filtered, except for scam links.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Events, PermissionFlagsBits as P } from 'discord.js';
import { dataDir } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, note, theme } from '../theme.js';
import { truncate } from '../util.js';
import { sendLog } from './logging.js';
import { createCase, logCase } from './moderation.js';

const INVITE_RE = /(?:discord\.gg|discord(?:app)?\.com\/invite|dsc\.gg)\/[\w-]+/i;
const LINK_RE = /https?:\/\/([^\s/<>"?#)]+)(?:[^\s<>"]*)?/gi;
// Common web TLDs that do not collide with common file extensions (md, rs, sh, js, py, zip, mov, ts, json, txt, png, jpg, gif, exe).
const BARE_TLDS = new Set([
  'com', 'net', 'org', 'edu', 'gov', 'io', 'gg', 'co', 'xyz', 'me', 'tv', 'app', 'dev', 'info', 'biz',
  'ru', 'uk', 'de', 'fr', 'eu', 'ly', 'to', 'cc', 'us', 'ca', 'shop', 'site', 'online', 'store', 'link',
  'club', 'top', 'live', 'pro',
]);
const BARE_LINK_RE = /(?<![\p{L}\p{N}@._/-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,}))(?![\p{L}\p{N}_-]|\.(?:[\p{L}\p{N}._-]))(?::\d+)?(?:\/[^\s<>"]*)?/giu;
const LEET = { '@': 'a', 4: 'a', 3: 'e', 1: 'i', '!': 'i', 0: 'o', $: 's', 5: 's', 7: 't' };
const LEET_RE = /[@431!0$57]/g;
const SEP_IN_WORD_RE = /(?<=[\p{L}\p{N}])[._-]+(?=[\p{L}\p{N}])/gu;
const SPACED_LETTERS_RE = /(?<![\p{L}\p{N}])(\p{L}(?:[ \t]+\p{L})+)(?![\p{L}\p{N}])/gu;
const SPAM_WINDOW = 5_000;
const SPAM_LIMIT = 5;

// ---- Scam links ----------------------------------------------------------------------------
// A public, community-kept list of phishing domains, refreshed every 6 hours. The last copy is kept
// in DATA_DIR, so a failed download (or no internet at startup) still leaves the filter working.
const SCAM_LIST_URL = 'https://raw.githubusercontent.com/nikolaischunk/discord-phishing-links/main/domain-list.json';
const SCAM_REFRESH = 6 * 3_600_000;
const SCAM_REASON = 'That link is a known scam site, so it was removed.';
const DOMAIN_RE = /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}/g;
let scamDomains = new Set();
const scamCache = () => join(dataDir, 'scam-domains.json');

// True when the text names a domain on the list, or a subdomain of one.
export function hasScamLink(content, domains = scamDomains) {
  if (!domains.size) return false;
  for (const [match] of String(content).toLowerCase().matchAll(DOMAIN_RE)) {
    const parts = match.split('.');
    for (let i = 0; i < parts.length - 1; i += 1) if (domains.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

function useScamList(list) {
  if (Array.isArray(list) && list.length >= 100) scamDomains = new Set(list.map((d) => String(d).toLowerCase()));
}

async function refreshScamList(client) {
  const needed = client.guilds.cache.some((g) => {
    const s = getGuild(g.id);
    return s.modules.automod && s.automod.scamLinks;
  });
  if (!needed) return;
  try {
    const res = await fetch(SCAM_LIST_URL, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { domains } = await res.json();
    if (!Array.isArray(domains) || domains.length < 100) throw new Error('the list looks wrong');
    useScamList(domains);
    writeFileSync(scamCache(), JSON.stringify(domains));
  } catch (error) {
    console.warn(`[automod] Could not update the scam link list (${error.message}). Using the last copy: ${scamDomains.size} domains.`);
  }
}

const recent = new Map(); // "guild:user" -> message timestamps, for spam
const lastPunished = new Map(); // "guild:user" -> time of last warn/timeout, so a burst counts once
let lastSweep = 0;

// Drop spam and burst records older than their window so memory stays bounded.
export function sweepSpam(now = Date.now()) {
  let dropped = 0;
  for (const [key, times] of recent) {
    if (!times.length || now - times.at(-1) >= SPAM_WINDOW) {
      recent.delete(key);
      dropped += 1;
    }
  }
  for (const [key, at] of lastPunished) {
    if (now - at >= 60_000) lastPunished.delete(key);
  }
  return dropped;
}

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

// Strip separators inside a word (b.a.d, b-a-d, b_a_d) and join spaced single letters (b a d).
function normalizeForWords(text) {
  return text
    .replace(SEP_IN_WORD_RE, '')
    .replace(SPACED_LETTERS_RE, (m) => m.replace(/[ \t]+/g, ''));
}

// Check plain and leetspeak forms so trailing punctuation (bad!) still matches, while keeping whole-word bounds.
function hasBannedWord(content, words) {
  if (!words.length) return false;
  const pattern = wordPattern(words);
  if (pattern.test(content)) return true;
  const plain = normalizeForWords(content);
  if (plain !== content && pattern.test(plain)) return true;
  const mapped = content.replace(LEET_RE, (ch) => LEET[ch]);
  if (mapped !== content) {
    if (pattern.test(mapped)) return true;
    const normMapped = normalizeForWords(mapped);
    if (normMapped !== mapped && pattern.test(normMapped)) return true;
    if (content.includes('!')) {
      const inner = content.replace(LEET_RE, (ch, i) => (
        ch === '!' && !/^[._-]*[\p{L}\p{N}@$]/u.test(content.slice(i + 1)) ? ch : LEET[ch]
      ));
      if (inner !== mapped && (pattern.test(inner) || pattern.test(normalizeForWords(inner)))) return true;
    }
  }
  return false;
}

// Extract normalized hostnames from http(s) URLs and bare domains with common web TLDs.
function linkDomains(content) {
  const domains = [];
  const withoutUrls = content.replace(LINK_RE, (_, host) => {
    const clean = host.split('@').at(-1).toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '').replace(/\.$/, '');
    if (clean) domains.push(clean);
    return ' ';
  });
  for (const [, host, tld] of withoutUrls.matchAll(BARE_LINK_RE)) {
    if (BARE_TLDS.has(tld.toLowerCase())) domains.push(host.toLowerCase().replace(/^www\./, ''));
  }
  return domains;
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
    for (const domain of linkDomains(content)) {
      if (!rules.allowedDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) return 'Links are not allowed here.';
    }
  }
  if (hasBannedWord(content, rules.words)) return 'That word is not allowed here.';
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
    if (now - lastSweep >= SPAM_WINDOW) {
      lastSweep = now;
      sweepSpam(now);
    }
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
  if (!settings.modules.automod) return;
  // Scam links come from hacked accounts, staff included, so no one is exempt from this rule.
  if (settings.automod.scamLinks && hasScamLink(message.content ?? '')) return enforce(message, SCAM_REASON, settings.automod);
  if (exempt(message, settings.automod)) return;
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
    try {
      useScamList(JSON.parse(readFileSync(scamCache(), 'utf8')));
    } catch {
      // no saved copy yet: the first download fills it
    }
    client.once(Events.ClientReady, () => {
      refreshScamList(client);
      setInterval(() => refreshScamList(client), SCAM_REFRESH).unref();
    });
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
    setInterval(() => sweepSpam(), 60_000).unref();
  },
};
