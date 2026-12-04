// Phase 2 dashboard views: Visual Embed Builder, Audit Log, and Settings Export/Import.
// CSP-strict ES module: all DOM via h() from /ui.js, zero inline styles or scripts.
import {
  ago, alert, button, channelOptions, clone, dcEmpty, discord, field, group, h, icon, message, number,
} from '/ui.js';

const MAX_EMBED_CHARS = 6000;
const MAX_FIELDS = 25;
const MAX_BUTTONS = 5;
const MAX_TEMPLATES = 25;
const AUDIT_PAGE_SIZE = 50;

const DISCORD_CDN_RE = /^https:\/\/cdn\.discordapp\.com\//i;

const AUDIT_FILTERS = [
  ['all', 'All'],
  ['settings', 'Settings'],
  ['embeds', 'Embeds'],
  ['import', 'Import'],
  ['rolemenus', 'Role menus'],
];

const AUDIT_BADGES = {
  settings: ['Settings', 'success'],
  embeds: ['Embeds', 'info'],
  import: ['Import', 'warning'],
  rolemenus: ['Role menus', 'muted'],
};

const plural = (n, word) => `${number(n)} ${word}${n === 1 ? '' : 's'}`;

// ---- Shared helpers -------------------------------------------------------------------------

function buildOptionNodes(options) {
  return options.map((o) => (o.options
    ? h('optgroup', { label: o.group }, buildOptionNodes(o.options))
    : h('option', { value: o.value ?? '', disabled: o.disabled }, o.label)));
}

function flatOptions(options) {
  return options.flatMap((o) => o.options ?? [o]);
}

