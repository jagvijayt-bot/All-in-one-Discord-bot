// Visual permission editor: one channel, every role, the permissions that matter day to day.
// Reads and saves through /api/guilds/:id/permissions. The server refuses anything above the
// editor's own role, anything the editor does not have, and every staff-level permission.
import { alert, button, clone, group, h, icon, number } from '/ui.js';

const KINDS = new Set(['text', 'announcement', 'forum', 'voice', 'stage', 'category']);
const NEXT = { allow: 'neutral', neutral: 'deny', deny: 'allow' };
const STATE_WORD = { allow: 'allowed', neutral: 'neutral', deny: 'denied' };

const cloneCells = (cells) => Object.fromEntries(Object.entries(cells ?? {}).map(([role, row]) => [role, { ...row }]));

const canEdit = (data) => Boolean(data) && (data.self.owner || (data.self.manageRoles && data.self.manageChannels)) && data.bot.manageRoles;

function defaultChannel(ctx) {
  const channels = ctx.data.channels.filter((c) => KINDS.has(c.kind));
  return (channels.find((c) => c.kind === 'text') ?? channels[0])?.id ?? null;
}

function channelPicker(ctx, state) {
  const channels = ctx.data.channels.filter((c) => KINDS.has(c.kind));
  const names = new Map(ctx.data.channels.map((c) => [c.id, c.name]));
  const groups = new Map();
  const add = (label, channel) => {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(channel);
  };
  for (const channel of channels) {
    if (channel.kind === 'category') add('Categories', channel);
    else add((channel.parentId && names.get(channel.parentId)) || 'No category', channel);
  }
  const picker = h('select', {
    class: 'select',
    id: 'perm-channel',
    'aria-label': 'Channel or category',
    onchange: (e) => {
      state.channelId = e.target.value;
      state.data = null;
      state.plan = null;
      state.error = null;
      state.refused = [];
      ctx.refresh({ focus: 'perm-channel' });
    },
  },
  ...(channels.length ? [] : [h('option', { value: '' }, 'No channels')]),
  ...[...groups].map(([label, list]) => h('optgroup', { label }, list.map((channel) => h('option', { value: channel.id }, channel.kind === 'category' ? `${channel.name} (category)` : `# ${channel.name}`)))));
  picker.value = state.channelId ?? '';
  return picker;
}

function legend() {
  const item = (state, iconName, word) => h('span', { class: 'perm-legend-item' },
    h('span', { class: `perm-cell perm-${state} perm-legend-cell` }, state === 'neutral' ? h('span', { class: 'perm-dash' }) : icon(iconName, 'icon icon-xs')),
    h('span', null, word));
  return h('p', { class: 'perm-legend' }, item('allow', 'check', 'Allowed'), item('neutral', null, 'Neutral'), item('deny', 'x', 'Denied'));
}

function cell(ctx, state, role, permission) {
  const value = state.plan[role.id]?.[permission.key] ?? 'neutral';
  const changed = value !== state.data.cells[role.id]?.[permission.key];
  const next = NEXT[value];
  const label = `${role.name}, ${permission.label}: ${STATE_WORD[value]}. Click to make it ${STATE_WORD[next]}.`;
  return h('td', { class: 'perm-td' },
    h('button', {
      type: 'button',
      class: `perm-cell perm-${value}${changed ? ' is-changed' : ''}`,
      id: `perm-${role.id}-${permission.key}`,
      disabled: !role.editable || !canEdit(state.data),
      'aria-label': label,
      title: role.editable ? label : role.reason,
      onclick: () => {
        state.plan[role.id][permission.key] = next;
        state.refused = [];
        ctx.refresh();
      },
    }, value === 'allow' ? icon('check', 'icon icon-xs') : value === 'deny' ? icon('x', 'icon icon-xs') : h('span', { class: 'perm-dash' })));
}

function grid(ctx, state) {
  const { data } = state;
  return h('div', { class: 'table-wrap perm-wrap' },
    h('table', { class: 'perm-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', class: 'perm-role-col' }, 'Role'),
        data.permissions.map((permission) => h('th', { scope: 'col', class: 'perm-col' },
          h('span', { class: 'perm-col-label' }, permission.label))))),
      h('tbody', null, data.roles.map((role) => h('tr', { class: role.editable ? null : 'is-locked' },
        h('th', { scope: 'row', class: 'perm-role' },
          role.color && h('span', { class: 'perm-dot', style: { '--dot': role.color } }),
          h('span', { class: 'perm-role-name' }, role.name),
          role.everyone && h('span', { class: 'perm-tag' }, 'everyone'),
          !role.editable && h('span', { class: 'perm-lock', title: role.reason, 'aria-label': role.reason }, icon('lock', 'icon icon-xs'))),
        data.permissions.map((permission) => cell(ctx, state, role, permission)))))));
}

function changeCount(state) {
  let total = 0;
  for (const role of state.data.roles) {
    for (const permission of state.data.permissions) {
      if (state.plan[role.id]?.[permission.key] !== state.data.cells[role.id]?.[permission.key]) total += 1;
    }
  }
  return total;
}

