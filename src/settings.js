// Per-server and bot-wide settings.
// Each schema describes every setting: its type, limits and default. The dashboard API validates
// input against it, and stored data is re-checked against it on load, so a bad or outdated value
// falls back to its default instead of crashing a feature.
import { kv, sql } from './db.js';
import { SLOTS } from './emojis.js';
import { ID_RE } from './util.js';

export class SettingsError extends Error {}

const S = {
  bool: (d = false) => ({ t: 'bool', d }),
  int: (d, min, max) => ({ t: 'int', d, min, max }),
  str: (d = '', max = 2000, min = 0) => ({ t: 'str', d, max, min }),
  url: () => ({ t: 'url', d: '' }),
  repo: () => ({ t: 'repo', d: '' }),
  id: () => ({ t: 'id', d: null }),
  ids: (max = 25) => ({ t: 'ids', d: [], max }),
  words: (max, len) => ({ t: 'words', d: [], max, len }),
  color: () => ({ t: 'color', d: null }),
  emoji: () => ({ t: 'emoji', d: '' }),
  pick: (d, values) => ({ t: 'pick', d, values }),
  list: (item, max) => ({ t: 'list', d: [], item, max }),
};

const isLeaf = (spec) => typeof spec.t === 'string';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (path, message) => {
  throw new SettingsError(`${path}: ${message}`);
};

const CUSTOM_EMOJI = /^<a?:\w{2,32}:\d{17,20}>$/;

