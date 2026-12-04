// Startup check for people running their own copy: before logging in, it asks Discord how the
// application is set up and prints exactly what is missing in the Developer Portal or .env.
import config from '../config.js';
import { sql } from './db.js';
import { getBot } from './settings.js';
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

  // A typo here would make the bot leave your real server, so a bad ID stops it instead.
  const allowed = (env.ALLOWED_GUILDS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  const bad = allowed.filter((id) => !/^\d{17,20}$/.test(id));
  if (bad.length) fatal.push(`ALLOWED_GUILDS has something that isn't a server ID: ${bad.join(', ')}. Use server IDs separated by commas (in Discord, right-click the server icon > Copy Server ID).`);
  else if (!allowed.length) problems.push('ALLOWED_GUILDS is empty, so anyone with the invite link can add the bot. Put your server ID there to keep it private.');
  else if (app.bot_public) problems.push(`Optional: turn off "Public Bot" so nobody else can even try to add the bot: ${intents} (first set Installation > Install Link to "None": ${PORTAL}/${app.id}/installation).`);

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
      if (env.CLOUDFLARE_TUNNEL_TOKEN && parsed.protocol !== 'https:') {
        problems.push(`CLOUDFLARE_TUNNEL_TOKEN is set, so DASHBOARD_URL should be the tunnel's https:// address, like https://bot.example.com (it is "${url}").`);
      } else if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        problems.push('DASHBOARD_URL is plain http://, so anyone on the same network can read sign-ins. Use a Cloudflare Tunnel for a free https:// address that also hides your IP (README: "HTTPS with Cloudflare Tunnel").');
      }
      if (parsed.port && Number(parsed.port) !== port) {
        problems.push(`DASHBOARD_URL uses port ${parsed.port} but the dashboard listens on port ${port}. Without a reverse proxy these must match (on Pterodactyl, use the server's own port).`);
      }
    }
  }
  return { fatal, problems };
}

// Places where the dashboard address would show up in Discord, letting members find the server.
export function addressMentions(host) {
  if (!host || ['localhost', '127.0.0.1', '[::1]'].includes(host)) return [];
  const has = (value) => JSON.stringify(value ?? '').includes(host);
  const found = [];
  if (has(config.brand) || has(config.presence)) found.push('config.js');
  if (has(getBot().brand) || has(getBot().presence)) found.push('the bot settings (branding or status)');
  for (const r of sql('SELECT guild_id FROM guild_settings WHERE instr(data, ?) > 0').all(host)) found.push(`the settings of server ${r.guild_id}`);
  for (const r of sql('SELECT guild_id, name FROM embed_templates WHERE instr(payload, ?) > 0').all(host)) found.push(`embed template "${r.name}" in server ${r.guild_id}`);
  for (const r of sql("SELECT guild_id, name FROM scheduled_messages WHERE instr(content, ?) > 0 OR instr(coalesce(embed_json, ''), ?) > 0").all(host, host)) {
    found.push(`scheduled message "${r.name}" in server ${r.guild_id}`);
  }
  for (const r of sql('SELECT guild_id, channel_id FROM stickies WHERE instr(content, ?) > 0').all(host)) found.push(`the sticky message in channel ${r.channel_id} (server ${r.guild_id})`);
  return found;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

// Prints the setup state. Returns false when the bot can't start until something is fixed.
export async function checkSetup() {
  for (const where of addressMentions(hostOf(process.env.DASHBOARD_URL))) {
    console.warn(`[setup] The dashboard address is in ${where}. Members who see that message can find your server. Remove it.`);
  }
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
