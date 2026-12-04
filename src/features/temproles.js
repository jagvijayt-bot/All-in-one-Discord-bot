// Temporary roles: /temprole gives a member a role that is taken away again on its own,
// even if the bot restarted in between.
import { Events, MessageFlags, PermissionFlagsBits as P, SlashCommandBuilder, time, TimestampStyles } from 'discord.js';
import { sql } from '../db.js';
import { embed, ok, reply, theme } from '../theme.js';
import { auditReason, formatDuration, parseDuration, UserError } from '../util.js';
import { checkRole } from './moderation.js';

const MIN_LENGTH = 60_000;
const MAX_LENGTH = 365 * 86_400_000;
const MAX_PER_SERVER = 500;
const GIVE_UP_AFTER = 86_400_000; // stop retrying a removal that keeps failing (missing permission) after a day

const userOption = (o) => o.setName('user').setDescription('Member').setRequired(true);
const roleOption = (o) => o.setName('role').setDescription('Role').setRequired(true);
const ends = (at) => time(Math.floor(at / 1000), TimestampStyles.RelativeTime);

const temprole = {
  data: new SlashCommandBuilder()
    .setName('temprole')
    .setDescription('Give a role that is taken away again on its own')
    .setDefaultMemberPermissions(P.ManageRoles)
    .addSubcommand((s) => s.setName('add').setDescription('Give a member a role for a while')
      .addUserOption(userOption)
      .addRoleOption(roleOption)
      .addStringOption((o) => o.setName('duration').setDescription('How long, like 2h, 7d or 1w').setRequired(true).setMaxLength(20)))
    .addSubcommand((s) => s.setName('remove').setDescription('Take a temporary role away now').addUserOption(userOption).addRoleOption(roleOption))
    .addSubcommand((s) => s.setName('list').setDescription('Show temporary roles')
      .addUserOption((o) => o.setName('user').setDescription('Only this member'))),
  async run(interaction) {
    const sub = interaction.options.getSubcommand();
    const t = theme(interaction.guildId);

    if (sub === 'list') {
      const user = interaction.options.getUser('user');
      const rows = user
        ? sql('SELECT * FROM temp_roles WHERE guild_id = ? AND user_id = ? ORDER BY expires_at').all(interaction.guildId, user.id)
        : sql('SELECT * FROM temp_roles WHERE guild_id = ? ORDER BY expires_at LIMIT 25').all(interaction.guildId);
      const lines = rows.map((r) => `<@${r.user_id}> · <@&${r.role_id}> · ends ${ends(r.expires_at)}`);
      await reply(interaction, {
        embeds: [embed(t, { title: `${t.e('role')} Temporary roles`, text: lines.join('\n') || 'No temporary roles right now.' })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const member = interaction.options.getMember('user');
    if (!member) throw new UserError("That user isn't in this server.");
    const role = interaction.options.getRole('role', true);
    checkRole(interaction, role);

    if (sub === 'add') {
      const length = parseDuration(interaction.options.getString('duration', true));
      if (!length || length < MIN_LENGTH || length > MAX_LENGTH) throw new UserError('Use a length between 1m and 365d, like 2h or 7d.');
      const { count } = sql('SELECT COUNT(*) AS count FROM temp_roles WHERE guild_id = ?').get(interaction.guildId);
      if (count >= MAX_PER_SERVER) throw new UserError(`This server already has ${MAX_PER_SERVER} temporary roles running.`);
      const expires = Date.now() + length;
      const had = member.roles.cache.has(role.id);
      if (!had) await member.roles.add(role, auditReason(interaction.user, `Temporary role for ${formatDuration(length)}`));
      sql(`INSERT INTO temp_roles (guild_id, user_id, role_id, expires_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(guild_id, user_id, role_id) DO UPDATE SET expires_at = excluded.expires_at`)
        .run(interaction.guildId, member.id, role.id, expires);
      const text = had
        ? `**${member.user.username}** already had ${role}. It will now be taken away ${ends(expires)}.`
        : `Gave ${role} to **${member.user.username}** until ${ends(expires)}.`;
      await ok(interaction, text, 'role');
      return;
    }

    const row = sql('SELECT * FROM temp_roles WHERE guild_id = ? AND user_id = ? AND role_id = ?').get(interaction.guildId, member.id, role.id);
    if (!row) throw new UserError(`**${member.user.username}** has no temporary ${role}.`);
    if (member.roles.cache.has(role.id)) await member.roles.remove(role, auditReason(interaction.user, 'Temporary role removed early'));
    sql('DELETE FROM temp_roles WHERE guild_id = ? AND user_id = ? AND role_id = ?').run(interaction.guildId, member.id, role.id);
    await ok(interaction, `Took ${role} from **${member.user.username}**.`, 'role');
  },
};

// Takes away roles whose time is up. A removal that fails is tried again next round, for a day.
export async function expireTempRoles(client) {
  for (const row of sql('SELECT * FROM temp_roles WHERE expires_at <= ?').all(Date.now())) {
    const guild = client.guilds.cache.get(row.guild_id);
    const member = guild ? await guild.members.fetch(row.user_id).catch(() => null) : null;
    if (member?.roles.cache.has(row.role_id)) {
      try {
        await member.roles.remove(row.role_id, 'Temporary role ended');
      } catch (error) {
        if (Date.now() - row.expires_at < GIVE_UP_AFTER) {
          console.warn(`[temproles] Could not remove role ${row.role_id} from ${row.user_id} in ${row.guild_id}: ${error.message}`);
          continue;
        }
      }
    }
    sql('DELETE FROM temp_roles WHERE guild_id = ? AND user_id = ? AND role_id = ?').run(row.guild_id, row.user_id, row.role_id);
  }
}

export default {
  name: 'Temporary roles',
  slot: 'role',
  module: 'moderation',
  commands: [temprole],

  register(client) {
    client.once(Events.ClientReady, () => {
      const run = () => expireTempRoles(client).catch((error) => console.error('[temproles]', error));
      run();
      setInterval(run, 30_000).unref();
    });
  },
};