async function load(ctx, state) {
  state.loading = true;
  const requested = state.channelId;
  try {
    const data = await ctx.fetch(`/permissions?channelId=${encodeURIComponent(requested)}`);
    if (state.channelId !== requested) return;
    state.data = data;
    state.plan = cloneCells(data.cells);
    state.error = null;
  } catch (error) {
    state.error = error.message;
  } finally {
    state.loading = false;
    ctx.refresh();
  }
}

async function save(ctx, state) {
  if (!state.data || state.saving) return;
  const rows = [];
  for (const role of state.data.roles) {
    const changed = state.data.permissions.some((p) => state.plan[role.id]?.[p.key] !== state.data.cells[role.id]?.[p.key]);
    if (!changed) continue;
    rows.push({
      id: role.id,
      allow: state.data.permissions.filter((p) => state.plan[role.id]?.[p.key] === 'allow').map((p) => p.key),
      deny: state.data.permissions.filter((p) => state.plan[role.id]?.[p.key] === 'deny').map((p) => p.key),
    });
  }
  if (!rows.length) return;
  state.saving = true;
  state.refused = [];
  ctx.refresh();
  try {
    const res = await ctx.put(`/permissions/${state.channelId}`, { roles: rows });
    state.data = { ...res };
    state.plan = cloneCells(res.cells);
    state.refused = res.refused ?? [];
    if (state.refused.length) ctx.toast(`Saved what was allowed. ${state.refused.length} change${state.refused.length === 1 ? ' was' : 's were'} refused.`, 'error');
    else ctx.toast(`Saved ${number(res.applied)} change${res.applied === 1 ? '' : 's'} in #${res.channel.name}.`, 'success');
  } catch (error) {
    ctx.toast(error.message, 'error');
  } finally {
    state.saving = false;
    ctx.refresh();
  }
}

function reset(state) {
  state.plan = cloneCells(state.data?.cells);
  state.refused = [];
}

function refusedList(state) {
  if (!state.refused.length) return null;
  return alert('warn', 'lock',
    h('p', null, 'These changes were refused:'),
    h('ul', { class: 'perm-refused' }, state.refused.map((refusal) => h('li', null,
      h('strong', null, refusal.role),
      refusal.label ? ` · ${refusal.label}` : '',
      `: ${refusal.reason}`))));
}

export const permissionsPage = {
  key: 'permissions',
  label: 'Permissions',
  icon: 'shield-check',
  group: 'Tools',
  intro: 'Who can do what in one channel. Click a cell to switch it between allowed, neutral and denied, then save. The staff-level permissions can never be given here.',
  render(ctx) {
    const state = (ctx.ui.permissions ??= { channelId: null, data: null, plan: null, loading: false, error: null, saving: false, refused: [] });
    if (!state.channelId) state.channelId = defaultChannel(ctx);
    if (!state.channelId) return alert('warn', 'hash', 'This server has no channels to edit yet.');
    if (!state.data && !state.loading && !state.error) load(ctx, state);

    const controls = h('div', { class: 'perm-bar' },
      h('div', { class: 'perm-bar-pick' },
        h('label', { class: 'field-label', for: 'perm-channel' }, 'Channel or category'),
        channelPicker(ctx, state)),
      state.data && h('div', { class: 'perm-bar-actions' },
        h('span', { class: 'field-hint' }, `${changeCount(state)} unsaved change${changeCount(state) === 1 ? '' : 's'}`),
        button('Reset', { kind: 'ghost', small: true, disabled: !changeCount(state), onclick: () => { reset(state); ctx.refresh(); } }),
        button(state.saving ? 'Saving…' : 'Save changes', { kind: 'primary', icon: 'check', disabled: !changeCount(state) || state.saving || !canEdit(state.data), onclick: () => save(ctx, state) })));

    const body = [];
    if (state.data) {
      const { data } = state;
      if (!data.self.owner && !(data.self.manageRoles && data.self.manageChannels)) {
        body.push(alert('warn', 'lock', 'You can look, but changing these needs the Manage Roles and Manage Channels permissions in this server.'));
      } else if (!data.bot.manageRoles) {
        body.push(alert('warn', 'triangle-alert', 'The bot needs the Manage Roles permission before it can change channel permissions.'));
      }
      body.push(refusedList(state));
      body.push(group(`#${data.channel.name}`, data.channel.parent ? `In the ${data.channel.parent.name} category. Neutral means the role follows the category and server settings.` : 'Neutral means the role follows the server settings.',
        legend(),
        grid(ctx, state),
        h('p', { class: 'field-hint' }, `${data.roles.filter((r) => r.editable).length} of ${data.roles.length} roles can be edited by you. Locked roles are at or above your own highest role, or above the bot.`)));
    } else if (state.error) {
      body.push(alert('error', 'triangle-alert', state.error));
    } else {
      body.push(h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), h('span', null, 'Loading permissions…')));
    }
    return [controls, ...body];
  },
};
