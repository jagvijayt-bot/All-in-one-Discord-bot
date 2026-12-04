// First-run checklist on the Overview page: pick or create the channels the bot should use, then
// switch its modules on. Everything below edits the normal settings draft, so the Save changes bar
// at the bottom saves it through the same API as every other page.
import { button, channelOptions, h, icon, toggle } from '/ui.js';

const ticketPanel = (channel) => ({
  channel,
  title: 'Need help?',
  description: 'Pick a category below to open a private ticket with our team.',
  style: 'buttons',
  messageId: null,
  types: [],
});

const STEPS = [
  {
    key: 'welcome',
    module: 'welcome',
    title: 'Welcome new members',
    icon: 'hand',
    channelName: 'welcome',
    hint: 'A channel for welcome and goodbye messages. It can hold a PNG welcome card too.',
    doneText: 'New members are greeted in this channel.',
    toggleHint: 'Greets new members, gives join roles and says goodbye.',
    path: 'welcome.channel',
  },
  {
    key: 'logging',
    module: 'logging',
    title: 'Keep a log',
    icon: 'scroll-text',
    channelName: 'mod-log',
    hint: 'A staff-only channel for deleted messages, joins, leaves and moderation cases.',
    doneText: 'The bot records server events in this channel.',
    toggleHint: 'Posts deleted and edited messages, joins and moderation actions.',
    path: 'logging.channel',
  },
  {
    key: 'tickets',
    module: 'tickets',
    title: 'Open a ticket channel',
    icon: 'ticket',
    channelName: 'tickets',
    hint: 'A channel where members open a private ticket. After saving, post the panel from the Tickets page.',
    doneText: 'The ticket panel has a home. Post it from the Tickets page.',
    toggleHint: 'Private support tickets with categories, claim controls and transcripts.',
    current: (ctx) => ctx.get('tickets.panels.0.channel') ?? null,
    setChannel(ctx, id) {
      const panels = ctx.get('tickets.panels');
      const next = panels.length
        ? panels.map((panel, i) => (i === 0 ? { ...panel, channel: id } : panel))
        : [ticketPanel(id)];
      ctx.set('tickets.panels', next, { refresh: true, focus: 'setup-tickets' });
    },
  },
];

const currentChannel = (ctx, step) => step.current?.(ctx) ?? (step.path ? ctx.get(step.path) : null);
const channelNameOf = (ctx, id) => ctx.data?.channels.find((c) => c.id === id)?.name ?? null;

async function dismiss(ctx) {
  if (ctx.dirty()) {
    ctx.toast('Save or reset your changes first, then dismiss the setup steps.', 'info');
    return;
  }
  try {
    const res = await ctx.patch('/settings', { setup: { dismissed: true } });
    ctx.applySaved(res.settings);
    ctx.toast('Setup steps hidden. Everything stays available on the pages in the sidebar.', 'success');
  } catch (error) {
    ctx.toast(error.message, 'error');
  }
}

function picker(ctx, step) {
  const value = currentChannel(ctx, step);
  const options = channelOptions(ctx.data);
  const el = h('select', {
    class: 'select setup-select',
    id: `setup-${step.key}`,
    'aria-label': `${step.title} channel`,
    onchange: (e) => {
      if (e.target.value === '__new') {
        ctx.ui[`new-${step.key}`] = true;
        ctx.refresh({ focus: `setup-name-${step.key}` });
        return;
      }
      ctx.ui[`new-${step.key}`] = false;
      if (!e.target.value) return;
      if (step.setChannel) step.setChannel(ctx, e.target.value);
      else ctx.set(step.path, e.target.value, { refresh: true, focus: `setup-${step.key}` });
    },
  },
  h('option', { value: '' }, 'Pick a channel'),
  ...options.map((group) => h('optgroup', { label: group.group }, group.options.map((option) => h('option', { value: option.value }, option.label)))),
  h('option', { value: '__new' }, 'Create a new channel…'));
  el.value = value ?? '';
  return el;
}

async function create(ctx, step, event) {
  const target = event.currentTarget;
  const input = document.getElementById(`setup-name-${step.key}`);
  const name = (input?.value.trim() || step.channelName).slice(0, 100);
  target.disabled = true;
  try {
    const res = await ctx.post('/channels', { name });
    ctx.data.channels = res.channels;
    ctx.ui[`new-${step.key}`] = false;
    delete ctx.ui[`name-${step.key}`];
    if (step.setChannel) step.setChannel(ctx, res.channel.id);
    else ctx.set(step.path, res.channel.id, { refresh: true, focus: `setup-${step.key}` });
    ctx.toast(`Created #${res.channel.name}. Save your changes to use it.`, 'success');
  } catch (error) {
    target.disabled = false;
    ctx.toast(error.message, 'error');
  }
}

function stepRow(ctx, step) {
  const channelId = currentChannel(ctx, step);
  const on = Boolean(ctx.get(`modules.${step.module}`));
  const ready = Boolean(channelId) && on;
  const creating = Boolean(ctx.ui[`new-${step.key}`]);
  return h('article', { class: `setup-step${ready ? ' is-done' : ''}` },
    h('div', { class: 'setup-step-head' },
      h('span', { class: 'setup-step-icon' }, icon(step.icon)),
      h('div', { class: 'setup-step-text' },
        h('h3', null, step.title),
        h('p', { class: 'field-hint' }, ready ? step.doneText : step.hint)),
      h('span', { class: `badge ${ready ? 'badge-success' : 'badge-muted'}` }, ready ? 'Ready' : 'To do')),
    h('div', { class: 'setup-step-body' },
      picker(ctx, step),
      h('p', { class: 'field-hint setup-using' }, channelId ? `Using #${channelNameOf(ctx, channelId) ?? 'deleted-channel'}` : 'No channel picked yet.'),
      creating && h('div', { class: 'setup-new' },
        h('input', {
          class: 'input',
          id: `setup-name-${step.key}`,
          value: ctx.ui[`name-${step.key}`] ?? step.channelName,
          maxlength: 100,
          placeholder: step.channelName,
          'aria-label': `New ${step.title} channel name`,
          oninput: (e) => { ctx.ui[`name-${step.key}`] = e.target.value; },
        }),
        button('Create channel', { kind: 'secondary', small: true, icon: 'plus', onclick: (e) => create(ctx, step, e) })),
      toggle(ctx, `modules.${step.module}`, `Turn on ${ctx.me.modules[step.module].label}`, step.toggleHint)));
}

// The checklist itself, or null once it is dismissed.
export function setupWizard(ctx) {
  if (ctx.get('setup.dismissed')) return null;
  const done = STEPS.filter((step) => Boolean(currentChannel(ctx, step)) && ctx.get(`modules.${step.module}`)).length;
  const complete = done === STEPS.length;
  return h('section', { class: 'setup-card', 'aria-labelledby': 'setup-title' },
    h('header', { class: 'setup-head' },
      h('div', null,
        h('h2', { class: 'pixel', id: 'setup-title' }, complete ? 'Setup complete' : 'Finish setting up'),
        h('p', { class: 'group-intro' }, complete
          ? 'Every step is ready. Dismiss this card when you are done.'
          : `${done} of ${STEPS.length} ready. Pick a channel or create one, turn the module on, then save at the bottom.`)),
      h('div', { class: 'setup-head-actions' },
        h('span', { class: 'badge badge-muted mono' }, `${done}/${STEPS.length}`),
        button('Dismiss', { kind: 'ghost', small: true, icon: 'x', onclick: () => dismiss(ctx) }))),
    h('div', { class: 'setup-steps' }, STEPS.map((step) => stepRow(ctx, step))));
}
