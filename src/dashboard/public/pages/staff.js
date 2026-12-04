// Granular dashboard permissions ("Staff access") page. Manager-only.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, dynamic styles via CSSOM only.
import { alert, button, fid, field, group, h, icon, roleOptions } from '/ui.js';

const PAGE_GROUPS = [
  {
    name: 'Server',
    pages: [
      { key: 'overview', label: 'Overview', icon: 'layout-dashboard', viewOnly: true },
      { key: 'insights', label: 'Insights', icon: 'activity', viewOnly: true },
      { key: 'appearance', label: 'Appearance', icon: 'palette' },
      { key: 'modules', label: 'Modules', icon: 'sliders-horizontal' },
      { key: 'audit', label: 'Audit log', icon: 'history', viewOnly: true },
    ],
  },
  {
    name: 'Safety',
    pages: [
      { key: 'moderation', label: 'Moderation', icon: 'gavel' },
      { key: 'automod', label: 'Automod', icon: 'shield-alert' },
      { key: 'logging', label: 'Logging', icon: 'scroll-text' },
    ],
  },
  {
    name: 'Community',
    pages: [
      { key: 'welcome', label: 'Welcome', icon: 'hand' },
      { key: 'invites', label: 'Invite tracker', icon: 'user-plus' },
      { key: 'leveling', label: 'Leveling', icon: 'chevrons-up' },
      { key: 'starboard', label: 'Starboard', icon: 'star' },
      { key: 'rolemenus', label: 'Role menus', icon: 'mouse-pointer-click' },
      { key: 'suggestions', label: 'Suggestions', icon: 'lightbulb' },
      { key: 'autoresponder', label: 'Auto responses', icon: 'message-square-text' },
      { key: 'autothreads', label: 'Auto threads', icon: 'messages-square' },
      { key: 'events', label: 'Event announcements', icon: 'calendar' },
      { key: 'counting', label: 'Counting', icon: 'hash' },
      { key: 'customcommands', label: 'Custom commands', icon: 'code' },
      { key: 'alerts', label: 'Social alerts', icon: 'radio' },
    ],
  },
  {
    name: 'Tools',
    pages: [
      { key: 'embeds', label: 'Embed builder', icon: 'layout-template' },
      { key: 'schedules', label: 'Schedules', icon: 'calendar-clock' },
      { key: 'minecraft', label: 'Minecraft', icon: 'gamepad-2' },
      { key: 'music', label: 'Music', icon: 'music' },
      { key: 'tickets', label: 'Tickets', icon: 'ticket' },
      { key: 'tempvoice', label: 'Temp voice', icon: 'mic' },
      { key: 'stats', label: 'Server stats', icon: 'chart-column' },
    ],
  },
];

const ALL_PAGES = PAGE_GROUPS.flatMap((g) => g.pages);

function accessMap(rule) {
  const map = new Map();
  for (const entry of rule.pages ?? []) {
    if (entry?.page && (entry.access === 'view' || entry.access === 'edit')) {
      map.set(entry.page, entry.access);
    }
  }
  return map;
}

function setPageAccess(rule, pageKey, nextAccess) {
  const map = accessMap(rule);
  if (!nextAccess) map.delete(pageKey);
  else map.set(pageKey, nextAccess);
  return {
    ...rule,
    pages: ALL_PAGES.filter((p) => map.has(p.key)).map((p) => ({
      page: p.key,
      access: p.viewOnly ? 'view' : map.get(p.key),
    })),
  };
}

function roleSummary(rule) {
  let views = 0;
  let edits = 0;
  for (const entry of rule.pages ?? []) {
    if (entry.access === 'edit') edits += 1;
    else if (entry.access === 'view') views += 1;
  }
  if (!views && !edits) return 'No pages granted yet (cannot open the dashboard).';
  const parts = [];
  if (edits) parts.push(`${edits} edit`);
  if (views) parts.push(`${views} view-only`);
  return `Access to ${parts.join(', ')}.`;
}