async function apiDelete(ctx, path) {
  let res;
  try {
    res = await fetch(`/api/guilds/${ctx.data.guild.id}${path}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch {
    throw new Error("Couldn't reach the dashboard. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    location.reload();
    throw Object.assign(new Error('Please sign in again.'), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `The request failed (${res.status}).`), { status: res.status });
  return data;
}

function formatDiffValue(value) {
  if (value === null || value === undefined) return 'Not set';
  if (value === true) return 'On';
  if (value === false) return 'Off';
  if (value === '') return '(empty)';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function renderDiffList(changes) {
  if (!Array.isArray(changes) || changes.length === 0) return null;
  return h('ul', { class: 'audit-diffs' }, changes.map((c) => h('li', { class: 'audit-diff' },
    h('code', { class: 'audit-path mono' }, c.path || '(root)'),
    h('span', { class: 'audit-values' },
      h('span', { class: 'audit-before mono' }, formatDiffValue(c.before)),
      h('span', { class: 'audit-arrow muted', 'aria-hidden': 'true' }, '→'),
      h('span', { class: 'audit-after mono' }, formatDiffValue(c.after))))));
}

function isPreviewImageUrl(url) {
  return typeof url === 'string' && DISCORD_CDN_RE.test(url.trim());
}

function isHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\/[^\s<>"]+$/i.test(url.trim());
}

function hostnameOf(url) {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return 'external image';
  }
}

// ---- Embed builder --------------------------------------------------------------------------

function emptyDraft() {
  return {
    content: '',
    embed: {
      title: '',
      url: '',
      description: '',
      color: null,
      authorName: '',
      authorIcon: '',
      footerText: '',
      footerIcon: '',
      thumbnail: '',
      image: '',
      timestamp: false,
      fields: [],
    },
    buttons: [],
  };
}

function normalizeDraft(raw) {
  const base = emptyDraft();
  if (!raw || typeof raw !== 'object') return base;
  const e = raw.embed && typeof raw.embed === 'object' ? raw.embed : {};
  return {
    content: typeof raw.content === 'string' ? raw.content : '',
    embed: {
      title: typeof e.title === 'string' ? e.title : '',
      url: typeof e.url === 'string' ? e.url : '',
      description: typeof e.description === 'string' ? e.description : '',
      color: typeof e.color === 'string' && /^#[0-9a-f]{6}$/i.test(e.color) ? e.color.toLowerCase() : null,
      authorName: typeof e.authorName === 'string' ? e.authorName : '',
      authorIcon: typeof e.authorIcon === 'string' ? e.authorIcon : '',
      footerText: typeof e.footerText === 'string' ? e.footerText : '',
      footerIcon: typeof e.footerIcon === 'string' ? e.footerIcon : '',
      thumbnail: typeof e.thumbnail === 'string' ? e.thumbnail : '',
      image: typeof e.image === 'string' ? e.image : '',
      timestamp: Boolean(e.timestamp),
      fields: Array.isArray(e.fields)
        ? e.fields.slice(0, MAX_FIELDS).map((f) => ({
          name: typeof f?.name === 'string' ? f.name : '',
          value: typeof f?.value === 'string' ? f.value : '',
          inline: Boolean(f?.inline),
        }))
        : [],
    },
    buttons: Array.isArray(raw.buttons)
      ? raw.buttons.slice(0, MAX_BUTTONS).map((b) => ({
        label: typeof b?.label === 'string' ? b.label : '',
        url: typeof b?.url === 'string' ? b.url : '',
      }))
      : [],
  };
}

function embedCharCount(embed) {
  return (
    embed.title.length +
    embed.description.length +
    embed.authorName.length +
    embed.footerText.length +
    embed.fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0)
  );
}

function renderEmbedPreview(ctx, st) {
  const { draft, channelId } = st;
  const e = draft.embed;
  const hasContent = draft.content.trim().length > 0;
  const validFields = e.fields.filter((f) => f.name.trim() || f.value.trim());
  const hasEmbed = Boolean(
    e.title.trim() ||
    e.description.trim() ||
    validFields.length > 0 ||
    e.image.trim() ||
    e.thumbnail.trim() ||
    e.authorName.trim() ||
    e.footerText.trim(),
  );

  if (!hasContent && !hasEmbed && draft.buttons.length === 0) {
    return discord(dcEmpty('layout-template', 'Add message text or embed content to preview it here.'));
  }

  const timeLabel = `Today at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const footerParts = [e.footerText.trim(), e.timestamp ? timeLabel : ''].filter(Boolean);
  const footerText = footerParts.join(' • ');

  const embeds = [];
  if (hasEmbed) {
    embeds.push({
      color: e.color || ctx.color('primary'),
      author: e.authorName.trim()
        ? { name: e.authorName.trim(), icon: isPreviewImageUrl(e.authorIcon) ? e.authorIcon.trim() : null }
        : null,
      title: e.title.trim() || null,
      text: e.description.trim() || null,
      fields: validFields.map((f) => ({
        name: f.name.trim() || '(empty name)',
        value: f.value.trim() || '(empty value)',
        inline: f.inline,
      })),
      thumbnail: isPreviewImageUrl(e.thumbnail) ? e.thumbnail.trim() : null,
      footer: footerText || null,
    });
  }

  const buttons = draft.buttons
    .filter((b) => b.label.trim() || b.url.trim())
    .map((b) => ({ label: b.label.trim() || 'Link', style: 'secondary', link: true }));

  const where = channelId
    ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` }
    : { icon: 'triangle-alert', text: 'No channel picked' };

  const footnotes = [];
  if (st.editingSentKey) footnotes.push('Updating existing message');
  if (isHttpUrl(e.thumbnail) && !isPreviewImageUrl(e.thumbnail)) {
    footnotes.push(`Thumbnail (${hostnameOf(e.thumbnail)}) will display in Discord`);
  }

  const msgNode = message({
    author: ctx.bot,
    names: ctx.names,
    where,
    content: hasContent ? draft.content : null,
    embeds,
    buttons,
    footnote: footnotes.length ? footnotes.join(' · ') : null,
  });

  // Enhance embed node with Discord features ui.js's embedNode doesn't render directly
  // (title URL highlight, large bottom image, footer icon).
  const embedMain = msgNode.querySelector('.dc-embed-main');
  if (embedMain) {
    if (e.url.trim() && e.title.trim()) {
      const titleEl = embedMain.querySelector('.dc-embed-title');
      if (titleEl) titleEl.classList.add('dc-link');
    }

    const footerEl = embedMain.querySelector('.dc-embed-footer');
    if (footerEl && isPreviewImageUrl(e.footerIcon)) {
      footerEl.classList.add('dc-embed-footer-row');
      footerEl.prepend(h('img', { class: 'dc-embed-footer-icon', src: e.footerIcon.trim(), alt: '' }));
    }

    if (e.image.trim()) {
      const imgNode = isPreviewImageUrl(e.image)
        ? h('img', { class: 'dc-embed-img', src: e.image.trim(), alt: '' })
        : h('div', { class: 'dc-embed-img-note' },
          icon('image', 'icon icon-xs'),
          h('span', null, isHttpUrl(e.image) ? `Image (${hostnameOf(e.image)}) — shown in Discord` : 'Enter an http(s) image URL'));
      if (footerEl) embedMain.insertBefore(imgNode, footerEl);
      else embedMain.append(imgNode);
    }
  }

  return discord(msgNode);
}

function getEmbedState(ctx) {
  if (!ctx.ui.embeds) {
    const chOpts = flatOptions(channelOptions(ctx.data));
    ctx.ui.embeds = {
      loaded: false,
      loading: false,
      loadError: null,
      templates: [],
      sent: [],
      selectedTemplateId: '',
      templateName: '',
      editingSentKey: '',
      channelId: chOpts[0]?.value ?? '',
      sendLabel: '',
      busy: false,
      draft: emptyDraft(),
    };
  }
  return ctx.ui.embeds;
}

async function fetchEmbedData(ctx, st) {
  st.loading = true;
  st.loadError = null;
  try {
    const res = await ctx.fetch('/embeds');
    st.templates = Array.isArray(res?.templates) ? res.templates : [];
    st.sent = Array.isArray(res?.sent) ? res.sent : [];
    st.loaded = true;
  } catch (error) {
    st.loadError = error.message;
  } finally {
    st.loading = false;
    ctx.refresh();
  }
}

function swapItems(list, a, b) {
  const next = [...list];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

export const embedsPage = {
  key: 'embeds',
  module: null,
  label: 'Embed builder',
  icon: 'layout-template',
  group: 'Tools',
  intro: 'Build rich messages with embeds and link buttons, save templates, and send or update messages in any channel.',
  render(ctx) {
    const st = getEmbedState(ctx);
    if (!st.loaded && !st.loading && !st.loadError) {
      fetchEmbedData(ctx, st);
    }

    const channels = channelOptions(ctx.data);
    const fallbackColor = ctx.color('primary');
    const stageBody = h('div', { class: 'stage-body' });
    const countBadge = h('p', { class: 'stage-sub stage-count mono' });

    const paintPreview = () => {
      const chars = embedCharCount(st.draft.embed);
      countBadge.textContent = `${number(chars)} / ${number(MAX_EMBED_CHARS)} embed chars`;
      countBadge.classList.toggle('is-warn', chars > 5200 && chars <= MAX_EMBED_CHARS);
      countBadge.classList.toggle('is-over', chars > MAX_EMBED_CHARS);
      stageBody.replaceChildren(renderEmbedPreview(ctx, st));
    };

    const selectedSent = st.editingSentKey
      ? st.sent.find((s) => `${s.channelId}:${s.messageId}` === st.editingSentKey) ?? null
      : null;

    // ---- Template actions ----
    const saveTemplateAction = async ({ asNew = false } = {}) => {
      const name = st.templateName.trim();
      if (!name) {
        ctx.toast('Give this template a name first.', 'error');
        document.getElementById('emb-tpl-name')?.focus();
        return;
      }
      st.busy = true;
      ctx.refresh();
      try {
        const id = !asNew && st.selectedTemplateId ? Number(st.selectedTemplateId) : null;
        const res = await ctx.post('/embeds/templates', { id, name, payload: st.draft });
        const saved = res?.template ?? res;
        if (Array.isArray(res?.templates)) {
          st.templates = res.templates;
        } else if (saved?.id) {
          st.templates = [saved, ...st.templates.filter((t) => t.id !== saved.id)];
        }
        if (saved?.id) {
          st.selectedTemplateId = String(saved.id);
          st.templateName = saved.name ?? name;
        }
        ctx.toast(id ? `Updated template “${name}”.` : `Saved template “${name}”.`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        st.busy = false;
        ctx.refresh();
      }
    };

    const deleteTemplateAction = async () => {
      if (!st.selectedTemplateId) return;
      const tpl = st.templates.find((t) => String(t.id) === st.selectedTemplateId);
      if (!confirm(`Delete template “${tpl?.name ?? 'this template'}”?`)) return;
      st.busy = true;
      ctx.refresh();
      try {
        const res = await apiDelete(ctx, `/embeds/templates/${st.selectedTemplateId}`);
        if (Array.isArray(res?.templates)) {
          st.templates = res.templates;
        } else {
          st.templates = st.templates.filter((t) => String(t.id) !== st.selectedTemplateId);
        }
        st.selectedTemplateId = '';
        st.templateName = '';
        ctx.toast('Template deleted.', 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        st.busy = false;
        ctx.refresh();
      }
    };

    // ---- Send / Edit actions ----
    const sendAction = async () => {
      if (!st.channelId) {
        ctx.toast('Pick a channel to send this message to.', 'error');
        document.getElementById('emb-channel')?.focus();
        return;
      }
      st.busy = true;
      ctx.refresh();
      try {
        const res = await ctx.post('/embeds/send', {
          channelId: st.channelId,
          payload: st.draft,
          label: st.sendLabel.trim() || st.templateName.trim() || undefined,
        });
        const entry = res?.sent && !Array.isArray(res.sent) ? res.sent : res?.entry;
        if (Array.isArray(res?.sentList)) {
          st.sent = res.sentList;
        } else if (Array.isArray(res?.sent)) {
          st.sent = res.sent;
        } else if (entry?.messageId) {
          st.sent = [entry, ...st.sent.filter((s) => s.messageId !== entry.messageId)].slice(0, 50);
        }
        st.sendLabel = '';
        const chName = ctx.channel(st.channelId) ?? 'channel';
        ctx.toast(`Sent message to #${chName}.`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        st.busy = false;
        ctx.refresh();
      }
    };

    const editAction = async () => {
      if (!selectedSent) return;
      st.busy = true;
      ctx.refresh();
      try {
        const res = await ctx.post('/embeds/edit', {
          channelId: selectedSent.channelId,
          messageId: selectedSent.messageId,
          payload: st.draft,
        });
        if (Array.isArray(res?.sent)) {
          st.sent = res.sent;
        } else {
          st.sent = st.sent.map((s) => (
            s.channelId === selectedSent.channelId && s.messageId === selectedSent.messageId
              ? { ...s, payload: clone(st.draft), sentAt: res?.sentAt ?? Date.now() }
              : s
          ));
        }
        const chName = ctx.channel(selectedSent.channelId) ?? 'channel';
        ctx.toast(`Updated message in #${chName}.`, 'success');
      } catch (error) {
        ctx.toast(error.message, 'error');
      } finally {
        st.busy = false;
        ctx.refresh();
      }
    };

    // ---- Group 1: Templates & destination ----
    const tplSelect = h('select', {
      class: 'select',
      id: 'emb-tpl-pick',
      disabled: st.busy || st.loading,
      onchange: (e) => {
        const id = e.target.value;
        st.selectedTemplateId = id;
        const found = st.templates.find((t) => String(t.id) === id);
        if (found) {
          st.draft = normalizeDraft(found.payload);
          st.templateName = found.name;
          st.editingSentKey = '';
        }
        ctx.refresh({ focus: 'emb-tpl-pick' });
      },
    },
    h('option', { value: '' }, st.loading ? 'Loading templates…' : st.templates.length ? 'Choose a saved template…' : 'No saved templates yet'),
    st.templates.map((t) => h('option', { value: String(t.id) }, t.name)));
    tplSelect.value = st.selectedTemplateId;

    const tplNameInput = h('input', {
      class: 'input',
      id: 'emb-tpl-name',
      type: 'text',
      maxlength: 80,
      placeholder: 'Template name, e.g. Server rules',
      value: st.templateName,
      disabled: st.busy,
      oninput: (e) => { st.templateName = e.target.value; },
    });

    const sentSelect = h('select', {
      class: 'select',
      id: 'emb-sent-pick',
      disabled: st.busy || st.loading,
      onchange: (e) => {
        const key = e.target.value;
        st.editingSentKey = key;
        if (key) {
          const item = st.sent.find((s) => `${s.channelId}:${s.messageId}` === key);
          if (item) {
            st.draft = normalizeDraft(item.payload);
            st.channelId = item.channelId;
          }
        }
        ctx.refresh({ focus: 'emb-sent-pick' });
      },
    },
    h('option', { value: '' }, 'Send as a new message'),
    st.sent.map((s) => {
      const ch = ctx.channel(s.channelId) ?? 'deleted-channel';
      return h('option', { value: `${s.channelId}:${s.messageId}` }, `#${ch} · ${s.label} (${ago(s.sentAt)})`);
    }));
    sentSelect.value = st.editingSentKey;

    let sendBtn = null;
    const channelSelect = h('select', {
      class: 'select',
      id: 'emb-channel',
      disabled: st.busy || Boolean(selectedSent),
      onchange: (e) => {
        st.channelId = e.target.value;
        if (sendBtn) sendBtn.disabled = st.busy || !st.channelId;
        paintPreview();
      },
    },
    h('option', { value: '' }, 'Pick a channel…'),
    buildOptionNodes(channels));
    channelSelect.value = st.channelId;

    sendBtn = !selectedSent
      ? button(st.busy ? 'Sending…' : 'Send message', { kind: 'primary', icon: 'megaphone', disabled: st.busy || !st.channelId, onclick: sendAction })
      : null;

    const templatesAndTarget = group('Templates & destination', `Save up to ${MAX_TEMPLATES} reusable templates, send to a channel, or update a message you already sent.`,
      st.loadError && h('div', { class: 'field field-stacked' },
        alert('error', 'triangle-alert', st.loadError, ' ', button('Retry', { kind: 'ghost', small: true, onclick: () => fetchEmbedData(ctx, st) }))),
      field({
        id: 'emb-tpl-pick',
        label: 'Saved template',
        hint: `${st.templates.length} of ${MAX_TEMPLATES} templates saved in this server.`,
        control: tplSelect,
      }),
      field({
        id: 'emb-tpl-name',
        label: 'Template name',
        stacked: true,
        control: [
          tplNameInput,
          h('div', { class: 'action-row' },
            st.selectedTemplateId
              ? [
                button('Save template', { kind: 'secondary', icon: 'check', small: true, disabled: st.busy, onclick: () => saveTemplateAction({ asNew: false }) }),
                button('Save as new', { kind: 'ghost', icon: 'copy', small: true, disabled: st.busy || st.templates.length >= MAX_TEMPLATES, onclick: () => saveTemplateAction({ asNew: true }) }),
                button('Delete', { kind: 'ghost', icon: 'trash-2', small: true, disabled: st.busy, onclick: deleteTemplateAction }),
              ]
              : button('Save template', { kind: 'secondary', icon: 'file-text', small: true, disabled: st.busy || st.templates.length >= MAX_TEMPLATES, onclick: () => saveTemplateAction({ asNew: true }) }),
            button('Clear editor', {
              kind: 'ghost',
              icon: 'rotate-ccw',
              small: true,
              disabled: st.busy,
              onclick: () => {
                st.draft = emptyDraft();
                st.selectedTemplateId = '';
                st.templateName = '';
                st.editingSentKey = '';
                st.sendLabel = '';
                ctx.refresh();
              },
            })),
        ],
      }),
      field({
        id: 'emb-sent-pick',
        label: 'Edit sent message',
        hint: 'Pick one of the last 50 sent messages to load and edit it in place.',
        control: sentSelect,
      }),
      selectedSent && h('div', { class: 'field field-stacked' },
        alert('info', 'pencil', `Editing message “${selectedSent.label}” in #${ctx.channel(selectedSent.channelId) ?? 'deleted-channel'}. Changes update the original Discord message.`)),
      field({
        id: 'emb-channel',
        label: 'Target channel',
        hint: selectedSent ? 'Discord messages stay in their original channel.' : 'Where the bot will post this message.',
        control: channelSelect,
      }),
      !selectedSent && field({
        id: 'emb-send-label',
        label: 'History label (optional)',
        hint: 'Helps you find this message later if you want to edit it.',
        control: h('input', {
          class: 'input',
          id: 'emb-send-label',
          type: 'text',
          maxlength: 80,
          placeholder: 'Defaults to embed title',
          value: st.sendLabel,
          disabled: st.busy,
          oninput: (e) => { st.sendLabel = e.target.value; },
        }),
      }),
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'action-row' },
          selectedSent
            ? [
              button(st.busy ? 'Updating…' : 'Update sent message', { kind: 'primary', icon: 'pencil', disabled: st.busy, onclick: editAction }),
              button('Cancel edit', {
                kind: 'ghost',
                disabled: st.busy,
                onclick: () => {
                  st.editingSentKey = '';
                  ctx.refresh();
                },
              }),
            ]
            : sendBtn)));

    // ---- Group 2: Message & author ----
    const messageAndAuthor = group('Message & author', 'Optional text outside the embed and the author header line inside it.',
      field({
        id: 'emb-content',
        label: 'Message content',
        hint: 'Shown above the embed. Up to 2,000 characters. Mentions for users and roles are allowed; @everyone is never pinged.',
        stacked: true,
        control: h('textarea', {
          class: 'input',
          id: 'emb-content',
          rows: 3,
          maxlength: 2000,
          placeholder: 'Optional message text…',
          value: st.draft.content,
          oninput: (e) => {
            st.draft.content = e.target.value;
            paintPreview();
          },
        }),
      }),
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'embed-row' },
          field({
            id: 'emb-author-name',
            label: 'Author name',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-author-name',
              type: 'text',
              maxlength: 256,
              placeholder: 'Server Announcements',
              value: st.draft.embed.authorName,
              oninput: (e) => {
                st.draft.embed.authorName = e.target.value;
                paintPreview();
              },
            }),
          }),
          field({
            id: 'emb-author-icon',
            label: 'Author icon URL',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-author-icon',
              type: 'url',
              maxlength: 2048,
              placeholder: 'https://cdn.discordapp.com/…',
              value: st.draft.embed.authorIcon,
              oninput: (e) => {
                st.draft.embed.authorIcon = e.target.value;
                paintPreview();
              },
            }),
          }))));

    // ---- Group 3: Embed body ----
    let colorPicker;
    let colorReset;
    const hexInput = h('input', {
      class: 'input mono input-hex',
      id: 'emb-color',
      value: st.draft.embed.color ?? '',
      placeholder: fallbackColor,
      maxlength: 7,
      pattern: '#[0-9a-fA-F]{6}',
      spellcheck: 'false',
      autocomplete: 'off',
      oninput: (e) => {
        const v = e.target.value.trim();
        if (v === '') {
          st.draft.embed.color = null;
          colorPicker.value = fallbackColor;
          colorReset.disabled = true;
          paintPreview();
        } else if (/^#[0-9a-f]{6}$/i.test(v)) {
          st.draft.embed.color = v.toLowerCase();
          colorPicker.value = v.toLowerCase();
          colorReset.disabled = false;
          paintPreview();
        }
      },
    });
    colorPicker = h('input', {
      type: 'color',
      class: 'swatch',
      value: st.draft.embed.color ?? fallbackColor,
      'aria-label': 'Pick embed color',
      oninput: (e) => {
        st.draft.embed.color = e.target.value.toLowerCase();
        hexInput.value = st.draft.embed.color;
        colorReset.disabled = false;
        paintPreview();
      },
    });
    colorReset = button('Default', {
      kind: 'ghost',
      small: true,
      disabled: st.draft.embed.color === null,
      title: `Back to ${fallbackColor}`,
      onclick: () => {
        st.draft.embed.color = null;
        hexInput.value = '';
        colorPicker.value = fallbackColor;
        colorReset.disabled = true;
        paintPreview();
      },
    });

    const embedBody = group('Embed body', null,
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'embed-row' },
          field({
            id: 'emb-title',
            label: 'Title',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-title',
              type: 'text',
              maxlength: 256,
              placeholder: 'Welcome to the server',
              value: st.draft.embed.title,
              oninput: (e) => {
                st.draft.embed.title = e.target.value;
                paintPreview();
              },
            }),
          }),
          field({
            id: 'emb-url',
            label: 'Title link URL',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-url',
              type: 'url',
              maxlength: 2048,
              placeholder: 'https://example.com',
              value: st.draft.embed.url,
              oninput: (e) => {
                st.draft.embed.url = e.target.value;
                paintPreview();
              },
            }),
          }))),
      field({
        id: 'emb-description',
        label: 'Description',
        hint: 'Supports Discord markdown: **bold**, *italic*, `code`, > quote, and [links](https://example.com).',
        stacked: true,
        control: h('textarea', {
          class: 'input',
          id: 'emb-description',
          rows: 5,
          maxlength: 4096,
          placeholder: 'Write the main embed message…',
          value: st.draft.embed.description,
          oninput: (e) => {
            st.draft.embed.description = e.target.value;
            paintPreview();
          },
        }),
      }),
      field({
        id: 'emb-color',
        label: 'Accent color',
        hint: 'Empty uses this server’s main color.',
        control: h('div', { class: 'color-control' }, colorPicker, hexInput, colorReset),
      }));

    // ---- Group 4: Fields ----
    const fieldsList = st.draft.embed.fields;
    const fieldsGroup = group('Fields', `${fieldsList.length} of ${MAX_FIELDS} fields. Inline fields line up to 3 across in Discord.`,
      ...fieldsList.map((f, i) => h('div', { class: 'embed-field-card' },
        h('div', { class: 'embed-field-head' },
          h('span', { class: 'field-label mono' }, `Field ${i + 1}`),
          h('div', { class: 'action-row' },
            h('label', { class: 'embed-inline-toggle', for: `emb-field-inline-${i}` },
              h('span', { class: 'field-hint' }, 'Inline'),
              h('input', {
                type: 'checkbox',
                role: 'switch',
                class: 'switch',
                id: `emb-field-inline-${i}`,
                checked: f.inline,
                onchange: (e) => {
                  f.inline = e.target.checked;
                  paintPreview();
                },
              })),
            i > 0 && button('Up', {
              kind: 'ghost',
              small: true,
              onclick: () => {
                st.draft.embed.fields = swapItems(fieldsList, i, i - 1);
                ctx.refresh();
              },
            }),
            i < fieldsList.length - 1 && button('Down', {
              kind: 'ghost',
              small: true,
              onclick: () => {
                st.draft.embed.fields = swapItems(fieldsList, i, i + 1);
                ctx.refresh();
              },
            }),
            button(null, {
              kind: 'ghost',
              small: true,
              icon: 'trash-2',
              aria: `Remove field ${i + 1}`,
              onclick: () => {
                st.draft.embed.fields = fieldsList.filter((_, k) => k !== i);
                ctx.refresh();
              },
            }))),
        field({
          id: `emb-field-name-${i}`,
          label: 'Name',
          compact: true,
          control: h('input', {
            class: 'input',
            id: `emb-field-name-${i}`,
            type: 'text',
            maxlength: 256,
            placeholder: 'Rule 1',
            value: f.name,
            oninput: (e) => {
              f.name = e.target.value;
              paintPreview();
            },
          }),
        }),
        field({
          id: `emb-field-value-${i}`,
          label: 'Value',
          compact: true,
          control: h('textarea', {
            class: 'input',
            id: `emb-field-value-${i}`,
            rows: 2,
            maxlength: 1024,
            placeholder: 'Be kind and respectful to everyone.',
            value: f.value,
            oninput: (e) => {
              f.value = e.target.value;
              paintPreview();
            },
          }),
        }))),
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'action-row' },
          button('Add field', {
            icon: 'plus',
            small: true,
            disabled: fieldsList.length >= MAX_FIELDS,
            onclick: () => {
              st.draft.embed.fields = [...fieldsList, { name: '', value: '', inline: false }];
              ctx.refresh({ focus: `emb-field-name-${fieldsList.length}` });
            },
          }),
          fieldsList.length === 0 && h('p', { class: 'field-hint' }, 'No fields yet.'))));

    // ---- Group 5: Images & footer ----
    const imagesAndFooter = group('Images & footer', null,
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'embed-row' },
          field({
            id: 'emb-thumb',
            label: 'Thumbnail URL',
            hint: 'Small image in the top right.',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-thumb',
              type: 'url',
              maxlength: 2048,
              placeholder: 'https://…',
              value: st.draft.embed.thumbnail,
              oninput: (e) => {
                st.draft.embed.thumbnail = e.target.value;
                paintPreview();
              },
            }),
          }),
          field({
            id: 'emb-image',
            label: 'Image URL',
            hint: 'Large banner at the bottom of the embed.',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-image',
              type: 'url',
              maxlength: 2048,
              placeholder: 'https://…',
              value: st.draft.embed.image,
              oninput: (e) => {
                st.draft.embed.image = e.target.value;
                paintPreview();
              },
            }),
          }))),
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'embed-row' },
          field({
            id: 'emb-footer-text',
            label: 'Footer text',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-footer-text',
              type: 'text',
              maxlength: 2048,
              placeholder: 'Small line at the bottom',
              value: st.draft.embed.footerText,
              oninput: (e) => {
                st.draft.embed.footerText = e.target.value;
                paintPreview();
              },
            }),
          }),
          field({
            id: 'emb-footer-icon',
            label: 'Footer icon URL',
            compact: true,
            control: h('input', {
              class: 'input',
              id: 'emb-footer-icon',
              type: 'url',
              maxlength: 2048,
              placeholder: 'https://…',
              value: st.draft.embed.footerIcon,
              oninput: (e) => {
                st.draft.embed.footerIcon = e.target.value;
                paintPreview();
              },
            }),
          }))),
      field({
        id: 'emb-timestamp',
        label: 'Show timestamp',
        hint: 'Adds the send time next to the footer in Discord.',
        control: h('input', {
          type: 'checkbox',
          role: 'switch',
          class: 'switch',
          id: 'emb-timestamp',
          checked: st.draft.embed.timestamp,
          onchange: (e) => {
            st.draft.embed.timestamp = e.target.checked;
            paintPreview();
          },
        }),
      }));

    // ---- Group 6: Link buttons ----
    const btnList = st.draft.buttons;
    const buttonsGroup = group('Link buttons', `${btnList.length} of ${MAX_BUTTONS} link buttons shown under the message.`,
      ...btnList.map((b, i) => h('div', { class: 'item embed-btn-row' },
        field({
          id: `emb-btn-label-${i}`,
          label: 'Label',
          compact: true,
          control: h('input', {
            class: 'input',
            id: `emb-btn-label-${i}`,
            type: 'text',
            maxlength: 80,
            placeholder: 'Visit website',
            value: b.label,
            oninput: (e) => {
              b.label = e.target.value;
              paintPreview();
            },
          }),
        }),
        field({
          id: `emb-btn-url-${i}`,
          label: 'URL',
          compact: true,
          control: h('input', {
            class: 'input',
            id: `emb-btn-url-${i}`,
            type: 'url',
            maxlength: 2048,
            placeholder: 'https://example.com',
            value: b.url,
            oninput: (e) => {
              b.url = e.target.value;
              paintPreview();
            },
          }),
        }),
        button(null, {
          kind: 'ghost',
          icon: 'trash-2',
          aria: `Remove button ${i + 1}`,
          onclick: () => {
            st.draft.buttons = btnList.filter((_, k) => k !== i);
            ctx.refresh();
          },
        }))),
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'action-row' },
          button('Add link button', {
            icon: 'link',
            small: true,
            disabled: btnList.length >= MAX_BUTTONS,
            onclick: () => {
              st.draft.buttons = [...btnList, { label: '', url: '' }];
              ctx.refresh({ focus: `emb-btn-label-${btnList.length}` });
            },
          }),
          btnList.length === 0 && h('p', { class: 'field-hint' }, 'No buttons yet.'))));

    paintPreview();

    const formCol = h('div', { class: 'form' },
      templatesAndTarget,
      messageAndAuthor,
      embedBody,
      fieldsGroup,
      imagesAndFooter,
      buttonsGroup);

    const stageAside = h('aside', { class: 'stage', 'aria-label': 'Preview' },
      h('div', { class: 'stage-head' },
        h('h2', { class: 'pixel' }, 'In Discord'),
        countBadge),
      stageBody);

    return h('div', { class: 'page-grid' }, formCol, stageAside);
  },
};

