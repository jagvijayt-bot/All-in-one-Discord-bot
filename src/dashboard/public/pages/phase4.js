// Dashboard pages for Starboard, Scheduled Announcements, and Custom Slash Commands.
// Strict CSP: plain ES module, DOM built via h() from /ui.js, no inline scripts or inline styles.
import {
  ago, alert, button, channelOptions, count, dcEmpty, discord, emoji, fid, field, fill, group, h,
  icon, message, multi, pickEmoji, roleOptions, select, text, toggle,
} from '/ui.js';

const MEMBER_TOKENS = ['user', 'user.name', 'user.tag', 'server', 'count'];
const SCHEDULE_TOKENS = ['server', 'count'];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Amsterdam',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Pacific/Auckland',
];

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const where = (ctx, channelId, missing) => (channelId
  ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` }
  : { icon: 'triangle-alert', text: missing });

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  const label = ctx.me.modules[key]?.label ?? key;
  return alert('warn', 'power', `${label} is off in this server. Switch it on next to the page title to use it.`);
}

function sampleChannel(ctx, excludeId = null) {
  const ch = ctx.data.channels.find((c) => (c.kind === 'text' || c.kind === 'announcement') && c.id !== excludeId);
  return ch ? { id: ch.id, name: ch.name } : { id: '0', name: 'general' };
}

// Supports GET/POST via ctx helpers and PATCH/DELETE with JSON body (matching server.js CSRF & JSON checks).
async function guildRequest(ctx, path, { method = 'GET', body } = {}) {
  if (method === 'GET') return ctx.fetch(path);
  if (method === 'POST') return ctx.post(path, body);
  if (method === 'PATCH' && typeof ctx.patch === 'function') return ctx.patch(path, body);
  if (method === 'DELETE' && typeof ctx.del === 'function') return ctx.del(path);
  if (method === 'DELETE' && typeof ctx.delete === 'function') return ctx.delete(path);

  const res = await fetch(`/api/guilds/${ctx.data.guild.id}${path}`, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    location.reload();
    throw Object.assign(new Error('Please sign in again.'), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `The request failed (${res.status}).`), { status: res.status });
  return data;
}

// ---- Starboard ------------------------------------------------------------------------------

function starboardEmojiField(ctx) {
  const path = 'starboard.emoji';
  const id = ctx.label(path, 'Reaction emoji');
  const own = ctx.get(path);
  const display = own || '⭐';
  return field({
    id,
    label: 'Reaction emoji',
    hint: 'Members react with this emoji to star a message. Leave on default to use ⭐.',
    group: true,
    control: h('div', { class: 'color-control' },
      h('button', {
        type: 'button',
        class: 'emoji-pick',
        id,
        'aria-label': `Reaction emoji: ${own ? 'custom' : 'default star'}. Change it`,
        onclick: (e) => pickEmoji(e.currentTarget, {
          title: 'Starboard emoji',
          serverEmojis: ctx.data.emojis,
          appEmojis: ctx.me.appEmojis,
          onPick: (code) => ctx.set(path, code, { refresh: true, focus: id }),
        }),
      }, emoji(display)),
      h('span', { class: `slot-state${own ? ' custom' : ''}` }, own ? 'Custom' : 'Default (⭐)'),
      button('Default', {
        kind: 'ghost',
        small: true,
        disabled: !own,
        title: 'Reset to ⭐',
        onclick: () => ctx.set(path, '', { refresh: true, focus: id }),
      })),
  });
}

export const starboardPage = {
  key: 'starboard',
  module: 'starboard',
  label: 'Starboard',
  icon: 'star',
  group: 'Community',
  intro: 'Highlights popular messages in a dedicated channel once they collect enough star reactions.',
  form(ctx) {
    return [
      moduleOff(ctx, 'starboard'),
      group('Setup', null,
        select(ctx, 'starboard.channel', 'Starboard channel', 'Where starred messages are posted.', channelOptions(ctx.data), { none: 'Off' }),
        starboardEmojiField(ctx),
        count(ctx, 'starboard.threshold', 'Stars needed', 'Minimum valid reactions required before posting to the starboard.', { min: 1, max: 50, unit: 'stars' })),
      group('Rules', null,
        toggle(ctx, 'starboard.selfStar', 'Allow self-starring', 'Count a reaction from the message author toward the total.'),
        toggle(ctx, 'starboard.allowNsfw', 'Allow age-restricted channels', 'Let messages from NSFW channels appear on the starboard.'),
        toggle(ctx, 'starboard.removeBelow', 'Remove when stars drop', 'Delete the starboard post if reactions fall below the threshold.'),
        multi(ctx, 'starboard.ignoredChannels', 'Ignored channels', 'Reactions in these channels are ignored.', channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice']))),
    ];
  },
  preview(ctx) {
    const s = ctx.get('starboard');
    if (!s.channel) return dcEmpty('star', 'Pick a starboard channel to turn the starboard on.');
    const starEmoji = s.emoji || '⭐';
    const src = sampleChannel(ctx, s.channel);
    const stars = Math.max(1, Number(s.threshold) || 3);
    const notes = [];
    if (!s.selfStar) notes.push('Self-stars are ignored');
    if (s.removeBelow) notes.push(`Removed if stars drop below ${stars}`);
    return bot(ctx, {
      where: where(ctx, s.channel),
      content: `${starEmoji} **${stars}** · <#${src.id}>`,
      embeds: [{
        color: ctx.color('warning'),
        author: { name: ctx.member.name, icon: ctx.member.avatar },
        text: 'Just finished building the new community arena — come check it out!',
        footer: `#${src.name}`,
      }],
      buttons: [{ label: 'Jump to message', link: true }],
      footnote: notes.length ? notes.join(' · ') : null,
    });
  },
};

