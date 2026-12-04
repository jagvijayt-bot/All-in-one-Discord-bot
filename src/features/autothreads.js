// Auto threads: every message in a chosen channel gets its own thread, for showcase, feedback or
// support channels. Set up on the dashboard.
import { ChannelType, Events, PermissionFlagsBits as P } from 'discord.js';
import { getGuild } from '../settings.js';
import { fill, memberVars } from '../util.js';

const CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

// The thread name for a message: the template filled in, on one line, 1 to 100 characters.
// Channel names can't show mentions, so {user} is the display name and mentions in {message} go.
export function threadName(template, message) {
  const text = (message.content ?? '')
    .replace(/<(?:@[!&]?|#)\d+>/g, '')
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
  const name = fill(template, { ...memberVars(message.member), user: message.member.displayName, message: text })
    .replace(/\s+/g, ' ')
    .replace(/[\s:–-]+$/, '')
    .trim();
  return name.slice(0, 100) || 'Thread';
}

async function onMessage(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || message.system || !message.member) return;
  if (!CHANNEL_TYPES.includes(message.channel.type) || message.hasThread) return;
  const settings = getGuild(message.guildId);
  if (!settings.modules.autothreads) return;
  const rule = settings.autothreads.channels.find((c) => c.channel === message.channelId);
  if (!rule) return;
  if (!message.channel.permissionsFor(message.guild.members.me)?.has([P.CreatePublicThreads, P.SendMessagesInThreads])) return;
  const thread = await message.startThread({ name: threadName(rule.name, message), autoArchiveDuration: Number(rule.archive), reason: 'Auto thread' });
  if (rule.message.trim()) await thread.send({ content: fill(rule.message, memberVars(message.member)) });
}

export default {
  name: 'Auto threads',
  slot: 'message',
  module: 'autothreads',
  commands: [],

  register(client) {
    client.on(Events.MessageCreate, (message) => onMessage(message).catch((error) => console.warn(`[autothreads] ${message.guildId}: ${error.message}`)));
  },
};