// ---- Audit log page -------------------------------------------------------------------------

function getAuditState(ctx) {
  ctx.ui.audit ??= {
    action: 'all',
    entries: [],
    total: 0,
    loading: false,
    loadingMore: false,
    loaded: false,
    error: null,
    seq: 0,
    expanded: new Set(),
  };
  return ctx.ui.audit;
}

async function loadAudit(ctx, st, { reset = true } = {}) {
  const reqSeq = ++st.seq;
  if (reset) {
    st.loading = true;
    st.error = null;
    st.entries = [];
    st.expanded = new Set();
  } else {
    st.loadingMore = true;
  }
  ctx.refresh();

  try {
    const offset = reset ? 0 : st.entries.length;
    const qs = new URLSearchParams({
      action: st.action,
      limit: String(AUDIT_PAGE_SIZE),
      offset: String(offset),
    });
    const res = await ctx.fetch(`/audit?${qs}`);
    if (reqSeq !== st.seq) return;
    const incoming = Array.isArray(res?.entries) ? res.entries : [];
    st.entries = reset ? incoming : [...st.entries, ...incoming];
    st.total = Number(res?.total ?? st.entries.length);
    st.loaded = true;
    st.error = null;
  } catch (error) {
    if (reqSeq !== st.seq) return;
    if (reset) st.error = error.message;
    else ctx.toast(error.message, 'error');
  } finally {
    if (reqSeq === st.seq) {
      st.loading = false;
      st.loadingMore = false;
      ctx.refresh();
    }
  }
}

