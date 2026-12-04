# Melon: Customizable All-in-One Discord Bot

Made by [melondev.shop](https://melondev.shop).

Melon is an open-source Discord bot with moderation, automod, logging, welcome messages, leveling, music, tickets, giveaways, temporary voice rooms, auto responses, role menus, suggestions, sticky messages and more, all managed from a web dashboard. Change its name, colors, emojis and status in a few lines of config or straight from the dashboard, and run it as your own bot.

## Features

- **Moderation:** ban (including temporary bans), kick, timeout, warn, purge, slowmode, lock and role commands. Every action gets a numbered case, and members can get a DM explaining why.
- **Automod:** deletes invites, links (with an allow list), banned words, mass mentions, all caps and spam. It can warn or time out offenders and kick brand-new accounts.
- **Logging:** deleted and edited messages, joins and leaves, role and nickname changes, bans and voice activity, sent to the channels you pick.
- **Welcome:** welcome and goodbye messages with placeholders, optional PNG welcome banners in your server's theme colors, a welcome DM, and roles for new members and bots.
- **Leveling:** XP for chatting, visual PNG `/rank` cards, `/leaderboard`, level-up messages and reward roles.
- **Music:** play from YouTube, SoundCloud and more through Lavalink. Includes a queue, loop, shuffle, seek, effects, a DJ role, and buttons on the "Now playing" message.
- **Tickets:** multi-category button or dropdown ticket panels with custom intake modal questions, staff Claim/Unclaim controls, post-close 1–5 star DM ratings, `.txt` log exports, and an in-dashboard Discord-styled transcript viewer.
- **Giveaways:** members enter with a button. Fair random winners, with reroll.
- **Temp voice:** joining a lobby creates a voice room the member can lock, limit, rename and hand over.
- **Sticky messages:** `/sticky create` keeps a message at the bottom of a channel. The bot posts it again a few seconds after people chat.
- **Starboard, scheduled announcements & custom slash commands:** highlight starred messages, schedule one-off or recurring announcements by timezone, and register per-server slash commands right from the dashboard.
- **Embed builder, audit log & config templates:** build and preview rich embeds with link buttons, edit sent bot messages in place, review dashboard setting changes, and export/import server configs as JSON.
- **Minecraft & social alerts:** live auto-updating Java/Bedrock Minecraft server status panels, `/mc` server and player lookups, keyless YouTube upload alerts, and optional Twitch live alerts.
- **Auto-updater & owner health:** built-in supervisor with 1-click or scheduled GitHub updates (supports git clones, release archives, and instant GitHub push webhooks), automatic SQLite backups, boot-crash rollback, and a live health/error log viewer.
- **Auto responses, role menus, suggestions, reminders, AFK, and small games.**
- **Emoji pack:** the bot draws its own icon set in your colors and uploads it as custom emojis, either to the bot itself (works in every server) or to one server.
- **Dashboard:** every setting, with a live preview of the exact messages the bot will send.

There are 51 slash commands in total, listed under [Commands](#commands).

## What you need

- **Node.js 22.13 or newer**, on your own computer, a VPS, or a Pterodactyl server.
- **A Discord account**, to create the bot. It's free.
- **Optional, for music:** a [Lavalink v4](https://lavalink.dev) server. Everything else works without it.

## Setup

Every copy of Melon is its own bot. You create the bot in Discord, run this code with your bot's keys, and the dashboard runs inside the same process. It takes about 15 minutes.

### Step 1. Create the bot in Discord

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**. The name and icon you give it are your bot's name and avatar.
2. Open the **Bot** page:
   - Click **Reset Token** and copy the token. This is your `DISCORD_TOKEN`. Anyone who has it controls your bot, so never share it.
   - Under **Privileged Gateway Intents**, turn on **Server Members Intent** and **Message Content Intent**, then click **Save Changes**.

### Step 2. Choose the dashboard address

The dashboard is a website served by the bot. Its address, `DASHBOARD_URL`, is what you type in the browser to open it.

| Where the bot runs | `DASHBOARD_URL` | `PORT` |
|---|---|---|
| Your own computer, for testing | `http://localhost:3000` | Leave empty |
| A Pterodactyl server | `http://` and the address on the server's console page, like `http://123.45.67.89:25565` | Leave empty |
| A VPS with your own domain | `https://bot.example.com` (see [HTTPS with your own domain](#https-with-your-own-domain)) | Leave empty (3000) |

`localhost` only opens on the computer the bot runs on. On Pterodactyl the address can be a name like `node1.example-host.com:25565`; use it as shown, with `http://` in front.

### Step 3. Connect the dashboard login

1. In the Developer Portal, open the **OAuth2** page.
2. Under **Client Secret**, click **Reset Secret** and copy it. This is your `DISCORD_CLIENT_SECRET`.
3. Under **Redirects**, click **Add Redirect**, enter your dashboard address followed by `/auth/callback`, and click **Save Changes**. For the Pterodactyl example above:

   ```text
   http://123.45.67.89:25565/auth/callback
   ```

   It has to match exactly: the same `http` or `https`, the same address and the same port.

### Step 4. Get the code and fill in `.env`

On your own computer or a VPS:

```bash
git clone https://github.com/jagvijayt-bot/All-in-one-Discord-bot.git
cd All-in-one-Discord-bot
npm install
cp .env.example .env
```

On Pterodactyl, skip this; [step 5](#on-pterodactyl) covers the upload.

Open `.env` and fill in the dashboard part. With the Pterodactyl example it looks like this:

```ini
DISCORD_TOKEN=the-token-from-step-1
DISCORD_CLIENT_SECRET=the-secret-from-step-3
DASHBOARD_URL=http://123.45.67.89:25565
PORT=
```

The rest of the file is optional, and each line is explained in it.

### Step 5. Start the bot

#### On your computer or a VPS

```bash
npm start
```

The bot runs until you close the terminal. On a VPS, keep it running with a process manager such as [pm2](https://pm2.keymetrics.io) or a systemd service.

#### On Pterodactyl

1. Create a server with a **Node.js** egg and a Docker image with **Node 22 or newer**. If the egg asks for a main file, enter `index.js`.
2. Upload the code on the **Files** page (or over SFTP), without the `node_modules` folder. Some eggs can also pull it from this repository's Git address.
3. On the **Files** page, click **New File**, name it `.env`, paste in the contents of `.env.example`, and fill it in as in step 4. Leave `PORT` empty: the bot uses the server's own port.
4. Click **Start**. The first start installs the packages, which takes a minute.

### Step 6. Check the console

Before it logs in, the bot asks Discord how your application is set up and prints anything that is missing. A good start looks like this:

```text
[music] LAVALINK_HOST is not set, so music is off. See README.md to connect a Lavalink server.
[bot] Logged in as Melon#1234 in 0 servers.
[bot] Registered 49 slash commands (global).
[bot] Add the bot to a server: https://discord.com/oauth2/authorize?client_id=...
[dashboard] Listening on port 25565. Open http://123.45.67.89:25565
```

A line that starts with `[setup]` tells you what to fix:

| The line says | What to do |
|---|---|
| `DISCORD_TOKEN is not valid` | Reset the token on the **Bot** page and paste the new one into `.env`. |
| `Turn on "Server Members Intent"` (or `"Message Content Intent"`) | On the **Bot** page, turn it on and click **Save Changes**. The link in the line opens that page. |
| `Dashboard login will fail until you add this exact redirect` | Add the address from the line under **OAuth2 › Redirects** and save. |
| `DASHBOARD_URL uses port … but the dashboard listens on port …` | Use the port the dashboard listens on in `DASHBOARD_URL`. On Pterodactyl, that is the port on the console page. |
| `DASHBOARD_URL must be a full address` | Start it with `http://` or `https://`. |

The bot won't start with a bad token or a missing intent; fix it and start again. The dashboard lines are warnings and the bot keeps running. Save `.env` and restart after every change.

`[dashboard] Off.` means `DISCORD_CLIENT_SECRET` or `DASHBOARD_URL` is empty. The `[music]` line is normal until you [set up music](#music-with-lavalink).

### Step 7. Invite the bot and sign in

1. Open the invite link from the console, pick your server and click **Authorize**. The bot asks for the permissions its features use, not Administrator.
2. In Discord, open **Server Settings › Roles** and drag the bot's role above the roles it should give out or moderate. Discord doesn't let a bot manage roles above its own.
3. Open your `DASHBOARD_URL` and click **Sign in with Discord**. You see every server where you have **Manage Server**.
4. Pick your server and set it up: colors and emojis on **Appearance**, which features are on under **Modules**, and the channels for logging, welcome messages, tickets and suggestions on their own pages.
5. Optional: open **Bot settings › Emoji pack** and click **Install** to give the bot its own icon set in your colors.

Slash commands show up within a minute or two. If they don't, restart Discord (Ctrl+R).

### HTTPS with your own domain

To use a domain, put a reverse proxy in front of the bot. [Caddy](https://caddyserver.com) gets the certificate for you, and this is its whole config:

```text
bot.example.com {
    reverse_proxy localhost:3000
}
```

Then set `DASHBOARD_URL=https://bot.example.com`, change the redirect in the Developer Portal to `https://bot.example.com/auth/callback`, and restart the bot. Nginx and Cloudflare Tunnel work the same way: send the domain to the bot's port.

## The dashboard

Open `DASHBOARD_URL` and sign in with Discord. You see every server where you have the **Manage Server** permission. Each server has pages for:

- Its colors and emojis.
- Each module (on/off and settings), with a preview of the messages members will get.
- Recent moderation cases and the XP leaderboard.

**Bot owners** also get **Bot settings**: the bot's name in messages, footer, links, online status and activity, default colors and emojis, and installing the emoji pack. Owners are the application owner (or every member of its team) plus the user IDs in `OWNER_IDS`.

The dashboard runs inside the bot process, so there is nothing extra to host. Leave `DISCORD_CLIENT_SECRET` or `DASHBOARD_URL` empty and the bot runs without it.

## Music with Lavalink

Music needs a Lavalink v4 server, either your own or a hosted one.

1. Install Java 17 or newer and download `Lavalink.jar` from the [Lavalink releases](https://github.com/lavalink-devs/Lavalink/releases).
2. Put [`lavalink/application.yml`](lavalink/application.yml) next to it and change the password. It loads the YouTube plugin for YouTube playback and search.
3. Run `java -jar Lavalink.jar`.
4. In the bot's `.env`, set `LAVALINK_HOST`, `LAVALINK_PORT` and `LAVALINK_PASSWORD`. Set `LAVALINK_SECURE=true` only if the server uses HTTPS.

On Pterodactyl, run Lavalink as a second server with a Java or Lavalink egg.

YouTube sometimes blocks servers. If YouTube songs stop playing, update the YouTube plugin to its latest version, or set `MUSIC_SEARCH=scsearch` to search SoundCloud instead.

## Make it your own bot

- **Name and avatar:** set them on the application in the Developer Portal.
- **`config.js`:**
  - The brand name shown in messages, the footer, website and support links.
  - The embed colors.
  - The status. Bot owners can override every one of these live from **Bot settings** in the dashboard.
- **Emojis:** the bot uses plain emojis until you install the emoji pack:
  - **Bot settings › Emoji pack** uploads the icon set in your colors as app emojis that work in every server.
  - Server admins can import their own copy in their colors from **Appearance**, or with `/emoji pack`.
  - Any single emoji can be swapped for any other.
- **Per server:** admins pick their own colors and emojis on the **Appearance** page.

The line "Built on Melon by melondev.shop" stays in `/botinfo` and the dashboard footer.

## Commands

| Area | Commands |
|---|---|
| Utility | `/help` `/ping` `/botinfo` `/serverinfo` `/userinfo` `/avatar` `/dashboard` `/invite` `/remind` `/afk` |
| Moderation | `/ban` `/unban` `/kick` `/timeout` `/untimeout` `/warn` `/unwarn` `/cases` `/purge` `/slowmode` `/lock` `/unlock` `/role add` `/role remove` |
| Leveling | `/rank` `/leaderboard` `/xp add` `/xp remove` `/xp set` `/xp reset` |
| Music | `/play` `/pause` `/skip` `/stop` `/volume` `/loop` `/shuffle` `/seek` `/remove` `/filter` `/nowplaying` `/queue` |
| Tickets | `/ticket panel` `/ticket claim` `/ticket unclaim` `/ticket close` `/ticket add` `/ticket remove` |
| Giveaways | `/giveaway start` `/giveaway end` `/giveaway reroll` `/giveaway list` |
| Temp voice | `/voice lock` `/voice unlock` `/voice limit` `/voice rename` `/voice kick` `/voice claim` |
| Community | `/suggest` `/sticky create` `/sticky remove` |
| Minecraft | `/mc status` `/mc player` |
| Fun | `/8ball` `/coinflip` `/roll` `/rps` `/choose` |
| Emojis | `/emoji add` (copy an emoji from another server or an image) `/emoji pack` |
| Bot owners | `/bot status` `/bot check` `/bot update` `/bot restart` |

Moderation commands are only shown to members with the matching permission. A server can switch whole modules off in the dashboard.

## Environment variables

| Name | Needed | What it does |
|---|---|---|
| `DISCORD_TOKEN` | Yes | The bot token. |
| `DISCORD_CLIENT_SECRET` | For the dashboard | OAuth2 client secret for dashboard login. |
| `DASHBOARD_URL` | For the dashboard | The address people open the dashboard at, without a trailing slash. |
| `PORT` | No | The port the dashboard listens on. Falls back to `SERVER_PORT` (Pterodactyl), then 3000. |
| `OWNER_IDS` | No | Extra bot owners, as comma-separated user IDs. |
| `DEV_GUILD_ID` | No | Registers commands in one test server only, so they update instantly. |
| `DATA_DIR` | No | Where the database is stored. Default: `data`. |
| `LAVALINK_HOST` | For music | Lavalink server address. |
| `LAVALINK_PORT` | No | Lavalink port. Default: `2333`. |
| `LAVALINK_PASSWORD` | No | Lavalink password. Default: `youshallnotpass`. |
| `LAVALINK_SECURE` | No | Set `true` for a Lavalink server behind HTTPS. |
| `MUSIC_SEARCH` | No | Where `/play` searches: `ytsearch` (YouTube, the default) or `scsearch` (SoundCloud). |
| `UPDATE_MODE` | No | Auto-updater mode: `off`, `notify` (default), or `auto`. Also editable in Bot settings. |
| `UPDATE_CHANNEL` | No | What to track: `main` (default, commits) or `releases` (GitHub Release tags). |
| `UPDATE_REPO` | No | GitHub repo (`owner/repo`) to pull updates from. |
| `UPDATE_BRANCH` | No | Branch tracked when `UPDATE_CHANNEL=main`. Default: `main`. |
| `UPDATE_INTERVAL` | No | Polling interval in minutes (1–1440). Default: `15` on `main`, `360` on `releases`. |
| `UPDATE_TOKEN` | No | Optional GitHub token for private forks or higher API rate limits. |
| `UPDATE_WEBHOOK_SECRET` | No | Enables signed instant push updates at `POST <DASHBOARD_URL>/webhooks/github`. |
| `TWITCH_CLIENT_ID` | For Twitch alerts | Twitch Developer application Client ID (YouTube alerts need no API keys). |
| `TWITCH_CLIENT_SECRET` | For Twitch alerts | Twitch Developer application Client Secret. |

## Data and updates

- **Data:** everything is stored in one SQLite file, `data/melon.db`. Back up the `data` folder to keep settings, cases, levels, schedules and giveaways.
- **Built-in auto-updater:** `node index.js` runs under a lightweight supervisor, so updates and restarts work inside a single process (including Pterodactyl's Node.js egg). Open **Bot settings › Updates** (or run `/bot update`) to check and install updates in one click, or set `UPDATE_MODE=auto` for hands-free updates. Before every update, Melon snapshots `data/melon.db` and `config.js` into `data/backups/`, installs changed dependencies, and automatically rolls back if the new build crashes during startup.
- **Instant push updates:** set `UPDATE_WEBHOOK_SECRET` in `.env` and add a GitHub repository webhook pointing to `<DASHBOARD_URL>/webhooks/github` (`application/json`, push events) to trigger updates seconds after you push.
- **Manual update:** you can still run `git pull && npm install` and restart normally.
- **Self-check:** `npm run check` runs the full test suite without needing a Discord token.

## Troubleshooting

| Problem | What to do |
|---|---|
| **"Used disallowed intents"** | Turn on both privileged intents ([step 1](#step-1-create-the-bot-in-discord)). |
| **Commands don't appear** | Restart Discord (Ctrl+R). While testing, set `DEV_GUILD_ID` so commands register in your server instantly. |
| **"Invalid OAuth2 redirect_uri"** | The redirect in the Developer Portal must be exactly `DASHBOARD_URL` + `/auth/callback` ([step 3](#step-3-connect-the-dashboard-login)). |
| **The dashboard page doesn't load** | The port in `DASHBOARD_URL` must be the one in the console's `Listening on port` line. On Pterodactyl, use the address and port from the console page. On a VPS, open that port in the firewall. |
| **"Music isn't set up"** | Set `LAVALINK_HOST` and check that the Lavalink server is running. |
| **The dashboard says the bot is missing a permission** | Give the bot's role that permission, and move it above the roles it should manage. |

## License

[GPL-3.0](LICENSE). Made by melondev.shop.
