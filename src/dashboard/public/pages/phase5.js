// Phase 5 dashboard pages: Minecraft server panels and YouTube/Twitch social alerts.
// Previews mirror src/features/minecraft.js and src/features/alerts.js.
import {
  alert, button, channelOptions, dcEmpty, fid, field, fill, group, h,
  message, roleOptions, segmented, select, text,
} from '/ui.js';

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const where = (ctx, channelId, missing) => (
  channelId
    ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` }
    : { icon: 'triangle-alert', text: missing }
);

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  const label = ctx.me.modules[key]?.label ?? key;
  return alert('warn', 'power', `${label} is off in this server. Switch it on next to the page title to use it.`);
}

// ---- Minecraft ------------------------------------------------------------------------------

const MAX_MC_SERVERS = 5;

function minecraftEmbedPreview(ctx, server) {
  const edition = server.edition === 'bedrock' ? 'bedrock' : 'java';
  const editionLabel = edition === 'bedrock' ? 'Bedrock' : 'Java';
  const name = server.name?.trim() || server.address?.trim() || 'Minecraft Server';
  const address = server.address?.trim() || 'play.example.net';
  const fields = [
    { name: 'Status', value: `${ctx.e('success')} Online`, inline: true },
    { name: 'Address', value: `\`${address.replace(/`/g, '')}\``, inline: true },
    { name: 'Edition', value: editionLabel, inline: true },
    { name: 'Players', value: '**18** / 100', inline: true },
    { name: 'Version', value: edition === 'bedrock' ? '1.21.50' : 'Paper 1.21.4', inline: true },
    { name: 'Latency', value: '24 ms', inline: true },
  ];
  if (edition === 'java') {
    fields.push({ name: 'Online players', value: '`Alex`, `Steve`, `MelonDev`' });
  }
  return {
    color: ctx.color('success'),
    title: `${ctx.e('server')} ${name}`,
    text: '> Welcome to MelonCraft — Season 4 is live!',
    fields,
    footer: `${ctx.me.brand.footer} · ${editionLabel}`,
  };
}

