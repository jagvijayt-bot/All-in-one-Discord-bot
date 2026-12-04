// DOM helpers, form controls and the Discord message preview shared by every dashboard page.
// Styles are set through CSSOM (style: { '--x': v }) because the Content Security Policy blocks
// inline style attributes.
import { ICONS } from '/icons.js';

const SVG = 'http://www.w3.org/2000/svg';
const PROPS = new Set(['value', 'checked', 'disabled', 'hidden', 'multiple']);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (PROPS.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  return append(el, children);
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export function icon(name, cls = 'icon') {
  const svg = document.createElementNS(SVG, 'svg');
  const attrs = { viewBox: '0 0 24 24', class: cls, fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const [key, value] of Object.entries(attrs)) svg.setAttribute(key, value);
  svg.innerHTML = ICONS[name] ?? '';
  return svg;
}

export function button(label, { kind = 'secondary', icon: name, onclick, disabled, title, type = 'button', small, aria, id } = {}) {
  return h('button', { type, id, class: `btn btn-${kind}${small ? ' btn-small' : ''}${label ? '' : ' btn-icon'}`, onclick, disabled, title, 'aria-label': aria },
    name && icon(name), label && h('span', null, label));
}

// ---- Values ---------------------------------------------------------------------------------

export const clone = (value) => structuredClone(value);
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const getPath = (obj, path) => path.split('.').reduce((o, key) => o?.[key], obj);
export function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, key) => o[key], obj)[last] = value;
}

