// Best scores per member and game (2048 score, Higher or Lower streak, and so on).
import { sql } from '../db.js';

export const getBest = (guildId, userId, game) =>
  sql('SELECT best FROM game_records WHERE guild_id = ? AND user_id = ? AND game = ?').get(guildId, userId, game)?.best ?? 0;

// Saves `value` when it beats the stored best. Returns { best, isNew }.
export function recordBest(guildId, userId, game, value) {
  const old = getBest(guildId, userId, game);
  if (value <= old) return { best: old, isNew: false };
  sql(
    `INSERT INTO game_records (guild_id, user_id, game, best) VALUES (?, ?, ?, ?)
     ON CONFLICT(guild_id, user_id, game) DO UPDATE SET best = excluded.best`,
  ).run(guildId, userId, game, value);
  return { best: value, isNew: true };
}
