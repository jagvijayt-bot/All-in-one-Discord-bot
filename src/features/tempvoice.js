// Temporary voice rooms: joining the lobby channel creates a room for that member, which is
// deleted once everyone leaves. Owners manage their room with /voice.
import { ChannelType, Events, PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';
import { sql } from '../db.js';
import { getGuild } from '../settings.js';
import { ok } from '../theme.js';
import { fill, memberVars, UserError } from '../util.js';

const roomRow = (channelId) => sql('SELECT * FROM temp_voice WHERE channel_id = ?').get(channelId);
const OWNER_ALLOW = [P.ManageChannels, P.MoveMembers, P.Connect, P.Speak, P.ViewChannel];
const OWNER_ALLOW_NAMES = { ManageChannels: true, MoveMembers: true, Connect: true, Speak: true, ViewChannel: true };

async function removeRoom(channel) {
  sql('DELETE FROM temp_voice WHERE channel_id = ?').run(channel.id);
  await channel.delete('Temporary voice room is empty').catch(() => {});
}

async function createRoom(member) {
  const { guild } = member;
  const settings = getGuild(guild.id).tempvoice;
  const existing = sql('SELECT channel_id FROM temp_voice WHERE guild_id = ? AND owner_id = ?').get(guild.id, member.id);
  const existingChannel = existing && guild.channels.cache.get(existing.channel_id);
  if (existingChannel) {
    await member.voice.setChannel(existingChannel).catch(() => {});
    return;
  }

  const lobby = guild.channels.cache.get(settings.lobby);
  const category = guild.channels.cache.get(settings.category);
  const parent = category?.type === ChannelType.GuildCategory ? category : lobby?.parent ?? null;
  // Copy the category's permissions so the room behaves like its siblings, then add the owner.
  const inherited = parent
    ? parent.permissionOverwrites.cache.filter((o) => o.id !== member.id).map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny }))
    : [];
  const channel = await guild.channels.create({
    // Channel names can't show mentions, so {user} becomes the display name here.
    name: fill(settings.name, { ...memberVars(member), user: member.displayName }).slice(0, 100),
    type: ChannelType.GuildVoice,
    parent: parent?.id ?? null,
    userLimit: settings.limit,
    permissionOverwrites: [...inherited, { id: member.id, allow: OWNER_ALLOW }],
    reason: `Temporary voice room for ${member.user.username}`,
  });
  sql('INSERT INTO temp_voice (channel_id, guild_id, owner_id) VALUES (?, ?, ?)').run(channel.id, guild.id, member.id);
  try {
    await member.voice.setChannel(channel);
  } catch {
    await removeRoom(channel); // they left before we could move them
  }
}

function myRoom(interaction) {
  const channel = interaction.member.voice.channel;
  const row = channel && roomRow(channel.id);
  if (!row) throw new UserError('Join your temporary voice room first.');
  if (row.owner_id !== interaction.user.id && !interaction.memberPermissions.has(P.ManageChannels)) {
    throw new UserError("Only this room's owner can do that. If the owner left, use `/voice claim`.");
  }
  return channel;
}

// Discord allows 2 renames per channel every 10 minutes; track them so users get a clear answer.
const renames = new Map();

const voice = {
  data: new SlashCommandBuilder()
    .setName('voice')
    .setDescription('Manage your temporary voice room')
    .addSubcommand((s) => s.setName('lock').setDescription('Stop new people from joining'))
    .addSubcommand((s) => s.setName('unlock').setDescription('Let people join again'))
    .addSubcommand((s) => s.setName('limit').setDescription('Set how many people can join')
      .addIntegerOption((o) => o.setName('users').setDescription('0 for no limit').setRequired(true).setMinValue(0).setMaxValue(99)))
    .addSubcommand((s) => s.setName('rename').setDescription('Rename your room')
      .addStringOption((o) => o.setName('name').setDescription('New name').setRequired(true).setMaxLength(100)))
    .addSubcommand((s) => s.setName('kick').setDescription('Disconnect someone from your room')
      .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
    .addSubcommand((s) => s.setName('claim').setDescription('Take over a room whose owner left')),
  async run(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'claim') {
      const channel = interaction.member.voice.channel;
      const row = channel && roomRow(channel.id);
      if (!row) throw new UserError('Join a temporary voice room first.');
      if (row.owner_id === interaction.user.id) throw new UserError('You already own this room.');
      if (channel.members.has(row.owner_id)) throw new UserError('The owner is still here.');
      await channel.permissionOverwrites.delete(row.owner_id).catch(() => {});
      await channel.permissionOverwrites.edit(interaction.user.id, OWNER_ALLOW_NAMES);
      sql('UPDATE temp_voice SET owner_id = ? WHERE channel_id = ?').run(interaction.user.id, channel.id);
      await ok(interaction, `You now own ${channel}.`, 'owner');
      return;
    }

    const channel = myRoom(interaction);
    if (sub === 'lock' || sub === 'unlock') {
      await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { Connect: sub === 'lock' ? false : null });
      await ok(interaction, `${channel} is ${sub === 'lock' ? 'locked' : 'unlocked'}.`, sub);
    } else if (sub === 'limit') {
      const users = interaction.options.getInteger('users', true);
      await channel.setUserLimit(users);
      await ok(interaction, users ? `${channel} now fits **${users}** people.` : `${channel} has no user limit now.`, 'members');
    } else if (sub === 'rename') {
      const recent = (renames.get(channel.id) ?? []).filter((at) => Date.now() - at < 600_000);
      if (recent.length >= 2) throw new UserError('Discord only allows 2 renames every 10 minutes. Try again a bit later.');
      await channel.setName(interaction.options.getString('name', true));
      renames.set(channel.id, [...recent, Date.now()]);
      await ok(interaction, `Renamed to ${channel}.`, 'edit');
    } else if (sub === 'kick') {
      const target = interaction.options.getMember('user');
      if (!target || target.voice.channelId !== channel.id) throw new UserError("That person isn't in your room.");
      if (target.id === interaction.user.id) throw new UserError("You can't kick yourself. Just leave the room.");
      await target.voice.disconnect();
      await ok(interaction, `Disconnected **${target.user.username}**.`, 'kick');
    }
  },
};

export default {
  name: 'Temp voice',
  slot: 'voice',
  module: 'tempvoice',
  commands: [voice],

  register(client) {
    client.on(Events.VoiceStateUpdate, async (before, after) => {
      try {
        // Rooms are cleaned up even if the module was switched off later.
        if (before.channelId && before.channelId !== after.channelId && roomRow(before.channelId) && before.channel?.members.size === 0) {
          await removeRoom(before.channel);
        }
        const settings = getGuild(after.guild.id);
        if (!settings.modules.tempvoice || !settings.tempvoice.lobby) return;
        if (after.channelId === settings.tempvoice.lobby && before.channelId !== after.channelId && after.member && !after.member.user.bot) {
          await createRoom(after.member);
        }
      } catch (error) {
        console.warn(`[tempvoice] ${after.guild.id}: ${error.message}`);
      }
    });

    client.on(Events.ChannelDelete, (channel) => sql('DELETE FROM temp_voice WHERE channel_id = ?').run(channel.id));

    // Clean up rooms that emptied while the bot was offline.
    client.once(Events.ClientReady, async () => {
      for (const row of sql('SELECT * FROM temp_voice').all()) {
        const channel = client.channels.cache.get(row.channel_id);
        if (!channel) sql('DELETE FROM temp_voice WHERE channel_id = ?').run(row.channel_id);
        else if (channel.members.size === 0) await removeRoom(channel);
      }
    });
  },
};
