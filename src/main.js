// Worker entrypoint launched by index.js (or run directly with --no-supervisor).
// Installs log diagnostics, runs the setup check, starts the Discord bot, dashboard and auto-updater.
import { existsSync } from 'node:fs';
import { installDiagnostics } from './diagnostics.js';

// Blank variables (Pterodactyl passes every Startup field, even empty ones) would block .env values.
for (const [key, value] of Object.entries(process.env)) if (value === '') delete process.env[key];
if (existsSync('.env')) process.loadEnvFile('.env');
installDiagnostics();

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is not set. Copy .env.example to .env and paste your bot token into it (Developer Portal > your application > Bot > Reset Token). README.md walks through every step.');
  process.exit(1);
}

const { checkSetup } = await import('./setup.js');
const { startBot } = await import('./bot.js');
const { startDashboard } = await import('./dashboard/server.js');
const { flushAnalytics } = await import('./analytics.js');
const { closeDatabase } = await import('./db.js');
const { startUpdater } = await import('./updater.js');
const { startTunnel } = await import('./tunnel.js');
const { inviteUrl } = await import('./util.js');

process.on('unhandledRejection', (error) => console.error('[unhandled]', error));

if (!(await checkSetup())) process.exit(1);

const client = await startBot();
console.log(`[bot] Add the bot to a server: ${inviteUrl(client)}`);
const server = startDashboard(client);
const tunnel = startTunnel();

let closing = false;
async function shutdown(exitCode = 0) {
  if (closing) return;
  closing = true;
  console.log(exitCode === 75 ? 'Restarting...' : 'Shutting down...');
  tunnel?.stop();
  await new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    setTimeout(resolve, 3000).unref();
  });
  await client.destroy().catch(() => {});
  try {
    flushAnalytics();
  } catch {
    // best-effort flush on shutdown
  }
  closeDatabase();
  process.exit(exitCode);
}

startUpdater({ client, shutdown });
process.send?.({ type: 'ready' });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => shutdown(0));
}
