// YouTube (Atom XML, zero API keys) and Twitch (Helix API) upload/live alerts.
import { DiscordAPIError, Events } from 'discord.js';
import { sql } from '../db.js';
import { getGuild, moduleOn } from '../settings.js';
import { embed, theme } from '../theme.js';
import { fill, truncate, UserError } from '../util.js';

const YOUTUBE_ID_RE = /^UC[\w-]{22}$/;
const YOUTUBE_CHANNEL_URL_RE = /\/channel\/(UC[\w-]{22})(?:[/?#]|$)/i;
const TWITCH_LOGIN_RE = /^[a-z0-9_]{2,25}$/;
const POLL_INTERVAL_MS = 180_000;
const INITIAL_POLL_DELAY_MS = 15_000;
const RESOLVE_TIMEOUT_MS = 8_000;
const FETCH_TIMEOUT_MS = 10_000;
const YOUTUBE_CONCURRENCY = 4;
const TWITCH_BATCH_SIZE = 100;

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXmlEntities(text) {
  if (!text) return '';
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripCdata(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
    return trimmed.slice(9, -3);
  }
  return trimmed;
}

function matchTag(xml, tagName) {
  const re = new RegExp(`<${escapeRe(tagName)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRe(tagName)}>`, 'i');
  const match = re.exec(xml);
  return match ? stripCdata(match[1]) : '';
}

function extractEntryUrl(block, videoId) {
  const linkTags = block.match(/<link\b[^>]*>/gi) ?? [];
  const preferred = linkTags.find((tag) => /\brel=["']alternate["']/i.test(tag)) ?? linkTags[0];
  if (preferred) {
    const href = /\bhref=["']([^"']+)["']/i.exec(preferred);
    if (href?.[1]) return decodeXmlEntities(href[1]);
  }
  return videoId ? `https://www.youtube.com/watch?v=${videoId}` : '';
}

export function twitchConfigured() {
  return Boolean(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET);
}

// Pure XML parser for YouTube's Atom feed (https://www.youtube.com/feeds/videos.xml?channel_id=...).
export function parseYouTubeAtom(xml) {
  if (typeof xml !== 'string' || !xml.trim()) {
    return { channelTitle: '', entries: [] };
  }
  const beforeEntries = xml.split(/<entry\b/i)[0] ?? '';
  const channelTitle = decodeXmlEntities(matchTag(beforeEntries, 'title'));

  const entries = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1];
    const id = decodeXmlEntities(matchTag(block, 'id'));
    let videoId = decodeXmlEntities(matchTag(block, 'yt:videoId'));
    if (!videoId && id.startsWith('yt:video:')) {
      videoId = id.slice('yt:video:'.length);
    }
    const title = decodeXmlEntities(matchTag(block, 'title'));
    const url = extractEntryUrl(block, videoId);
    const authorBlock = matchTag(block, 'author');
    const author = decodeXmlEntities(matchTag(authorBlock, 'name')) || channelTitle;
    const published = decodeXmlEntities(matchTag(block, 'published'));
    entries.push({ id, videoId, title, url, author, published });
  }

  return { channelTitle, entries };
}

export async function resolveYouTubeChannel(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new UserError('Enter a YouTube @handle, channel URL, or UC… channel ID.');

  if (YOUTUBE_ID_RE.test(raw)) {
    return { channelId: raw, name: raw };
  }

  const directUrlMatch = YOUTUBE_CHANNEL_URL_RE.exec(raw);
  if (directUrlMatch) {
    return { channelId: directUrlMatch[1], name: directUrlMatch[1] };
  }

  let targetUrl;
  if (/^https?:\/\//i.test(raw) || /^(?:www\.|m\.)?youtube\.com\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      throw new UserError('Enter a valid YouTube channel URL, @handle, or UC… channel ID.');
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'youtube.com' && !host.endsWith('.youtube.com')) {
      throw new UserError('That URL is not on youtube.com. Enter a YouTube channel URL or @handle.');
    }
    targetUrl = `https://www.youtube.com${parsed.pathname}`;
  } else {
    const handle = raw.replace(/^@+/, '');
    if (!/^[A-Za-z0-9._-]{2,60}$/.test(handle)) {
      throw new UserError('Enter a valid YouTube @handle, channel URL, or UC… channel ID.');
    }
    targetUrl = `https://www.youtube.com/@${encodeURIComponent(handle)}`;
  }

  let res;
  try {
    res = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MelonBot/1.0)',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
    });
  } catch {
    throw new UserError('Could not reach YouTube right now. Try again or paste the channel\'s UC… ID directly.');
  }

  if (!res.ok) {
    throw new UserError(`Could not find YouTube channel "${raw}". Check the handle or paste its UC… ID directly.`);
  }

  const html = await res.text();
  const idMatch =
    /"externalId"\s*:\s*"(UC[\w-]{22})"/.exec(html)
    ?? /<link\s+rel=["']canonical["']\s+href=["']https?:\/\/(?:www\.)?youtube\.com\/channel\/(UC[\w-]{22})["']/i.exec(html)
    ?? /<meta\s+itemprop=["'](?:channelId|identifier)["']\s+content=["'](UC[\w-]{22})["']/i.exec(html)
    ?? /"browseId"\s*:\s*"(UC[\w-]{22})"/.exec(html);

  if (!idMatch) {
    throw new UserError(`Could not find a channel ID for "${raw}". Paste the channel's UC… ID directly instead.`);
  }

  const titleMatch =
    /<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i.exec(html)
    ?? /<meta\s+name=["']title["']\s+content=["']([^"']+)["']/i.exec(html);
  const name = titleMatch ? decodeXmlEntities(titleMatch[1]).trim() : raw;

  return { channelId: idMatch[1], name: name || idMatch[1] };
}

function cleanTwitchLogin(input) {
  let clean = typeof input === 'string' ? input.trim() : '';
  if (!clean) return null;
  clean = clean
    .replace(/^https?:\/\/(?:(?:www|m)\.)?twitch\.tv\//i, '')
    .replace(/^(?:(?:www|m)\.)?twitch\.tv\//i, '')
    .split(/[/?#]/)[0]
    .replace(/^@+/, '')
    .toLowerCase();
  return TWITCH_LOGIN_RE.test(clean) ? clean : null;
}

export async function resolveFeedTarget(platform, handle) {
  if (platform === 'youtube') {
    return resolveYouTubeChannel(handle);
  }
  if (platform === 'twitch') {
    const login = cleanTwitchLogin(handle);
    if (!login) {
      throw new UserError('Enter a valid Twitch username or URL, like `shroud` or `twitch.tv/shroud`.');
    }
    return { channelId: login, name: login };
  }
  throw new UserError('Platform must be YouTube or Twitch.');
}

// Pure DB state transition helper backed by the alert_state table.
// First check seeds state without notifying so adding a channel never spams old uploads.
export function processAlertItem(feedKey, itemId, { isLive = false } = {}) {
  const now = Date.now();
  const normalizedId = itemId ? String(itemId) : null;
  const row = sql('SELECT last_seen_id, live FROM alert_state WHERE feed_key = ?').get(feedKey);

  if (!row) {
    sql('INSERT INTO alert_state (feed_key, last_seen_id, live, updated_at) VALUES (?, ?, ?, ?)').run(
      feedKey,
      normalizedId,
      isLive ? 1 : 0,
      now,
    );
    return { shouldNotify: false, seeded: true };
  }

  if (isLive) {
    if (!row.live || (normalizedId && normalizedId !== row.last_seen_id)) {
      sql('UPDATE alert_state SET last_seen_id = ?, live = 1, updated_at = ? WHERE feed_key = ?').run(
        normalizedId ?? row.last_seen_id,
        now,
        feedKey,
      );
      return { shouldNotify: true, seeded: false };
    }
    return { shouldNotify: false, seeded: false };
  }

  if (!normalizedId) {
    if (row.live) {
      sql('UPDATE alert_state SET live = 0, updated_at = ? WHERE feed_key = ?').run(now, feedKey);
    }
    return { shouldNotify: false, seeded: false };
  }

  if (normalizedId !== row.last_seen_id) {
    sql('UPDATE alert_state SET last_seen_id = ?, live = 0, updated_at = ? WHERE feed_key = ?').run(
      normalizedId,
      now,
      feedKey,
    );
    return { shouldNotify: true, seeded: false };
  }

  if (row.live) {
    sql('UPDATE alert_state SET live = 0, updated_at = ? WHERE feed_key = ?').run(now, feedKey);
  }
  return { shouldNotify: false, seeded: false };
}

export function buildAlertPayload(guildId, feed, item) {
  const t = theme(guildId);
  const isTwitch = item.platform === 'twitch';
  const body = fill(feed.message, {
    creator: item.creator || feed.handle || 'Creator',
    title: item.title || '',
    url: item.url || '',
    game: item.game || '',
  });
  const prefix = feed.pingRole ? `<@&${feed.pingRole}> ` : '';
  const content = truncate(`${prefix}${body}`, 2000);

  const fields = [];
  if (isTwitch && item.game) {
    fields.push({ name: 'Playing', value: truncate(item.game, 256), inline: true });
  }
  if (isTwitch && Number.isFinite(item.viewers)) {
    fields.push({ name: 'Viewers', value: item.viewers.toLocaleString('en-US'), inline: true });
  }

  const card = embed(t, {
    tone: 'primary',
    author: { name: `${item.creator || feed.handle || 'Creator'} · ${isTwitch ? 'Live on Twitch' : 'New on YouTube'}` },
    title: truncate(item.title || (isTwitch ? 'Live now' : 'New upload'), 256),
    url: item.url || undefined,
    fields,
    image: item.thumbnail || undefined,
    footer: true,
  }).setTimestamp();

  return {
    content,
    embeds: [card],
    allowedMentions: {
      parse: [],
      roles: feed.pingRole ? [feed.pingRole] : [],
    },
  };
}

export async function sendTestAlert(guild, feed) {
  const channel = guild.channels.cache.get(feed?.channel);
  if (!channel?.isTextBased()) {
    throw new UserError('Pick a text channel for this alert first.');
  }
  const isTwitch = feed.platform === 'twitch';
  const rawCreator = String(feed.handle ?? '')
    .trim()
    .replace(/^https?:\/\/(?:(?:www|m)\.)?(?:youtube\.com|twitch\.tv)\//i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0];
  const creator = rawCreator || (isTwitch ? 'melonstreamer' : 'MelonCreator');
  const login = cleanTwitchLogin(feed.channelId || creator) || 'melonstreamer';

  const sample = isTwitch
    ? {
        platform: 'twitch',
        creator,
        title: 'Chill community stream — come hang out!',
        url: `https://www.twitch.tv/${login}`,
        game: 'Minecraft',
        viewers: 42,
        thumbnail: null,
      }
    : {
        platform: 'youtube',
        creator,
        title: 'Building a new survival base (Episode 1)',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        game: 'Minecraft',
        thumbnail: null,
      };

  const payload = buildAlertPayload(guild.id, feed, sample);
  try {
    await channel.send(payload);
  } catch (error) {
    if (error instanceof DiscordAPIError && (error.code === 50013 || error.code === 50001)) {
      throw new UserError(`I can't post in #${channel.name}. Check my permissions there.`);
    }
    throw error;
  }
  return { ok: true };
}

// ---- Polling runtime ------------------------------------------------------------------------

const youtubeEtags = new Map();
let twitchToken = { value: null, expiresAt: 0 };
let polling = false;

function resolveStoredYouTubeId(feed) {
  const stored = String(feed.channelId ?? '').trim();
  if (YOUTUBE_ID_RE.test(stored)) return stored;
  const handle = String(feed.handle ?? '').trim();
  if (YOUTUBE_ID_RE.test(handle)) return handle;
  const match = YOUTUBE_CHANNEL_URL_RE.exec(handle);
  return match ? match[1] : null;
}

async function getTwitchAppToken(forceRefresh = false) {
  if (!twitchConfigured()) return null;
  if (!forceRefresh && twitchToken.value && Date.now() < twitchToken.expiresAt - 300_000) {
    return twitchToken.value;
  }
  const res = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.TWITCH_CLIENT_ID,
      client_secret: process.env.TWITCH_CLIENT_SECRET,
      grant_type: 'client_credentials',
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    twitchToken = { value: null, expiresAt: 0 };
    throw new Error(`Twitch OAuth token request answered ${res.status}`);
  }
  const data = await res.json();
  twitchToken = {
    value: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
  };
  return twitchToken.value;
}

async function fetchTwitchStreams(logins) {
  const liveByLogin = new Map();
  if (!logins.length || !twitchConfigured()) return liveByLogin;

  let token = await getTwitchAppToken(false);
  if (!token) return liveByLogin;

  for (let i = 0; i < logins.length; i += TWITCH_BATCH_SIZE) {
    const batch = logins.slice(i, i + TWITCH_BATCH_SIZE);
    const params = new URLSearchParams();
    for (const login of batch) params.append('user_login', login);
    const url = `https://api.twitch.tv/helix/streams?${params.toString()}`;

    let res = await fetch(url, {
      headers: {
        'Client-Id': process.env.TWITCH_CLIENT_ID,
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.status === 401) {
      token = await getTwitchAppToken(true);
      res = await fetch(url, {
        headers: {
          'Client-Id': process.env.TWITCH_CLIENT_ID,
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    }

    if (!res.ok) continue;
    const json = await res.json().catch(() => null);
    for (const stream of json?.data ?? []) {
      const key = String(stream.user_login ?? '').toLowerCase();
      if (key) liveByLogin.set(key, stream);
    }
  }

  return liveByLogin;
}

async function deliverAlert(guild, feed, item) {
  const channel = guild.channels.cache.get(feed.channel)
    ?? (await guild.channels.fetch(feed.channel).catch(() => null));
  if (!channel?.isTextBased()) return;
  const payload = buildAlertPayload(guild.id, feed, item);
  await channel.send(payload).catch(() => {});
}

async function pollYouTube(youtubeByChannel) {
  const entries = [...youtubeByChannel.entries()];
  if (!entries.length) return;

  let cursor = 0;
  async function worker() {
    while (cursor < entries.length) {
      const index = cursor;
      cursor += 1;
      const [channelId, subscribers] = entries[index];
      try {
        const allSeeded = subscribers.every(({ guild }) =>
          Boolean(sql('SELECT 1 FROM alert_state WHERE feed_key = ?').get(`${guild.id}:youtube:${channelId}`)),
        );
        const headers = { Accept: 'application/atom+xml, application/xml, text/xml' };
        const cachedEtag = allSeeded ? youtubeEtags.get(channelId) : null;
        if (cachedEtag) headers['If-None-Match'] = cachedEtag;

        const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`, {
          headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.status === 304) continue;
        if (!res.ok) continue;

        const nextEtag = res.headers.get('etag');
        if (nextEtag) {
          if (youtubeEtags.size > 2000) youtubeEtags.clear();
          youtubeEtags.set(channelId, nextEtag);
        }

        const xml = await res.text();
        const parsed = parseYouTubeAtom(xml);
        const latest = parsed.entries[0];
        if (!latest?.videoId && !latest?.id) continue;
        const itemId = latest.videoId || latest.id;
        const item = {
          platform: 'youtube',
          creator: latest.author || parsed.channelTitle || channelId,
          title: latest.title,
          url: latest.url || `https://www.youtube.com/watch?v=${latest.videoId}`,
          game: '',
          thumbnail: latest.videoId ? `https://i.ytimg.com/vi/${latest.videoId}/hqdefault.jpg` : null,
        };

        for (const { guild, feed } of subscribers) {
          const feedKey = `${guild.id}:youtube:${channelId}`;
          const transition = processAlertItem(feedKey, itemId, { isLive: false });
          if (transition.shouldNotify) {
            await deliverAlert(guild, feed, item);
          }
        }
      } catch {
        // Transient network error for one YouTube feed should never stall other feeds.
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(YOUTUBE_CONCURRENCY, entries.length) }, () => worker()),
  );
}

async function pollTwitch(twitchByLogin) {
  const logins = [...twitchByLogin.keys()];
  if (!logins.length || !twitchConfigured()) return;

  let liveStreams;
  try {
    liveStreams = await fetchTwitchStreams(logins);
  } catch (error) {
    console.error('[alerts] Twitch poll failed:', error.message);
    return;
  }

  for (const [login, subscribers] of twitchByLogin.entries()) {
    const stream = liveStreams.get(login);
    const isLive = Boolean(stream && stream.type === 'live');
    const itemId = isLive ? String(stream.id) : null;
    const item = isLive
      ? {
          platform: 'twitch',
          creator: stream.user_name || login,
          title: stream.title || 'Live on Twitch',
          url: `https://www.twitch.tv/${login}`,
          game: stream.game_name || '',
          viewers: Number.isFinite(stream.viewer_count) ? stream.viewer_count : undefined,
          thumbnail: typeof stream.thumbnail_url === 'string'
            ? stream.thumbnail_url.replace('{width}', '640').replace('{height}', '360')
            : null,
        }
      : null;

    for (const { guild, feed } of subscribers) {
      const feedKey = `${guild.id}:twitch:${login}`;
      const transition = processAlertItem(feedKey, itemId, { isLive });
      if (transition.shouldNotify && item) {
        await deliverAlert(guild, feed, item);
      }
    }
  }
}

export async function pollAlerts(client) {
  if (polling) return;
  polling = true;
  try {
    const youtubeByChannel = new Map();
    const twitchByLogin = new Map();

    for (const guild of client.guilds.cache.values()) {
      if (!moduleOn(guild.id, 'alerts')) continue;
      const feeds = getGuild(guild.id).alerts.feeds;
      for (const feed of feeds) {
        if (!feed.channel) continue;
        if (feed.platform === 'youtube') {
          const channelId = resolveStoredYouTubeId(feed);
          if (!channelId) continue;
          if (!youtubeByChannel.has(channelId)) youtubeByChannel.set(channelId, []);
          youtubeByChannel.get(channelId).push({ guild, feed });
        } else if (feed.platform === 'twitch') {
          const login = cleanTwitchLogin(feed.channelId || feed.handle);
          if (!login) continue;
          if (!twitchByLogin.has(login)) twitchByLogin.set(login, []);
          twitchByLogin.get(login).push({ guild, feed });
        }
      }
    }

    await Promise.all([pollYouTube(youtubeByChannel), pollTwitch(twitchByLogin)]);
  } finally {
    polling = false;
  }
}

export default {
  name: 'Social alerts',
  slot: 'reminder',
  module: 'alerts',
  commands: [],

  register(client) {
    client.once(Events.ClientReady, () => {
      setTimeout(() => {
        pollAlerts(client).catch((error) => console.error('[alerts]', error));
      }, INITIAL_POLL_DELAY_MS).unref();

      setInterval(() => {
        pollAlerts(client).catch((error) => console.error('[alerts]', error));
      }, POLL_INTERVAL_MS).unref();
    });
  },
};
