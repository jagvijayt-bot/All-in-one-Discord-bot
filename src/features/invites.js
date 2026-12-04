// Invite tracker: caches server invites, diffs on join to see who invited each member, tracks
// leaves and new ("fake") accounts, logs joins, grants reward roles, and powers /invites.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  MessageFlags,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
} from 'discord.js';
import { sql } from '../db.js';
import { getGuild, moduleOn } from '../settings.js';
import { embed, note, reply, theme } from '../theme.js';
import { givenRoleProblem, UserError } from '../util.js';

const DAY_MS = 86_400_000;
const RECENT_DELETE_TTL = 5_000;
const RECENT_JOIN_TTL = 30_000;

// Per-guild caches:
// inviteCache: guildId -> Map<code, { uses, inviterId, maxUses }>
// vanityCache: guildId -> { code: string | null, uses: number }
const inviteCache = new Map();
const vanityCache = new Map();
const recentDeleted = new Map(); // guildId -> Map<code, { uses, inviterId, maxUses, at }>
const warnedMissingPerm = new Set(); // guildIds already logged for missing Manage Server
const guildQueues = new Map(); // guildId -> Promise chain

// Coordination with welcome.js so {inviter} and {invites} wait for invite resolution without hanging.
const pendingJoins = new Map(); // "guildId:memberId" -> Set<resolve>
const recentJoins = new Map(); // "guildId:memberId" -> info

// Returns true when an account is younger than `fakeAgeDays` days.
export function isFakeAccount(createdTimestamp, now, fakeAgeDays) {
  if (!fakeAgeDays || fakeAgeDays <= 0) return false;
  if (!Number.isFinite(createdTimestamp)) return false;
  return now - createdTimestamp < fakeAgeDays * DAY_MS;
}

// Compares the cached invite map (`before`) against freshly fetched invites (`after`) and optional
// vanity data / recently deleted single-use invites to find which invite was used.
// Returns { kind: 'user' | 'vanity' | 'unknown', inviterId: string, code: string | null }.
export function diffInvites(before, after, { vanity = null, recentDeleted: deleted = [] } = {}) {
  if (!before) return { kind: 'unknown', inviterId: 'unknown', code: null };

  const afterMap = new Map();
  for (const inv of after ?? []) {
    if (!inv?.code) continue;
    afterMap.set(inv.code, {
      code: inv.code,
      uses: Number(inv.uses ?? 0),
      inviterId: inv.inviterId ?? inv.inviter?.id ?? null,
      maxUses: Number(inv.maxUses ?? 0),
    });
  }

  const candidates = [];
  for (const inv of afterMap.values()) {
    const prev = before.get(inv.code);
    const prevUses = prev ? Number(prev.uses ?? 0) : 0;
    if (inv.uses > prevUses) {
      candidates.push({
        kind: inv.inviterId ? 'user' : 'unknown',
        inviterId: inv.inviterId || 'unknown',
        code: inv.code,
      });
    }
  }

  if (vanity?.afterCode && typeof vanity.afterUses === 'number' && typeof vanity.beforeUses === 'number') {
    const prevVanityUses = vanity.beforeCode === vanity.afterCode ? vanity.beforeUses : 0;
    if (vanity.afterUses > prevVanityUses) {
      candidates.push({ kind: 'vanity', inviterId: 'vanity', code: vanity.afterCode });
    }
  }

  // Handle single-use / max-uses invites that reached their limit and vanished on join.
  if (candidates.length === 0) {
    const seen = new Set();
    const checkExpired = (code, entry) => {
      if (!code || seen.has(code) || afterMap.has(code)) return;
      seen.add(code);
      const maxUses = Number(entry?.maxUses ?? 0);
      const uses = Number(entry?.uses ?? 0);
      if (maxUses > 0 && uses + 1 === maxUses) {
        const inviterId = entry.inviterId ?? null;
        candidates.push({
          kind: inviterId ? 'user' : 'unknown',
          inviterId: inviterId || 'unknown',
          code,
        });
      }
    };
    for (const [code, entry] of before.entries()) checkExpired(code, entry);
    for (const entry of deleted ?? []) checkExpired(entry?.code, entry);
  }

  if (candidates.length === 1) return candidates[0];
  return { kind: 'unknown', inviterId: 'unknown', code: null };
}