// ---- Scheduled announcements ----------------------------------------------------------------

function toLocalDateTimeInput(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDateTimeInput(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, y, m, d, hr, min] = match.map(Number);
  const ts = new Date(y, m - 1, d, hr, min, 0, 0).getTime();
  return Number.isFinite(ts) ? ts : null;
}

function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function blankScheduleForm(ctx) {
  const defaultChannel = ctx.data.channels.find((c) => c.kind === 'text' || c.kind === 'announcement')?.id ?? '';
  return {
    mode: 'create',
    id: null,
    name: '',
    channel_id: defaultChannel,
    content: '',
    embedTitle: '',
    schedule_type: 'daily',
    run_at_local: toLocalDateTimeInput(Date.now() + 3_600_000),
    interval_minutes: 60,
    time_of_day: '09:00',
    days_of_week: [1],
    timezone: browserTimeZone(),
    enabled: true,
    busy: false,
    error: null,
  };
}

function formFromSchedule(s) {
  return {
    mode: 'edit',
    id: s.id,
    name: s.name ?? '',
    channel_id: s.channel_id ?? '',
    content: s.content ?? '',
    embedTitle: s.embed?.title ?? '',
    schedule_type: s.schedule_type ?? 'daily',
    run_at_local: toLocalDateTimeInput(s.run_at || (Date.now() + 3_600_000)),
    interval_minutes: s.interval_minutes || 60,
    time_of_day: s.time_of_day || '09:00',
    days_of_week: Array.isArray(s.days_of_week) && s.days_of_week.length ? [...s.days_of_week] : [1],
    timezone: s.timezone || 'UTC',
    enabled: Boolean(s.enabled),
    busy: false,
    error: null,
  };
}

