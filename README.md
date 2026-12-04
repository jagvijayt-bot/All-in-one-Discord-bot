# Melon: Customizable All-in-One Discord Bot

Made by [melondev.shop](https://melondev.shop).

Melon is an open-source Discord bot with moderation, automod, logging, welcome messages, leveling, music, tickets, giveaways, temporary voice rooms, auto responses, role menus, suggestions and more, all managed from a web dashboard. Change its name, colors, emojis and status in a few lines of config or straight from the dashboard, and run it as your own bot.

## Features

- **Moderation:** ban (including temporary bans), kick, timeout, warn, purge, slowmode, lock and role commands. Every action gets a numbered case, and members can get a DM explaining why.
- **Automod:** deletes invites, links (with an allow list), banned words, mass mentions, all caps and spam. It can warn or time out offenders and kick brand-new accounts.
- **Logging:** deleted and edited messages, joins and leaves, role and nickname changes, bans and voice activity, sent to the channels you pick.
- **Welcome:** welcome and goodbye messages with placeholders, a welcome DM, and roles for new members and bots.
- **Leveling:** XP for chatting, `/rank`, `/leaderboard`, level-up messages and reward roles.
- **Music:** play from YouTube, SoundCloud and more through Lavalink. Includes a queue, loop, shuffle, seek, effects, a DJ role, and buttons on the "Now playing" message.
- **Tickets:** a button that opens private support channels, a support team role, and transcripts when tickets close.
- **Giveaways:** members enter with a button. Fair random winners, with reroll.
- **Temp voice:** joining a lobby creates a voice room the member can lock, limit, rename and hand over.
- **Auto responses, role menus, suggestions, reminders, AFK, and small games.**
- **Emoji pack:** the bot draws its own icon set in your colors and uploads it as custom emojis, either to the bot itself (works in every server) or to one server.
- **Dashboard:** every setting, with a live preview of the exact messages the bot will send.

There are 48 slash commands in total, listed under [Commands](#commands).

## What you need

- **Node.js 22.13 or newer.**
- **A Discord application** with a bot. It's free; the steps are below.
- **Optional, for music:** a [Lavalink v4](https://lavalink.dev) server. Everything else works without it.

## Setup

### 1. Create the Discord application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**. The name and icon you pick here are your bot's name and avatar.
2. Open **Bot**:
   - Click **Reset Token** and copy the token. This is `DISCORD_TOKEN`; never share it.
   - Turn on **Server Members Intent** and **Message Content Intent** under *Privileged Gateway Intents*.
3. Open **OAuth2**:
   - Copy the **Client Secret**. This is `DISCORD_CLIENT_SECRET`, used by the dashboard login.
   - Under **Redirects**, add your dashboard address followed by `/auth/callback`, for example `http://123.45.67.89:25565/auth/callback`.

### 2. Install and run

```bash
git clone https://github.com/jagvijayt-bot/All-in-one-Discord-bot.git
cd All-in-one-Discord-bot
npm install
cp .env.example .env
```

Fill in `.env` (every line is explained inside it), then start the bot:

```bash
npm start
```

The bot registers its slash commands on start. Add it to a server with `/invite`, or with the **+** button in the dashboard.

### 3. Hosting on Pterodactyl

1. Create a server with a **Node.js** egg on Node 22 or newer. The startup command is `node index.js`; the generic egg's default main file is `index.js`.
2. Upload the files (or set the egg's Git repository to this repo), then start the server once so it runs `npm install`.
3. Create `.env` in the file manager from `.env.example`. Set `DASHBOARD_URL` to `http://<server IP>:<server port>`, the address and port shown on the server's console page. Leave `PORT` empty: Pterodactyl's `SERVER_PORT` is used automatically.
4. Add `DASHBOARD_URL/auth/callback` as a redirect in the Developer Portal (step 1.3), then restart.

For a domain with HTTPS, point a reverse proxy (Nginx, Caddy, Cloudflare Tunnel) at the port and use the `https://` address as `DASHBOARD_URL`.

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
| Tickets | `/ticket panel` `/ticket close` `/ticket add` `/ticket remove` |
| Giveaways | `/giveaway start` `/giveaway end` `/giveaway reroll` `/giveaway list` |
| Temp voice | `/voice lock` `/voice unlock` `/voice limit` `/voice rename` `/voice kick` `/voice claim` |
| Community | `/suggest` |
| Fun | `/8ball` `/coinflip` `/roll` `/rps` `/choose` |
| Emojis | `/emoji add` (copy an emoji from another server or an image) `/emoji pack` |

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

## Data and updates

- **Data:** everything is stored in one SQLite file, `data/melon.db`. Back up the `data` folder to keep settings, cases, levels and giveaways.
- **Updating:** run `git pull` and `npm install`, then restart.
- **Self-check:** `npm run check` tests the commands and settings without a Discord connection.

## Troubleshooting

| Problem | What to do |
|---|---|
| **"Used disallowed intents"** | Turn on both privileged intents (setup step 1.2). |
| **Commands don't appear** | Restart Discord (Ctrl+R). While testing, set `DEV_GUILD_ID` so commands register in your server instantly. |
| **"Invalid OAuth2 redirect_uri"** | The redirect in the Developer Portal must be exactly `DASHBOARD_URL` + `/auth/callback`. |
| **"Music isn't set up"** | Set `LAVALINK_HOST` and check that the Lavalink server is running. |
| **The dashboard says the bot is missing a permission** | Give the bot's role that permission, and move it above the roles it should manage. |

## License

[GPL-3.0](LICENSE). Made by melondev.shop.
