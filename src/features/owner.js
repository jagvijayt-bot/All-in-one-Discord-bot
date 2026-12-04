// Bot-owner commands: status, update checks, 1-click updates and clean restarts.
import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getHealth } from '../diagnostics.js';
import { embed, note, reply, theme } from '../theme.js';
import { applyUpdate, checkForUpdates, getUpdaterState, requestRestart } from '../updater.js';
import { formatDuration, truncate, UserError } from '../util.js';

function requireOwner(interaction) {
  if (!interaction.client.owners?.has(interaction.user.id)) {
    throw new UserError('Only bot owners can use `/bot` commands.');
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

const bot = {
  data: new SlashCommandBuilder()
    .setName('bot')
    .setDescription('Owner controls for status, updates and restarts')
    .addSubcommand((s) => s.setName('status').setDescription('Show bot health, version and updater status'))
    .addSubcommand((s) => s.setName('check').setDescription('Check GitHub for a newer version'))
    .addSubcommand((s) => s
      .setName('update')
      .setDescription('Back up the database, pull the latest update and restart')
      .addBooleanOption((o) => o.setName('force').setDescription('Update even if music is playing or local version matches')))
    .addSubcommand((s) => s.setName('restart').setDescription('Restart the bot process cleanly')),

  async run(interaction) {
    requireOwner(interaction);
    const sub = interaction.options.getSubcommand();
    const t = theme(interaction.guildId);

    if (sub === 'status') {
      const health = getHealth(interaction.client);
      const upd = getUpdaterState();
      const lavalink = !health.lavalink.configured
        ? 'Not configured'
        : health.lavalink.connected
          ? `Connected (${health.lavalink.activePlayers} playing)`
          : 'Disconnected';

      let updateLine = `Mode: **${upd.config.mode}** · Channel: **${upd.config.channel}**`;
      if (upd.lastCheck?.available && upd.lastCheck.latest) {
        updateLine += `\nUpdate ready: \`${upd.current.label}\` → \`${upd.lastCheck.latest.label}\``;
      } else if (upd.lastCheck) {
        updateLine += '\nUp to date';
      }
      if (upd.rollback) {
        updateLine += `\n${t.e('warning')} Last update to \`${upd.rollback.toLabel}\` rolled back: ${truncate(upd.rollback.reason, 120)}`;
      }

      await reply(interaction, {
        embeds: [embed(t, {
          title: `${t.e('bot')} Bot status`,
          fields: [
            { name: 'Build', value: `v${upd.current.version} · \`${upd.current.label}\` (${upd.current.installType})`, inline: true },
            { name: 'Supervisor', value: health.supervised ? 'Active' : 'Off', inline: true },
            { name: 'Uptime', value: formatDuration(health.uptime), inline: true },
            { name: 'Memory', value: `${formatBytes(health.memory.rss)} RSS`, inline: true },
            { name: 'Database', value: formatBytes(health.dbBytes), inline: true },
            { name: 'Lavalink', value: lavalink, inline: true },
            { name: 'Logs', value: `${health.counts.errors} errors · ${health.counts.warns} warnings`, inline: true },
            { name: 'Gateway ping', value: health.ping >= 0 ? `${health.ping} ms` : '…', inline: true },
            { name: 'Updates', value: updateLine, inline: false },
          ],
          footer: true,
        })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'check') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const check = await checkForUpdates({ notify: false });
      const lines = [];
      if (check.available && check.latest) {
        lines.push(`Update available: \`${check.current.label}\` → \`${check.latest.label}\``);
        if (check.latest.title) lines.push(`> ${truncate(check.latest.title, 200)}`);
        if (check.commits?.length) {
          const list = check.commits.slice(0, 5).map((c) => `• \`${c.sha}\` ${truncate(c.message, 80)}`).join('\n');
          lines.push(`\n**Changes (${check.behindBy || check.commits.length}):**\n${list}`);
        }
        lines.push('\nRun `/bot update` or open Bot settings in the dashboard to install it.');
      } else {
        lines.push(`Already up to date on \`${check.current.label}\` (${check.repo} · ${check.channel}).`);
        if (check.note) lines.push(check.note);
      }

      await reply(interaction, {
        embeds: [embed(t, {
          tone: check.available ? 'info' : 'success',
          title: `${t.e(check.available ? 'info' : 'success')} Update check`,
          text: lines.join('\n'),
          url: check.latest?.url ?? undefined,
        })],
      });
      return;
    }

    if (sub === 'update') {
      const force = interaction.options.getBoolean('force') ?? false;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await applyUpdate({ force, trigger: 'command' });

      if (res.status === 'up-to-date') {
        await reply(interaction, {
          embeds: [note(t, 'success', `Already up to date on \`${res.check.current.label}\`.`, 'success')],
        });
      } else if (res.status === 'deferred') {
        await reply(interaction, {
          embeds: [note(t, 'warning', `${res.reason} Re-run with \`force: true\` to update immediately.`, 'warning')],
        });
      } else if (res.status === 'restarting') {
        await reply(interaction, {
          embeds: [note(
            t,
            'success',
            `Updated \`${res.from}\` → \`${res.to}\`${res.depsChanged ? ' (installing updated packages)' : ''}. Restarting now…`,
            'success',
          )],
        });
      } else {
        await reply(interaction, {
          embeds: [note(
            t,
            'warning',
            `Updated \`${res.from}\` → \`${res.to}\` on disk, but the supervisor is off. Restart the process manually to load the new code.`,
            'warning',
          )],
        });
      }
      return;
    }

    if (sub === 'restart') {
      requestRestart();
      await reply(interaction, {
        embeds: [note(t, 'loading', 'Restarting Melon now…', 'info')],
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};

export default {
  name: 'Owner',
  slot: 'bot',
  module: null,
  ownerOnly: true,
  commands: [bot],
};
