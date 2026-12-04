// Import leveling XP from a public MEE6 leaderboard. MEE6 stores its own XP curve, so each player is
// mapped by level: Melon XP for that level, plus their progress inside the level.
import { sql } from './db.js';
import { xpToNext } from './features/leveling.js';
import { ID_RE, UserError } from './util.js';

const API = 'https://mee6.xyz/api/plugins/levels/leaderboard';
export const PAGE_LIMIT = 1000;
export const MAX_PAGES = 100;

// Melon XP for a MEE6 level, with `progress` between 0 and 1 inside that level.
export function mee6LevelXp(level, progress = 0) {
  const target = Math.max(0, Math.min(1000, Math.floor(Number(level) || 0)));
  let base = 0;
  for (let i = 0; i < target; i += 1) base += xpToNext(i);
  const fraction = Math.max(0, Math.min(1, Number(progress) || 0));
  return base + Math.round(fraction * xpToNext(target));
}

// One MEE6 player as Melon XP. detailed_xp is [xp in this level, xp needed for the next, total].
export function mee6Xp(player) {
  const detailed = Array.isArray(player?.detailed_xp) ? player.detailed_xp : [];
  const current = Number(detailed[0]) || 0;
  const needed = Number(detailed[1]) || 0;
  return mee6LevelXp(player?.level, needed > 0 ? current / needed : 0);
}

export function parseMee6Page(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.players)) {
    throw new UserError('MEE6 sent something unexpected. Try again in a minute.');
  }
  return { players: json.players, page: Number(json.page) || 0, guild: json.guild ?? null };
}

// One page of the public leaderboard. Plain errors explain what to fix in MEE6.
export async function fetchMee6Page(guildId, page, fetchImpl = fetch) {
  const url = `${API}/${encodeURIComponent(guildId)}?page=${page}&limit=${PAGE_LIMIT}`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'Melon/1.0 (+https://melondev.shop)' } });
  } catch {
    throw new UserError("Couldn't reach mee6.xyz. Check the server's internet connection and try again.");
  }
  if (res.status === 404) {
    throw new UserError('MEE6 has no leaderboard for this server. MEE6 must be in the server, with levels turned on and a public leaderboard.');
  }
  if (res.status === 403) {
    throw new UserError('MEE6 says this server\'s leaderboard is private. Make it public in the MEE6 dashboard under Server settings, then try again.');
  }
  if (!res.ok) throw new UserError(`MEE6 answered with an error (${res.status}). Try again in a minute.`);
  let json;
  try {
    json = await res.json();
  } catch {
    throw new UserError('MEE6 sent something unexpected. Try again in a minute.');
  }
  return parseMee6Page(json);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const UPSERT = `INSERT INTO levels (guild_id, user_id, xp) VALUES (?, ?, ?)
  ON CONFLICT(guild_id, user_id) DO UPDATE SET xp = excluded.xp WHERE excluded.xp > levels.xp`;

// Reads the public MEE6 leaderboard page by page and raises the XP of everyone Melon has less XP
// for. Existing higher values are never lowered. Returns counts for the summary.
export async function importMee6Levels(guildId, { fetchImpl = fetch, delay = 1000 } = {}) {
  const summary = { players: 0, raised: 0, kept: 0, skipped: 0, pages: 0, truncated: false };
  const seen = new Set();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await fetchMee6Page(guildId, page, fetchImpl);
    summary.pages += 1;
    if (!data.players.length) break;
    for (const player of data.players) {
      summary.players += 1;
      if (typeof player?.id !== 'string' || !ID_RE.test(player.id) || seen.has(player.id)) {
        summary.skipped += 1;
        continue;
      }
      seen.add(player.id);
      const xp = mee6Xp(player);
      if (!Number.isFinite(xp) || xp < 0) {
        summary.skipped += 1;
        continue;
      }
      const current = sql('SELECT xp FROM levels WHERE guild_id = ? AND user_id = ?').get(guildId, player.id);
      if (current && current.xp >= xp) {
        summary.kept += 1;
        continue;
      }
      sql(UPSERT).run(guildId, player.id, xp);
      summary.raised += 1;
    }
    if (page === MAX_PAGES - 1) {
      summary.truncated = data.players.length >= PAGE_LIMIT;
      break;
    }
    if (delay > 0) await sleep(delay);
  }
  return summary;
}