export const auditPage = {
  key: 'audit',
  module: null,
  label: 'Audit log',
  icon: 'history',
  group: 'Server',
  intro: 'Every dashboard change in this server, who made it, and what changed. Up to 500 recent entries are kept.',
  render(ctx) {
    const st = getAuditState(ctx);
    if (!st.loaded && !st.loading && !st.error) {
      loadAudit(ctx, st, { reset: true });
    }

    const toolbar = h('div', { class: 'log-bar audit-bar' },
      h('div', { class: 'action-row', role: 'group', 'aria-label': 'Filter by action' },
        AUDIT_FILTERS.map(([key, label]) => button(label, {
          kind: st.action === key ? 'secondary' : 'ghost',
          small: true,
          disabled: st.loading,
          onclick: () => {
            if (st.action === key) return;
            st.action = key;
            loadAudit(ctx, st, { reset: true });
          },
        }))),
      h('div', { class: 'action-row' },
        st.loaded && h('span', { class: 'field-hint mono' }, st.total === 1 ? '1 entry' : `${number(st.total)} entries`),
        button('Refresh', {
          kind: 'ghost',
          small: true,
          icon: 'refresh-cw',
          disabled: st.loading,
          onclick: () => loadAudit(ctx, st, { reset: true }),
        })));

    let content;
    if (st.loading && !st.entries.length) {
      content = h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), 'Loading audit log…');
    } else if (st.error) {
      content = alert('error', 'triangle-alert', st.error);
    } else if (!st.entries.length) {
      content = h('p', { class: 'empty' },
        st.action === 'all'
          ? 'No dashboard changes recorded yet. Saves, imports, embeds and role menu publishes appear here.'
          : `No ${AUDIT_FILTERS.find(([k]) => k === st.action)?.[1]?.toLowerCase() ?? st.action} entries recorded yet.`);
    } else {
      const tbodyRows = [];
      for (const entry of st.entries) {
        const [badgeLabel, tone] = AUDIT_BADGES[entry.action] ?? [entry.action, 'muted'];
        const diffList = Array.isArray(entry.diff) ? entry.diff : [];
        const isOpen = st.expanded.has(entry.id);

        tbodyRows.push(h('tr', null,
          h('td', { class: 'nowrap' },
            h('span', { class: 'audit-admin' }, entry.username || 'Unknown')),
          h('td', { class: 'nowrap' },
            h('span', { class: `badge badge-${tone}` }, badgeLabel)),
          h('td', { class: 'audit-summary' }, entry.summary || '—'),
          h('td', { class: 'nowrap' },
            diffList.length > 0
              ? button(plural(diffList.length, 'field'), {
                kind: 'ghost',
                small: true,
                icon: isOpen ? 'chevron-down' : 'chevron-right',
                aria: `${isOpen ? 'Hide' : 'Show'} changed fields`,
                onclick: () => {
                  if (st.expanded.has(entry.id)) st.expanded.delete(entry.id);
                  else st.expanded.add(entry.id);
                  ctx.refresh();
                },
              })
              : h('span', { class: 'muted' }, '—')),
          h('td', { class: 'nowrap muted', title: new Date(entry.createdAt).toLocaleString() }, ago(entry.createdAt))));

        if (isOpen && diffList.length > 0) {
          tbodyRows.push(h('tr', { class: 'audit-diff-row' },
            h('td', { colspan: '5' }, renderDiffList(diffList))));
        }
      }

      const remaining = Math.max(0, st.total - st.entries.length);
      content = h('div', null,
        h('div', { class: 'table-wrap' },
          h('table', { class: 'table' },
            h('thead', null, h('tr', null,
              ['Admin', 'Action', 'Summary', 'Changes', 'When'].map((col) => h('th', { scope: 'col' }, col)))),
            h('tbody', null, tbodyRows))),
        remaining > 0 && h('div', { class: 'action-row audit-more' },
          button(st.loadingMore ? 'Loading…' : `Load more (${number(remaining)} remaining)`, {
            kind: 'secondary',
            small: true,
            disabled: st.loadingMore,
            onclick: () => loadAudit(ctx, st, { reset: false }),
          })));
    }

    return h('div', { class: 'audit-page' }, toolbar, content);
  },
};

