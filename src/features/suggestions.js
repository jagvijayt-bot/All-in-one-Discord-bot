// Suggestions: /suggest posts an idea to the suggestions channel with vote reactions.
import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { SLOTS } from '../emojis.js';
import { getGuild } from '../settings.js';
import { embed, emojiFor, note, reply, theme } from '../theme.js';
import { truncate, UserError } from '../util.js';

// Reacts with the server's vote emoji, falling back to the unicode default if the custom one
// can't be used for reactions.
async function react(message, slot) {
  try {
    await message.react(emojiFor(message.guildId, slot));
  } catch {
    await message.react(SLOTS[slot].unicode).catch(() => {});
  }
}

const suggest = {
  data: new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('Share an idea with the server')
    .addStringOption((o) => o.setName('idea').setDescription('Your suggestion').setRequired(true).setMaxLength(1000)),
  async run(interaction) {
    const settings = getGuild(interaction.guildId).suggestions;
    const channel = interaction.guild.channels.cache.get(settings.channel);
    if (!channel?.isTextBased()) throw new UserError("Suggestions aren't set up here yet. An admin can pick a channel in the dashboard.");
    const idea = interaction.options.getString('idea', true);
    const t = theme(interaction.guildId);
    const message = await channel.send({
      embeds: [embed(t, {
        title: `${t.e('suggestion')} Suggestion`,
        text: idea,
        author: { name: interaction.user.username, iconURL: interaction.user.displayAvatarURL() },
      }).setTimestamp()],
    });
    await react(message, 'upvote');
    await react(message, 'downvote');
    if (settings.threads && message.startThread) {
      await message.startThread({ name: truncate(idea.replace(/\s+/g, ' '), 90) || 'Suggestion' }).catch(() => {});
    }
    await reply(interaction, { embeds: [note(t, 'success', `Your suggestion was posted in ${channel}.`, 'success')], flags: MessageFlags.Ephemeral });
  },
};

export default {
  name: 'Suggestions',
  slot: 'suggestion',
  module: 'suggestions',
  commands: [suggest],
};
