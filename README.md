# Melon: Customizable All-in-One Discord Bot

Made by [melondev.shop](https://melondev.shop).

Melon is an open-source Discord bot with moderation, automod, logging, welcome messages, leveling, music, tickets, giveaways, temporary voice rooms, auto responses, role menus, suggestions, sticky messages and more, all managed from a web dashboard. Change its name, colors, emojis and status in a few lines of config or straight from the dashboard, and run it as your own bot.

## Features

- **Moderation:** ban (including temporary bans), kick, timeout, warn, purge, slowmode, lock and role commands. Every action gets a numbered case, and members can get a DM explaining why.
- **Automod:** blocks known scam and phishing links (a shared list of over 20,000 domains, kept up to date), and deletes invites, links (with an allow list), banned words, mass mentions, all caps and spam. It can warn or time out offenders and kick brand-new accounts.
- **Logging:** deleted and edited messages, joins and leaves, role and nickname changes, bans and voice activity, sent to the channels you pick.
- **Welcome:** welcome and goodbye messages with placeholders (including `{inviter}` as a plain display name without pinging, and `{invites}`), optional PNG welcome banners in your server's theme colors, a welcome DM, and roles for new members and bots.
- **Invite tracker:** tracks which invite (or vanity URL) each new member used, counts regular joins, leaves and new ("fake") accounts, logs joins to the log channel, grants invite reward roles, and provides `/invites stats`, `/invites leaderboard` and `/invites reset`. Requires the **Manage Server** permission (included in the invite link; uses the non-privileged `GuildInvites` intent).
- **Leveling:** XP for chatting and for time in voice channels, visual PNG `/rank` cards with voice time, `/leaderboard`, level-up messages and reward roles.
- **Music:** play from YouTube, SoundCloud and more through Lavalink. Includes a queue, loop, shuffle, seek, effects, a DJ role, and buttons on the "Now playing" message.
- **Tickets:** multi-category button or dropdown ticket panels with custom intake modal questions, staff Claim/Unclaim controls, post-close 1–5 star DM ratings, `.txt` log exports, and an in-dashboard Discord-styled transcript viewer.
- **Giveaways:** members enter with a button. Fair random winners, with reroll.
- **Temp voice:** joining a lobby creates a voice room the member can lock, limit, rename and hand over.
- **Sticky messages:** `/sticky create` keeps a message at the bottom of a channel. The bot posts it again a few seconds after people chat.
- **Starboard, scheduled announcements & custom slash commands:** highlight starred messages, schedule one-off or recurring announcements by timezone, and register per-server slash commands right from the dashboard.
- **Embed builder, audit log & config templates:** build and preview rich embeds with link buttons, edit sent bot messages in place, review dashboard setting changes, and export/import server configs as JSON.
- **Minecraft & social alerts:** live auto-updating Java/Bedrock Minecraft server status panels, `/mc` server and player lookups, keyless YouTube upload alerts, and optional Twitch live alerts.
- **Auto-updater & owner health:** built-in supervisor with 1-click or scheduled GitHub updates (supports git clones, release archives, and instant GitHub push webhooks), automatic SQLite backups, boot-crash rollback, and a live health/error log viewer.
- **Role menus and color roles:** buttons or a dropdown, "one role at a time" menus, menus only some members can use, and a one-click color menu with 10 name colors. The bot refuses to hand out roles with admin powers.
- **Temporary roles:** `/temprole add` gives a role for a set time, like `7d`, and takes it away on its own, even across restarts.
- **Auto threads:** every message in the channels you pick gets its own thread, for showcase, feedback or help channels.
- **Event announcements:** posts when a Discord event is created, a reminder before it starts, and when it starts, with an optional role ping.
- **Counting channel:** members count up one number at a time in a chosen channel. Non-number messages are deleted, the same person cannot count twice in a row, correct and wrong numbers get ✅/❌ reactions, high scores are tracked across restarts, and edits or deletions of the current last number are announced.
- **Button games:** everything is played on the message with buttons.
  - Against another member: `/game tictactoe`, `/game connect4`, `/game battleship` (each player sets up a fleet in a private view) and `/game memory` with an opponent. The other member has 2 minutes to accept, and each turn has a 2-minute limit.
  - On your own: `/game minesweeper`, `/game 2048`, `/game blackjack` against the bot as dealer, `/game highlow` and `/game memory`. Best scores and streaks are saved.
  - `/game hangman`: everyone in the channel guesses letters together.
  - `/game wordle`: one daily word per server. Your board is private, so nobody gets spoilers, and you can share your result squares. Streaks and a leaderboard are kept.
  - **Word scramble:** pick a channel on the dashboard and the bot posts scrambled words there now and then. The first member to type the word wins XP. Rounds only start when the channel has been active. `/game scramble` starts a round just for fun, with no XP.
- **Server stats channels:** locked voice channels in a "Server stats" category showing members, humans, bots, boosts, channels and roles with customizable `{count}` templates. Updated every 10 minutes only when a count changes, and created or removed from the dashboard.
- **Workflows:** build "when this happens, if these conditions hold, do these actions" rules on the dashboard: a message, a join, a reaction or a schedule; conditions for roles, channels, message text and account age; actions that post, reply, DM or add and remove roles. Conditions and actions drag to reorder, bots and webhooks are ignored, and each member runs a workflow at most once every 5 seconds. Roles still go through the same safety checks as role menus.
- **Import from MEE6:** copy a public MEE6 level leaderboard into Melon's leveling. Each player is mapped by level, so levels and progress stay the same in both bots, and existing higher XP is never lowered.
- **Live server analytics (Insights):** daily counts for joins, leaves, messages, voice minutes and commands kept for 90 days, charts for 7/30/90 days, and a live "Right now" snapshot (total members, active voice members, messages in the last 5 minutes).
- **Granular dashboard permissions (Staff access):** server managers (Manage Server) can grant specific Discord roles view-only or edit access to chosen dashboard pages, checked by the bot on every change. Staff can open their servers via `/dashboard` and never have access to Staff access, Bot settings, settings export/import, or the permission editor.
- **Visual permission editor:** pick a channel and set allow, neutral or deny for each role on a grid of common permissions. You can only allow what you have yourself, only on roles below your own, and staff-level permissions like Administrator or Ban can never be given here.
- **Setup wizard:** a checklist on a new server's Overview page picks or creates the welcome, log and ticket channels and turns those modules on.
- **Dashboard branding:** bot owners can give the dashboard its own name, logo (from Discord's image host) and accent color, and add custom CSS (up to 20 KB) in **Bot settings**.
- **Private by default:** list your server IDs in `ALLOWED_GUILDS` and the bot leaves any other server right away. See [Keep it private](#keep-it-private).
- **Auto responses, suggestions, reminders, AFK, and small games.**
- **Emoji pack:** the bot draws its own icon set in your colors and uploads it as custom emojis, either to the bot itself (works in every server) or to one server.
- **Dashboard:** every setting, with a live preview of the exact messages the bot will send.

There are 54 slash commands in total, listed under [Commands](#commands).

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
3. Copy your server's ID: in Discord, open **User Settings › Advanced**, turn on **Developer Mode**, then right-click your server's icon and click **Copy Server ID**. It goes in `ALLOWED_GUILDS`.
4. Optional, so only you can add the bot: on the **Installation** page set **Install Link** to **None** and save, then turn off **Public Bot** on the **Bot** page. Discord won't turn off Public Bot while an install link is set.

### Step 2. Choose the dashboard address

The dashboard is a website served by the bot. Its address, `DASHBOARD_URL`, is what you type in the browser to open it.

| Where the bot runs | `DASHBOARD_URL` | `PORT` |
|---|---|---|
| Your own computer, for testing | `http://localhost:3000` | Leave empty |
| A Pterodactyl server | `http://` and the address on the server's console page, like `http://123.45.67.89:25565` | Leave empty |
| Anywhere, with a domain on Cloudflare (recommended) | `https://bot.example.com` (see [HTTPS with Cloudflare Tunnel](#https-with-cloudflare-tunnel)) | Leave empty |
| A VPS with your own domain | `https://bot.example.com` (see [HTTPS with your own domain](#https-with-your-own-domain)) | Leave empty (3000) |

> **Use HTTPS for anything but testing.** On a plain `http://` address, your sign-in (a cookie that lasts 7 days) travels unencrypted, so anyone on the same network, like public Wi-Fi, can read it and use your dashboard. A plain IP address also shows everyone who signs in where your server is. The easiest fix is a free [Cloudflare Tunnel](#https-with-cloudflare-tunnel): it gives the dashboard an `https://` address, hides your IP and works on a normal Pterodactyl server without admin access.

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

On Pterodactyl or with Docker, skip this; [step 5](#step-5-start-the-bot) covers it.

Open `.env` and fill in the dashboard part. With the Pterodactyl example it looks like this:

```ini
DISCORD_TOKEN=the-token-from-step-1
ALLOWED_GUILDS=your-server-id-from-step-1
DISCORD_CLIENT_SECRET=the-secret-from-step-3
DASHBOARD_URL=http://123.45.67.89:25565
PORT=
```

`ALLOWED_GUILDS` keeps the bot yours: it leaves any server that isn't listed, the moment it joins. List more servers with commas. Leave it empty to let anyone with the invite link add the bot.

The rest of the file is optional, and each line is explained in it.

### Step 5. Start the bot

#### On your computer or a VPS

```bash
npm start
```

The bot runs until you close the terminal. On a VPS, keep it running with a process manager such as [pm2](https://pm2.keymetrics.io) or a systemd service.

#### On Pterodactyl

**If you run the panel yourself**, import the ready-made egg:

1. In the admin area, open **Nests**, click **Import Egg**, and upload [`pterodactyl/egg-melon.json`](pterodactyl/egg-melon.json).
2. Create a server with the **Melon Discord Bot** egg and pick Node.js 22 or 24. The install downloads the bot from GitHub.
3. Fill in the server's **Startup** page: bot token, allowed servers, client secret and dashboard address (step 2). No `.env` file needed.
4. Click **Start**.

**On rented hosting**, where you can't import eggs:

1. Create a server with a **Node.js** egg and a Docker image with **Node 22 or newer**. If the egg asks for a main file, enter `index.js`.
2. Upload the code on the **Files** page (or over SFTP), without the `node_modules` folder. Some eggs can also pull it from this repository's Git address.
3. On the **Files** page, click **New File**, name it `.env`, paste in the contents of `.env.example`, and fill it in as in step 4. Leave `PORT` empty: the bot uses the server's own port.
4. Click **Start**. The first start installs the packages, which takes a minute.

#### With Docker

On a VPS with Docker installed:

```bash
git clone https://github.com/jagvijayt-bot/All-in-one-Discord-bot.git
cd All-in-one-Discord-bot
cp .env.example .env
```

Fill in `.env` as in step 4, with `DASHBOARD_URL=http://<your VPS address>:3000`, then start it:

```bash
docker compose up -d
```

- **Console:** `docker compose logs -f bot`.
- **Music:** set `LAVALINK_HOST=lavalink` in `.env` and start with `docker compose --profile music up -d`. That runs Lavalink too, with [`lavalink/application.yml`](lavalink/application.yml).
- **Updates:** `git pull`, then `docker compose up -d --build`. In Docker the auto-updater only tells you an update is out.
- **Data** lives in a Docker volume, so rebuilding keeps it.

### Step 6. Check the console

Before it logs in, the bot asks Discord how your application is set up and prints anything that is missing. A good start looks like this:

```text
[music] LAVALINK_HOST is not set, so music is off. See README.md to connect a Lavalink server.
[bot] Logged in as Melon#1234 in 0 servers.
[bot] Registered 54 slash commands (global).
[bot] Add the bot to a server: https://discord.com/oauth2/authorize?client_id=...
[dashboard] Listening on port 25565. Sign in with the link from /dashboard in your server.
```

A line that starts with `[setup]` tells you what to fix:

| The line says | What to do |
|---|---|
| `DISCORD_TOKEN is not valid` | Reset the token on the **Bot** page and paste the new one into `.env`. |
| `Turn on "Server Members Intent"` (or `"Message Content Intent"`) | On the **Bot** page, turn it on and click **Save Changes**. The link in the line opens that page. |
| `Dashboard login will fail until you add this exact redirect` | Add the address from the line under **OAuth2 › Redirects** and save. |
| `DASHBOARD_URL uses port … but the dashboard listens on port …` | Use the port the dashboard listens on in `DASHBOARD_URL`. On Pterodactyl, that is the port on the console page. |
| `DASHBOARD_URL must be a full address` | Start it with `http://` or `https://`. |
| `DASHBOARD_URL is plain http://` | Fine for testing. For real use, set up [HTTPS with Cloudflare Tunnel](#https-with-cloudflare-tunnel). |
| `CLOUDFLARE_TUNNEL_TOKEN is set, so DASHBOARD_URL should be the tunnel's https:// address` | Set `DASHBOARD_URL` to the tunnel's domain, like `https://bot.example.com`, and update the redirect in the Developer Portal. |
| `ALLOWED_GUILDS has something that isn't a server ID` | Use server IDs only, separated by commas. The bot won't start until the list is right, so a typo can't make it leave your server. |
| `ALLOWED_GUILDS is empty` | Put your server ID there to keep the bot private. Ignore it if anyone should be able to add the bot. |
| `The dashboard address is in …` | Take the address out of that message or setting. Anyone who sees it can find your server. |

The bot won't start with a bad token, a missing intent or a bad server ID; fix it and start again. The dashboard lines are warnings and the bot keeps running. Save `.env` and restart after every change.

`[access] Left …` means someone added the bot to a server that isn't in `ALLOWED_GUILDS`. `[dashboard] Off.` means `DISCORD_CLIENT_SECRET` or `DASHBOARD_URL` is empty. The `[music]` line is normal until you [set up music](#music-with-lavalink).

### Step 7. Invite the bot and sign in

1. Open the invite link from the console, pick your server and click **Authorize**. The bot asks for the permissions its features use (including **Manage Server** for invite tracking), not Administrator. Non-privileged intents like `GuildInvites` and `GuildScheduledEvents` work automatically without toggling anything in the Developer Portal.
2. In Discord, open **Server Settings › Roles** and drag the bot's role above the roles it should give out or moderate. Discord doesn't let a bot manage roles above its own.
3. In your server, type `/dashboard`. Only you see the reply. Open its link and sign in with Discord. The link works for one hour, and afterwards your browser stays unlocked for 30 days, so you can open the dashboard address directly. Opened any other way, the address only shows `Error`: see [Keep it private](#keep-it-private).
4. Pick your server and set it up: colors and emojis on **Appearance**, which features are on under **Modules**, and the channels for logging, welcome messages, tickets and suggestions on their own pages.
5. Optional: open **Bot settings › Emoji pack** and click **Install** to give the bot its own icon set in your colors.

Slash commands show up within a minute or two. If they don't, restart Discord (Ctrl+R).

### HTTPS with Cloudflare Tunnel

The recommended way to run the dashboard: sign-ins are encrypted, nobody sees your server's IP, and no port has to be open. The bot runs the tunnel itself, so it works on a normal Pterodactyl server (no panel admin, nothing to install). You need a domain on Cloudflare; the free plan is enough.

1. In the [Cloudflare dashboard](https://one.dash.cloudflare.com), open **Zero Trust › Networks › Tunnels** and click **Create a tunnel**. Pick **Cloudflared** and give it a name.
2. On the install page, copy the long token from any of the install commands (the part after `--token`, or after `service install`). You don't run the command.
3. Add a **public hostname** (published application route): a subdomain and your domain, like `bot.example.com`, with service type `HTTP` and URL `127.0.0.1:<PORT>`, where `<PORT>` is the port the dashboard listens on (the `Listening on port` line in the console; on Pterodactyl, the server's port).
4. In `.env` (or the Pterodactyl **Startup** tab), set `CLOUDFLARE_TUNNEL_TOKEN` to the token and `DASHBOARD_URL=https://bot.example.com`.
5. In the Developer Portal, change the redirect under **OAuth2 › Redirects** to `https://bot.example.com/auth/callback`, then restart the bot.

The console shows `[tunnel] Connected.` once it works. The bot downloads `cloudflared` into `data/bin` on Linux (x64 and arm64) and Windows x64; elsewhere, install it and put it on the `PATH` or set `CLOUDFLARED_PATH`. With the tunnel on, the dashboard only listens on the machine itself, so the old `IP:port` address stops answering.

### HTTPS with your own domain

On a VPS you can also put a reverse proxy in front of the bot instead of the tunnel. [Caddy](https://caddyserver.com) gets the certificate for you, and this is its whole config:

```text
bot.example.com {
    reverse_proxy localhost:3000
}
```

Then set `DASHBOARD_URL=https://bot.example.com`, change the redirect in the Developer Portal to `https://bot.example.com/auth/callback`, and restart the bot. Nginx works the same way: send the domain to the bot's port. Keep the proxy on the same machine, so the dashboard can see each visitor's address for its rate limits.

## The dashboard

Type `/dashboard` in your server for a private sign-in link, then sign in with Discord. You see the allowed servers where you have the **Manage Server** permission. Each server has pages for:

- Its colors and emojis.
- Each module (on/off and settings), with a preview of the messages members will get.
- Recent moderation cases, the XP leaderboard and the invite leaderboard.

**Bot owners** also get **Bot settings**: the bot's name in messages, footer, links, online status and activity, default colors and emojis, and installing the emoji pack. Owners are the application owner (or every member of its team) plus the user IDs in `OWNER_IDS`.

The dashboard runs inside the bot process, so there is nothing extra to host. Leave `DISCORD_CLIENT_SECRET` or `DASHBOARD_URL` empty and the bot runs without it.

## Keep it private

Melon is set up to be your own bot, in your own servers.

- **Allowed servers.** With `ALLOWED_GUILDS` set, the bot leaves any other server the moment it joins, and `/invite` only works for bot owners. The dashboard only shows allowed servers.
- **A hidden dashboard.** Open the dashboard address without a link from the bot and every page just says `Error`, so anyone who finds the address sees what looks like a dead site. Sign-in links come from `/dashboard`, only for members with **Manage Server** in an allowed server, in a reply only they see. Anyone who signs in without managing an allowed server also gets `Error`.
- **The address is never posted.** No message that others can see contains the dashboard address: not `/botinfo`, the status, footers or the ticket log. If you put the address in a welcome message, embed, schedule or sticky message yourself, the bot warns you at startup.
- **Rate limits.** Each visitor gets 30 sign-in attempts, 300 dashboard API calls and 1200 requests a minute, and an address that keeps hitting `Error` pages is blocked for the rest of the minute. Slow or piled-up connections are cut off.
- **Health check.** `/healthz` tells Docker whether the bot is connected to Discord. It only answers requests from the same machine.

This keeps the address from spreading. It can't protect a server whose IP someone already has, so share the address only with your staff.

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
| Moderation | `/ban` `/unban` `/kick` `/timeout` `/untimeout` `/warn` `/unwarn` `/cases` `/purge` `/slowmode` `/lock` `/unlock` `/role add` `/role remove` `/temprole add` `/temprole remove` `/temprole list` |
| Leveling | `/rank` `/leaderboard` `/xp add` `/xp remove` `/xp set` `/xp reset` |
| Music | `/play` `/pause` `/skip` `/stop` `/volume` `/loop` `/shuffle` `/seek` `/remove` `/filter` `/nowplaying` `/queue` |
| Tickets | `/ticket panel` `/ticket claim` `/ticket unclaim` `/ticket close` `/ticket add` `/ticket remove` |
| Giveaways | `/giveaway start` `/giveaway end` `/giveaway reroll` `/giveaway list` |
| Temp voice | `/voice lock` `/voice unlock` `/voice limit` `/voice rename` `/voice kick` `/voice claim` |
| Community | `/suggest` `/sticky create` `/sticky remove` `/invites stats` `/invites leaderboard` `/invites reset` |
| Minecraft | `/mc status` `/mc player` |
| Fun | `/8ball` `/coinflip` `/roll` `/rps` `/choose` |
| Games | `/game wordle` `/game hangman` `/game scramble` `/game minesweeper` `/game 2048` `/game memory` `/game battleship` `/game blackjack` `/game highlow` `/game tictactoe` `/game connect4` |
| Emojis | `/emoji add` (copy an emoji from another server or an image) `/emoji pack` |
| Bot owners | `/bot status` `/bot check` `/bot update` `/bot restart` |

Moderation commands are only shown to members with the matching permission. A server can switch whole modules off in the dashboard.

## Environment variables

| Name | Needed | What it does |
|---|---|---|
| `DISCORD_TOKEN` | Yes | The bot token. |
| `ALLOWED_GUILDS` | Recommended | Server IDs the bot may be in, separated by commas. It leaves any other server. Empty: anyone with the invite link can add it. |
| `DISCORD_CLIENT_SECRET` | For the dashboard | OAuth2 client secret for dashboard login. |
| `DASHBOARD_URL` | For the dashboard | The address people open the dashboard at, without a trailing slash. |
| `PORT` | No | The port the dashboard listens on. Falls back to `SERVER_PORT` (Pterodactyl), then 3000. |
| `CLOUDFLARE_TUNNEL_TOKEN` | Recommended for the dashboard | Runs a [Cloudflare Tunnel](#https-with-cloudflare-tunnel) to the dashboard. The dashboard then only listens on the machine itself. |
| `CLOUDFLARED_PATH` | No | A `cloudflared` program to use instead of the downloaded one. |
| `OWNER_IDS` | No | Extra bot owners, as comma-separated user IDs. |
| `DEV_GUILD_ID` | No | Registers commands in one test server only, so they update instantly. |
| `DATA_DIR` | No | Where the database is stored. Default: `data`. |
| `LAVALINK_HOST` | For music | Lavalink server address. |
| `LAVALINK_PORT` | No | Lavalink port. Default: `2333`. |
| `LAVALINK_PASSWORD` | No | Lavalink password. Default: `youshallnotpass`. |
| `LAVALINK_SECURE` | No | Set `true` for a Lavalink server behind HTTPS. |
| `MUSIC_SEARCH` | No | Where `/play` searches: `ytsearch` (YouTube, the default) or `scsearch` (SoundCloud). |
| `UPDATE_MODE` | No | Auto-updater mode: `off`, `notify` (default), or `auto`. `auto` runs new code from the repository without asking; see [Data and updates](#data-and-updates). Also editable in Bot settings. |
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
- **Built-in auto-updater:** `node index.js` runs under a lightweight supervisor, so updates and restarts work inside a single process (including Pterodactyl's Node.js egg). Open **Bot settings › Updates** (or run `/bot update`) to check and install updates in one click, or set `UPDATE_MODE=auto` for hands-free updates. **Be careful with `auto`:** your bot then downloads and runs whatever is pushed to the repository it follows (by default `jagvijayt-bot/All-in-one-Discord-bot`), with access to your token and data, without you looking first. The default, `notify`, only tells you an update is ready. If you use `auto`, point `UPDATE_REPO` at your own fork and update that fork yourself. Before every update, Melon snapshots `data/melon.db` and `config.js` into `data/backups/`, installs changed dependencies, and automatically rolls back if the new build crashes during startup.
- **Instant push updates:** set `UPDATE_WEBHOOK_SECRET` in `.env` and add a GitHub repository webhook pointing to `<DASHBOARD_URL>/webhooks/github` (`application/json`, push events) to trigger updates seconds after you push.
- **Manual update:** you can still run `git pull && npm install` and restart normally.
- **Docker:** `git pull`, then `docker compose up -d --build`. The updater only notifies in Docker, because the code lives in the image.
- **Self-check:** `npm run check` runs the full test suite without needing a Discord token.

## Troubleshooting

| Problem | What to do |
|---|---|
| **"Used disallowed intents"** | Turn on both privileged intents ([step 1](#step-1-create-the-bot-in-discord)). |
| **Commands don't appear** | Restart Discord (Ctrl+R). While testing, set `DEV_GUILD_ID` so commands register in your server instantly. |
| **"Invalid OAuth2 redirect_uri"** | The redirect in the Developer Portal must be exactly `DASHBOARD_URL` + `/auth/callback` ([step 3](#step-3-connect-the-dashboard-login)). |
| **The dashboard page doesn't load** | The port in `DASHBOARD_URL` must be the one in the console's `Listening on port` line. On Pterodactyl, use the address and port from the console page. On a VPS, open that port in the firewall. |
| **The dashboard just says "Error"** | That's the lock. Type `/dashboard` in your server and open the link in the reply. You need **Manage Server** in a server listed in `ALLOWED_GUILDS`. |
| **The bot left my server right after joining** | That server isn't in `ALLOWED_GUILDS`. Add its ID, restart, and invite the bot again. |
| **"Music isn't set up"** | Set `LAVALINK_HOST` and check that the Lavalink server is running. |
| **The dashboard says the bot is missing a permission** | Give the bot's role that permission, and move it above the roles it should manage. |

## License

[GPL-3.0](LICENSE). Made by melondev.shop.

The word games use words from the ENABLE word list, which is in the public domain.

The icons are from [Tabler Icons](https://tabler.io/icons) (MIT License).
