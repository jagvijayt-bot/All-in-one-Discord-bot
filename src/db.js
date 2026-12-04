// SQLite storage using Node's built-in driver, so the bot needs no database server.
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const dataDir = resolve(process.env.DATA_DIR || 'data');
mkdirSync(dataDir, { recursive: true });

export const dbPath = join(dataDir, 'melon.db');
export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS guild_settings (guild_id TEXT PRIMARY KEY, data TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS cases (
    guild_id TEXT NOT NULL,
    id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    mod_id TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT,
    duration INTEGER,
    created_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (guild_id, id)
  );

  CREATE TABLE IF NOT EXISTS levels (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS voice_time (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    minutes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS giveaways (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT,
    host_id TEXT NOT NULL,
    prize TEXT NOT NULL,
    winners INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    ended INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS giveaway_entries (
    giveaway_id INTEGER NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    PRIMARY KEY (giveaway_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS tickets (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    category_name TEXT,
    claimed_by TEXT,
    answers_json TEXT,
    panel_message_id TEXT
  );

  CREATE TABLE IF NOT EXISTS ticket_transcripts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    category_name TEXT,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    claimed_by TEXT,
    claimed_by_name TEXT,
    closed_by TEXT NOT NULL,
    closed_by_name TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0,
    answers_json TEXT,
    messages_json TEXT NOT NULL,
    rating INTEGER,
    rating_note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_transcripts_guild ON ticket_transcripts (guild_id, id DESC);

  CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    text TEXT NOT NULL,
    due_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS afk (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    reason TEXT,
    since INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS temp_voice (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    owner_id TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS stickies (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    content TEXT NOT NULL,
    message_id TEXT
  );

  CREATE TABLE IF NOT EXISTS temp_roles (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id, role_id)
  );

  CREATE TABLE IF NOT EXISTS event_posts (
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (event_id, kind)
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user TEXT NOT NULL,
    guilds TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    diff_json TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_guild_time ON audit_log (guild_id, id DESC);

  CREATE TABLE IF NOT EXISTS embed_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    name TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sent_embeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    label TEXT NOT NULL,
    payload TEXT NOT NULL,
    sent_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS starboard_posts (
    guild_id TEXT NOT NULL,
    source_message_id TEXT NOT NULL,
    source_channel_id TEXT NOT NULL,
    star_message_id TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, source_message_id)
  );

  CREATE TABLE IF NOT EXISTS scheduled_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    name TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    embed_json TEXT,
    schedule_type TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL DEFAULT 0,
    run_at INTEGER,
    time_of_day TEXT,
    days_of_week TEXT,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    next_run_at INTEGER,
    last_run_at INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS minecraft_panels (
    guild_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, server_key)
  );

  CREATE TABLE IF NOT EXISTS alert_state (
    feed_key TEXT PRIMARY KEY,
    last_seen_id TEXT,
    live INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS invite_joins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    inviter_id TEXT NOT NULL,
    code TEXT,
    joined_at INTEGER NOT NULL,
    fake INTEGER NOT NULL DEFAULT 0,
    left_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_invite_joins_guild_inviter ON invite_joins (guild_id, inviter_id);
  CREATE INDEX IF NOT EXISTS idx_invite_joins_guild_member ON invite_joins (guild_id, member_id, id DESC);

  CREATE TABLE IF NOT EXISTS counting (
    guild_id TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    high_score INTEGER NOT NULL DEFAULT 0,
    last_user_id TEXT,
    last_message_id TEXT
  );

  CREATE TABLE IF NOT EXISTS game_records (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    game TEXT NOT NULL,
    best INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id, game)
  );

  CREATE TABLE IF NOT EXISTS wordle_plays (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    guesses TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    solved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id, day)
  );
  CREATE TABLE IF NOT EXISTS wordle_stats (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    played INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    best_streak INTEGER NOT NULL DEFAULT 0,
    last_win_day TEXT,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS analytics_daily (
    guild_id TEXT NOT NULL,
    day TEXT NOT NULL,
    joins INTEGER NOT NULL DEFAULT 0,
    leaves INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL DEFAULT 0,
    voice_minutes INTEGER NOT NULL DEFAULT 0,
    commands INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, day)
  );
  CREATE INDEX IF NOT EXISTS idx_analytics_daily_day ON analytics_daily (day);
`);

// Additive migrations for existing melon.db files upgraded from earlier versions.
const ticketCols = new Set(db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name));
for (const [col, def] of [
  ['category_name', 'TEXT'],
  ['claimed_by', 'TEXT'],
  ['answers_json', 'TEXT'],
  ['panel_message_id', 'TEXT'],
]) {
  if (!ticketCols.has(col)) db.exec(`ALTER TABLE tickets ADD COLUMN ${col} ${def}`);
}

// Prepared statements are cached by their SQL text.
const statements = new Map();
export function sql(text) {
  let statement = statements.get(text);
  if (!statement) {
    statement = db.prepare(text);
    statements.set(text, statement);
  }
  return statement;
}

export const kv = {
  get(key) {
    const row = sql('SELECT value FROM kv WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : undefined;
  },
  set(key, value) {
    sql('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      key,
      JSON.stringify(value),
    );
  },
};

// Creates a consistent, self-contained SQLite backup even while WAL mode is active.
export function backupDatabase(destPath) {
  mkdirSync(dirname(destPath), { recursive: true });
  rmSync(destPath, { force: true });
  try {
    db.exec(`VACUUM INTO '${destPath.replaceAll("'", "''")}'`);
  } catch {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    copyFileSync(dbPath, destPath);
  }
}

export function dbSizeBytes() {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      total += statSync(`${dbPath}${suffix}`).size;
    } catch {
      // file may not exist
    }
  }
  return total;
}

export function closeDatabase() {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
  } catch {
    // already closed
  }
}