// ---- Overview export/import group -----------------------------------------------------------

function parseJsonInput(rawText) {
  const text = rawText.trim();
  if (!text) throw new Error('Choose a JSON file or paste exported settings first.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('That is not valid JSON. Check the file or pasted text and try again.');
  }
}

export function exportImportGroup(ctx) {
  const st = (ctx.ui.exportImport ??= {
    rawText: '',
    stripIds: false,
    preview: null,
    error: null,
    busy: false,
    exporting: false,
  });

  const exportSettings = async () => {
    st.exporting = true;
    ctx.refresh();
    try {
      const data = await ctx.fetch('/export');
      const slug = (ctx.data.guild.name || ctx.data.guild.id)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'server';
      const stamp = new Date().toISOString().slice(0, 10);
      const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = h('a', { href: url, download: `melon-${slug}-${stamp}.json` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      ctx.toast('Downloaded settings backup.', 'success');
    } catch (error) {
      ctx.toast(error.message, 'error');
    } finally {
      st.exporting = false;
      ctx.refresh();
    }
  };

  const runPreview = async () => {
    st.error = null;
    st.preview = null;
    let payload;
    try {
      payload = parseJsonInput(st.rawText);
    } catch (error) {
      st.error = error.message;
      ctx.refresh();
      return;
    }
    st.busy = true;
    ctx.refresh();
    try {
      const res = await ctx.post('/import', { payload, stripIds: st.stripIds, dryRun: true });
      st.preview = {
        changes: Array.isArray(res?.changes) ? res.changes : [],
        stripIds: st.stripIds,
      };
    } catch (error) {
      st.error = error.message;
    } finally {
      st.busy = false;
      ctx.refresh();
    }
  };

  const runApply = async () => {
    st.error = null;
    let payload;
    try {
      payload = parseJsonInput(st.rawText);
    } catch (error) {
      st.error = error.message;
      ctx.refresh();
      return;
    }
    if (!confirm('Apply imported settings to this server? Current values for matching keys will be replaced.')) return;
    st.busy = true;
    ctx.refresh();
    try {
      const res = await ctx.post('/import', { payload, stripIds: st.stripIds, dryRun: false });
      const count = Array.isArray(res?.changes) ? res.changes.length : 0;
      st.preview = null;
      st.rawText = '';
      if (res?.settings) {
        ctx.data.settings = res.settings;
        ctx.applySaved(res.settings);
      }
      ctx.toast(count ? `Imported settings (${plural(count, 'change')} applied).` : 'Imported settings (already up to date).', 'success');
    } catch (error) {
      st.error = error.message;
      ctx.refresh();
    } finally {
      st.busy = false;
    }
  };

  const fileInput = h('input', {
    type: 'file',
    accept: '.json,application/json',
    hidden: true,
    onchange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        st.rawText = await file.text();
        st.preview = null;
        st.error = null;
        ctx.toast(`Loaded ${file.name}. Click Preview changes to inspect before applying.`, 'info');
      } catch {
        st.error = 'Could not read that file.';
      }
      e.target.value = '';
      ctx.refresh();
    },
  });

  const hasText = st.rawText.trim().length > 0;
  const clearBtn = button('Clear', {
    kind: 'ghost',
    small: true,
    disabled: st.busy,
    onclick: () => {
      st.rawText = '';
      st.preview = null;
      st.error = null;
      ctx.refresh();
    },
  });
  clearBtn.hidden = !hasText;

  const previewBtn = button(st.busy ? 'Checking…' : 'Preview changes', {
    kind: 'secondary',
    icon: 'eye',
    disabled: st.busy || !hasText,
    onclick: runPreview,
  });
  const applyBtn = button(st.busy ? 'Applying…' : 'Apply import', {
    kind: 'primary',
    icon: 'upload',
    disabled: st.busy || !hasText,
    onclick: runApply,
  });
  const feedbackSlot = h('div', { class: 'import-feedback' },
    st.error && alert('error', 'triangle-alert', st.error),
    st.preview && (
      st.preview.changes.length === 0
        ? alert('info', 'check', 'No differences found. This server already matches the imported settings.')
        : h('div', { class: 'import-preview' },
          h('p', { class: 'field-label' },
            `${plural(st.preview.changes.length, 'setting')} will change`,
            st.preview.changes.length >= 50 ? ' (showing first 50)' : '',
            st.preview.stripIds ? ' · IDs stripped' : ''),
          renderDiffList(st.preview.changes))));

  const card = group(
    'Backup & clone settings',
    'Export every setting in this server as JSON, or import a backup to restore or clone settings into another server.',
    field({
      id: 'exp-btn',
      label: 'Export settings',
      hint: 'Downloads a portable JSON file of this server’s current settings.',
      control: button(st.exporting ? 'Exporting…' : 'Export settings (JSON)', {
        id: 'exp-btn',
        kind: 'secondary',
        icon: 'download',
        disabled: st.exporting || st.busy,
        onclick: exportSettings,
      }),
    }),
    field({
      id: 'imp-json',
      label: 'Import settings',
      hint: 'Load a JSON export file or paste settings JSON below.',
      stacked: true,
      control: [
        fileInput,
        h('div', { class: 'action-row' },
          button('Choose JSON file', {
            kind: 'secondary',
            small: true,
            icon: 'file-text',
            disabled: st.busy,
            onclick: () => fileInput.click(),
          }),
          clearBtn),
        h('textarea', {
          class: 'input mono',
          id: 'imp-json',
          rows: 5,
          spellcheck: 'false',
          placeholder: '{"format": "melon-settings", "version": 1, "settings": { … }}',
          value: st.rawText,
          disabled: st.busy,
          oninput: (e) => {
            st.rawText = e.target.value;
            const empty = st.rawText.trim().length === 0;
            previewBtn.disabled = st.busy || empty;
            applyBtn.disabled = st.busy || empty;
            clearBtn.hidden = empty;
            if (st.preview || st.error) {
              st.preview = null;
              st.error = null;
              feedbackSlot.replaceChildren();
            }
          },
        }),
      ],
    }),
    field({
      id: 'imp-strip-ids',
      label: 'Strip channel and role IDs',
      hint: 'Use when cloning settings to another server. Resets channel, role and published message IDs so nothing points to another server.',
      control: h('input', {
        type: 'checkbox',
        role: 'switch',
        class: 'switch',
        id: 'imp-strip-ids',
        checked: st.stripIds,
        disabled: st.busy,
        onchange: (e) => {
          st.stripIds = e.target.checked;
          st.preview = null;
          ctx.refresh({ focus: 'imp-strip-ids' });
        },
      }),
    }),
    h('div', { class: 'field field-stacked' },
      h('div', { class: 'action-row' }, previewBtn, applyBtn),
      feedbackSlot));

  card.classList.add('export-import');
  return card;
}
