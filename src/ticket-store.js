// Ticket transcript storage, message serialization, plain-text export, and CSAT ratings.
import { sql } from './db.js';
import { formatDuration, UserError } from './util.js';

export const MAX_TRANSCRIPTS_PER_GUILD = 200;
const MAX_MESSAGES_PER_TRANSCRIPT = 500;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;

function parseJsonArray(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function escapeLike(input) {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function isImageAttachment(attachment) {
  if (typeof attachment?.isImage === 'boolean') return attachment.isImage;
  if (typeof attachment?.contentType === 'string' && attachment.contentType.toLowerCase().startsWith('image/')) {
    return true;
  }
  const name = String(attachment?.name ?? attachment?.filename ?? '');
  if (IMAGE_EXT_RE.test(name)) return true;
  const urlPath = String(attachment?.url ?? '').split(/[?#]/, 1)[0];
  return IMAGE_EXT_RE.test(urlPath);
}

function messageTimestamp(msg) {
  if (Number.isFinite(msg?.createdTimestamp)) return msg.createdTimestamp;
  if (msg?.createdAt instanceof Date && Number.isFinite(msg.createdAt.getTime())) return msg.createdAt.getTime();
  if (Number.isFinite(msg?.timestamp)) return msg.timestamp;
  return 0;
}

function extractAttachments(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw.values === 'function'
      ? [...raw.values()]
      : [];
  return list.map((a) => ({
    name: String(a?.name ?? a?.filename ?? 'attachment'),
    url: String(a?.url ?? ''),
    isImage: isImageAttachment(a),
  }));
}

function extractEmbeds(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const src = item?.data ?? item ?? {};
    const fields = Array.isArray(src.fields)
      ? src.fields.map((f) => ({
          name: String(f?.name ?? ''),
          value: String(f?.value ?? ''),
          inline: Boolean(f?.inline),
        }))
      : [];
    return {
      title: src.title ? String(src.title) : null,
      description: src.description ? String(src.description) : null,
      color: typeof src.color === 'number' ? src.color : null,
      fields,
    };
  });
}

function extractAuthorAvatar(msg) {
  try {
    if (typeof msg?.author?.displayAvatarURL === 'function') {
      return msg.author.displayAvatarURL({ size: 64 }) || null;
    }
    if (typeof msg?.author?.avatarURL === 'function') {
      return msg.author.avatarURL({ size: 64 }) || null;
    }
  } catch {
    // ignore malformed avatar objects
  }
  return msg?.authorAvatar ? String(msg.authorAvatar) : null;
}

// Converts an array (or iterable) of Discord Message objects (oldest first, up to 500)
// into structured, JSON-safe objects. Idempotent on already-serialized message arrays.
export function serializeMessages(messages) {
  const list = Array.isArray(messages) ? [...messages] : messages ? [...messages] : [];
  list.sort((a, b) => messageTimestamp(a) - messageTimestamp(b));

  return list.slice(0, MAX_MESSAGES_PER_TRANSCRIPT).map((m) => {
    const ts = messageTimestamp(m);
    return {
      id: String(m?.id ?? ''),
      authorId: String(m?.author?.id ?? m?.authorId ?? ''),
      authorName: String(
        m?.member?.displayName ||
        m?.author?.displayName ||
        m?.author?.globalName ||
        m?.author?.username ||
        m?.authorName ||
        'Unknown',
      ),
      authorAvatar: extractAuthorAvatar(m),
      bot: Boolean(m?.author?.bot ?? m?.bot ?? false),
      content: String(m?.content ?? ''),
      timestamp: ts || Date.now(),
      attachments: extractAttachments(m?.attachments),
      embeds: extractEmbeds(m?.embeds),
    };
  });
}

// Renders a human-readable plain-text transcript with metadata header, intake answers, and messages.
export function formatTranscriptText(record) {
  const id = record?.id;
  const channelId = record?.channelId ?? record?.channel_id ?? '';
  const channelName = record?.channelName ?? record?.channel_name ?? 'ticket';
  const categoryName = record?.categoryName ?? record?.category_name ?? null;
  const userId = record?.userId ?? record?.user_id ?? '';
  const username = record?.username ?? 'Unknown';
  const claimedBy = record?.claimedBy ?? record?.claimed_by ?? null;
  const claimedByName = record?.claimedByName ?? record?.claimed_by_name ?? null;
  const closedBy = record?.closedBy ?? record?.closed_by ?? '';
  const closedByName = record?.closedByName ?? record?.closed_by_name ?? 'Unknown';
  const openedAt = Number(record?.openedAt ?? record?.opened_at ?? Date.now());
  const closedAt = Number(record?.closedAt ?? record?.closed_at ?? openedAt);
  const rating = record?.rating ?? null;
  const ratingNote = record?.ratingNote ?? record?.rating_note ?? null;
  const answers = Array.isArray(record?.answers) ? record.answers : parseJsonArray(record?.answers_json);
  const messages = Array.isArray(record?.messages) ? record.messages : parseJsonArray(record?.messages_json);

  const lines = [
    id ? `Ticket Transcript #${id}` : 'Ticket Transcript',
    `Channel: #${channelName}${channelId ? ` (${channelId})` : ''}`,
  ];
  if (categoryName) lines.push(`Category: ${categoryName}`);
  lines.push(`Opened by: ${username}${userId ? ` (${userId})` : ''}`);
  lines.push(
    claimedBy
      ? `Claimed by: ${claimedByName || claimedBy} (${claimedBy})`
      : 'Claimed by: Unclaimed',
  );
  lines.push(`Closed by: ${closedByName}${closedBy ? ` (${closedBy})` : ''}`);
  lines.push(`Opened at: ${new Date(openedAt).toISOString()}`);
  lines.push(`Closed at: ${new Date(closedAt).toISOString()}`);
  lines.push(`Duration: ${formatDuration(Math.max(0, closedAt - openedAt))}`);
  if (Number.isInteger(rating)) {
    lines.push(`Rating: ${rating}/5${ratingNote ? ` — ${ratingNote}` : ''}`);
  }

  if (answers.length) {
    lines.push('', '--- Intake Answers ---');
    for (const entry of answers) {
      lines.push(`Q: ${entry.question ?? ''}`);
      lines.push(`A: ${entry.answer || '—'}`);
    }
  }

  lines.push('', `--- Messages (${messages.length}) ---`);
  for (const m of messages) {
    const iso = new Date(Number.isFinite(m.timestamp) ? m.timestamp : 0).toISOString();
    const author = m.authorName || 'Unknown';
    const embedSummaries = (m.embeds ?? [])
      .map((e) => {
        const parts = [e.title, e.description].filter(Boolean);
        if (!parts.length && e.fields?.length) {
          parts.push(e.fields.map((f) => `${f.name}: ${f.value}`).join('; '));
        }
        return parts.join(' — ');
      })
      .filter(Boolean);
    const embedPart = embedSummaries.length ? ` [embed: ${embedSummaries.join(' | ')}]` : '';
    const fileList = (m.attachments ?? []).map((a) => a.url || a.name).filter(Boolean);
    const filesPart = fileList.length ? ` [files: ${fileList.join(' ')}]` : '';
    lines.push(`[${iso}] ${author}: ${m.content ?? ''}${embedPart}${filesPart}`);
  }

  return lines.join('\n');
}

function toSummary(row) {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    channelName: row.channel_name,
    categoryName: row.category_name ?? null,
    userId: row.user_id,
    username: row.username,
    claimedBy: row.claimed_by ?? null,
    claimedByName: row.claimed_by_name ?? null,
    closedBy: row.closed_by,
    closedByName: row.closed_by_name,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    messageCount: row.message_count,
    rating: row.rating ?? null,
    ratingNote: row.rating_note ?? null,
    answers: parseJsonArray(row.answers_json),
  };
}

// Saves a transcript row, prunes oldest rows beyond MAX_TRANSCRIPTS_PER_GUILD per guild,
// and returns the full saved record with its numeric ID.
export function saveTranscript({
  guildId,
  channelId,
  channelName,
  categoryName = null,
  userId,
  username,
  claimedBy = null,
  claimedByName = null,
  closedBy,
  closedByName,
  openedAt,
  closedAt,
  answers = [],
  messages = [],
}) {
  const cleanCategory = categoryName ? String(categoryName).trim() || null : null;
  const cleanClaimedBy = claimedBy ? String(claimedBy) : null;
  const cleanClaimedByName = claimedByName ? String(claimedByName) : null;
  const cleanOpenedAt = Number.isFinite(openedAt) ? openedAt : Date.now();
  const cleanClosedAt = Number.isFinite(closedAt) ? closedAt : Date.now();
  const cleanAnswers = Array.isArray(answers)
    ? answers.map((a) => ({
        question: String(a?.question ?? ''),
        answer: String(a?.answer ?? ''),
      }))
    : [];
  const cleanMessages = serializeMessages(messages);

  const answersJson = cleanAnswers.length ? JSON.stringify(cleanAnswers) : null;
  const messagesJson = JSON.stringify(cleanMessages);

  const res = sql(
    `INSERT INTO ticket_transcripts (
       guild_id, channel_id, channel_name, category_name,
       user_id, username, claimed_by, claimed_by_name,
       closed_by, closed_by_name, opened_at, closed_at,
       message_count, answers_json, messages_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(guildId),
    String(channelId),
    String(channelName || 'ticket'),
    cleanCategory,
    String(userId),
    String(username || 'Unknown'),
    cleanClaimedBy,
    cleanClaimedByName,
    String(closedBy),
    String(closedByName || 'Unknown'),
    cleanOpenedAt,
    cleanClosedAt,
    cleanMessages.length,
    answersJson,
    messagesJson,
  );

  sql(
    `DELETE FROM ticket_transcripts
     WHERE guild_id = ?
       AND id NOT IN (
         SELECT id FROM ticket_transcripts WHERE guild_id = ? ORDER BY id DESC LIMIT ?
       )`,
  ).run(String(guildId), String(guildId), MAX_TRANSCRIPTS_PER_GUILD);

  const id = Number(res.lastInsertRowid);
  return {
    id,
    guildId: String(guildId),
    channelId: String(channelId),
    channelName: String(channelName || 'ticket'),
    categoryName: cleanCategory,
    userId: String(userId),
    username: String(username || 'Unknown'),
    claimedBy: cleanClaimedBy,
    claimedByName: cleanClaimedByName,
    closedBy: String(closedBy),
    closedByName: String(closedByName || 'Unknown'),
    openedAt: cleanOpenedAt,
    closedAt: cleanClosedAt,
    messageCount: cleanMessages.length,
    rating: null,
    ratingNote: null,
    answers: cleanAnswers,
    messages: cleanMessages,
  };
}

// Lists lightweight transcript rows (without messages_json) plus guild ticket stats.
export function listTranscripts(guildId, { limit = 50, offset = 0, q = '', category = '' } = {}) {
  const gid = String(guildId);
  const safeLimit = Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : Number.parseInt(limit, 10) || 50));
  const safeOffset = Math.max(0, Number.isInteger(offset) ? offset : Number.parseInt(offset, 10) || 0);
  const cleanCategory = typeof category === 'string' && category.trim() && category.trim() !== 'all' ? category.trim() : null;
  const cleanQuery = typeof q === 'string' && q.trim() ? q.trim().toLowerCase() : null;

  const where = ['guild_id = ?'];
  const params = [gid];

  if (cleanCategory) {
    where.push('category_name = ?');
    params.push(cleanCategory);
  }
  if (cleanQuery) {
    const pattern = `%${escapeLike(cleanQuery)}%`;
    where.push(
      `(LOWER(channel_name) LIKE ? ESCAPE '\\'
        OR LOWER(username) LIKE ? ESCAPE '\\'
        OR user_id LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(category_name, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(claimed_by_name, '')) LIKE ? ESCAPE '\\'
        OR LOWER(closed_by_name) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(answers_json, '')) LIKE ? ESCAPE '\\'
        OR LOWER(messages_json) LIKE ? ESCAPE '\\')`,
    );
    params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const whereSql = where.join(' AND ');
  const total = sql(`SELECT COUNT(*) AS count FROM ticket_transcripts WHERE ${whereSql}`).get(...params).count;

  const rows = sql(
    `SELECT id, guild_id, channel_id, channel_name, category_name,
            user_id, username, claimed_by, claimed_by_name,
            closed_by, closed_by_name, opened_at, closed_at,
            message_count, answers_json, rating, rating_note
     FROM ticket_transcripts
     WHERE ${whereSql}
     ORDER BY id DESC
     LIMIT ? OFFSET ?`,
  ).all(...params, safeLimit, safeOffset);

  const open = sql('SELECT COUNT(*) AS count FROM tickets WHERE guild_id = ?').get(gid).count;
  const agg = sql(
    'SELECT COUNT(*) AS closed, AVG(rating) AS avg_rating, COUNT(rating) AS rated_count FROM ticket_transcripts WHERE guild_id = ?',
  ).get(gid);
  const categories = sql(
    "SELECT DISTINCT category_name FROM ticket_transcripts WHERE guild_id = ? AND category_name IS NOT NULL AND category_name != '' ORDER BY category_name ASC",
  )
    .all(gid)
    .map((r) => r.category_name);

  const averageRating = agg.rated_count > 0 && agg.avg_rating !== null
    ? Math.round(agg.avg_rating * 10) / 10
    : null;

  return {
    transcripts: rows.map(toSummary),
    total,
    stats: {
      open,
      closed: agg.closed,
      averageRating,
      ratedCount: agg.rated_count,
      categories,
    },
  };
}

// Fetches one full transcript including parsed messages and answers, scoped to a guild.
export function getTranscript(guildId, id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  const row = sql('SELECT * FROM ticket_transcripts WHERE id = ? AND guild_id = ?').get(numId, String(guildId));
  if (!row) return null;
  return {
    ...toSummary(row),
    messages: parseJsonArray(row.messages_json),
  };
}

// Fetches transcript metadata by numeric ID without requiring guildId (used by DM rating handler).
export function getTranscriptById(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  const row = sql(
    `SELECT id, guild_id, channel_id, channel_name, category_name,
            user_id, username, claimed_by, claimed_by_name,
            closed_by, closed_by_name, opened_at, closed_at,
            message_count, answers_json, rating, rating_note
     FROM ticket_transcripts
     WHERE id = ?`,
  ).get(numId);
  return row ? toSummary(row) : null;
}

// Deletes a transcript belonging to a guild.
export function deleteTranscript(guildId, id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw new UserError('That transcript no longer exists.');
  }
  const res = sql('DELETE FROM ticket_transcripts WHERE id = ? AND guild_id = ?').run(numId, String(guildId));
  if (!res.changes) throw new UserError('That transcript no longer exists.');
  return { deleted: true };
}

// Records a 1..5 satisfaction rating from the ticket opener.
export function recordRating(transcriptId, userId, score) {
  const numScore = Number(score);
  if (!Number.isInteger(numScore) || numScore < 1 || numScore > 5) {
    throw new UserError('Rating must be a whole number from 1 to 5.');
  }
  const numId = Number(transcriptId);
  const row = Number.isInteger(numId) && numId > 0
    ? sql(
        `SELECT id, guild_id, channel_name, category_name, user_id, claimed_by
         FROM ticket_transcripts
         WHERE id = ?`,
      ).get(numId)
    : null;
  if (!row) throw new UserError('That ticket transcript could not be found.');
  if (String(userId) !== row.user_id) {
    throw new UserError('Only the person who opened this ticket can rate it.');
  }

  sql('UPDATE ticket_transcripts SET rating = ? WHERE id = ?').run(numScore, row.id);
  return {
    id: row.id,
    guildId: row.guild_id,
    channelName: row.channel_name,
    categoryName: row.category_name ?? null,
    rating: numScore,
    claimedBy: row.claimed_by ?? null,
  };
}