// Same rules as the bot's fill(): unknown placeholders are left as typed.
export const fill = (template, vars) => template.replace(/\{([\w.]+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match));

export const number = (n) => Number(n).toLocaleString();

export function ago(ms) {
  const seconds = Math.round((ms - Date.now()) / 1000);
  const units = [['year', 31_536_000], ['month', 2_592_000], ['week', 604_800], ['day', 86_400], ['hour', 3600], ['minute', 60]];
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  return rtf.format(seconds, 'second');
}

export function duration(ms) {
  const parts = [['d', 86_400_000], ['h', 3_600_000], ['m', 60_000], ['s', 1000]]
    .map(([unit, size]) => [Math.floor(ms / size) % (unit === 'd' ? Infinity : unit === 'h' ? 24 : 60), unit])
    .filter(([n]) => n > 0)
    .slice(0, 2);
  return parts.length ? parts.map(([n, unit]) => `${n}${unit}`).join(' ') : '0s';
}

// ---- Emojis ---------------------------------------------------------------------------------

const CUSTOM_EMOJI = /^<(a?):(\w{2,32}):(\d{17,20})>$/;
export const emojiUrl = (id, animated) => `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'webp'}?size=48`;

export function emoji(code, cls = 'emoji') {
  const match = CUSTOM_EMOJI.exec(code ?? '');
  if (match) return h('img', { class: cls, src: emojiUrl(match[3], match[1]), alt: `:${match[2]}:`, title: `:${match[2]}:`, loading: 'lazy', draggable: 'false' });
  return h('span', { class: `${cls} emoji-text` }, code || '');
}

// ---- Form fields ----------------------------------------------------------------------------

export const fid = (path) => `f-${path.replace(/\W+/g, '-')}`;
const hintId = (id, hint) => (hint ? `${id}-hint` : null);

export function field({ id, label, hint, control, stacked, group, compact }) {
  const cls = `field${stacked || compact ? ' field-stacked' : ''}${compact ? ' field-compact' : ''}`;
  return h('div', { class: cls },
    h('div', { class: 'field-text' },
      group ? h('span', { class: 'field-label', id: `${id}-label` }, label) : h('label', { class: 'field-label', for: id }, label),
      hint && h('p', { class: 'field-hint', id: `${id}-hint` }, hint)),
    h('div', { class: 'field-control' }, control));
}

export function toggle(ctx, path, label, hint, { refresh = false, compact } = {}) {
  const id = ctx.label(path, label);
  const input = h('input', { type: 'checkbox', role: 'switch', class: 'switch', id, checked: ctx.get(path), 'aria-describedby': hintId(id, hint),
    onchange: (e) => ctx.set(path, e.target.checked, { refresh }) });
  return field({ id, label, hint, control: input, compact });
}

export function count(ctx, path, label, hint, { min, max, unit, compact } = {}) {
  const id = ctx.label(path, label);
  const input = h('input', { type: 'number', class: 'input input-number mono', id, min, max, step: 1, inputmode: 'numeric', required: true, value: ctx.get(path), 'aria-describedby': hintId(id, hint),
    oninput: (e) => ctx.set(path, Number.isNaN(e.target.valueAsNumber) ? null : e.target.valueAsNumber) });
  return field({ id, label, hint, compact, control: h('div', { class: 'with-unit' }, input, unit && h('span', { class: 'unit' }, unit)) });
}

const TOKENS = {
  user: 'Mentions the member',
  'user.name': "The member's display name",
  'user.tag': "The member's username",
  'user.id': "The member's ID",
  server: 'The server name',
  count: 'The member count',
  inviter: "The inviter's display name (no ping)",
  invites: "The inviter's total invites",
  level: 'The new level',
  channel: 'The channel the message was sent in',
  creator: 'The channel or streamer name',
  title: 'The video or stream title',
  url: 'The link to the video or stream',
  game: 'The Twitch game or category',
};

export function text(ctx, path, label, hint, { max, multiline, rows = 3, placeholder, tokens, required, mono, type = 'text', pattern, compact } = {}) {
  const id = ctx.label(path, label);
  const input = h(multiline ? 'textarea' : 'input', {
    class: `input${mono ? ' mono' : ''}`, id, type: multiline ? null : type, maxlength: max, rows: multiline ? rows : null, placeholder, required, pattern,
    value: ctx.get(path) ?? '', spellcheck: multiline ? 'true' : null, autocomplete: 'off', 'aria-describedby': hintId(id, hint),
    oninput: (e) => ctx.set(path, e.target.value),
  });
  const insert = (token) => {
    input.setRangeText(`{${token}}`, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end');
    input.dispatchEvent(new Event('input'));
    input.focus();
  };
  const chips = tokens?.length && h('div', { class: 'tokens', role: 'group', 'aria-label': `Insert a placeholder into ${label}` },
    tokens.map((token) => h('button', { type: 'button', class: 'token', title: TOKENS[token], onclick: () => insert(token) }, `{${token}}`)));
  return field({ id, label, hint, stacked: multiline || tokens, compact, control: [input, chips] });
}

function optionNodes(options) {
  return options.map((o) => (o.options
    ? h('optgroup', { label: o.group }, optionNodes(o.options))
    : h('option', { value: o.value ?? '', disabled: o.disabled }, o.label)));
}
const flat = (options) => options.flatMap((o) => o.options ?? [o]);

// A dropdown. `none` is the label of the empty choice (null in the settings), or null for no empty choice.
export function select(ctx, path, label, hint, options, { refresh = false, none = 'Not set', empty = null, compact } = {}) {
  const id = ctx.label(path, label);
  const value = ctx.get(path) ?? '';
  const known = value === '' || flat(options).some((o) => o.value === value);
  const control = h('select', { class: 'select', id, 'aria-describedby': hintId(id, hint),
    onchange: (e) => ctx.set(path, e.target.value === '' ? empty : e.target.value, { refresh }) },
  none !== null && h('option', { value: '' }, none),
  !known && h('option', { value }, `Missing (${value})`),
  optionNodes(options));
  control.value = value;
  return field({ id, label, hint, compact, control });
}

export function segmented(ctx, path, label, hint, options, { refresh = false } = {}) {
  const id = ctx.label(path, label);
  const value = ctx.get(path);
  const control = h('div', { class: 'segmented', role: 'radiogroup', 'aria-labelledby': `${id}-label`, 'aria-describedby': hintId(id, hint) },
    options.map(([v, caption]) => h('label', { class: 'seg' },
      h('input', { type: 'radio', name: id, id: `${id}-${v || 'none'}`, value: v, checked: value === v, onchange: () => ctx.set(path, v, { refresh }) }),
      h('span', null, caption))));
  return field({ id, label, hint, control, group: true });
}

// A list of IDs shown as removable chips, with a dropdown to add more.
export function multi(ctx, path, label, hint, options, { max = 25 } = {}) {
  const id = ctx.label(path, label);
  const values = ctx.get(path);
  const find = (v) => flat(options).find((o) => o.value === v);
  const chips = h('ul', { class: 'chips', 'aria-label': label }, values.map((v) => {
    const o = find(v);
    const name = o?.label ?? `Missing (${v})`;
    return h('li', { class: 'chip' },
      o?.color && h('span', { class: 'chip-dot', style: { '--dot': o.color } }),
      h('span', null, name),
      h('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${name}`, onclick: () => ctx.set(path, values.filter((x) => x !== v), { refresh: true, focus: id }) }, icon('x', 'icon icon-xs')));
  }));
  const available = options
    .map((o) => (o.options ? { ...o, options: o.options.filter((x) => !values.includes(x.value)) } : o))
    .filter((o) => (o.options ? o.options.length > 0 : !values.includes(o.value)));
  const full = values.length >= max;
  const add = h('select', { class: 'select', id, disabled: full, 'aria-describedby': hintId(id, hint),
    onchange: (e) => e.target.value && ctx.set(path, [...values, e.target.value], { refresh: true, focus: id }) },
  h('option', { value: '' }, full ? `Limit of ${max} reached` : 'Add…'),
  optionNodes(available));
  return field({ id, label, hint, stacked: true, control: [values.length > 0 && chips, add] });
}

// Words or domains, one per line (commas also split).
export function words(ctx, path, label, hint, { placeholder, rows = 4 } = {}) {
  const id = ctx.label(path, label);
  const input = h('textarea', { class: 'input', id, rows, placeholder, spellcheck: 'false', value: ctx.get(path).join('\n'), 'aria-describedby': hintId(id, hint),
    oninput: (e) => ctx.set(path, e.target.value.split(/[\n,]/).map((w) => w.trim()).filter(Boolean)) });
  return field({ id, label, hint, stacked: true, control: input });
}

// A color: native picker plus hex text. Empty means "use the default", shown as the placeholder.
export function color(ctx, path, label, hint, fallback) {
  const id = ctx.label(path, label);
  const value = ctx.get(path);
  let picker;
  let reset;
  const hex = h('input', { class: 'input mono input-hex', id, value: value ?? '', placeholder: fallback, maxlength: 7, pattern: '#[0-9a-fA-F]{6}', spellcheck: 'false', autocomplete: 'off', 'aria-describedby': hintId(id, hint),
    oninput: (e) => {
      const v = e.target.value.trim();
      if (v === '') {
        picker.value = fallback;
        ctx.set(path, null);
      } else if (/^#[0-9a-f]{6}$/i.test(v)) {
        picker.value = v.toLowerCase();
        ctx.set(path, v.toLowerCase());
      }
      reset.disabled = v === '';
    } });
  picker = h('input', { type: 'color', class: 'swatch', value: value ?? fallback, 'aria-label': `${label}: pick a color`,
    oninput: (e) => {
      hex.value = e.target.value;
      reset.disabled = false;
      ctx.set(path, e.target.value);
    } });
  reset = button('Default', { kind: 'ghost', small: true, disabled: value === null, title: `Back to ${fallback}`, onclick: () => ctx.set(path, null, { refresh: true, focus: id }) });
  return field({ id, label, hint, control: h('div', { class: 'color-control' }, picker, hex, reset) });
}

export const group = (title, intro, ...fields) => h('section', { class: 'group' },
  (title || intro) && h('header', { class: 'group-head' }, title && h('h2', { class: 'group-title pixel' }, title), intro && h('p', { class: 'group-intro' }, intro)),
  h('div', { class: 'group-body' }, fields));

export const alert = (tone, iconName, ...content) => h('div', { class: `alert alert-${tone}`, role: tone === 'error' ? 'alert' : null }, icon(iconName), h('div', null, content));

// ---- Options from the server payload --------------------------------------------------------

const TEXT_KINDS = ['text', 'announcement'];
export function channelOptions(data, kinds = TEXT_KINDS) {
  const channels = data.channels;
  if (kinds.includes('category')) return channels.filter((c) => c.kind === 'category').map((c) => ({ value: c.id, label: c.name }));
  const names = new Map(channels.map((c) => [c.id, c.name]));
  const groups = new Map();
  for (const c of channels) {
    if (!kinds.includes(c.kind)) continue;
    const parent = (c.parentId && names.get(c.parentId)) || 'No category';
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push({ value: c.id, label: TEXT_KINDS.includes(c.kind) || c.kind === 'forum' ? `# ${c.name}` : c.name });
  }
  return [...groups].map(([name, options]) => ({ group: name, options }));
}

export const roleOptions = (data, { assignable = false } = {}) => data.roles.map((r) => ({
  value: r.id,
  label: assignable && !r.assignable ? `${r.name} (the bot can't give this)` : r.name,
  disabled: assignable && !r.assignable,
  color: r.color,
}));

// ---- Emoji picker ---------------------------------------------------------------------------

let picker;
export function pickEmoji(anchor, { title, serverEmojis = [], appEmojis = [], onPick }) {
  picker?.hidePopover?.();
  const error = h('p', { class: 'picker-error', role: 'alert', hidden: true });
  const choose = (code) => {
    onPick(code);
    picker.hidePopover();
  };
  const groupOf = (name, list) => list.length > 0 && h('section', { class: 'picker-group' },
    h('h3', { class: 'picker-title' }, name),
    h('div', { class: 'picker-grid' }, list.map((e) => h('button', { type: 'button', class: 'picker-item', title: `:${e.name}:`, 'aria-label': `:${e.name}:`, 'data-name': e.name.toLowerCase(), onclick: () => choose(e.code) },
      h('img', { src: e.url, alt: '', loading: 'lazy' })))));
  const scroll = h('div', { class: 'picker-scroll' },
    groupOf('This server', serverEmojis),
    groupOf('Bot emojis', appEmojis),
    !serverEmojis.length && !appEmojis.length && h('p', { class: 'picker-empty' }, 'No custom emojis yet. Import the emoji pack, or paste any emoji below.'));
  const search = h('input', { type: 'search', class: 'input', placeholder: 'Search by name', 'aria-label': 'Search emojis',
    oninput: () => {
      const q = search.value.trim().toLowerCase();
      for (const item of scroll.querySelectorAll('.picker-item')) item.hidden = q !== '' && !item.dataset.name.includes(q);
      for (const g of scroll.querySelectorAll('.picker-group')) g.hidden = !g.querySelector('.picker-item:not([hidden])');
    } });
  const unicode = h('input', { class: 'input', placeholder: 'Or paste an emoji', maxlength: 32, 'aria-label': 'Emoji to use' });
  picker = h('div', { class: 'picker', popover: 'auto', role: 'dialog', 'aria-label': title },
    h('p', { class: 'picker-head' }, title),
    (serverEmojis.length > 0 || appEmojis.length > 0) && search,
    scroll,
    h('form', { class: 'picker-foot', onsubmit: (e) => {
      e.preventDefault();
      const v = unicode.value.trim();
      if (!v) return;
      if (v.length > 32 || /[\s<>@]/.test(v)) {
        error.textContent = 'Paste a single emoji, like 🎉. Custom emojis go in the grid above.';
        error.hidden = false;
        return;
      }
      choose(v);
    } }, unicode, button('Use', { type: 'submit', small: true })),
    error,
    button('Use the default', { kind: 'ghost', small: true, onclick: () => choose('') }));
  picker.addEventListener('toggle', (e) => {
    if (e.newState !== 'closed') return;
    e.target.remove();
    if (anchor.isConnected) anchor.focus();
  });
  document.body.append(picker);
  picker.showPopover();
  const r = anchor.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: ph } = picker;
  const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
  const top = r.bottom + 6 + ph > innerHeight - 8 ? Math.max(8, r.top - ph - 6) : r.bottom + 6;
  picker.style.setProperty('left', `${left}px`);
  picker.style.setProperty('top', `${top}px`);
  (search.isConnected ? search : unicode).focus();
}

// ---- Discord preview ------------------------------------------------------------------------

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

// Renders the bit of Discord markdown the bot's messages use. Input is escaped first; mentions and
// emojis are swapped for placeholders so the markdown rules never reach inside their markup.
export function md(source, names = {}) {
  const kept = [];
  const keep = (markup) => `\u0000${kept.push(markup) - 1}\u0000`;
  let html = esc(String(source).replace(/\u0000/g, ''))
    .replace(/&lt;(a?):(\w{2,32}):(\d{17,20})&gt;/g, (_, a, name, id) => keep(`<img class="dc-emoji" src="${emojiUrl(id, a)}" alt=":${name}:">`))
    .replace(/&lt;@&amp;(\d+)&gt;/g, (_, id) => keep(`<span class="dc-mention">@${esc(names.roles?.[id] ?? 'role')}</span>`))
    .replace(/&lt;@!?(\d+)&gt;/g, (_, id) => keep(`<span class="dc-mention">@${esc(names.users?.[id] ?? 'member')}</span>`))
    .replace(/&lt;#(\d+)&gt;/g, (_, id) => keep(`<span class="dc-mention">#${esc(names.channels?.[id] ?? 'channel')}</span>`))
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<span class="dc-link">$1</span>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<u>$1</u>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/^&gt;&gt;&gt; ([\s\S]*)$/m, '<blockquote>$1</blockquote>')
    .replace(/^&gt; (.*)$/gm, '<blockquote>$1</blockquote>')
    .replace(/\n/g, '<br>');
  html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
  const span = h('span', { class: 'dc-md' });
  span.innerHTML = html;
  return span;
}

const TIME = `Today at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;

function embedNode({ color, title, text, fields = [], thumbnail, image, footer, author }, names) {
  return h('div', { class: 'dc-embed', style: { '--bar': color } },
    h('div', { class: 'dc-embed-main' },
      author && h('p', { class: 'dc-embed-author' }, author.icon && h('img', { src: author.icon, alt: '' }), author.name),
      title && h('p', { class: 'dc-embed-title' }, md(title, names)),
      text && h('div', { class: 'dc-embed-text' }, md(text, names)),
      fields.length > 0 && h('div', { class: 'dc-fields' }, fields.map((f) => h('div', { class: `dc-field${f.inline ? ' inline' : ''}` },
        h('p', { class: 'dc-field-name' }, f.name),
        h('div', { class: 'dc-field-value' }, md(f.value, names))))),
      image && h('img', { class: 'dc-embed-img', src: image, alt: '' }),
      footer && h('p', { class: 'dc-embed-footer' }, footer)),
    thumbnail && h('img', { class: 'dc-thumb', src: thumbnail, alt: '' }));
}

// A Discord dropdown, shown open: { placeholder, options: [{ label, description, emoji }] }.
function selectNode({ placeholder, options = [] }) {
  return h('div', { class: 'dc-select-wrap' },
    h('div', { class: 'dc-select' }, h('span', { class: 'dc-select-placeholder' }, placeholder), icon('chevron-down', 'icon icon-xs')),
    options.length > 0 && h('div', { class: 'dc-select-menu' }, options.map((o) => h('div', { class: 'dc-select-opt' },
      o.emoji && emoji(o.emoji, 'dc-emoji'),
      h('div', { class: 'dc-select-opt-text' },
        h('p', { class: 'dc-select-opt-label' }, o.label),
        o.description && h('p', { class: 'dc-select-opt-desc' }, o.description))))));
}

export function message({ author, names, where, content, embeds = [], attachments = [], buttons = [], select, thread, reactions = [], footnote }) {
  return h('article', { class: 'dc-msg' },
    where && h('p', { class: 'dc-where' }, icon(where.icon ?? 'hash', 'icon icon-xs'), where.text),
    h('div', { class: 'dc-row' },
      h('img', { class: 'dc-avatar', src: author.avatar, alt: '' }),
      h('div', { class: 'dc-body' },
        h('p', { class: 'dc-head' }, h('span', { class: 'dc-name' }, author.name), author.bot && h('span', { class: 'dc-tag' }, 'APP'), h('span', { class: 'dc-time' }, TIME)),
        content && h('div', { class: 'dc-content' }, md(content, names)),
        embeds.map((e) => embedNode(e, names)),
        attachments.map((a) => h('img', { class: 'dc-attachment', src: a.url, alt: a.alt ?? '' })),
        buttons.length > 0 && h('div', { class: 'dc-actions' }, buttons.map((b) => h('span', { class: `dc-button dc-${b.style ?? 'secondary'}` }, b.emoji && emoji(b.emoji, 'dc-emoji'), b.label, b.link && icon('external-link', 'icon icon-xs')))),
        select && selectNode(select),
        thread && h('p', { class: 'dc-thread' }, icon('messages-square', 'icon icon-xs'), h('span', { class: 'dc-thread-name' }, thread.name), h('span', { class: 'dc-thread-meta' }, thread.meta)),
        reactions.length > 0 && h('div', { class: 'dc-reactions' }, reactions.map((r) => h('span', { class: 'dc-reaction' }, emoji(r.emoji, 'dc-emoji'), h('span', null, String(r.count))))),
        footnote && h('p', { class: 'dc-footnote' }, footnote))));
}

export const discord = (...items) => h('div', { class: 'dc' }, items);
export const dcEmpty = (iconName, text) => h('p', { class: 'dc-empty' }, icon(iconName), text);
