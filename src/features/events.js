// Event announcements: posts when a Discord event (Server Settings › Events) is created, shortly
// before it starts, and when it starts, optionally pinging a role. Set up on the dashboard.
import { Events, GuildScheduledEventStatus as Status, time, TimestampStyles } from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { embed, theme } from '../theme.js';
import { fill, truncate } from '../util.js';

// The message for one event. `kind` is 'create', 'remind' or 'start'.
export function eventMessage(guildId, settings, event, kind) {
  const t = theme(guildId);
  const start = Math.floor(event.scheduledStartTimestamp / 1000);
  const text = fill(settings[`${kind}Text`], { event: event.name, time: time(start, TimestampStyles.RelativeTime) });
  const where = event.channelId ? `<#${event.channelId}>` : event.entityMetadata?.location || 'Discord';
  const card = embed(t, {
    title: `${t.e('reminder')} ${event.name}`,
    url: event.url,
    text: event.description ? truncate(event.description, 1000) : undefined,
    fields: [
      { name: 'When', value: `${time(start, TimestampStyles.LongDateTime)} · ${time(start, TimestampStyles.RelativeTime)}` },
      { name: 'Where', value: truncate(where, 1024) },
    ],
    image: event.coverImageURL?.({ size: 1024 }) ?? undefined,
  });
  return {
    content: `${settings.role ? `<@&${settings.role}> ` : ''}${text}`,
    embeds: [card],
    allowedMentions: { parse: [], roles: settings.role ? [settings.role] : [] },
  };
}

// Records that an event's start or reminder was posted. False when it already was (so no repeats,
// even across restarts).
const firstTime = (eventId, kind) =>
  sql('INSERT OR IGNORE INTO event_posts (event_id, kind, at) VALUES (?, ?, ?)').run(eventId, kind, Date.now()).changes === 1;

async function post(event, kind) {
  const guild = event.guild;
  if (!guild) return;
  const s = getGuild(guild.id);
  if (!s.modules.events || !s.events.channel) return;
  if ((kind === 'create' && !s.events.onCreate) || (kind === 'start' && !s.events.onStart)) return;
  const channel = guild.channels.cache.get(s.events.channel);
  if (!channel?.isTextBased()) return;
  if (kind !== 'create' && !firstTime(event.id, kind)) return;
  await channel.send(eventMessage(guild.id, s.events, event, kind));
}

async function sendReminders(client) {
  for (const guild of client.guilds.cache.values()) {
    const s = getGuild(guild.id);
    if (!s.modules.events || !s.events.channel || !s.events.remindMinutes) continue;
    for (const event of guild.scheduledEvents.cache.values()) {
      const left = event.scheduledStartTimestamp - Date.now();
      if (event.status === Status.Scheduled && left > 0 && left <= s.events.remindMinutes * 60_000) await post(event, 'remind');
    }
  }
}

const warn = (error) => console.warn(`[events] ${error.message}`);

export default {
  name: 'Event announcements',
  slot: 'reminder',
  module: 'events',
  commands: [],

  register(client) {
    client.on(Events.GuildScheduledEventCreate, (event) => post(event, 'create').catch(warn));
    client.on(Events.GuildScheduledEventUpdate, (before, after) => {
      if (before?.status !== Status.Active && after.status === Status.Active) post(after, 'start').catch(warn);
    });
    client.once(Events.ClientReady, () => {
      setInterval(() => sendReminders(client).catch(warn), 60_000).unref();
      setInterval(() => sql('DELETE FROM event_posts WHERE at < ?').run(Date.now() - 60 * 86_400_000), 86_400_000).unref();
    });
  },
};