// Checks one leaf value and returns its cleaned form, or throws SettingsError.
const LEAF = {
  bool: (s, v, p) => (typeof v === 'boolean' ? v : fail(p, 'must be on or off')),
  int: (s, v, p) => (Number.isInteger(v) && v >= s.min && v <= s.max ? v : fail(p, `must be a whole number from ${s.min} to ${s.max}`)),
  str: (s, v, p) => {
    if (typeof v !== 'string') fail(p, 'must be text');
    if (v.length > s.max) fail(p, `must be ${s.max} characters or fewer`);
    if (v.trim().length < s.min) fail(p, 'cannot be empty');
    return v;
  },
  url: (s, v, p) => (v === '' || (typeof v === 'string' && v.length <= 200 && /^https?:\/\/[^\s<>"]+$/.test(v)) ? v : fail(p, 'must be a link starting with http:// or https://')),
  repo: (s, v, p) => {
    if (typeof v !== 'string') fail(p, 'must be text');
    const clean = v.trim();
    if (clean === '') return '';
    if (clean.length > 120 || !/^[\w.-]+\/[\w.-]+$/.test(clean)) fail(p, 'must be a GitHub repository like owner/repo');
    const [owner, name] = clean.split('/');
    if (owner === '.' || owner === '..' || name === '.' || name === '..') fail(p, 'must be a GitHub repository like owner/repo');
    return clean;
  },
  id: (s, v, p) => (v === null || (typeof v === 'string' && ID_RE.test(v)) ? v : fail(p, 'must be a Discord ID')),
  ids: (s, v, p) => {
    if (!Array.isArray(v) || v.length > s.max) fail(p, `must be a list of up to ${s.max} IDs`);
    if (!v.every((id) => typeof id === 'string' && ID_RE.test(id))) fail(p, 'must only contain Discord IDs');
    return [...new Set(v)];
  },
  words: (s, v, p) => {
    if (!Array.isArray(v) || v.length > s.max) fail(p, `must be a list of up to ${s.max} entries`);
    if (!v.every((w) => typeof w === 'string' && w.length <= s.len)) fail(p, `entries must be ${s.len} characters or fewer`);
    return [...new Set(v.map((w) => w.trim().toLowerCase()).filter(Boolean))];
  },
  color: (s, v, p) => (v === null || (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) ? v?.toLowerCase() ?? null : fail(p, 'must be a hex color like #3fb950')),
  // A custom emoji (<:name:id>) or a short unicode emoji. '<', '>' and '@' are refused so an emoji
  // slot can never carry a mention.
  emoji: (s, v, p) => {
    if (typeof v !== 'string') fail(p, 'must be an emoji');
    const e = v.trim();
    if (e === '' || CUSTOM_EMOJI.test(e)) return e;
    if (e.length > 32 || /[\s<>@]/.test(e)) fail(p, 'must be a unicode emoji or a custom emoji like <:name:123>');
    return e;
  },
  pick: (s, v, p) => (s.values.includes(v) ? v : fail(p, `must be one of: ${s.values.filter(Boolean).join(', ')}`)),
  list: (s, v, p) => {
    if (!Array.isArray(v) || v.length > s.max) fail(p, `can have up to ${s.max} entries`);
    return v.map((item, i) => complete(s.item, check(s.item, item, `${p}[${i + 1}]`)));
  },
};

// Validates input against a spec. Groups may be partial: only the keys present are checked.
function check(spec, value, path) {
  if (isLeaf(spec)) return LEAF[spec.t](spec, value, path);
  if (!isObject(value)) fail(path, 'must be an object');
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(spec, key)) fail(path ? `${path}.${key}` : key, 'is not a setting');
    out[key] = check(spec[key], v, path ? `${path}.${key}` : key);
  }
  return out;
}

export function defaults(spec) {
  if (isLeaf(spec)) return structuredClone(spec.d);
  return Object.fromEntries(Object.entries(spec).map(([key, s]) => [key, defaults(s)]));
}

// Fills the keys a partial value leaves out with defaults.
function complete(spec, partial) {
  if (isLeaf(spec)) return partial === undefined ? defaults(spec) : partial;
  return Object.fromEntries(Object.entries(spec).map(([key, s]) => [key, complete(s, partial?.[key])]));
}

// Reads stored data: unknown keys are dropped and invalid values fall back to the default.
function load(spec, stored) {
  if (isLeaf(spec)) {
    if (stored === undefined) return defaults(spec);
    try {
      return LEAF[spec.t](spec, stored, '');
    } catch {
      return defaults(spec);
    }
  }
  return Object.fromEntries(Object.entries(spec).map(([key, s]) => [key, load(s, isObject(stored) ? stored[key] : undefined)]));
}

function merge(spec, current, patch) {
  if (isLeaf(spec) || patch === undefined) return patch === undefined ? current : patch;
  return Object.fromEntries(Object.entries(spec).map(([key, s]) => [key, merge(s, current[key], patch[key])]));
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const colorSpecs = () => ({ primary: S.color(), success: S.color(), error: S.color(), warning: S.color(), info: S.color() });
const emojiSpecs = () => Object.fromEntries(Object.keys(SLOTS).map((key) => [key, S.emoji()]));

// Modules a server can switch on or off. `on` is the default for new servers.
export const MODULES = {
  moderation: { label: 'Moderation', on: true },
  automod: { label: 'Automod', on: false },
  logging: { label: 'Logging', on: true },
  welcome: { label: 'Welcome', on: true },
  leveling: { label: 'Leveling', on: true },
  music: { label: 'Music', on: true },
  tickets: { label: 'Tickets', on: true },
  giveaways: { label: 'Giveaways', on: true },
  tempvoice: { label: 'Temp voice', on: true },
  autoresponder: { label: 'Auto responses', on: true },
  rolemenus: { label: 'Role menus', on: true },
  suggestions: { label: 'Suggestions', on: true },
  stickies: { label: 'Sticky messages', on: true },
  starboard: { label: 'Starboard', on: false },
  schedules: { label: 'Schedules', on: true },
  customcommands: { label: 'Custom commands', on: true },
  minecraft: { label: 'Minecraft', on: true },
  alerts: { label: 'Social alerts', on: true },
  fun: { label: 'Fun', on: true },
};

export const guildSchema = {
  modules: Object.fromEntries(Object.entries(MODULES).map(([key, m]) => [key, S.bool(m.on)])),
  appearance: { colors: colorSpecs(), emojis: emojiSpecs() },
  moderation: {
    dmOnAction: S.bool(true),
    requireReason: S.bool(false),
  },
  automod: {
    invites: S.bool(true),
    links: S.bool(false),
    allowedDomains: S.words(50, 100),
    words: S.words(200, 50),
    mentions: S.int(5, 0, 50),
    caps: S.bool(false),
    spam: S.bool(true),
    action: S.pick('delete', ['delete', 'warn', 'timeout']),
    timeoutMinutes: S.int(10, 1, 40_320),
    minAccountAgeDays: S.int(0, 0, 365),
    exemptRoles: S.ids(),
    exemptChannels: S.ids(),
  },
  logging: {
    channel: S.id(),
    modChannel: S.id(),
    messages: S.bool(true),
    members: S.bool(true),
    moderation: S.bool(true),
    roles: S.bool(true),
    voice: S.bool(false),
    ignoredChannels: S.ids(),
  },
  welcome: {
    channel: S.id(),
    message: S.str("Welcome {user} to **{server}**! You're member #{count}.", 2000),
    embed: S.bool(true),
    card: S.bool(false),
    cardTitle: S.str('Welcome to {server}', 80),
    cardSubtitle: S.str('Member #{count}', 120),
    cardStyle: S.pick('accent', ['minimal', 'accent', 'pixel']),
    dm: S.str('', 2000),
    leaveChannel: S.id(),
    leaveMessage: S.str('**{user.name}** left the server.', 2000),
    autoroles: S.ids(10),
    botRoles: S.ids(5),
  },
  leveling: {
    announce: S.pick('current', ['current', 'channel', 'dm', 'off']),
    channel: S.id(),
    message: S.str('{user} reached **level {level}**!', 1000),
    rankCard: S.bool(true),
    xpMin: S.int(15, 1, 500),
    xpMax: S.int(25, 1, 500),
    cooldown: S.int(60, 0, 3600),
    rewards: S.list({ level: S.int(5, 1, 1000), role: S.id() }, 50),
    stackRewards: S.bool(true),
    ignoredChannels: S.ids(),
    ignoredRoles: S.ids(),
  },
  music: {
    djRole: S.id(),
    defaultVolume: S.int(60, 1, 150),
    announce: S.bool(true),
    maxQueue: S.int(500, 1, 5000),
  },
  tickets: {
    category: S.id(),
    supportRoles: S.ids(10),
    logChannel: S.id(),
    message: S.str('Thanks for reaching out, {user}. Describe what you need and the team will be with you shortly.', 2000),
    limit: S.int(1, 1, 5),
    ratings: S.bool(true),
    claimLock: S.bool(false),
    panels: S.list(
      {
        channel: S.id(),
        title: S.str('Need help?', 256, 1),
        description: S.str('Pick a category below to open a private ticket with our team.', 2000),
        style: S.pick('buttons', ['buttons', 'select']),
        messageId: S.id(),
        types: S.list(
          {
            label: S.str('Support', 80, 1),
            description: S.str('', 100),
            emoji: S.emoji(),
            buttonStyle: S.pick('primary', ['primary', 'secondary', 'success', 'danger']),
            category: S.id(),
            supportRoles: S.ids(10),
            message: S.str('', 2000),
            questions: S.list(
              {
                label: S.str('', 45, 1),
                placeholder: S.str('', 100),
                required: S.bool(true),
                long: S.bool(false),
              },
              3,
            ),
          },
          5,
        ),
      },
      10,
    ),
  },
  tempvoice: {
    lobby: S.id(),
    category: S.id(),
    name: S.str("{user}'s room", 100, 1),
    limit: S.int(0, 0, 99),
  },
  autoresponder: {
    rules: S.list(
      {
        trigger: S.str('', 100, 1),
        match: S.pick('contains', ['exact', 'contains', 'starts', 'word']),
        response: S.str('', 2000, 1),
        reply: S.bool(true),
      },
      50,
    ),
  },
  rolemenus: {
    menus: S.list(
      {
        channel: S.id(),
        title: S.str('Pick your roles', 256, 1),
        description: S.str('Click a button to add or remove a role.', 2000),
        messageId: S.id(),
        roles: S.list({ role: S.id(), label: S.str('', 80), emoji: S.emoji() }, 25),
      },
      20,
    ),
  },
  suggestions: {
    channel: S.id(),
    threads: S.bool(true),
  },
  starboard: {
    channel: S.id(),
    emoji: S.emoji(),
    threshold: S.int(3, 1, 50),
    selfStar: S.bool(false),
    allowNsfw: S.bool(false),
    removeBelow: S.bool(false),
    ignoredChannels: S.ids(),
  },
  customcommands: {
    commands: S.list(
      {
        name: S.str('', 32, 1),
        description: S.str('Custom command', 100, 1),
        response: S.str('', 2000, 1),
        embed: S.bool(false),
        embedTitle: S.str('', 256),
        ephemeral: S.bool(false),
        allowedRoles: S.ids(10),
        cooldown: S.int(0, 0, 3600),
      },
      25,
    ),
  },
  minecraft: {
    servers: S.list(
      {
        name: S.str('Minecraft Server', 80, 1),
        address: S.str('', 120, 1),
        edition: S.pick('java', ['java', 'bedrock']),
        channel: S.id(),
        messageId: S.id(),
      },
      5,
    ),
  },
  alerts: {
    feeds: S.list(
      {
        platform: S.pick('youtube', ['youtube', 'twitch']),
        handle: S.str('', 100, 1),
        channelId: S.str('', 100),
        channel: S.id(),
        pingRole: S.id(),
        message: S.str('**{creator}** just posted: **{title}**\n{url}', 1000, 1),
      },
      15,
    ),
  },
};

// Bot-wide settings, edited by bot owners. Empty values fall back to config.js.
export const botSchema = {
  brand: { name: S.str('', 32), footer: S.str('', 100), website: S.url(), support: S.url() },
  presence: {
    status: S.pick('', ['', 'online', 'idle', 'dnd', 'invisible']),
    type: S.pick('', ['', 'Playing', 'Listening', 'Watching', 'Competing', 'Custom']),
    text: S.str('', 128),
  },
  colors: colorSpecs(),
  emojis: emojiSpecs(),
  updater: {
    mode: S.pick('', ['', 'off', 'notify', 'auto']),
    channel: S.pick('', ['', 'main', 'releases']),
    repo: S.repo(),
    intervalMinutes: S.int(0, 0, 1440),
    deferDuringMusic: S.bool(true),
    dmOwners: S.bool(false),
    quietHourUtc: S.int(-1, -1, 23),
  },
};

// Validates a partial update without saving it. Exported for the self-check script.
export const validate = (schema, input) => check(schema, input, '');

const guildCache = new Map();

// Returns a frozen settings object. Change settings with patchGuild, never by mutation.
export function getGuild(guildId) {
  let settings = guildCache.get(guildId);
  if (!settings) {
    const row = sql('SELECT data FROM guild_settings WHERE guild_id = ?').get(guildId);
    settings = freeze(load(guildSchema, row ? JSON.parse(row.data) : {}));
    guildCache.set(guildId, settings);
  }
  return settings;
}

export function patchGuild(guildId, input) {
  const next = freeze(merge(guildSchema, structuredClone(getGuild(guildId)), check(guildSchema, input, '')));
  sql(
    'INSERT INTO guild_settings (guild_id, data) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET data = excluded.data',
  ).run(guildId, JSON.stringify(next));
  guildCache.set(guildId, next);
  return next;
}

export function resetGuild(guildId) {
  sql('DELETE FROM guild_settings WHERE guild_id = ?').run(guildId);
  guildCache.delete(guildId);
}

let botCache;
export function getBot() {
  botCache ??= freeze(load(botSchema, kv.get('bot_settings') ?? {}));
  return botCache;
}

export function patchBot(input) {
  const next = freeze(merge(botSchema, structuredClone(getBot()), check(botSchema, input, '')));
  kv.set('bot_settings', next);
  botCache = next;
  return next;
}

export const moduleOn = (guildId, module) => getGuild(guildId).modules[module] === true;