function formatCadence(s) {
  if (s.schedule_type === 'once') {
    return s.run_at ? `Once · ${new Date(s.run_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'Once';
  }
  if (s.schedule_type === 'interval') {
    const m = s.interval_minutes;
    if (m % 1440 === 0) return `Every ${m / 1440}d`;
    if (m % 60 === 0) return `Every ${m / 60}h`;
    return `Every ${m}m`;
  }
  if (s.schedule_type === 'daily') {
    return `Daily at ${s.time_of_day || '00:00'} ${s.timezone || 'UTC'}`;
  }
  if (s.schedule_type === 'weekly') {
    const days = (s.days_of_week ?? []).map((d) => DAY_LABELS[d]).filter(Boolean).join(', ') || 'Weekly';
    return `${days} at ${s.time_of_day || '00:00'} ${s.timezone || 'UTC'}`;
  }
  return s.schedule_type;
}

function schedulePreviewNode(ctx, form) {
  const vars = { server: ctx.vars.server, count: ctx.vars.count };
  const textContent = form.content.trim() ? fill(form.content, vars) : '';
  const title = form.embedTitle.trim() ? fill(form.embedTitle.trim(), vars) : '';
  if (!textContent && !title) return dcEmpty('calendar-clock', 'Write a message or an embed title to preview it here.');
  const at = where(ctx, form.channel_id, 'Pick a channel');
  if (title) {
    return bot(ctx, {
      where: at,
      embeds: [{ color: ctx.color('primary'), title, text: textContent || undefined }],
    });
  }
  return bot(ctx, { where: at, content: textContent });
}

function buildSchedulePayload(form) {
  const payload = {
    name: form.name.trim(),
    channel_id: form.channel_id || null,
    content: form.content,
    embed: form.embedTitle.trim() ? { title: form.embedTitle.trim() } : null,
    schedule_type: form.schedule_type,
    enabled: Boolean(form.enabled),
  };
  if (form.schedule_type === 'once') {
    payload.run_at = fromLocalDateTimeInput(form.run_at_local);
  } else if (form.schedule_type === 'interval') {
    payload.interval_minutes = Number(form.interval_minutes);
  } else if (form.schedule_type === 'daily') {
    payload.time_of_day = form.time_of_day;
    payload.timezone = form.timezone.trim() || 'UTC';
  } else if (form.schedule_type === 'weekly') {
    payload.time_of_day = form.time_of_day;
    payload.days_of_week = [...form.days_of_week].sort((a, b) => a - b);
    payload.timezone = form.timezone.trim() || 'UTC';
  }
  return payload;
}

function channelSelectNode(id, value, options, onChange) {
  const renderOpts = (list) => list.map((o) => (o.options
    ? h('optgroup', { label: o.group }, renderOpts(o.options))
    : h('option', { value: o.value ?? '', disabled: o.disabled }, o.label)));
  const flat = options.flatMap((o) => o.options ?? [o]);
  const known = !value || flat.some((o) => o.value === value);
  const el = h('select', { class: 'select', id, required: true, onchange: (e) => onChange(e.target.value) },
    h('option', { value: '' }, 'Pick a channel'),
    !known && h('option', { value }, `Missing (${value})`),
    renderOpts(options));
  el.value = value ?? '';
  return el;
}

function renderScheduleEditor(ctx, ui) {
  const form = ui.scheduleForm;
  const previewStage = h('div', { class: 'stage-body' });
  const paintPreview = () => previewStage.replaceChildren(discord(schedulePreviewNode(ctx, form)));
  paintPreview();

  const contentInput = h('textarea', {
    class: 'input',
    id: 'sched-content',
    rows: 4,
    maxlength: 2000,
    value: form.content,
    placeholder: 'Hey everyone in {server}! Weekly event starts in 10 minutes.',
    oninput: (e) => {
      form.content = e.target.value;
      paintPreview();
    },
  });

  const insertToken = (token) => {
    contentInput.setRangeText(`{${token}}`, contentInput.selectionStart ?? contentInput.value.length, contentInput.selectionEnd ?? contentInput.value.length, 'end');
    contentInput.dispatchEvent(new Event('input'));
    contentInput.focus();
  };

  const tzListId = 'sched-tz-list';
  const tzInput = h('input', {
    class: 'input mono',
    id: 'sched-tz',
    list: tzListId,
    maxlength: 64,
    value: form.timezone,
    placeholder: 'UTC',
    autocomplete: 'off',
    oninput: (e) => { form.timezone = e.target.value; },
  });

  const tzField = field({
    id: 'sched-tz',
    label: 'Timezone',
    hint: 'IANA timezone name such as UTC, America/New_York, or Europe/London.',
    stacked: true,
    control: [
      h('div', { class: 'webhook-row' },
        tzInput,
        button('Use mine', {
          kind: 'ghost',
          small: true,
          onclick: () => {
            form.timezone = browserTimeZone();
            tzInput.value = form.timezone;
          },
        })),
      h('datalist', { id: tzListId }, COMMON_TIMEZONES.map((tz) => h('option', { value: tz }))),
    ],
  });

  const timeField = field({
    id: 'sched-time',
    label: 'Time of day',
    hint: '24-hour clock in the chosen timezone.',
    control: h('input', {
      type: 'time',
      class: 'input mono',
      id: 'sched-time',
      required: true,
      value: form.time_of_day,
      oninput: (e) => { form.time_of_day = e.target.value; },
    }),
  });

  const timingControls = [];
  if (form.schedule_type === 'once') {
    timingControls.push(field({
      id: 'sched-run-at',
      label: 'Date and time',
      hint: 'Entered in your browser’s local time.',
      control: h('input', {
        type: 'datetime-local',
        class: 'input mono',
        id: 'sched-run-at',
        required: true,
        value: form.run_at_local,
        oninput: (e) => { form.run_at_local = e.target.value; },
      }),
    }));
  } else if (form.schedule_type === 'interval') {
    timingControls.push(field({
      id: 'sched-interval',
      label: 'Repeat every',
      hint: 'Between 5 minutes and 43,200 minutes (30 days).',
      control: h('div', { class: 'with-unit' },
        h('input', {
          type: 'number',
          class: 'input input-number mono',
          id: 'sched-interval',
          min: 5,
          max: 43200,
          step: 1,
          required: true,
          value: form.interval_minutes,
          oninput: (e) => { form.interval_minutes = e.target.valueAsNumber; },
        }),
        h('span', { class: 'unit' }, 'minutes')),
    }));
  } else if (form.schedule_type === 'daily') {
    timingControls.push(timeField, tzField);
  } else if (form.schedule_type === 'weekly') {
    timingControls.push(
      field({
        id: 'sched-days',
        label: 'Days of the week',
        hint: 'Pick one or more days to post.',
        stacked: true,
        group: true,
        control: h('div', { class: 'checks', role: 'group', 'aria-labelledby': 'sched-days-label' },
          DAY_LABELS.map((day, idx) => h('label', { class: 'check' },
            h('input', {
              type: 'checkbox',
              id: `sched-day-${idx}`,
              checked: form.days_of_week.includes(idx),
              onchange: (e) => {
                const next = new Set(form.days_of_week);
                if (e.target.checked) next.add(idx);
                else next.delete(idx);
                form.days_of_week = [...next].sort((a, b) => a - b);
              },
            }),
            h('span', null, day)))),
      }),
      timeField,
      tzField,
    );
  }

  const submit = async (e) => {
    e.preventDefault();
    if (form.busy) return;
    form.busy = true;
    form.error = null;
    ctx.refresh();
    try {
      const payload = buildSchedulePayload(form);
      if (form.mode === 'edit') {
        const res = await guildRequest(ctx, `/schedules/${form.id}`, { method: 'PATCH', body: payload });
        const saved = res?.schedule ?? res;
        ui.schedules = (ui.schedules ?? []).map((item) => (item.id === saved.id ? saved : item));
        ctx.toast(`Updated "${saved.name}".`, 'success');
      } else {
        const res = await guildRequest(ctx, '/schedules', { method: 'POST', body: payload });
        const created = res?.schedule ?? res;
        ui.schedules = [...(ui.schedules ?? []), created];
        ctx.toast(`Scheduled "${created.name}".`, 'success');
      }
      ui.scheduleForm = null;
      ctx.refresh();
    } catch (error) {
      form.busy = false;
      form.error = error.message;
      ctx.refresh();
    }
  };

  const formNode = h('form', { class: 'form', onsubmit: submit },
    form.error && alert('error', 'triangle-alert', form.error),
    group(form.mode === 'edit' ? `Edit “${form.name || 'announcement'}”` : 'New announcement', null,
      field({
        id: 'sched-name',
        label: 'Name',
        hint: 'Internal label shown in this list.',
        control: h('input', {
          class: 'input',
          id: 'sched-name',
          maxlength: 80,
          required: true,
          placeholder: 'Weekly recap',
          value: form.name,
          oninput: (e) => { form.name = e.target.value; },
        }),
      }),
      field({
        id: 'sched-channel',
        label: 'Channel',
        control: channelSelectNode('sched-channel', form.channel_id, channelOptions(ctx.data), (val) => {
          form.channel_id = val;
          paintPreview();
        }),
      }),
      field({
        id: 'sched-content',
        label: 'Message',
        hint: 'Placeholders are replaced when the announcement sends.',
        stacked: true,
        control: [
          contentInput,
          h('div', { class: 'tokens', role: 'group', 'aria-label': 'Insert a placeholder' },
            SCHEDULE_TOKENS.map((tok) => h('button', {
              type: 'button',
              class: 'token',
              title: tok === 'server' ? 'The server name' : 'The member count',
              onclick: () => insertToken(tok),
            }, `{${tok}}`))),
        ],
      }),
      field({
        id: 'sched-embed-title',
        label: 'Embed title (optional)',
        hint: 'Leave empty to post plain text. Set a title to wrap the message in an embed.',
        control: h('input', {
          class: 'input',
          id: 'sched-embed-title',
          maxlength: 256,
          placeholder: 'Optional heading',
          value: form.embedTitle,
          oninput: (e) => {
            form.embedTitle = e.target.value;
            paintPreview();
          },
        }),
      })),
    group('Timing', null,
      field({
        id: 'sched-type',
        label: 'Schedule type',
        group: true,
        control: h('div', { class: 'segmented', role: 'radiogroup', 'aria-labelledby': 'sched-type-label' },
          [['once', 'Once'], ['interval', 'Interval'], ['daily', 'Daily'], ['weekly', 'Weekly']].map(([v, label]) =>
            h('label', { class: 'seg' },
              h('input', {
                type: 'radio',
                name: 'sched-type',
                id: `sched-type-${v}`,
                value: v,
                checked: form.schedule_type === v,
                onchange: () => {
                  form.schedule_type = v;
                  ctx.refresh({ focus: `sched-type-${v}` });
                },
              }),
              h('span', null, label)))),
      }),
      ...timingControls,
      field({
        id: 'sched-enabled',
        label: 'Enabled',
        hint: 'Paused announcements stay saved and can still be sent manually.',
        control: h('input', {
          type: 'checkbox',
          role: 'switch',
          class: 'switch',
          id: 'sched-enabled',
          checked: form.enabled,
          onchange: (e) => { form.enabled = e.target.checked; },
        }),
      })),
    h('div', { class: 'action-row' },
      button(form.busy ? 'Saving…' : form.mode === 'edit' ? 'Save announcement' : 'Create announcement', {
        type: 'submit',
        kind: 'primary',
        icon: 'check',
        disabled: form.busy,
      }),
      button('Cancel', {
        kind: 'ghost',
        disabled: form.busy,
        onclick: () => {
          ui.scheduleForm = null;
          ctx.refresh();
        },
      })));

  return h('div', { class: 'page-grid schedule-form-wrap' },
    formNode,
    h('aside', { class: 'stage', 'aria-label': 'Preview' },
      h('div', { class: 'stage-head' }, h('h2', { class: 'pixel' }, 'In Discord'), h('p', { class: 'stage-sub' }, 'Preview of this announcement')),
      previewStage));
}

export const schedulesPage = {
  key: 'schedules',
  module: 'schedules',
  label: 'Schedules',
  icon: 'calendar-clock',
  group: 'Tools',
  intro: 'Post one-time or recurring announcements automatically in any channel.',
  render(ctx) {
    const ui = ctx.ui;
    const load = async () => {
      ui.schedulesState = 'loading';
      ui.schedulesError = null;
      ctx.refresh();
      try {
        const res = await guildRequest(ctx, '/schedules');
        ui.schedules = Array.isArray(res) ? res : (res?.schedules ?? []);
        ui.schedulesState = 'ready';
      } catch (error) {
        ui.schedulesError = error.message;
        ui.schedulesState = 'error';
      }
      ctx.refresh();
    };

    if (!ui.schedulesState) {
      ui.schedulesState = 'loading';
      guildRequest(ctx, '/schedules').then(
        (res) => {
          ui.schedules = Array.isArray(res) ? res : (res?.schedules ?? []);
          ui.schedulesState = 'ready';
          ctx.refresh();
        },
        (error) => {
          ui.schedulesError = error.message;
          ui.schedulesState = 'error';
          ctx.refresh();
        },
      );
    }

    const toggleEnabled = async (item, enabled) => {
      ui.scheduleBusyId = item.id;
      ctx.refresh();
      try {
        const res = await guildRequest(ctx, `/schedules/${item.id}`, { method: 'PATCH', body: { enabled } });
        const saved = res?.schedule ?? res;
        ui.schedules = ui.schedules.map((s) => (s.id === saved.id ? saved : s));
        ctx.toast(saved.enabled ? `Enabled "${saved.name}".` : `Paused "${saved.name}".`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        ui.scheduleBusyId = null;
        ctx.refresh();
      }
    };

    const sendNow = async (item) => {
      ui.scheduleBusyId = item.id;
      ctx.refresh();
      try {
        const res = await guildRequest(ctx, `/schedules/${item.id}/send`, { method: 'POST', body: {} });
        const saved = res?.schedule ?? (res?.id ? res : null);
        if (saved) ui.schedules = ui.schedules.map((s) => (s.id === saved.id ? saved : s));
        ctx.toast(`Sent "${item.name}" to #${ctx.channel(item.channel_id) ?? 'channel'}.`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        ui.scheduleBusyId = null;
        ctx.refresh();
      }
    };

    const remove = async (item) => {
      if (!confirm(`Delete the scheduled announcement "${item.name}"?`)) return;
      ui.scheduleBusyId = item.id;
      ctx.refresh();
      try {
        await guildRequest(ctx, `/schedules/${item.id}`, { method: 'DELETE' });
        ui.schedules = ui.schedules.filter((s) => s.id !== item.id);
        if (ui.scheduleForm?.id === item.id) ui.scheduleForm = null;
        ctx.toast(`Deleted "${item.name}".`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        ui.scheduleBusyId = null;
        ctx.refresh();
      }
    };

    const nodes = [moduleOff(ctx, 'schedules')];

    if (ui.schedulesState === 'loading') {
      nodes.push(h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), 'Loading schedules…'));
      return nodes;
    }

    if (ui.schedulesState === 'error') {
      nodes.push(
        alert('error', 'triangle-alert', ui.schedulesError),
        h('div', { class: 'action-row' }, button('Try again', { icon: 'refresh-cw', onclick: load })),
      );
      return nodes;
    }

    const list = ui.schedules ?? [];

    if (ui.scheduleForm) {
      nodes.push(renderScheduleEditor(ctx, ui));
    }

    nodes.push(
      h('div', { class: 'schedule-head' },
        h('p', { class: 'field-hint' }, `${list.length} of 25 scheduled announcements`),
        button('New announcement', {
          kind: 'primary',
          icon: 'plus',
          disabled: list.length >= 25 || Boolean(ui.scheduleForm),
          onclick: () => {
            ui.scheduleForm = blankScheduleForm(ctx);
            ctx.refresh({ focus: 'sched-name' });
          },
        })),
    );

    if (!list.length) {
      nodes.push(h('p', { class: 'empty' }, 'No scheduled announcements yet. Click "New announcement" to set one up.'));
      return nodes;
    }

    nodes.push(
      group(null, null,
        list.map((s) => {
          const busy = ui.scheduleBusyId === s.id;
          const chName = ctx.channel(s.channel_id);
          const snippet = [s.embed?.title, s.content].filter(Boolean).join(' — ');
          return h('div', { class: 'schedule-row' },
            h('div', { class: 'schedule-info' },
              h('div', { class: 'schedule-title' },
                h('strong', null, s.name),
                h('span', { class: `badge ${s.enabled ? 'badge-success' : 'badge-muted'}` }, s.enabled ? 'Active' : 'Paused'),
                h('span', { class: 'badge badge-muted' }, formatCadence(s))),
              snippet && h('p', { class: 'schedule-snippet muted' }, snippet),
              h('p', { class: 'schedule-meta field-hint' },
                h('span', { class: 'mono' }, chName ? `#${chName}` : 'Missing channel'),
                ' · ',
                s.next_run_at
                  ? h('span', { title: new Date(s.next_run_at).toLocaleString() }, `Next ${ago(s.next_run_at)}`)
                  : h('span', null, s.schedule_type === 'once' && s.last_run_at ? 'Completed' : 'Not scheduled'),
                s.last_run_at && [
                  ' · ',
                  h('span', { title: new Date(s.last_run_at).toLocaleString() }, `Last sent ${ago(s.last_run_at)}`),
                ])),
            h('div', { class: 'schedule-actions' },
              h('input', {
                type: 'checkbox',
                role: 'switch',
                class: 'switch',
                checked: Boolean(s.enabled),
                disabled: busy,
                'aria-label': `Toggle ${s.name}`,
                onchange: (e) => toggleEnabled(s, e.target.checked),
              }),
              button('Send now', { kind: 'secondary', icon: 'megaphone', small: true, disabled: busy, onclick: () => sendNow(s) }),
              button('Edit', {
                kind: 'ghost',
                icon: 'pencil',
                small: true,
                disabled: busy,
                onclick: () => {
                  ui.scheduleForm = formFromSchedule(s);
                  ctx.refresh({ focus: 'sched-name' });
                },
              }),
              button(null, { kind: 'ghost', icon: 'trash-2', small: true, disabled: busy, aria: `Delete ${s.name}`, onclick: () => remove(s) })));
        })),
    );

    return nodes;
  },
};

