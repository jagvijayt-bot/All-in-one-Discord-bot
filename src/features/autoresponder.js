// Auto responses: the bot answers messages that match a trigger set in the dashboard.
import { Events } from 'discord.js';
import { getGuild } from '../settings.js';
import { fill } from '../util.js';

const cooldowns = new Map(); // "guild:rule:channel" -> last reply time

export function matches(rule, content) {
  const text = content.toLowerCase().trim();
  const trigger = rule.trigger.toLowerCase().trim();
  if (rule.match === 'exact') return text === trigger;
  if (rule.match === 'starts') return text.startsWith(trigger);
  if (rule.match === 'word') {
    const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text);
  }
  return text.includes(trigger);
}

async function respond(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || !message.content) return;
  const settings = getGuild(message.guildId);
  if (!settings.modules.autoresponder) return;
  const index = settings.autoresponder.rules.findIndex((rule) => matches(rule, message.content));
  if (index === -1) return;

  const key = `${message.guildId}:${index}:${message.channelId}`;
  if (Date.now() - (cooldowns.get(key) ?? 0) < 3_000) return;
  cooldowns.set(key, Date.now());

  const rule = settings.autoresponder.rules[index];
  const content = fill(rule.response, {
    user: `${message.author}`,
    'user.name': message.member?.displayName ?? message.author.username,
    'user.tag': message.author.username,
    'user.id': message.author.id,
    server: message.guild.name,
    count: message.guild.memberCount,
    channel: `${message.channel}`,
  });
  if (rule.reply) await message.reply({ content });
  else await message.channel.send({ content });
}

export default {
  name: 'Auto responses',
  slot: 'message',
  module: 'autoresponder',
  commands: [],

  register(client) {
    client.on(Events.MessageCreate, (message) => respond(message).catch((error) => console.warn(`[autoresponder] ${message.guildId}: ${error.message}`)));
    setInterval(() => {
      const cutoff = Date.now() - 60_000;
      for (const [key, at] of cooldowns) if (at < cutoff) cooldowns.delete(key);
    }, 300_000).unref();
  },
};