export const staffPage = {
  key: 'staff',
  module: null,
  managerOnly: true,
  label: 'Staff access',
  icon: 'shield-check',
  group: 'Server',
  intro: 'Grant specific roles view-only or edit access to chosen dashboard pages. Members with Manage Server always have full access.',
  form(ctx) {
    const rules = ctx.get('staff.roles') ?? [];
    const allRoleOpts = roleOptions(ctx.data);
    const roleById = new Map(ctx.data.roles.map((r) => [r.id, r]));
    const takenIds = new Set(rules.map((r) => r.role).filter(Boolean));

    const updateRule = (index, nextRule, focusId) => {
      const next = rules.map((r, i) => (i === index ? nextRule : r));
      ctx.set('staff.roles', next, { refresh: true, focus: focusId });
    };

    const removeRule = (index) => {
      ctx.set('staff.roles', rules.filter((_, i) => i !== index), { refresh: true });
    };

    const addRule = () => {
      const nextIndex = rules.length;
      ctx.set('staff.roles', [...rules, { role: null, pages: [{ page: 'overview', access: 'view' }] }], {
        refresh: true,
        focus: fid(`staff.roles.${nextIndex}.role`),
      });
    };

    return [
      alert(
        'info',
        'lock',
        'Staff roles can never open Staff access, Bot settings, Settings import/export, or the permission editor. The bot checks this on every change, not only in the menu. Staff members can run /dashboard in Discord to get a private sign-in link.',
      ),
      ...rules.map((rule, i) => {
        const role = rule.role ? roleById.get(rule.role) : null;
        const roleId = fid(`staff.roles.${i}.role`);
        ctx.label(`staff.roles.${i}.role`, `Role ${i + 1}`);
        const map = accessMap(rule);

        const roleSelect = h('select', {
          class: 'select',
          id: roleId,
          onchange: (e) => updateRule(i, { ...rule, role: e.target.value || null }, roleId),
        },
        h('option', { value: '' }, 'Pick a role…'),
        rule.role && !role && h('option', { value: rule.role }, `Missing role (${rule.role})`),
        allRoleOpts.map((o) => h('option', {
          value: o.value,
          disabled: takenIds.has(o.value) && o.value !== rule.role,
        }, o.label)));
        roleSelect.value = rule.role ?? '';

        const titleNode = role
          ? `@${role.name}`
          : rule.role
            ? `Deleted role (${rule.role})`
            : `Staff role ${i + 1}`;

        const grantAllView = () => {
          const pages = ALL_PAGES.map((p) => ({ page: p.key, access: map.get(p.key) === 'edit' && !p.viewOnly ? 'edit' : 'view' }));
          updateRule(i, { ...rule, pages });
        };

        const clearAll = () => {
          updateRule(i, { ...rule, pages: [] });
        };

        return group(titleNode, roleSummary(rule),
          field({
            id: roleId,
            label: 'Discord role',
            hint: 'Members with multiple staff roles receive the highest access granted across their roles.',
            control: h('div', { class: 'staff-role-pick' },
              role?.color && h('span', { class: 'chip-dot', style: { '--dot': role.color } }),
              roleSelect),
          }),
          h('div', { class: 'field field-stacked' },
            h('div', { class: 'action-row' },
              button('Grant all view', { kind: 'secondary', small: true, icon: 'eye', onclick: grantAllView }),
              button('Clear pages', { kind: 'ghost', small: true, onclick: clearAll }),
              button('Remove role', { kind: 'ghost', small: true, icon: 'trash-2', onclick: () => removeRule(i) }))),
          ...PAGE_GROUPS.map((pg) => h('div', { class: 'field field-stacked staff-group' },
            h('p', { class: 'staff-group-label' }, pg.name),
            h('div', { class: 'staff-pages' },
              pg.pages.map((p) => {
                const current = map.get(p.key) ?? '';
                const name = `staff-r${i}-${p.key}`;
                const choices = p.viewOnly
                  ? [['', 'Off'], ['view', 'View']]
                  : [['', 'Off'], ['view', 'View'], ['edit', 'Edit']];
                return h('div', { class: `staff-page-row${current ? ' is-granted' : ''}` },
                  h('span', { class: 'staff-page-name' },
                    icon(p.icon, 'icon icon-xs'),
                    h('span', null, p.label)),
                  h('div', { class: 'segmented staff-seg', role: 'radiogroup', 'aria-label': `${p.label} access for ${titleNode}` },
                    choices.map(([val, caption]) => {
                      const optId = `${name}-${val || 'off'}`;
                      return h('label', { class: 'seg' },
                        h('input', {
                          type: 'radio',
                          name,
                          id: optId,
                          value: val,
                          checked: current === val,
                          onchange: () => updateRule(i, setPageAccess(rule, p.key, val), optId),
                        }),
                        h('span', null, caption));
                    })));
              })))));
      }),
      h('div', { class: 'action-row' },
        button('Add a staff role', {
          kind: 'primary',
          icon: 'plus',
          disabled: rules.length >= 25 || allRoleOpts.length === 0,
          onclick: addRule,
        }),
        rules.length === 0 && h('p', { class: 'field-hint' }, 'No staff roles configured yet. Only members with Manage Server can open this server in the dashboard.')),
    ];
  },
};
