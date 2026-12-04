// Emoji tools: add ("steal") an emoji to this server, or import the bot's emoji pack.
import { PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';
import { importGuildEmojis, SLOTS } from '../emojis.js';
import { patchGuild } from '../settings.js';
import { ok, palette, theme } from '../theme.js';
import { UserError } from '../util.js';

const CUSTOM_EMOJI = /<(a?):(\w{2,32}):(\d{17,20})>/;
const GROUPS = [...new Set(Object.values(SLOTS).map((s) => s.group))];

async function addEmoji(interaction) {
  const source = interaction.options.getString('emoji');
  const image = interaction.options.getAttachment('image');
  let url;
  let name = interaction.options.getString('name');
  if (source) {
    const match = source.match(CUSTOM_EMOJI);
    if (!match) throw new UserError('Paste a custom emoji (it looks like <:name:123>). Built-in emojis are already available everywhere.');
    url = `https://cdn.discordapp.com/emojis/${match[3]}.${match[1] ? 'gif' : 'png'}`;
    name ??= match[2];
  } else if (image) {
    if (!image.contentType?.startsWith('image/')) throw new UserError('That file is not an image.');
    if (image.size > 256 * 1024) throw new UserError('Emoji images must be 256 KB or smaller.');
    url = image.url;
    name ??= image.name.replace(/\.\w+$/, '').replace(/\W/g, '_').slice(0, 32);
  } else {
    throw new UserError('Give an emoji or an image to add.');
  }
  if (!/^\w{2,32}$/.test(name)) throw new UserError('Emoji names need 2 to 32 letters, numbers or underscores.');
  await interaction.deferReply();
  // Both sources are Discord CDN URLs, so the bot never fetches an address a user typed.
  const created = await interaction.guild.emojis.create({ attachment: url, name, reason: `Added by ${interaction.user.username}` });
  await ok(interaction, `Added ${created} as \`:${created.name}:\`.`, 'emoji');
}

async function importPack(interaction) {
  if (!interaction.memberPermissions.has(P.ManageGuild)) throw new UserError('You need the Manage Server permission to change the emojis the bot uses here.');
  const group = interaction.options.getString('group') ?? 'Status';
  const keys = Object.keys(SLOTS).filter((key) => group === 'all' || SLOTS[key].group === group);
  await interaction.deferReply();
  const { emojis, error } = await importGuildEmojis(interaction.guild, palette(interaction.guildId), keys);
  const done = Object.values(emojis).filter(Boolean).length;
  if (Object.keys(emojis).length) patchGuild(interaction.guildId, { appearance: { emojis } });
  if (error) {
    console.warn(`[emoji] Pack import stopped in ${interaction.guildId}: ${error.message}`);
    throw new UserError(`Imported ${done} of ${keys.length} emojis, then Discord refused the next one: ${error.message}`);
  }
  await ok(interaction, `Imported **${done}** emojis. ${theme(interaction.guildId).brand.name} now uses them in this server. Change any of them in the dashboard.`, 'emoji');
}

const emoji = {
  data: new SlashCommandBuilder()
    .setName('emoji')
    .setDescription('Emoji tools')
    .setDefaultMemberPermissions(P.ManageGuildExpressions)
    .addSubcommand((s) => s.setName('add').setDescription('Add an emoji to this server from another server or an image')
      .addStringOption((o) => o.setName('emoji').setDescription('A custom emoji from any server, pasted here').setMaxLength(80))
      .addAttachmentOption((o) => o.setName('image').setDescription('Or upload an image (PNG, JPG or GIF, up to 256 KB)'))
      .addStringOption((o) => o.setName('name').setDescription('Name for the emoji (letters, numbers, _)').setMinLength(2).setMaxLength(32)))
    .addSubcommand((s) => s.setName('pack').setDescription("Upload the bot's emoji pack to this server and use it here")
      .addStringOption((o) => o.setName('group').setDescription('Which emojis (default: Status)').addChoices(
        { name: 'All', value: 'all' },
        ...GROUPS.map((group) => ({ name: group, value: group })),
      ))),
  run: (interaction) => (interaction.options.getSubcommand() === 'pack' ? importPack(interaction) : addEmoji(interaction)),
};

export default {
  name: 'Emojis',
  slot: 'emoji',
  module: null,
  commands: [emoji],
};