export const minecraftPage = {
  key: 'minecraft',
  module: 'minecraft',
  label: 'Minecraft',
  icon: 'gamepad-2',
  group: 'Tools',
  intro: 'Live status panels that refresh every 2 minutes, plus /mc status and /mc player for members.',

  form(ctx) {
    const servers = ctx.get('minecraft.servers');
    const busyIndex = ctx.ui.mcPublishing;

    const publish = async (i) => {
      ctx.ui.mcPublishing = i;
      ctx.refresh();
      try {
        const res = await ctx.post(`/minecraft/${i}/publish`, {});
        ctx.ui.mcPublishing = null;
        if (res?.settings) ctx.applySaved(res.settings);
        else ctx.refresh();
        const ch = ctx.channel(servers[i]?.channel);
        ctx.toast(
          servers[i]?.messageId
            ? `Refreshed the status panel${ch ? ` in #${ch}` : ''}.`
            : `Posted the status panel${ch ? ` in #${ch}` : ''}.`,
          'success',
        );
      } catch (error) {
        ctx.ui.mcPublishing = null;
        ctx.toast(error.message, 'error');
        ctx.refresh();
      }
    };

    return [
      moduleOff(ctx, 'minecraft'),
      ...servers.map((server, i) => {
        const base = `minecraft.servers.${i}`;
        const publishing = busyIndex === i;
        const blocked = ctx.dirty()
          ? 'Save your changes first.'
          : !server.address.trim()
            ? 'Enter a server address first.'
            : !server.channel
              ? 'Pick a channel first.'
              : null;

        return group(
          server.name.trim() || `Server ${i + 1}`,
          server.messageId
            ? 'Posted. Auto-refreshes every 2 minutes, or click Refresh panel to update now.'
            : 'Not posted yet. Save your changes, then post the panel.',
          text(ctx, `${base}.name`, 'Server name', 'Shown as the embed title.', { max: 80, required: true, placeholder: 'Survival SMP' }),
          text(ctx, `${base}.address`, 'Server address', 'Host or host:port. Java SRV records are resolved automatically.', { max: 120, required: true, mono: true, placeholder: 'play.example.net' }),
          segmented(ctx, `${base}.edition`, 'Edition', 'Java defaults to port 25565; Bedrock defaults to port 19132.', [['java', 'Java'], ['bedrock', 'Bedrock']], { refresh: true }),
          select(ctx, `${base}.channel`, 'Panel channel', 'Where the live status embed is posted and updated.', channelOptions(ctx.data)),
          h('div', { class: 'field field-stacked' },
            h('div', { class: 'action-row' },
              button(
                publishing ? 'Working…' : server.messageId ? 'Refresh panel' : 'Post panel',
                { kind: 'primary', icon: server.messageId ? 'refresh-cw' : 'upload', disabled: publishing || Boolean(blocked), onclick: () => publish(i) },
              ),
              button('Delete server', {
                kind: 'ghost',
                icon: 'trash-2',
                onclick: () => ctx.set('minecraft.servers', servers.filter((_, k) => k !== i), { refresh: true }),
              }),
              blocked && h('p', { class: 'field-hint' }, blocked),
            )),
        );
      }),
      h('div', { class: 'action-row' },
        button('Add a server', {
          icon: 'plus',
          disabled: servers.length >= MAX_MC_SERVERS,
          onclick: () => ctx.set(
            'minecraft.servers',
            [...servers, { name: 'Minecraft Server', address: '', edition: 'java', channel: null, messageId: null }],
            { refresh: true, focus: fid(`minecraft.servers.${servers.length}.name`) },
          ),
        }),
        servers.length === 0 && h('p', { class: 'field-hint' }, 'No live panels yet. Members can still check any server with /mc status.')),
    ];
  },

  preview(ctx) {
    const servers = ctx.get('minecraft.servers');
    if (!servers.length) {
      return bot(ctx, {
        where: { icon: 'hash', text: 'Example live panel · or /mc status' },
        embeds: [minecraftEmbedPreview(ctx, { name: 'Survival SMP', address: 'play.example.net', edition: 'java' })],
        footnote: 'Add a server on the left to post a panel that auto-refreshes every 2 minutes.',
      });
    }
    return servers.slice(0, 2).map((server) => bot(ctx, {
      where: where(ctx, server.channel, 'No panel channel picked'),
      embeds: [minecraftEmbedPreview(ctx, server)],
      footnote: server.messageId ? 'Live panel · updates every 2 minutes' : 'Not posted yet',
    }));
  },
};

// ---- Social alerts (YouTube & Twitch) -------------------------------------------------------

const MAX_ALERT_FEEDS = 15;
const ALERT_TOKEN_HINTS = {
  creator: 'Channel or streamer name',
  title: 'Video title or stream title',
  url: 'Direct link to the video or stream',
  game: 'Current game category (Twitch)',
};
const ALERT_TOKENS = Object.keys(ALERT_TOKEN_HINTS);

function handleResolveField(ctx, path, label, hint, { placeholder, resolving, canResolve, onResolve }) {
  const id = ctx.label(path, label);
  const hintId = hint ? `${id}-hint` : null;
  const resolveBtn = button(resolving ? 'Resolving…' : 'Resolve', {
    kind: 'secondary',
    icon: 'search',
    disabled: resolving || !canResolve,
    onclick: onResolve,
  });
  const input = h('input', {
    class: 'input',
    id,
    type: 'text',
    maxlength: 100,
    required: true,
    placeholder,
    value: ctx.get(path) ?? '',
    autocomplete: 'off',
    'aria-describedby': hintId,
    oninput: (e) => {
      ctx.set(path, e.target.value);
      resolveBtn.disabled = resolving || !e.target.value.trim();
    },
  });
  const control = h('div', { class: 'webhook-row' }, input, resolveBtn);
  return field({ id, label, hint, stacked: true, control });
}