// ---- Custom slash commands ------------------------------------------------------------------

export const customCommandsPage = {
  key: 'customcommands',
  module: 'customcommands',
  label: 'Custom commands',
  icon: 'code',
  group: 'Community',
  intro: 'Create custom native slash commands for this server. Commands sync automatically when you save.',
  form(ctx) {
    const commands = ctx.get('customcommands.commands');
    const roles = roleOptions(ctx.data);
    return [
      moduleOff(ctx, 'customcommands'),
      ...commands.map((cmd, i) => {
        const base = `customcommands.commands.${i}`;
        const slug = cmd.name.trim().toLowerCase();
        return group(slug ? `/${slug}` : `Command ${i + 1}`, null,
          text(ctx, `${base}.name`, 'Command name', '1–32 lowercase letters, numbers, hyphens or underscores (without the slash).', {
            max: 32, required: true, mono: true, pattern: '[a-zA-Z0-9_-]{1,32}', placeholder: 'faq',
          }),
          text(ctx, `${base}.description`, 'Description', 'Shown beside the command in Discord’s slash menu.', {
            max: 100, required: true, placeholder: 'Show frequently asked questions',
          }),
          text(ctx, `${base}.response`, 'Response', 'Placeholders are filled in for the member who runs the command.', {
            multiline: true, rows: 3, max: 2000, required: true, tokens: [...MEMBER_TOKENS, 'channel'],
          }),
          toggle(ctx, `${base}.embed`, 'Send as an embed', 'Wraps the response in a themed embed.', { refresh: true }),
          cmd.embed && text(ctx, `${base}.embedTitle`, 'Embed title', 'Optional heading at the top of the embed.', {
            max: 256, placeholder: 'Frequently Asked Questions',
          }),
          toggle(ctx, `${base}.ephemeral`, 'Only visible to the user', 'Sends an ephemeral reply that only the caller can see.'),
          multi(ctx, `${base}.allowedRoles`, 'Allowed roles', 'Leave empty so anyone can run it. Members with Manage Server can always run it.', roles, { max: 10 }),
          count(ctx, `${base}.cooldown`, 'Cooldown', 'Seconds a member must wait before using this command again. 0 turns it off.', {
            min: 0, max: 3600, unit: 'seconds',
          }),
          h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
            button('Delete command', {
              kind: 'ghost',
              icon: 'trash-2',
              onclick: () => ctx.set('customcommands.commands', commands.filter((_, k) => k !== i), { refresh: true }),
            }))));
      }),
      h('div', { class: 'action-row' },
        button('Add a command', {
          icon: 'plus',
          disabled: commands.length >= 25,
          onclick: () => ctx.set('customcommands.commands', [
            ...commands,
            { name: '', description: 'Custom command', response: '', embed: false, embedTitle: '', ephemeral: false, allowedRoles: [], cooldown: 0 },
          ], { refresh: true, focus: fid(`customcommands.commands.${commands.length}.name`) }),
        }),
        h('p', { class: 'field-hint' }, commands.length === 0 ? 'No custom commands yet.' : `${commands.length} of 25 custom commands`)),
    ];
  },
  preview(ctx) {
    const commands = ctx.get('customcommands.commands').filter((c) => c.name.trim() || c.response.trim());
    if (!commands.length) return dcEmpty('code', 'Add a custom command to preview it here.');
    const src = sampleChannel(ctx);
    const vars = { ...ctx.vars, channel: `<#${src.id}>` };
    return commands.slice(0, 3).map((cmd) => {
      const slug = cmd.name.trim().toLowerCase() || 'command';
      const body = cmd.response.trim() ? fill(cmd.response, vars) : '…';
      const notes = [];
      if (cmd.ephemeral) notes.push('Only visible to you');
      if (cmd.cooldown > 0) notes.push(`${cmd.cooldown}s cooldown`);
      if (cmd.allowedRoles.length > 0) notes.push(`Restricted to ${cmd.allowedRoles.length} role${cmd.allowedRoles.length === 1 ? '' : 's'}`);
      const payload = cmd.embed
        ? { embeds: [{ color: ctx.color('primary'), title: cmd.embedTitle.trim() ? fill(cmd.embedTitle.trim(), vars) : undefined, text: body }] }
        : { content: body };
      return bot(ctx, {
        where: { icon: 'code', text: `${ctx.member.name} used /${slug}` },
        ...payload,
        footnote: notes.length ? notes.join(' · ') : null,
      });
    });
  },
};
