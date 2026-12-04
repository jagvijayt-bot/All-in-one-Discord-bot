// Startup check for people running their own copy: before logging in, it asks Discord how the
// application is set up and prints exactly what is missing in the Developer Portal or .env.
import { dashboardPort } from './util.js';

const API = 'https://discord.com/api/v10';
const PORTAL = 'https://discord.com/developers/applications';
// Each privileged intent counts as on with either its full or its "limited" flag (bots under 100 servers).
const MEMBERS = (1 << 14) | (1 << 15);
const CONTENT = (1 << 18) | (1 << 19);

// Returns { fatal, problems }: fatal problems stop the bot (Discord would refuse the login anyway).
export function setupProblems(app, env, port) {
  const fatal = [];
  const problems = [];
  const intents = `${PORTAL}/${app.id}/bot`;
  if (!(app.flags & MEMBERS)) fatal.push(`Turn on "Server Members Intent" under Privileged Gateway Intents: ${intents}`);
  if (!(app.flags & CONTENT)) fatal.push(`Turn on "Message Content Intent" under Privileged Gateway Intents: ${intents}`);

  const url = env.DASHBOARD_URL?.trim().replace(/\/+$/, '');
  if (url && env.DISCORD_CLIENT_SECRET) {
    let parsed = null;
    try {
      parsed = new URL(url);
    } catch {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      problems.push(`DASHBOARD_URL must be a full address like http://123.45.67.89:25565 or https://bot.example.com (it is "${url}").`);
    } else {
      const redirect = `${url}/auth/callback`;
      if (Array.isArray(app.redirect_uris) && !app.redirect_uris.includes(redirect)) {
        problems.push(`Dashboard login will fail until you add this exact redirect under OAuth2 > Redirects and save: ${redirect}  (${PORTAL}/${app.id}/oauth2)`);
      }
      if (parsed.port && Number(parsed.port) !== port) {
        problems.push(`DASHBOARD_URL uses port ${parsed.port} but the dashboard listens on port ${port}. Without a reverse proxy these must match (on Pterodactyl, use the server's own port).`);
      }
    }
  }
  return { fatal, problems };
}

// Prints the setup state. Returns false when the bot can't start until something is fixed.
export async function checkSetup() {
  let res;
  try {
    res = await fetch(`${API}/applications/@me`, { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } });
  } catch (error) {
    console.warn(`[setup] Couldn't reach Discord to check the setup (${error.message}). Starting anyway.`);
    return true;
  }
  if (res.status === 401) {
    console.error('[setup] DISCORD_TOKEN is not valid. Get a new one in the Developer Portal: your application > Bot > Reset Token, then paste it into .env.');
    return false;
  }
  if (!res.ok) {
    console.warn(`[setup] Discord answered ${res.status} to the setup check. Starting anyway.`);
    return true;
  }
  const { fatal, problems } = setupProblems(await res.json(), process.env, dashboardPort());
  for (const line of [...fatal, ...problems]) console.warn(`[setup] ${line}`);
  if (fatal.length) console.error('[setup] Fix the steps above, save, then restart the bot.');
  return fatal.length === 0;
}
