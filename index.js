// Starts the Discord bot and the web dashboard in one process.
// Run with `npm start` (or `node index.js`, which is what Pterodactyl's Node.js egg runs).
import { existsSync } from 'node:fs';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Node.js 22.13 or newer is required (you have ${process.version}). In Pterodactyl, pick a Node 22 or newer Docker image.`);
  process.exit(1);
}

if (existsSync('.env')) process.loadEnvFile('.env');

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is not set. Copy .env.example to .env and paste your bot token into it (Developer Portal > your application > Bot > Reset Token). README.md walks through every step.');
  process.exit(1);
}

// Loaded after .env so every module sees the environment.
const { checkSetup } = await import('./src/setup.js');
const { startBot } = await import('./src/bot.js');
const { startDashboard } = await import('./src/dashboard/server.js');
const { inviteUrl } = await import('./src/util.js');

process.on('unhandledRejection', (error) => console.error('[unhandled]', error));

if (!(await checkSetup())) process.exit(1);

const client = await startBot();
console.log(`[bot] Add the bot to a server: ${inviteUrl(client)}`);
const server = startDashboard(client);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    console.log('Shutting down...');
    server?.close();
    await client.destroy();
    process.exit(0);
  });
}
