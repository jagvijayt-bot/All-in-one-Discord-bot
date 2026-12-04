// The emoji system. Every emoji the bot prints comes from a named slot below.
// Each slot has a unicode default; the bot owner (globally) or a server admin (per server) can point
// it at any unicode or custom emoji from the dashboard.
//
// The bot also ships an icon pack: each slot has an icon that is rendered as a rounded tile in your
// theme colors. The pack can be installed as application emojis (usable in every server, no server
// slots used) or imported into one server's emoji list.
import { Resvg } from '@resvg/resvg-js';
import { PermissionFlagsBits } from 'discord.js';
import { ICONS } from './icons.js';
import { UserError } from './util.js';

// tone = which theme color the pack tile uses.
const slot = (group, label, icon, unicode, tone = 'primary') => ({ group, label, icon, unicode, tone });

export const SLOTS = {
  success: slot('Status', 'Success', 'check', '✅', 'success'),
  error: slot('Status', 'Error', 'x', '❌', 'error'),
  warning: slot('Status', 'Warning', 'triangle-alert', '⚠️', 'warning'),
  info: slot('Status', 'Info', 'info', 'ℹ️', 'info'),
  loading: slot('Status', 'Loading', 'loader-circle', '⏳'),

  music: slot('Music', 'Music', 'music', '🎵'),
  play: slot('Music', 'Play', 'play', '▶️'),
  pause: slot('Music', 'Pause', 'pause', '⏸️'),
  skip: slot('Music', 'Skip', 'skip-forward', '⏭️'),
  previous: slot('Music', 'Previous', 'skip-back', '⏮️'),
  stop: slot('Music', 'Stop', 'square', '⏹️'),
  loop: slot('Music', 'Loop queue', 'repeat', '🔁'),
  loopTrack: slot('Music', 'Loop track', 'repeat-1', '🔂'),
  shuffle: slot('Music', 'Shuffle', 'shuffle', '🔀'),
  volume: slot('Music', 'Volume', 'volume-2', '🔊'),
  queue: slot('Music', 'Queue', 'list-music', '📜'),

  ban: slot('Moderation', 'Ban', 'gavel', '🔨', 'error'),
  kick: slot('Moderation', 'Kick', 'user-x', '👢', 'error'),
  timeout: slot('Moderation', 'Timeout', 'timer-off', '⏱️', 'warning'),
  warn: slot('Moderation', 'Warn', 'shield-alert', '⚠️', 'warning'),
  lock: slot('Moderation', 'Lock', 'lock', '🔒'),
  unlock: slot('Moderation', 'Unlock', 'lock-open', '🔓'),
  purge: slot('Moderation', 'Purge', 'trash-2', '🗑️', 'error'),
  automod: slot('Moderation', 'Automod', 'shield-check', '🛡️'),
  case: slot('Moderation', 'Case', 'file-text', '📁'),

  user: slot('Members', 'User', 'user', '👤'),
  members: slot('Members', 'Members', 'users', '👥'),
  join: slot('Members', 'Join', 'user-plus', '📥', 'success'),
  leave: slot('Members', 'Leave', 'user-minus', '📤', 'error'),
  role: slot('Members', 'Role', 'tag', '🏷️'),
  channel: slot('Members', 'Channel', 'hash', '#️⃣'),
  server: slot('Members', 'Server', 'house', '🏠'),
  owner: slot('Members', 'Owner', 'crown', '👑', 'warning'),

  level: slot('Features', 'Level up', 'chevrons-up', '🆙'),
  trophy: slot('Features', 'Leaderboard', 'trophy', '🏆', 'warning'),
  ticket: slot('Features', 'Ticket', 'ticket', '🎫'),
  giveaway: slot('Features', 'Giveaway', 'gift', '🎉'),
  voice: slot('Features', 'Voice', 'mic', '🎙️'),
  suggestion: slot('Features', 'Suggestion', 'lightbulb', '💡'),
  upvote: slot('Features', 'Upvote', 'thumbs-up', '👍', 'success'),
  downvote: slot('Features', 'Downvote', 'thumbs-down', '👎', 'error'),
  reminder: slot('Features', 'Reminder', 'bell', '⏰'),
  afk: slot('Features', 'AFK', 'moon', '💤'),
  star: slot('Features', 'Star', 'star', '⭐', 'warning'),

  settings: slot('General', 'Settings', 'settings', '⚙️'),
  dashboard: slot('General', 'Dashboard', 'layout-dashboard', '🧭'),
  link: slot('General', 'Link', 'link', '🔗'),
  clock: slot('General', 'Time', 'clock', '🕒'),
  ping: slot('General', 'Ping', 'activity', '📶'),
  edit: slot('General', 'Edit', 'pencil', '✏️'),
  message: slot('General', 'Message', 'message-square', '💬'),
  emoji: slot('General', 'Emoji', 'smile', '😀'),
  bot: slot('General', 'Bot', 'bot', '🤖'),

  dice: slot('Fun', 'Dice', 'dices', '🎲'),
  coin: slot('Fun', 'Coin', 'coins', '🪙', 'warning'),
  question: slot('Fun', '8-ball', 'circle-help', '🎱'),
  heart: slot('Fun', 'Heart', 'heart', '❤️', 'error'),
};

