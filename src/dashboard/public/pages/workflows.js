// Dashboard page for Workflows: a list of "when this happens, if these conditions hold, do these
// actions" rules. Conditions and actions can be dragged, or moved with the arrow buttons.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, no inline scripts or styles.
import { alert, button, channelOptions, count, dcEmpty, emoji, field, fid, fill, group, h, icon, message, pickEmoji, roleOptions, segmented, select, text, toggle } from '/ui.js';

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const member = (ctx, props) => message({ author: ctx.member, names: ctx.names, ...props });
const where = (ctx, channelId, missing) => (channelId ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` } : { icon: 'triangle-alert', text: missing });

const TRIGGERS = [['message', 'A message is sent'], ['join', 'A member joins'], ['reaction', 'A reaction is added'], ['schedule', 'On a schedule']];
const TRIGGER_SHORT = { message: 'a message is sent', join: 'a member joins', reaction: 'a reaction is added', schedule: 'the timer fires' };
const TRIGGER_NOTE = {
  message: 'Every new message is checked. Leave the channel empty to watch every channel.',
  join: 'Runs once for each member who joins. Bots are ignored.',
  reaction: 'Runs when someone adds a reaction. Leave the message and emoji empty for every reaction.',
  schedule: 'Runs on a timer, with nobody attached. Only "post a message" works here.',
};
const CONDITIONS = [
  ['hasRole', 'They have a role'],
  ['lacksRole', "They don't have a role"],
  ['channel', 'It is in a channel'],
  ['contains', 'The message contains text'],
  ['accountAge', 'Their account is older than'],
];
const ACTIONS = [
  ['send', 'Post a message in a channel'],
  ['reply', 'Reply to the message'],
  ['dm', 'Send them a direct message'],
  ['addRole', 'Give them a role'],
  ['removeRole', 'Take a role away'],
];
const MEMBER_TOKENS = ['user', 'user.name', 'user.tag', 'user.id', 'server', 'count'];

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  return alert('warn', 'power', `${ctx.me.modules[key].label} is off in this server. Switch it on next to the page title to use it.`);
}

// An optional Discord ID typed into a text box. Empty becomes null, which the settings expect.
function idField(ctx, path, label, hint, placeholder) {
  const id = ctx.label(path, label);
  const input = h('input', { class: 'input mono', id, maxlength: 20, inputmode: 'numeric', placeholder, value: ctx.get(path) ?? '', spellcheck: 'false', autocomplete: 'off', 'aria-describedby': hint ? `${id}-hint` : null,
    oninput: (e) => ctx.set(path, e.target.value.trim() || null) });
  return field({ id, label, hint, control: input });
}

function emojiField(ctx, path) {
  const id = ctx.label(path, 'Emoji');
  const value = ctx.get(path);
  return field({
    id,
    label: 'Emoji',
    hint: 'Leave it empty for any reaction.',
    control: h('button', { type: 'button', class: 'emoji-pick', id, 'aria-label': value ? 'Change the emoji' : 'Pick an emoji',
      onclick: (e) => pickEmoji(e.currentTarget, { title: 'Reaction emoji', serverEmojis: ctx.data.emojis, appEmojis: ctx.me.appEmojis, onPick: (code) => ctx.set(path, code, { refresh: true, focus: id }) }) },
    value ? emoji(value) : icon('smile')),
  });
}

const moved = (list, from, to) => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

// One draggable row of the condition or action list, with arrow buttons for keyboard and phone.
function flowRow(ctx, base, kind, index, row, position, total) {
  const listPath = `${base}.${kind}`;
  const list = ctx.get(listPath);
  const rowPath = `${listPath}.${position}`;
  const labelFor = (text) => (kind === 'conditions' ? `Condition ${position + 1}: ${text}` : `Action ${position + 1}: ${text}`);
  const typePath = `${rowPath}.type`;
  const typeLabel = kind === 'conditions' ? 'Condition' : 'Action';
  const options = kind === 'conditions' ? CONDITIONS : ACTIONS;
  const isSchedule = ctx.get(`${base}.trigger`) === 'schedule';
  const tokens = isSchedule ? ['server'] : [...MEMBER_TOKENS, 'channel'];

  const fields = [
    select(ctx, typePath, typeLabel, null, options, { compact: true, refresh: true }),
  ];
  if (kind === 'conditions') {
    if (row.type === 'hasRole' || row.type === 'lacksRole') {
      fields.push(select(ctx, `${rowPath}.role`, 'Role', null, roleOptions(ctx.data), { none: 'Pick a role', compact: true }));
    } else if (row.type === 'channel') {
      fields.push(select(ctx, `${rowPath}.channel`, 'Channel', null, channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice']), { none: 'Pick a channel', compact: true }));
    } else if (row.type === 'contains') {
      fields.push(text(ctx, `${rowPath}.text`, 'Text', null, { max: 200, compact: true, placeholder: 'e.g. hello' }));
    } else if (row.type === 'accountAge') {
      fields.push(count(ctx, `${rowPath}.days`, 'Days old', 'The account must be at least this old.', { min: 0, max: 3650, unit: 'days', compact: true }));
    }
  } else if (row.type === 'send') {
    fields.push(select(ctx, `${rowPath}.channel`, 'Channel', null, channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice']), { none: 'Pick a channel', compact: true }));
    fields.push(text(ctx, `${rowPath}.message`, 'Message', null, { multiline: true, rows: 2, max: 2000, required: true, tokens }));
  } else if (row.type === 'reply' || row.type === 'dm') {
    fields.push(text(ctx, `${rowPath}.message`, 'Message', null, { multiline: true, rows: 2, max: 2000, required: true, tokens }));
  } else if (row.type === 'addRole' || row.type === 'removeRole') {
    fields.push(select(ctx, `${rowPath}.role`, 'Role', null, roleOptions(ctx.data, { assignable: true }), { none: 'Pick a role', compact: true }));
  }

  const move = (to) => ctx.set(listPath, moved(list, position, to), { refresh: true, focus: fid(`${typePath}`) });
  const remove = () => ctx.set(listPath, list.filter((_, i) => i !== position), { refresh: true });
  const grab = (key) => {
    ctx.ui.drag = { key, from: position };
  };
  const drop = (key, e) => {
    e.preventDefault();
    const drag = ctx.ui.drag;
    ctx.ui.drag = null;
    if (drag?.key !== key || drag.from === position) return;
    ctx.set(listPath, moved(ctx.get(listPath), drag.from, position), { refresh: true });
  };

  return h('div', {
    class: 'flow-item',
    draggable: true,
    ondragstart: (e) => {
      if (e.target.closest('input, select, textarea, button')) return e.preventDefault();
      grab(`${index}:${kind}`);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(position));
      e.currentTarget.classList.add('is-dragging');
    },
    ondragover: (e) => {
      if (ctx.ui.drag?.key !== `${index}:${kind}`) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      e.currentTarget.classList.add('is-drop');
    },
    ondragleave: (e) => e.currentTarget.classList.remove('is-drop'),
    ondrop: (e) => {
      e.currentTarget.classList.remove('is-drop');
      drop(`${index}:${kind}`, e);
    },
    ondragend: (e) => e.currentTarget.classList.remove('is-dragging'),
  },
  h('span', { class: 'flow-handle', title: 'Drag to reorder', 'aria-hidden': 'true' }, icon('grip-vertical')),
  h('div', { class: 'flow-body' }, fields),
  h('div', { class: 'flow-tools' },
    button(null, { kind: 'ghost', small: true, icon: 'chevron-up', aria: `Move ${kind === 'conditions' ? 'condition' : 'action'} ${position + 1} up`, disabled: position === 0, onclick: () => move(position - 1) }),
    button(null, { kind: 'ghost', small: true, icon: 'chevron-down', aria: `Move ${kind === 'conditions' ? 'condition' : 'action'} ${position + 1} down`, disabled: position === total - 1, onclick: () => move(position + 1) }),
    button(null, { kind: 'ghost', small: true, icon: 'trash-2', aria: `Remove ${labelFor(row.type).toLowerCase()}`, onclick: remove })));
}

function flowList(ctx, base, kind, index) {
  const list = ctx.get(`${base}.${kind}`);
  const title = kind === 'conditions' ? 'Conditions' : 'Actions';
  const hint = kind === 'conditions'
    ? 'Every condition must hold. Drag a row or use the arrows to reorder.'
    : 'They run from top to bottom. Drag a row or use the arrows to reorder.';
  const add = () => {
    const row = kind === 'conditions'
      ? { type: 'hasRole', role: null, channel: null, text: '', days: 7 }
      : { type: 'send', channel: null, message: '', role: null };
    ctx.set(`${base}.${kind}`, [...list, row], { refresh: true });
  };
  return h('div', { class: 'flow' },
    h('div', { class: 'flow-head' }, h('p', { class: 'field-label' }, title), h('p', { class: 'field-hint' }, hint)),
    list.length > 0 && h('div', { class: 'flow-rows' }, list.map((row, j) => flowRow(ctx, base, kind, index, row, j, list.length))),
    h('div', { class: 'action-row' },
      button(`Add a ${kind === 'conditions' ? 'condition' : 'action'}`, { kind: 'secondary', small: true, icon: 'plus', disabled: list.length >= 10, onclick: add }),
      list.length >= 10 && h('p', { class: 'field-hint' }, `A workflow can have up to 10 ${kind}.`)));
}

function workflowGroup(ctx, workflow, index) {
  const base = `workflows.items.${index}`;
  const items = ctx.get('workflows.items');
  const trigger = workflow.trigger;
  const isSchedule = trigger === 'schedule';
  return group(workflow.name || `Workflow ${index + 1}`,
    workflow.enabled ? `Runs when ${TRIGGER_SHORT[trigger]}.` : 'Not running yet. Switch it on when it is ready.',
    toggle(ctx, `${base}.enabled`, 'Running', 'While off, nothing happens and any unfinished row is left alone.'),
    text(ctx, `${base}.name`, 'Name', 'Only shown here on the dashboard.', { max: 80, required: true }),
    segmented(ctx, `${base}.trigger`, 'When', TRIGGER_NOTE[trigger], TRIGGERS, { refresh: true }),
    trigger === 'message' && select(ctx, `${base}.channel`, 'Channel', 'Leave it empty to watch every channel.', channelOptions(ctx.data, ['text', 'announcement', 'forum', 'voice']), { none: 'Any channel' }),
    trigger === 'message' && text(ctx, `${base}.contains`, 'Contains text', 'Optional. Only messages with this text run the workflow. Not case sensitive.', { max: 200, placeholder: 'e.g. help' }),
    trigger === 'reaction' && idField(ctx, `${base}.messageId`, 'Message ID', 'Optional. Leave it empty for reactions on any message.', 'Right-click a message › Copy Message ID'),
    trigger === 'reaction' && emojiField(ctx, `${base}.emoji`),
    isSchedule && count(ctx, `${base}.interval`, 'How often', 'At least 5 minutes. The first run is one interval after the bot starts.', { min: 5, max: 10080, unit: 'minutes' }),
    flowList(ctx, base, 'conditions', index),
    flowList(ctx, base, 'actions', index),
    h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
      button('Delete workflow', { kind: 'ghost', icon: 'trash-2', onclick: () => ctx.set('workflows.items', items.filter((_, i) => i !== index), { refresh: true }) }))));
}

const blankWorkflow = (count) => ({
  name: `Workflow ${count}`,
  enabled: false,
  trigger: 'message',
  channel: null,
  contains: '',
  messageId: null,
  emoji: '',
  interval: 15,
  conditions: [],
  actions: [{ type: 'send', channel: null, message: '', role: null }],
});

export const workflowsPage = {
  key: 'workflows', module: 'workflows', label: 'Workflows', icon: 'zap', group: 'Tools',
  intro: 'When something happens, check a few conditions, then do something: post a message, reply, send a DM or change a role. Bots and webhooks are ignored, and each member runs a workflow at most once every 5 seconds.',
  form(ctx) {
    const items = ctx.get('workflows.items');
    return [moduleOff(ctx, 'workflows'),
      group('Workflows', items.length
        ? `${items.length} of 25 workflows. Each one runs on its own.`
        : 'No workflows yet. A workflow has a trigger, optional conditions and one or more actions.',
      h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
        button('New workflow', { icon: 'plus', disabled: items.length >= 25, onclick: () => ctx.set('workflows.items', [...items, blankWorkflow(items.length + 1)], { refresh: true }) }),
        items.length >= 25 && h('p', { class: 'field-hint' }, 'A server can have up to 25 workflows.')))),
      ...items.map((workflow, index) => workflowGroup(ctx, workflow, index)),
    ];
  },
  preview(ctx) {
    const items = ctx.get('workflows.items').filter((w) => w.enabled);
    const workflow = items.find((w) => w.actions.some((a) => a.type === 'send' || a.type === 'reply' || a.type === 'dm'));
    if (!workflow) return dcEmpty('zap', 'Switch on a workflow with a message action to see it here.');
    const trigger = workflow.trigger;
    const note = `Trigger: ${TRIGGER_NOTE[trigger].split('.')[0]}.`;
    const lines = [];
    for (const action of workflow.actions) {
      if ((action.type === 'send' || action.type === 'reply' || action.type === 'dm') && action.message.trim()) {
        const textFilled = fill(action.message, ctx.vars);
        if (action.type === 'dm') {
          lines.push(bot(ctx, { where: { icon: 'message-square', text: 'Direct message to the member' }, content: textFilled, footnote: note }));
        } else if (action.type === 'reply') {
          lines.push(member(ctx, { content: 'Example message from a member' }));
          lines.push(bot(ctx, { content: textFilled, footnote: `${note} Sent as a reply.` }));
        } else {
          lines.push(bot(ctx, { where: where(ctx, action.channel, 'No channel picked'), content: textFilled, footnote: note }));
        }
      }
      if ((action.type === 'addRole' || action.type === 'removeRole') && action.role) {
        lines.push(bot(ctx, { where: { icon: 'tag', text: action.type === 'addRole' ? 'Adds a role' : 'Takes a role away' }, content: `**${ctx.member.name}** ${action.type === 'addRole' ? 'gets' : 'loses'} **@${ctx.role(action.role) ?? 'deleted-role'}**.`, footnote: note }));
      }
    }
    return lines.length ? lines : dcEmpty('zap', 'This workflow has no message action to preview.');
  },
};
