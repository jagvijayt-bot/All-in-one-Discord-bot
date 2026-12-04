// Dashboard pages for Auto threads and Event announcements.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, no inline scripts or styles.
import { alert, button, channelOptions, count, dcEmpty, fid, fill, group, h, message, roleOptions, segmented, select, text, toggle } from '/ui.js';

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const member = (ctx, props) => message({ author: ctx.member, names: ctx.names, ...props });
const where = (ctx, channelId, missing) => (channelId ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` } : { icon: 'triangle-alert', text: missing });

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  return alert('warn', 'power', `${ctx.me.modules[key].label} is off in this server. Switch it on next to the page title to use it.`);
}

// ---- Auto threads ---------------------------------------------------------------------------

const ARCHIVE = [['60', '1 hour'], ['1440', '1 day'], ['4320', '3 days'], ['10080', '1 week']];
const SAMPLE_POST = 'Here is the drawing I finished this week!';

// Mirrors threadName() in src/features/autothreads.js.
const threadName = (ctx, template) => fill(template, { ...ctx.vars, user: ctx.member.name, message: SAMPLE_POST.slice(0, 50) })
  .replace(/\s+/g, ' ').replace(/[\s:–-]+$/, '').trim().slice(0, 100) || 'Thread';

export const autothreadsPage = {
  key: 'autothreads', module: 'autothreads', label: 'Auto threads', icon: 'messages-square', group: 'Community',
  intro: 'Every message in these channels gets its own thread, so the replies stay together. Good for showcase, feedback or help channels.',
  form(ctx) {
    const rules = ctx.get('autothreads.channels');
    return [moduleOff(ctx, 'autothreads'),
      ...rules.map((rule, i) => {
        const base = `autothreads.channels.${i}`;
        return group(rule.channel ? `#${ctx.channel(rule.channel) ?? 'deleted-channel'}` : `Channel ${i + 1}`, null,
          select(ctx, `${base}.channel`, 'Channel', null, channelOptions(ctx.data, ['text', 'announcement']), { none: 'Pick a channel', refresh: true }),
          text(ctx, `${base}.name`, 'Thread name', '{message} is the start of the post, without mentions.', { max: 100, required: true, tokens: ['user', 'user.name', 'message'] }),
          segmented(ctx, `${base}.archive`, 'Hide quiet threads after', null, ARCHIVE),
          text(ctx, `${base}.message`, 'First message in the thread', 'Optional. The bot posts it in each new thread.', { multiline: true, rows: 2, max: 2000, tokens: ['user', 'user.name', 'server'] }),
          h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
            button('Remove channel', { kind: 'ghost', icon: 'trash-2', onclick: () => ctx.set('autothreads.channels', rules.filter((_, k) => k !== i), { refresh: true }) }))));
      }),
      h('div', { class: 'action-row' },
        button('Add a channel', { icon: 'plus', disabled: rules.length >= 20, onclick: () => ctx.set('autothreads.channels', [...rules, { channel: null, name: '{user.name}: {message}', archive: '1440', message: '' }], { refresh: true, focus: fid(`autothreads.channels.${rules.length}.channel`) }) }),
        rules.length === 0 && h('p', { class: 'field-hint' }, 'No channels yet.')),
    ];
  },
  preview(ctx) {
    const rule = ctx.get('autothreads.channels').find((r) => r.channel);
    if (!rule) return dcEmpty('messages-square', 'Add a channel to see a thread here.');
    const name = threadName(ctx, rule.name);
    const first = rule.message.trim();
    return [
      member(ctx, { where: where(ctx, rule.channel), content: SAMPLE_POST, thread: { name, meta: first ? '1 message' : 'No replies yet' } }),
      first && bot(ctx, { where: { icon: 'messages-square', text: name }, content: fill(first, ctx.vars), footnote: 'Inside the new thread' }),
    ];
  },
};

// ---- Event announcements --------------------------------------------------------------------

const EVENT_TOKENS = ['event', 'time'];

export const eventsPage = {
  key: 'events', module: 'events', label: 'Event announcements', icon: 'calendar', group: 'Community',
  intro: 'Posts about the events in Server Settings › Events: when one is created, shortly before it starts, and when it starts.',
  form(ctx) {
    const ev = ctx.get('events');
    return [moduleOff(ctx, 'events'),
      group(null, null,
        select(ctx, 'events.channel', 'Channel', null, channelOptions(ctx.data, ['text', 'announcement']), { none: 'Off', refresh: true }),
        select(ctx, 'events.role', 'Role to ping', 'Leave it empty to ping no one.', roleOptions(ctx.data), { none: 'No ping' })),
      group('When to post', '{event} is the event name, {time} when it starts, like "in 2 days".',
        toggle(ctx, 'events.onCreate', 'When an event is created', null, { refresh: true }),
        ev.onCreate && text(ctx, 'events.createText', 'New event message', null, { max: 500, required: true, tokens: EVENT_TOKENS }),
        count(ctx, 'events.remindMinutes', 'Reminder before it starts', '0 turns the reminder off.', { min: 0, max: 1440, unit: 'minutes' }),
        text(ctx, 'events.remindText', 'Reminder message', null, { max: 500, required: true, tokens: EVENT_TOKENS }),
        toggle(ctx, 'events.onStart', 'When it starts', null, { refresh: true }),
        ev.onStart && text(ctx, 'events.startText', 'Start message', null, { max: 500, required: true, tokens: EVENT_TOKENS })),
    ];
  },
  preview(ctx) {
    const ev = ctx.get('events');
    if (!ev.channel) return dcEmpty('calendar', 'Pick a channel to see the announcements here.');
    const ping = ev.role ? `<@&${ev.role}> ` : '';
    const card = (when) => ({
      color: ctx.color('primary'),
      title: `${ctx.e('reminder')} Movie night`,
      text: 'We watch a film together in the cinema channel. Bring snacks.',
      fields: [{ name: 'When', value: `Friday at 8:00 PM · ${when}` }, { name: 'Where', value: '#cinema' }],
    });
    const post = (template, when, footnote, first) => bot(ctx, {
      where: first ? where(ctx, ev.channel) : null,
      content: ping + fill(template, { event: 'Movie night', time: when }),
      embeds: [card(when)],
      footnote,
    });
    const posts = [
      ev.onCreate && ['createText', 'in 3 days', 'When the event is created'],
      ev.remindMinutes > 0 && ['remindText', `in ${ev.remindMinutes} minutes`, `${ev.remindMinutes} minutes before it starts`],
      ev.onStart && ['startText', 'now', 'When it starts'],
    ].filter(Boolean);
    if (!posts.length) return dcEmpty('calendar', 'Turn on at least one kind of post.');
    return posts.map(([key, when, footnote], i) => post(ev[key], when, footnote, i === 0));
  },
};