export const PACK_PREFIX = 'ui_';
const packName = (key) => `${PACK_PREFIX}${key}`;
export const formatEmoji = (emoji) => `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;

function luminance(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// White glyphs keep the pack consistent; only light tiles (yellows, pastels) where white falls
// under 2.2:1 contrast switch to a dark glyph.
export const glyphColor = (background) => (1.05 / (luminance(background) + 0.05) >= 2.2 ? '#ffffff' : '#111418');

export function tileSvg(icon, background) {
  const fg = glyphColor(background);
  const body = ICONS[icon].replaceAll('currentColor', fg);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".14"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
<rect width="128" height="128" rx="32" fill="${background}"/><rect width="128" height="128" rx="32" fill="url(#s)"/>
<g transform="translate(28 28) scale(3)" fill="none" stroke="${fg}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${body}</g>
</svg>`;
}

// colors: { primary, success, error, warning, info } as #rrggbb strings.
export function renderSlot(key, colors) {
  const { icon, tone } = SLOTS[key];
  return new Resvg(tileSvg(icon, colors[tone])).render().asPng();
}

// Uploads emojis one by one and returns { emojis: {slot: '<:ui_x:id>'}, error }.
// When an old copy was deleted but the new upload failed, the slot is set to '' so the bot falls
// back to the unicode default instead of printing a broken emoji.
async function upload(keys, existing, create) {
  const emojis = {};
  for (const key of keys) {
    const old = existing.find((e) => e.name === packName(key));
    try {
      if (old) await old.delete();
      emojis[key] = formatEmoji(await create(key));
    } catch (error) {
      if (old) emojis[key] = '';
      return { emojis, error };
    }
  }
  return { emojis, error: null };
}

// Application emojis belong to the bot and work in every server it is in (limit 2000).
export async function installApplicationEmojis(client, colors, keys = Object.keys(SLOTS)) {
  const existing = await client.application.emojis.fetch();
  return upload(keys, existing, (key) =>
    client.application.emojis.create({ attachment: renderSlot(key, colors), name: packName(key) }),
  );
}

export async function importGuildEmojis(guild, colors, keys) {
  if (!guild.members.me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
    throw new UserError(`I need the **Manage Expressions** permission in ${guild.name} to upload emojis.`);
  }
  const existing = await guild.emojis.fetch();
  const limit = [50, 100, 150, 250][guild.premiumTier] ?? 50;
  const used = existing.filter((e) => !e.animated).size;
  const replacing = keys.filter((key) => existing.some((e) => e.name === packName(key))).length;
  const free = limit - used + replacing;
  if (keys.length > free) {
    throw new UserError(`${guild.name} has room for ${free} more emojis, but ${keys.length} were picked. Pick fewer or free up some slots.`);
  }
  return upload(keys, existing, (key) =>
    guild.emojis.create({ attachment: renderSlot(key, colors), name: packName(key), reason: 'Emoji pack import' }),
  );
}