const userLabel = (user) => user?.displayName ?? user?.globalName ?? user?.username ?? null;

// Template placeholders for welcome.js: {inviter} (plain display name, no ping) and {invites}.
export function inviteVars(joinInfo, guild = null) {
  if (joinInfo?.inviterId && joinInfo.inviterId !== 'vanity' && joinInfo.inviterId !== 'unknown') {
    const name = joinInfo.inviterName
      ?? guild?.members?.cache?.get(joinInfo.inviterId)?.displayName
      ?? userLabel(guild?.client?.users?.cache?.get(joinInfo.inviterId));
    return { inviter: name?.trim() || 'someone', invites: String(joinInfo.total ?? 0) };
  }
  if (joinInfo?.inviterId === 'vanity') {
    return { inviter: 'a vanity link', invites: String(joinInfo.total ?? 0) };
  }
  return { inviter: 'someone', invites: '0' };
}

// ---- Storage & stats ------------------------------------------------------------------------
// Formula: total = regular - leaves - fakes.
// - `regular`: total tracked joins via this inviter.
// - `fakes`: joins whose account age was below `invites.fakeAgeDays`.
// - `leaves`: non-fake members who later left (fake accounts leaving are not subtracted twice).
// Thus `total` equals active non-fake members invited by this user and never drops below 0.