function alertMessageField(ctx, path, label, hint) {
  const id = ctx.label(path, label);
  const hintId = hint ? `${id}-hint` : null;
  const input = h('textarea', {
    class: 'input',
    id,
    maxlength: 1000,
    rows: 3,
    required: true,
    spellcheck: 'true',
    autocomplete: 'off',
    value: ctx.get(path) ?? '',
    'aria-describedby': hintId,
    oninput: (e) => ctx.set(path, e.target.value),
  });
  const insert = (token) => {
    input.setRangeText(`{${token}}`, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end');
    input.dispatchEvent(new Event('input'));
    input.focus();
  };
  const chips = h('div', { class: 'tokens', role: 'group', 'aria-label': `Insert a placeholder into ${label}` },
    ALERT_TOKENS.map((token) => h('button', {
      type: 'button',
      class: 'token',
      title: ALERT_TOKEN_HINTS[token],
      onclick: () => insert(token),
    }, `{${token}}`)));
  return field({ id, label, hint, stacked: true, control: [input, chips] });
}

function creatorName(feed) {
  const raw = String(feed.handle ?? '')
    .trim()
    .replace(/^https?:\/\/(?:(?:www|m)\.)?(?:youtube\.com|twitch\.tv)\//i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0];
  return raw || (feed.platform === 'twitch' ? 'melonstreamer' : 'MelonCreator');
}

export const alertsPage = {
  key: 'alerts',
  module: 'alerts',
  label: 'Social alerts',
  icon: 'radio',
  group: 'Community',
  intro: 'Announce new YouTube uploads and Twitch live streams automatically. Polled every 3 minutes.',

  form(ctx) {
    const feeds = ctx.get('alerts.feeds');
    const twitchReady = Boolean(ctx.me?.twitchConfigured ?? ctx.data?.twitchConfigured);
    const resolvingIndex = ctx.ui.alertResolving;
    const testingIndex = ctx.ui.alertTesting;

    const resolve = async (i) => {
      const feed = feeds[i];
      if (!feed?.handle?.trim()) return;
      ctx.ui.alertResolving = i;
      ctx.refresh();
      try {
        const res = await ctx.post('/alerts/resolve', { platform: feed.platform, handle: feed.handle });
        ctx.ui.alertResolving = null;
        ctx.set(`alerts.feeds.${i}.channelId`, res.channelId, { refresh: true });
        const extra = res.name && res.name !== res.channelId ? ` (${res.name})` : '';
        ctx.toast(`Resolved to ${res.channelId}${extra}. Save your changes to start polling.`, 'success');
      } catch (error) {
        ctx.ui.alertResolving = null;
        ctx.toast(error.message, 'error');
        ctx.refresh();
      }
    };

    const sendTest = async (i) => {
      ctx.ui.alertTesting = i;
      ctx.refresh();
      try {
        await ctx.post(`/alerts/${i}/test`, {});
        ctx.ui.alertTesting = null;
        const ch = ctx.channel(feeds[i]?.channel);
        ctx.toast(`Sent a test alert${ch ? ` to #${ch}` : ''}.`, 'success');
        ctx.refresh();
      } catch (error) {
        ctx.ui.alertTesting = null;
        ctx.toast(error.message, 'error');
        ctx.refresh();
      }
    };

    return [
      moduleOff(ctx, 'alerts'),
      !twitchReady && alert(
        'info',
        'info',
        'YouTube alerts work right away with zero API keys. To also enable Twitch live alerts, set ',
        h('code', { class: 'mono' }, 'TWITCH_CLIENT_ID'),
        ' and ',
        h('code', { class: 'mono' }, 'TWITCH_CLIENT_SECRET'),
        ' in ',
        h('code', { class: 'mono' }, '.env'),
        '.',
      ),
      ...feeds.map((feed, i) => {
        const base = `alerts.feeds.${i}`;
        const isTwitch = feed.platform === 'twitch';
        const resolving = resolvingIndex === i;
        const testing = testingIndex === i;
        const testBlocked = ctx.dirty()
          ? 'Save your changes first.'
          : !feed.channel
            ? 'Pick an alert channel first.'
            : !feed.handle.trim()
              ? 'Enter a handle first.'
              : null;

        const heading = feed.handle.trim()
          ? `${isTwitch ? 'Twitch' : 'YouTube'} · ${feed.handle.trim()}`
          : `Alert ${i + 1}`;
        const sub = isTwitch
          ? (twitchReady ? 'Checks Twitch every 3 minutes for live streams.' : 'Twitch API keys are not set in .env yet — paused until configured.')
          : (feed.channelId.trim() ? 'Polls YouTube Atom feed every 3 minutes.' : 'Click Resolve to look up the YouTube UC… channel ID.');

        return group(
          heading,
          sub,
          segmented(ctx, `${base}.platform`, 'Platform', null, [['youtube', 'YouTube'], ['twitch', 'Twitch']], { refresh: true }),
          handleResolveField(
            ctx,
            `${base}.handle`,
            'Handle or URL',
            isTwitch ? 'Twitch username or twitch.tv/username.' : 'YouTube @handle, channel URL, or UC… channel ID.',
            {
              placeholder: isTwitch ? 'twitch.tv/melonstreamer' : '@MelonDev',
              resolving,
              canResolve: Boolean(feed.handle.trim()),
              onResolve: () => resolve(i),
            },
          ),
          text(
            ctx,
            `${base}.channelId`,
            isTwitch ? 'Twitch login' : 'Resolved channel ID',
            isTwitch ? 'Lowercase Twitch login used when checking live streams.' : 'YouTube channel ID starting with UC… — filled in by Resolve.',
            { max: 100, mono: true, placeholder: isTwitch ? 'melonstreamer' : 'UCxxxxxxxxxxxxxxxxxxxxxx' },
          ),
          select(ctx, `${base}.channel`, 'Alert channel', 'Where notifications are posted.', channelOptions(ctx.data)),
          select(ctx, `${base}.pingRole`, 'Ping role', 'Optional role mentioned at the start of the message.', roleOptions(ctx.data), { none: 'No ping' }),
          alertMessageField(ctx, `${base}.message`, 'Message', 'Placeholders are filled in for each upload or stream.'),
          h('div', { class: 'field field-stacked' },
            h('div', { class: 'action-row' },
              button(testing ? 'Sending…' : 'Send test', {
                kind: 'secondary',
                icon: 'message-square',
                disabled: testing || Boolean(testBlocked),
                onclick: () => sendTest(i),
              }),
              button('Delete alert', {
                kind: 'ghost',
                icon: 'trash-2',
                onclick: () => ctx.set('alerts.feeds', feeds.filter((_, k) => k !== i), { refresh: true }),
              }),
              testBlocked && h('p', { class: 'field-hint' }, testBlocked),
            )),
        );
      }),
      h('div', { class: 'action-row' },
        button('Add an alert', {
          icon: 'plus',
          disabled: feeds.length >= MAX_ALERT_FEEDS,
          onclick: () => ctx.set(
            'alerts.feeds',
            [...feeds, {
              platform: 'youtube',
              handle: '',
              channelId: '',
              channel: null,
              pingRole: null,
              message: '**{creator}** just posted: **{title}**\n{url}',
            }],
            { refresh: true, focus: fid(`alerts.feeds.${feeds.length}.handle`) },
          ),
        }),
        feeds.length === 0 && h('p', { class: 'field-hint' }, 'No social alerts configured yet.')),
    ];
  },

  preview(ctx) {
    const feeds = ctx.get('alerts.feeds');
    if (!feeds.length) {
      return dcEmpty('radio', 'Add a YouTube or Twitch alert to preview how notifications look in Discord.');
    }
    return feeds.slice(0, 3).map((feed) => {
      const isTwitch = feed.platform === 'twitch';
      const creator = creatorName(feed);
      const login = (feed.channelId || creator).toLowerCase().replace(/[^a-z0-9_]/g, '') || 'melonstreamer';
      const sample = isTwitch
        ? {
            creator,
            title: 'Chill community stream — come hang out!',
            url: `https://www.twitch.tv/${login}`,
            game: 'Minecraft',
          }
        : {
            creator,
            title: 'Building a new survival base (Episode 1)',
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            game: 'Minecraft',
          };
      const prefix = feed.pingRole ? `<@&${feed.pingRole}> ` : '';
      return bot(ctx, {
        where: where(ctx, feed.channel, 'No alert channel picked'),
        content: `${prefix}${fill(feed.message, sample)}`,
        embeds: [{
          color: ctx.color('primary'),
          author: { name: `${sample.creator} · ${isTwitch ? 'Live on Twitch' : 'New on YouTube'}` },
          title: sample.title,
          fields: isTwitch
            ? [{ name: 'Playing', value: sample.game, inline: true }, { name: 'Viewers', value: '42', inline: true }]
            : [],
          footer: ctx.me.brand.footer,
        }],
      });
    });
  },
};