export function recordJoin(guildId, memberId, { inviterId, code = null, fake = false, joinedAt = Date.now() }) {
  sql(
    'INSERT INTO invite_joins (guild_id, member_id, inviter_id, code, joined_at, fake) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(guildId, memberId, inviterId, code, joinedAt, fake ? 1 : 0);
}

export function recordLeave(guildId, memberId, leftAt = Date.now()) {
  const row = sql(
    'SELECT id, inviter_id, fake FROM invite_joins WHERE guild_id = ? AND member_id = ? AND left_at IS NULL ORDER BY id DESC LIMIT 1',
  ).get(guildId, memberId);
  if (!row) return null;
  sql('UPDATE invite_joins SET left_at = ? WHERE id = ?').run(leftAt, row.id);
  return { inviterId: row.inviter_id, fake: Boolean(row.fake) };
}

export function getStats(guildId, userId) {
  const row = sql(`
    SELECT
      COUNT(*) AS regular,
      COALESCE(SUM(CASE WHEN fake = 0 AND left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS leaves,
      COALESCE(SUM(CASE WHEN fake = 1 THEN 1 ELSE 0 END), 0) AS fakes,
      COALESCE(SUM(CASE WHEN fake = 0 AND left_at IS NULL THEN 1 ELSE 0 END), 0) AS total
    FROM invite_joins
    WHERE guild_id = ? AND inviter_id = ?
  `).get(guildId, userId);
  return {
    total: Number(row?.total ?? 0),
    regular: Number(row?.regular ?? 0),
    leaves: Number(row?.leaves ?? 0),
    fakes: Number(row?.fakes ?? 0),
  };
}

export function inviteLeaderboard(guildId, limit = 10, offset = 0) {
  return sql(`
    SELECT
      inviter_id AS user_id,
      COUNT(*) AS regular,
      COALESCE(SUM(CASE WHEN fake = 0 AND left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS leaves,
      COALESCE(SUM(CASE WHEN fake = 1 THEN 1 ELSE 0 END), 0) AS fakes,
      COALESCE(SUM(CASE WHEN fake = 0 AND left_at IS NULL THEN 1 ELSE 0 END), 0) AS total
    FROM invite_joins
    WHERE guild_id = ? AND inviter_id NOT IN ('vanity', 'unknown')
    GROUP BY inviter_id
    ORDER BY total DESC, regular DESC, inviter_id ASC
    LIMIT ? OFFSET ?
  `).all(guildId, limit, offset).map((r) => ({
    user_id: r.user_id,
    total: Number(r.total ?? 0),
    regular: Number(r.regular ?? 0),
    leaves: Number(r.leaves ?? 0),
    fakes: Number(r.fakes ?? 0),
  }));
}

export function resetInvites(guildId, userId = null) {
  if (userId) sql('DELETE FROM invite_joins WHERE guild_id = ? AND inviter_id = ?').run(guildId, userId);
  else sql('DELETE FROM invite_joins WHERE guild_id = ?').run(guildId);
}

// ---- Join resolution coordination for welcome.js --------------------------------------------

const joinKey = (guildId, memberId) => `${guildId}:${memberId}`;

export function finishJoinInvite(guildId, memberId, info) {
  const key = joinKey(guildId, memberId);
  recentJoins.set(key, info);
  setTimeout(() => {
    if (recentJoins.get(key) === info) recentJoins.delete(key);
  }, RECENT_JOIN_TTL).unref();

  const waiters = pendingJoins.get(key);
  if (waiters) {
    pendingJoins.delete(key);
    for (const resolve of waiters) resolve(info);
  }
}

// Awaits the resolved invite info for a member who just joined, bounded by `timeoutMs` so welcome
// messages never hang even if Discord is slow or invite tracking is off.
export function waitForJoinInvite(guildId, memberId, timeoutMs = 3000) {
  const key = joinKey(guildId, memberId);
  if (recentJoins.has(key)) return Promise.resolve(recentJoins.get(key));
  if (!moduleOn(guildId, 'invites')) return Promise.resolve(null);

  return new Promise((resolve) => {
    let waiters = pendingJoins.get(key);
    if (!waiters) {
      waiters = new Set();
      pendingJoins.set(key, waiters);
    }
    const done = (value) => {
      clearTimeout(timer);
      waiters.delete(done);
      if (waiters.size === 0) pendingJoins.delete(key);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    waiters.add(done);
  });
}

// ---- Caching & diffing against Discord ------------------------------------------------------

function canReadInvites(guild) {
  if (guild.members.me?.permissions.has(P.ManageGuild)) {
    warnedMissingPerm.delete(guild.id);
    return true;
  }
  if (!warnedMissingPerm.has(guild.id)) {
    warnedMissingPerm.add(guild.id);
    console.warn(`[invites] Missing Manage Server permission in ${guild.name} (${guild.id}); skipping invite tracking.`);
  }
  return false;
}

function toCacheMap(invites) {
  const map = new Map();
  for (const inv of invites.values()) {
    map.set(inv.code, {
      uses: inv.uses ?? 0,
      inviterId: inv.inviterId ?? inv.inviter?.id ?? null,
      inviterName: userLabel(inv.inviter),
      maxUses: inv.maxUses ?? 0,
    });
  }
  return map;
}

async function fetchVanity(guild) {
  if (!guild.vanityURLCode) return { code: null, uses: 0 };
  const data = await guild.fetchVanityData().catch(() => null);
  if (!data) return { code: guild.vanityURLCode, uses: null };
  return { code: data.code ?? guild.vanityURLCode, uses: Number(data.uses ?? 0) };
}

export async function syncGuildInvites(guild) {
  if (!canReadInvites(guild)) return false;
  try {
    const [invites, vanity] = await Promise.all([guild.invites.fetch(), fetchVanity(guild)]);
    inviteCache.set(guild.id, toCacheMap(invites));
    vanityCache.set(guild.id, vanity);
    return true;
  } catch (error) {
    if (error?.code === 50013) {
      if (!warnedMissingPerm.has(guild.id)) {
        warnedMissingPerm.add(guild.id);
        console.warn(`[invites] Missing Manage Server permission in ${guild.name} (${guild.id}); skipping invite tracking.`);
      }
      return false;
    }
    console.warn(`[invites] Could not cache invites in ${guild.id}: ${error.message}`);
    return false;
  }
}

function enqueue(guildId, task) {
  const prev = guildQueues.get(guildId) ?? Promise.resolve();
  const next = prev.then(task, task);
  guildQueues.set(guildId, next);
  next.finally(() => {
    if (guildQueues.get(guildId) === next) guildQueues.delete(guildId);
  });
  return next;
}

function takeRecentDeleted(guildId) {
  const bucket = recentDeleted.get(guildId);
  if (!bucket) return [];
  const now = Date.now();
  const list = [];
  for (const [code, entry] of bucket.entries()) {
    if (now - entry.at <= RECENT_DELETE_TTL) list.push({ code, ...entry });
    else bucket.delete(code);
  }
  if (bucket.size === 0) recentDeleted.delete(guildId);
  return list;
}

// ---- Reward roles & logging -----------------------------------------------------------------

// Gives reward roles earned at `total` invites. Every role passes givenRoleProblem().
export async function applyRewards(member, total) {
  const settings = getGuild(member.guild.id).invites;
  if (!settings.rewards.length) return;
  const top = member.guild.members.me.roles.highest;
  const earned = settings.rewards
    .filter((r) => r.role && r.invites <= total)
    .sort((a, b) => a.invites - b.invites)
    .map((r) => r.role)
    .filter((id) => {
      const role = member.guild.roles.cache.get(id);
      return role && !role.managed && top.comparePositionTo(role) > 0 && !givenRoleProblem(role);
    });
  const keep = settings.stackRewards ? earned : earned.slice(-1);
  const keepSet = new Set(keep);
  const drop = settings.stackRewards
    ? []
    : [...new Set(earned.slice(0, -1))].filter((id) => !keepSet.has(id) && member.roles.cache.has(id));
  const add = [...keepSet].filter((id) => !member.roles.cache.has(id));
  try {
    if (add.length) await member.roles.add(add, `Invite reward (${total} invites)`);
    if (drop.length) await member.roles.remove(drop, `Invite reward (${total} invites)`);
  } catch (error) {
    console.warn(`[invites] Reward roles failed in ${member.guild.id}: ${error.message}`);
  }
}

export async function logJoin(member, info, settings = getGuild(member.guild.id)) {
  if (!settings.modules.logging || !settings.invites.log) return;
  const channelId = settings.logging.channel;
  const channel = channelId && member.guild.channels.cache.get(channelId);
  if (!channel?.isTextBased()) return;

  const t = theme(member.guild.id);
  let invitedBy;
  if (info.kind === 'vanity') invitedBy = `Vanity URL (\`${info.code}\`)`;
  else if (info.kind === 'user') invitedBy = `<@${info.inviterId}> · code \`${info.code}\` (**${info.total}** total)`;
  else invitedBy = 'Unknown invite';

  const fields = [
    { name: 'Invited by', value: invitedBy, inline: true },
    ...(info.fake ? [{ name: 'Flag', value: `${t.e('warning')} New account (< ${settings.invites.fakeAgeDays}d)`, inline: true }] : []),
  ];

  const logEmbed = embed(t, {
    tone: info.fake ? 'warning' : 'info',
    author: { name: member.user.username, iconURL: member.user.displayAvatarURL() },
    text: `${t.e('link')} ${member.user} (${member.user.username}) **joined via invite**`,
    fields,
  }).setFooter({ text: `ID ${member.id}` }).setTimestamp();

  await channel
    .send({ embeds: [logEmbed], allowedMentions: { parse: [] } })
    .catch((error) => console.warn(`[invites] Could not post log in guild ${member.guild.id}: ${error.message}`));
}

async function handleMemberJoin(member) {
  if (member.user.bot) return;
  const settings = getGuild(member.guild.id);
  if (!settings.modules.invites) {
    finishJoinInvite(member.guild.id, member.id, null);
    return;
  }

  let info = null;
  try {
    info = await enqueue(member.guild.id, async () => {
      if (!canReadInvites(member.guild)) return null;

      const before = inviteCache.get(member.guild.id) ?? null;
      const beforeVanity = vanityCache.get(member.guild.id) ?? null;
      const [afterInvites, afterVanity] = await Promise.all([
        member.guild.invites.fetch(),
        fetchVanity(member.guild),
      ]);

      const deleted = takeRecentDeleted(member.guild.id);
      const result = diffInvites(before, afterInvites.values(), {
        vanity: beforeVanity && afterVanity.uses !== null
          ? {
            beforeCode: beforeVanity.code,
            beforeUses: beforeVanity.uses,
            afterCode: afterVanity.code,
            afterUses: afterVanity.uses,
          }
          : null,
        recentDeleted: deleted,
      });

      inviteCache.set(member.guild.id, toCacheMap(afterInvites));
      vanityCache.set(member.guild.id, afterVanity);

      const now = Date.now();
      const fake = isFakeAccount(member.user.createdTimestamp, now, settings.invites.fakeAgeDays);
      recordJoin(member.guild.id, member.id, {
        inviterId: result.inviterId,
        code: result.code,
        fake,
        joinedAt: now,
      });

      const total = result.kind === 'user' || result.kind === 'vanity'
        ? getStats(member.guild.id, result.inviterId).total
        : 0;

      let inviterName = null;
      if (result.kind === 'user') {
        const cachedInviter = member.guild.members.cache.get(result.inviterId);
        const afterInv = result.code ? afterInvites.get(result.code) : null;
        const beforeInv = result.code ? before?.get(result.code) : null;
        const deletedInv = result.code ? deleted.find((d) => d.code === result.code) : null;
        inviterName = cachedInviter?.displayName
          ?? userLabel(afterInv?.inviter)
          ?? beforeInv?.inviterName
          ?? deletedInv?.inviterName
          ?? userLabel(member.client?.users?.cache?.get(result.inviterId))
          ?? null;
      }

      return { ...result, fake, total, inviterName };
    });

    if (info?.kind === 'user' && !info.inviterName) {
      const fetched = await member.guild.members.fetch(info.inviterId).catch(() => null);
      const name = fetched?.displayName
        ?? userLabel(await member.client?.users?.fetch?.(info.inviterId).catch(() => null));
      if (name) info = { ...info, inviterName: name };
    }
  } catch (error) {
    if (error?.code === 50013) {
      if (!warnedMissingPerm.has(member.guild.id)) {
        warnedMissingPerm.add(member.guild.id);
        console.warn(`[invites] Missing Manage Server permission in ${member.guild.name} (${member.guild.id}); skipping invite tracking.`);
      }
    } else {
      console.warn(`[invites] Join tracking failed in ${member.guild.id}: ${error.message}`);
    }
  } finally {
    finishJoinInvite(member.guild.id, member.id, info);
  }

  if (!info) return;

  await logJoin(member, info, settings);

  if (info.kind === 'user' && !info.fake) {
    const inviter = member.guild.members.cache.get(info.inviterId)
      ?? await member.guild.members.fetch(info.inviterId).catch(() => null);
    if (inviter && !inviter.user.bot) await applyRewards(inviter, info.total);
  }
}

async function handleMemberRemove(member) {
  if (member.user?.bot) return;
  if (!moduleOn(member.guild.id, 'invites')) return;
  recordLeave(member.guild.id, member.id, Date.now());
}

// ---- Slash command & confirm buttons --------------------------------------------------------

const invitesCommand = {
  data: new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Check invite stats, leaderboard, or reset tracked invites')
    .addSubcommand((s) => s.setName('stats').setDescription("Show your invite stats, or someone else's")
      .addUserOption((o) => o.setName('user').setDescription('Member (default: you)')))
    .addSubcommand((s) => s.setName('leaderboard').setDescription('Top inviters in this server')
      .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)))
    .addSubcommand((s) => s.setName('reset').setDescription('Reset tracked invites for one member or the whole server (Manage Server)')
      .addUserOption((o) => o.setName('user').setDescription('Member to reset (leave empty to reset the whole server)'))),

  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    const t = theme(interaction.guildId);

    if (sub === 'stats') {
      const user = interaction.options.getUser('user') ?? interaction.user;
      if (user.bot) throw new UserError("Bots don't have invite stats.");
      const s = getStats(interaction.guildId, user.id);
      await reply(interaction, {
        embeds: [embed(t, {
          title: `${t.e('link')} ${user.username}`,
          thumbnail: user.displayAvatarURL({ size: 256 }),
          text: `**${s.total.toLocaleString('en-US')}** total invite${s.total === 1 ? '' : 's'}`,
          fields: [
            { name: 'Regular', value: s.regular.toLocaleString('en-US'), inline: true },
            { name: 'Left', value: s.leaves.toLocaleString('en-US'), inline: true },
            { name: 'Fake', value: s.fakes.toLocaleString('en-US'), inline: true },
          ],
        }).setFooter({ text: 'Total = Regular − Left − Fake' })],
      });
      return;
    }

    if (sub === 'leaderboard') {
      const page = interaction.options.getInteger('page') ?? 1;
      const rows = inviteLeaderboard(interaction.guildId, 10, (page - 1) * 10);
      const lines = rows.map((r, i) =>
        `**${(page - 1) * 10 + i + 1}.** <@${r.user_id}> · **${r.total.toLocaleString('en-US')}** invite${r.total === 1 ? '' : 's'} (${r.regular} joined, ${r.leaves} left, ${r.fakes} fake)`,
      );
      await reply(interaction, {
        embeds: [embed(t, {
          title: `${t.e('trophy')} Invite leaderboard · ${interaction.guild.name}`,
          text: lines.join('\n') || (page === 1 ? 'No tracked invites yet.' : 'No one on this page.'),
        }).setFooter({ text: `Page ${page}` })],
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (!interaction.memberPermissions?.has(P.ManageGuild)) {
      throw new UserError('You need the **Manage Server** permission to reset invite counts.');
    }

    const user = interaction.options.getUser('user');
    const target = user ? user.id : 'all';
    const prompt = user
      ? `Reset all tracked invite data for **${user.username}**? This cannot be undone.`
      : `Reset all tracked invite data for **${interaction.guild.name}**? Every member's invite count will go back to 0. This cannot be undone.`;

    await reply(interaction, {
      embeds: [note(t, 'warning', prompt, 'warning')],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`invites:reset:${interaction.user.id}:${target}`)
          .setLabel(user ? 'Reset user' : 'Reset all invites')
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`invites:cancel:${interaction.user.id}`)
          .setLabel('Cancel')
          .setStyle(ButtonStyle.Secondary),
      )],
      flags: MessageFlags.Ephemeral,
    });
  },
};

async function onComponent(interaction, [action, actorId, target]) {
  if (interaction.user.id !== actorId) {
    throw new UserError('Only the person who ran the command can confirm this.');
  }
  const t = theme(interaction.guildId);
  if (action === 'cancel') {
    await interaction.update({ embeds: [note(t, 'info', 'Reset cancelled.', 'info')], components: [] });
    return;
  }
  if (action !== 'reset') return;
  if (!interaction.memberPermissions?.has(P.ManageGuild)) {
    throw new UserError('You need the **Manage Server** permission to reset invite counts.');
  }
  if (target === 'all') {
    resetInvites(interaction.guildId);
    await interaction.update({
      embeds: [note(t, 'success', 'Reset all tracked invite data for this server.', 'success')],
      components: [],
    });
    return;
  }
  resetInvites(interaction.guildId, target);
  await interaction.update({
    embeds: [note(t, 'success', `Reset tracked invite data for <@${target}>.`, 'success')],
    components: [],
    allowedMentions: { parse: [] },
  });
}

export default {
  name: 'Invite tracker',
  slot: 'link',
  module: 'invites',
  commands: [invitesCommand],
  components: { invites: onComponent },

  register(client) {
    client.once(Events.ClientReady, () => {
      for (const guild of client.guilds.cache.values()) {
        if (moduleOn(guild.id, 'invites')) syncGuildInvites(guild).catch(() => {});
      }
    });

    client.on(Events.GuildCreate, (guild) => {
      if (moduleOn(guild.id, 'invites')) syncGuildInvites(guild).catch(() => {});
    });

    client.on(Events.GuildDelete, (guild) => {
      inviteCache.delete(guild.id);
      vanityCache.delete(guild.id);
      recentDeleted.delete(guild.id);
      warnedMissingPerm.delete(guild.id);
    });

    client.on(Events.InviteCreate, (invite) => {
      const guildId = invite.guild?.id;
      if (!guildId || !moduleOn(guildId, 'invites')) return;
      let map = inviteCache.get(guildId);
      if (!map) {
        syncGuildInvites(invite.guild).catch(() => {});
        return;
      }
      map.set(invite.code, {
        uses: invite.uses ?? 0,
        inviterId: invite.inviterId ?? invite.inviter?.id ?? null,
        inviterName: userLabel(invite.inviter),
        maxUses: invite.maxUses ?? 0,
      });
    });

    client.on(Events.InviteDelete, (invite) => {
      const guildId = invite.guild?.id;
      if (!guildId) return;
      const map = inviteCache.get(guildId);
      if (!map) return;
      const cached = map.get(invite.code);
      map.delete(invite.code);
      if (cached && cached.maxUses > 0 && cached.uses + 1 === cached.maxUses) {
        let bucket = recentDeleted.get(guildId);
        if (!bucket) {
          bucket = new Map();
          recentDeleted.set(guildId, bucket);
        }
        bucket.set(invite.code, { ...cached, at: Date.now() });
      }
    });

    client.on(Events.GuildMemberAdd, (member) => {
      handleMemberJoin(member).catch((error) => console.error('[invites]', error));
    });

    client.on(Events.GuildMemberRemove, (member) => {
      handleMemberRemove(member).catch((error) => console.error('[invites]', error));
    });
  },
};
