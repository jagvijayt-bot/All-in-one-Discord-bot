// Tickets v2 dashboard page: multi-category panels, intake forms, claim locks, ratings, and
// an in-dashboard Discord-styled transcript viewer.
// Strict CSP: plain ES module importing only from /ui.js, DOM via h(), styles via CSSOM only.
import {
  ago, alert, button, channelOptions, count, dcEmpty, discord, duration, emoji, fid, fill,
  group, h, icon, md, message, multi, number, pickEmoji, roleOptions, segmented, select, text, toggle,
} from '/ui.js';

const MAX_PANELS = 10;
const MAX_TYPES_PER_PANEL = 5;
const MAX_QUESTIONS_PER_TYPE = 3;
const TRANSCRIPT_PAGE_SIZE = 50;

const MEMBER_TOKENS = ['user', 'user.name', 'user.tag', 'server', 'count'];
const DEFAULT_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';
const DISCORD_CDN_RE = /^https:\/\/cdn\.discordapp\.com\//i;
const SAFE_HTTP_RE = /^https?:\/\/[^\s<>"]+$/i;

const BUTTON_STYLES = [
  { value: 'primary', label: 'Blurple (Primary)' },
  { value: 'secondary', label: 'Grey (Secondary)' },
  { value: 'success', label: 'Green (Success)' },
  { value: 'danger', label: 'Red (Danger)' },
];

// ---- Small helpers --------------------------------------------------------------------------

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const me = (ctx) => `<@${ctx.me.user.id}>`;
const where = (ctx, channelId, missing) => (
  channelId
    ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` }
    : { icon: 'triangle-alert', text: missing }
);

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  const label = ctx.me.modules[key]?.label ?? 'Tickets';
  return alert('warn', 'power', `${label} is off in this server. Switch it on next to the page title to use it.`);
}

function isDiscordCdnUrl(url) {
  return typeof url === 'string' && DISCORD_CDN_RE.test(url.trim());
}

function isSafeHttpUrl(url) {
  return typeof url === 'string' && SAFE_HTTP_RE.test(url.trim());
}

function normalizeColor(value, fallback = '#5865f2') {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;
    if (/^[0-9a-f]{6}$/i.test(trimmed)) return `#${trimmed}`;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 0xffffff) {
    return `#${Math.floor(value).toString(16).padStart(6, '0')}`;
  }
  return fallback;
}

function slug(textValue, fallback = 'ticket') {
  const cleaned = String(textValue ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || fallback;
}

function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function fact(label, value) {
  return h('div', null, h('dt', null, label), h('dd', { class: 'mono' }, value));
}

function ratingBadge(rating, note = '') {
  const n = Number(rating);
  if (!Number.isFinite(n) || n < 1) return h('span', { class: 'muted' }, '—');
  const clamped = Math.min(5, Math.max(1, Math.round(n)));
  return h(
    'span',
    {
      class: 'badge badge-warning ticket-rating',
      title: note ? `${clamped}/5 — ${note}` : `${clamped} out of 5 stars`,
      'aria-label': `${clamped} out of 5 stars`,
    },
    icon('star', 'icon icon-xs'),
    h('span', { class: 'mono' }, `${clamped}/5`),
  );
}

function starterType(label = 'Support', description = '') {
  return {
    label,
    description,
    emoji: '',
    buttonStyle: 'primary',
    category: null,
    supportRoles: [],
    message: '',
    questions: [],
  };
}

function starterPanel() {
  return {
    channel: null,
    title: 'Need help?',
    description: 'Pick a category below to open a private ticket with our team.',
    style: 'buttons',
    messageId: null,
    types: [starterType('Support', 'General questions and help from our team')],
  };
}

async function deleteTranscriptApi(ctx, id) {
  if (typeof ctx.del === 'function') return ctx.del(`/tickets/transcripts/${encodeURIComponent(id)}`);
  const res = await fetch(`/api/guilds/${ctx.data.guild.id}/tickets/transcripts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    location.reload();
    throw Object.assign(new Error('Please sign in again.'), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `The request failed (${res.status}).`), { status: res.status });
  return data;
}

// ---- Emoji picker button for ticket types ---------------------------------------------------

function typeEmojiButton(ctx, path) {
  const id = ctx.label(path, 'Emoji');
  const value = ctx.get(path);
  return h('div', { class: 'field field-stacked field-compact' },
    h('div', { class: 'field-text' }, h('span', { class: 'field-label', id: `${id}-label` }, 'Emoji')),
    h('div', { class: 'field-control' },
      h('button', {
        type: 'button',
        class: 'emoji-pick',
        id,
        'aria-label': value ? 'Change the emoji' : 'Pick an emoji',
        onclick: (e) => pickEmoji(e.currentTarget, {
          title: 'Ticket category emoji',
          serverEmojis: ctx.data.emojis,
          appEmojis: ctx.me.appEmojis,
          onPick: (code) => ctx.set(path, code, { refresh: true, focus: id }),
        }),
      }, value ? emoji(value) : icon('smile'))));
}

// ---- Ticket type editor (nested inside each panel) ------------------------------------------

function ticketTypeCard(ctx, panel, panelIndex, typeItem, typeIndex) {
  const panelBase = `tickets.panels.${panelIndex}`;
  const base = `${panelBase}.types.${typeIndex}`;
  const types = panel.types ?? [];
  const questions = typeItem.questions ?? [];
  const expandedSet = (ctx.ui.ticketExpandedTypes ??= new Set());
  const expandKey = `${panelIndex}:${typeIndex}`;
  const isExpanded = expandedSet.has(expandKey);
  const isSelect = panel.style === 'select';

  const overrideCount =
    (typeItem.category ? 1 : 0) +
    ((typeItem.supportRoles?.length ?? 0) > 0 ? 1 : 0) +
    (typeItem.message?.trim() ? 1 : 0);

  const summaryParts = [];
  if (questions.length > 0) summaryParts.push(`${questions.length} ${questions.length === 1 ? 'question' : 'questions'}`);
  if (overrideCount > 0) summaryParts.push(`${overrideCount} ${overrideCount === 1 ? 'override' : 'overrides'}`);
  const toggleLabel = summaryParts.length > 0
    ? `Overrides & intake questions (${summaryParts.join(' · ')})`
    : 'Overrides & intake questions';

  const removeType = () => {
    const nextTypes = types.filter((_, k) => k !== typeIndex);
    ctx.set(`${panelBase}.types`, nextTypes, { refresh: true });
  };

  const addQuestion = () => {
    const next = [...questions, { label: '', placeholder: '', required: true, long: false }];
    expandedSet.add(expandKey);
    ctx.set(`${base}.questions`, next, { refresh: true, focus: fid(`${base}.questions.${questions.length}.label`) });
  };

  const removeQuestion = (qIndex) => {
    ctx.set(`${base}.questions`, questions.filter((_, k) => k !== qIndex), { refresh: true });
  };

  const questionCards = questions.map((q, qIndex) => {
    const qBase = `${base}.questions.${qIndex}`;
    const reqId = ctx.label(`${qBase}.required`, `Question ${qIndex + 1} required`);
    const longId = ctx.label(`${qBase}.long`, `Question ${qIndex + 1} paragraph`);
    return h('div', { class: 'ticket-question-card' },
      h('div', { class: 'ticket-question-head' },
        h('span', { class: 'ticket-question-num mono' }, `Question ${qIndex + 1}`),
        button(null, {
          kind: 'ghost',
          small: true,
          icon: 'trash-2',
          aria: `Remove question ${qIndex + 1}`,
          onclick: () => removeQuestion(qIndex),
        })),
      h('div', { class: 'ticket-question-grid' },
        text(ctx, `${qBase}.label`, 'Prompt label', null, {
          max: 45,
          required: true,
          placeholder: 'What is your in-game username?',
          compact: true,
        }),
        text(ctx, `${qBase}.placeholder`, 'Placeholder hint', null, {
          max: 100,
          placeholder: 'Optional example inside the input',
          compact: true,
        })),
      h('div', { class: 'checks' },
        h('label', { class: 'check', for: reqId },
          h('input', {
            type: 'checkbox',
            id: reqId,
            checked: Boolean(q.required),
            onchange: (e) => ctx.set(`${qBase}.required`, e.target.checked),
          }),
          h('span', null, 'Required')),
        h('label', { class: 'check', for: longId },
          h('input', {
            type: 'checkbox',
            id: longId,
            checked: Boolean(q.long),
            onchange: (e) => ctx.set(`${qBase}.long`, e.target.checked),
          }),
          h('span', null, 'Paragraph (multi-line)'))));
  });

  return h('div', { class: 'ticket-type-card' },
    h('div', { class: 'ticket-type-row' },
      text(ctx, `${base}.label`, `Ticket type ${typeIndex + 1}`, null, {
        max: 80,
        required: true,
        placeholder: 'Support',
        compact: true,
      }),
      isSelect
        ? text(ctx, `${base}.description`, 'Dropdown description', null, {
          max: 100,
          placeholder: 'Short note shown under the option',
          compact: true,
        })
        : select(ctx, `${base}.buttonStyle`, 'Button color', null, BUTTON_STYLES, {
          none: null,
          compact: true,
        }),
      typeEmojiButton(ctx, `${base}.emoji`),
      button(null, {
        kind: 'ghost',
        icon: 'trash-2',
        aria: `Remove ticket type ${typeIndex + 1}`,
        disabled: types.length <= 1,
        title: types.length <= 1 ? 'Each panel needs at least one ticket type' : `Remove ${typeItem.label || `type ${typeIndex + 1}`}`,
        onclick: removeType,
      })),
    h('div', { class: 'ticket-type-toggle-row' },
      button(toggleLabel, {
        kind: 'ghost',
        small: true,
        icon: isExpanded ? 'chevron-down' : 'chevron-right',
        id: `ticket-expand-${panelIndex}-${typeIndex}`,
        onclick: () => {
          if (isExpanded) expandedSet.delete(expandKey);
          else expandedSet.add(expandKey);
          ctx.refresh({ focus: `ticket-expand-${panelIndex}-${typeIndex}` });
        },
      })),
    isExpanded && h('div', { class: 'ticket-type-details' },
      select(ctx, `${base}.category`, 'Category override', 'Overrides the default ticket category for this type.', channelOptions(ctx.data, ['category']), { none: 'Use default category' }),
      multi(ctx, `${base}.supportRoles`, 'Support team override', 'Overrides the default support roles when left non-empty.', roleOptions(ctx.data), { max: 10 }),
      text(ctx, `${base}.message`, 'First message override', 'Leave empty to use the default first message.', {
        multiline: true,
        rows: 2,
        max: 2000,
        tokens: MEMBER_TOKENS,
        placeholder: 'Optional opening message for this category…',
      }),
      h('div', { class: 'field field-stacked' },
        h('div', { class: 'field-text' },
          h('span', { class: 'field-label' }, 'Intake modal questions'),
          h('p', { class: 'field-hint' }, 'Ask up to 3 questions in a Discord modal before the ticket channel opens. Answers are posted in the ticket and saved in the transcript.')),
        h('div', { class: 'field-control' },
          questions.length > 0 && h('div', { class: 'ticket-questions' }, questionCards),
          h('div', { class: 'action-row' },
            button('Add question', {
              small: true,
              icon: 'plus',
              disabled: questions.length >= MAX_QUESTIONS_PER_TYPE,
              onclick: addQuestion,
            }),
            questions.length === 0 && h('p', { class: 'field-hint' }, 'No intake questions — clicking opens a ticket immediately.'))))));
}

// ---- Discord preview helpers ----------------------------------------------------------------

function discordSelectPreview(types, fallbackEmoji) {
  const rows = types.length > 0 ? types : [starterType('Support', 'General help from our team')];
  return h('div', { class: 'dc-select-wrap' },
    h('div', { class: 'dc-select' },
      h('span', { class: 'dc-select-placeholder' }, 'Select a ticket category…'),
      icon('chevron-down', 'icon icon-xs')),
    h('div', { class: 'dc-select-menu' },
      rows.map((ty, idx) => h('div', { class: 'dc-select-opt' },
        (ty.emoji || (idx === 0 && fallbackEmoji)) && emoji(ty.emoji || fallbackEmoji, 'dc-emoji'),
        h('div', { class: 'dc-select-opt-text' },
          h('p', { class: 'dc-select-opt-label' }, ty.label?.trim() || `Category ${idx + 1}`),
          ty.description?.trim() && h('p', { class: 'dc-select-opt-desc' }, ty.description.trim()))))));
}

// ---- Transcript viewer & list (extra section) -----------------------------------------------

function renderTranscriptEmbed(emb, names) {
  const fields = Array.isArray(emb?.fields) ? emb.fields : [];
  return h('div', { class: 'dc-embed', style: { '--bar': normalizeColor(emb?.color, '#4e5058') } },
    h('div', { class: 'dc-embed-main' },
      emb?.title && h('p', { class: 'dc-embed-title' }, md(emb.title, names)),
      emb?.description && h('div', { class: 'dc-embed-text' }, md(emb.description, names)),
      fields.length > 0 && h('div', { class: 'dc-fields' }, fields.map((f) => h('div', { class: `dc-field${f.inline ? ' inline' : ''}` },
        h('p', { class: 'dc-field-name' }, f.name ?? ''),
        h('div', { class: 'dc-field-value' }, md(f.value ?? '', names)))))));
}

function renderTranscriptAttachment(att) {
  const url = typeof att?.url === 'string' ? att.url.trim() : '';
  const name = att?.name || 'attachment';
  const safeUrl = isSafeHttpUrl(url) ? url : null;
  const canInlineImg = Boolean(att?.isImage && safeUrl && isDiscordCdnUrl(safeUrl));

  if (canInlineImg) {
    return h('div', { class: 'ticket-attach-media' },
      h('a', { href: safeUrl, target: '_blank', rel: 'noopener', class: 'ticket-attach-img-link' },
        h('img', { class: 'dc-attachment', src: safeUrl, alt: name, loading: 'lazy' })),
      h('a', { href: safeUrl, target: '_blank', rel: 'noopener', class: 'ticket-attach-chip' },
        icon('image', 'icon icon-xs'),
        h('span', null, name),
        icon('external-link', 'icon icon-xs')));
  }

  if (safeUrl) {
    return h('a', { href: safeUrl, target: '_blank', rel: 'noopener', class: 'ticket-attach-chip' },
      icon(att?.isImage ? 'image' : 'file-text', 'icon icon-xs'),
      h('span', null, name),
      icon('external-link', 'icon icon-xs'));
  }

  return h('span', { class: 'ticket-attach-chip' },
    icon(att?.isImage ? 'image' : 'file-text', 'icon icon-xs'),
    h('span', null, name));
}

function renderTranscriptMessage(m, names) {
  const avatar = isDiscordCdnUrl(m.authorAvatar) ? m.authorAvatar : DEFAULT_AVATAR;
  const embeds = Array.isArray(m.embeds) ? m.embeds : [];
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  const hasContent = typeof m.content === 'string' && m.content.trim().length > 0;
  const timeText = formatDateTime(m.timestamp);

  return h('article', { class: 'dc-msg' },
    h('div', { class: 'dc-row' },
      h('img', { class: 'dc-avatar', src: avatar, alt: '', loading: 'lazy' }),
      h('div', { class: 'dc-body' },
        h('p', { class: 'dc-head' },
          h('span', { class: 'dc-name' }, m.authorName || 'Unknown user'),
          m.bot && h('span', { class: 'dc-tag' }, 'APP'),
          timeText && h('span', { class: 'dc-time' }, timeText)),
        hasContent && h('div', { class: 'dc-content' }, md(m.content, names)),
        !hasContent && embeds.length === 0 && attachments.length === 0 && h('p', { class: 'dc-footnote' }, '(empty message)'),
        embeds.map((emb) => renderTranscriptEmbed(emb, names)),
        attachments.length > 0 && h('div', { class: 'ticket-attachments' }, attachments.map(renderTranscriptAttachment)))));
}

function createExtraSection(ctx) {
  const guildId = ctx.data.guild.id;
  const st = {
    stats: { open: ctx.data.stats?.tickets ?? 0, closed: 0, averageRating: null, ratedCount: 0, categories: [] },
    transcripts: [],
    total: 0,
    q: '',
    category: '',
    loading: true,
    loadingMore: false,
    error: null,
    listSeq: 0,

    activeId: null,
    detail: null,
    detailLoading: false,
    detailError: null,
    detailSeq: 0,
    deleting: false,
  };

  let searchTimer = null;
  let lastCategoriesKey = '';

  const statsWrap = h('div', { class: 'ticket-stats-wrap' });
  const viewerWrap = h('div', { class: 'ticket-viewer-wrap', hidden: true });
  const tableWrap = h('div', { class: 'ticket-table-wrap' });

  const searchInput = h('input', {
    type: 'search',
    class: 'input ticket-search-input',
    placeholder: 'Search channel, member, or #id…',
    'aria-label': 'Search transcripts',
    oninput: (e) => {
      st.q = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadList({ reset: true }), 260);
    },
    onkeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(searchTimer);
        loadList({ reset: true });
      }
    },
  });

  const catSelect = h('select', {
    class: 'select ticket-filter-select',
    'aria-label': 'Filter transcripts by category',
    onchange: (e) => {
      st.category = e.target.value;
      loadList({ reset: true });
    },
  }, h('option', { value: '' }, 'All categories'));

  const totalHint = h('span', { class: 'field-hint mono' });
  const refreshBtn = button('Refresh', {
    kind: 'ghost',
    small: true,
    icon: 'refresh-cw',
    onclick: () => loadList({ reset: true }),
  });

  const toolbar = h('div', { class: 'ticket-toolbar' },
    h('div', { class: 'ticket-toolbar-filters' }, searchInput, catSelect),
    h('div', { class: 'action-row' }, totalHint, refreshBtn));

  const listWrap = h('div', { class: 'ticket-list-wrap' }, toolbar, tableWrap);

  const section = h('section', { class: 'block ticket-extra' },
    h('header', { class: 'block-head' },
      h('h2', { class: 'pixel' }, 'Support stats & transcripts'),
      h('p', { class: 'group-intro' }, 'Closed ticket logs, intake answers, and post-close satisfaction ratings.')),
    statsWrap,
    viewerWrap,
    listWrap);

  function syncTranscriptUrl(id) {
    try {
      const url = new URL(location.href);
      if (id) url.searchParams.set('transcript', String(id));
      else url.searchParams.delete('transcript');
      history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // ignore history errors in non-browser contexts
    }
  }

  function renderStats() {
    const s = st.stats ?? {};
    const avg = s.ratedCount > 0 && s.averageRating != null && Number.isFinite(Number(s.averageRating))
      ? `${Number(s.averageRating).toFixed(1)} / 5`
      : '—';
    statsWrap.replaceChildren(
      h('dl', { class: 'facts' },
        fact('Open tickets', number(s.open ?? 0)),
        fact('Closed transcripts', number(s.closed ?? st.total ?? 0)),
        fact('Average rating', avg),
        fact('Rated tickets', number(s.ratedCount ?? 0))));
  }

  function renderViewer() {
    if (!st.activeId) {
      viewerWrap.hidden = true;
      viewerWrap.replaceChildren();
      listWrap.hidden = false;
      return;
    }

    viewerWrap.hidden = false;
    listWrap.hidden = true;

    const backBtn = button('Back to list', {
      kind: 'secondary',
      small: true,
      icon: 'arrow-left',
      onclick: () => {
        st.activeId = null;
        st.detail = null;
        st.detailError = null;
        syncTranscriptUrl(null);
        renderViewer();
      },
    });

    if (st.detailLoading) {
      viewerWrap.replaceChildren(
        h('div', { class: 'ticket-viewer-bar' }, backBtn),
        h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), `Loading transcript #${st.activeId}…`));
      return;
    }

    if (st.detailError) {
      viewerWrap.replaceChildren(
        h('div', { class: 'ticket-viewer-bar' }, backBtn),
        alert('error', 'triangle-alert', st.detailError));
      return;
    }

    const t = st.detail;
    if (!t) {
      viewerWrap.replaceChildren(
        h('div', { class: 'ticket-viewer-bar' }, backBtn),
        h('p', { class: 'empty' }, 'Transcript not found.'));
      return;
    }

    const openMs = t.openedAt && t.closedAt ? Math.max(0, t.closedAt - t.openedAt) : null;
    const answers = Array.isArray(t.answers) ? t.answers.filter((a) => a && (a.question || a.answer)) : [];
    const messages = Array.isArray(t.messages) ? t.messages : [];
    const txtUrl = `/api/guilds/${guildId}/tickets/transcripts/${encodeURIComponent(t.id)}/text`;

    const handleDelete = async () => {
      if (st.deleting) return;
      if (!confirm(`Delete transcript #${t.id} (#${t.channelName || 'ticket'})? This cannot be undone.`)) return;
      st.deleting = true;
      renderViewer();
      try {
        await deleteTranscriptApi(ctx, t.id);
        st.deleting = false;
        st.activeId = null;
        st.detail = null;
        syncTranscriptUrl(null);
        ctx.toast(`Deleted transcript #${t.id}.`, 'success');
        renderViewer();
        loadList({ reset: true });
      } catch (error) {
        st.deleting = false;
        ctx.toast(error.message, 'error');
        renderViewer();
      }
    };

    const headerBar = h('div', { class: 'ticket-viewer-bar' },
      h('div', { class: 'ticket-viewer-title' },
        backBtn,
        h('h3', { class: 'ticket-viewer-name' }, `#${t.channelName || 'ticket'}`),
        t.categoryName && h('span', { class: 'badge badge-info' }, t.categoryName),
        h('span', { class: 'mono muted ticket-viewer-id' }, `#${t.id}`)),
      h('div', { class: 'action-row' },
        h('a', {
          class: 'btn btn-secondary btn-small',
          href: txtUrl,
          download: `${slug(t.channelName, `ticket-${t.id}`)}.txt`,
        }, icon('download'), h('span', null, 'Download .txt')),
        button(st.deleting ? 'Deleting…' : 'Delete', {
          kind: 'ghost',
          small: true,
          icon: 'trash-2',
          disabled: st.deleting,
          onclick: handleDelete,
        })));

    const metaFacts = h('dl', { class: 'facts facts-compact ticket-meta-facts' },
      fact('Opened by', t.username || t.userId || 'Unknown'),
      fact('Claimed by', t.claimedByName || (t.claimedBy ? t.claimedBy : 'Unclaimed')),
      fact('Closed by', t.closedByName || t.closedBy || 'Unknown'),
      fact('Duration', openMs !== null ? duration(openMs) : '—'),
      h('div', null,
        h('dt', null, 'Rating'),
        h('dd', null, t.rating ? ratingBadge(t.rating, t.ratingNote) : h('span', { class: 'muted' }, 'Unrated'))));

    const noteAlert = t.ratingNote
      ? alert('info', 'star', h('strong', null, 'Member feedback: '), t.ratingNote)
      : null;

    const answersCard = answers.length > 0
      ? group(
        'Intake answers',
        'Submitted by the member when opening this ticket.',
        h('dl', { class: 'ticket-answers-list' },
          answers.map((item) => h('div', { class: 'ticket-answer-item' },
            h('dt', { class: 'ticket-answer-q' }, item.question || 'Question'),
            h('dd', { class: 'ticket-answer-a' }, item.answer || '—')))))
      : null;

    const chatLog = h('div', { class: 'ticket-chat-wrap' },
      h('div', { class: 'ticket-chat-head' },
        h('span', { class: 'mono muted' }, `${number(messages.length)} ${messages.length === 1 ? 'message' : 'messages'}`),
        t.closedAt && h('span', { class: 'muted', title: new Date(t.closedAt).toLocaleString() }, `Closed ${ago(t.closedAt)}`)),
      discord(
        messages.length > 0
          ? messages.map((m) => renderTranscriptMessage(m, ctx.names))
          : dcEmpty('message-square', 'No messages were recorded in this transcript.')));

    viewerWrap.replaceChildren(
      headerBar,
      metaFacts,
      noteAlert || '',
      answersCard || '',
      chatLog);
  }

  function renderList() {
    const categories = Array.isArray(st.stats?.categories) ? st.stats.categories : [];
    const catKey = `${categories.join('\u0000')}\u0001${st.category}`;
    if (catKey !== lastCategoriesKey) {
      lastCategoriesKey = catKey;
      catSelect.replaceChildren(
        h('option', { value: '' }, 'All categories'),
        ...categories.map((cat) => h('option', { value: cat }, cat)),
        ...(st.category && !categories.includes(st.category) ? [h('option', { value: st.category }, st.category)] : []),
      );
      catSelect.value = st.category;
    }

    totalHint.hidden = st.loading;
    totalHint.textContent = `${number(st.total)} ${st.total === 1 ? 'transcript' : 'transcripts'}`;
    refreshBtn.disabled = st.loading;

    let content;
    if (st.loading && st.transcripts.length === 0) {
      content = h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), 'Loading transcripts…');
    } else if (st.error) {
      content = alert('error', 'triangle-alert', st.error);
    } else if (st.transcripts.length === 0) {
      content = h('p', { class: 'empty' },
        st.q.trim() || st.category
          ? 'No transcripts match your current search or category filter.'
          : 'No closed ticket transcripts yet. Closed tickets appear here automatically.');
    } else {
      const remaining = Math.max(0, st.total - st.transcripts.length);
      content = h('div', null,
        h('div', { class: 'table-wrap' },
          h('table', { class: 'table' },
            h('thead', null,
              h('tr', null,
                h('th', { scope: 'col', class: 'num' }, '#'),
                h('th', { scope: 'col' }, 'Channel'),
                h('th', { scope: 'col' }, 'Opened by'),
                h('th', { scope: 'col' }, 'Claimed by'),
                h('th', { scope: 'col' }, 'Closed by'),
                h('th', { scope: 'col', class: 'num' }, 'Duration'),
                h('th', { scope: 'col', class: 'num' }, 'Messages'),
                h('th', { scope: 'col' }, 'Rating'),
                h('th', { scope: 'col' }, 'Closed'),
                h('th', { scope: 'col' }, ''))),
            h('tbody', null, st.transcripts.map((row) => {
              const dur = row.openedAt && row.closedAt ? duration(Math.max(0, row.closedAt - row.openedAt)) : '—';
              return h('tr', null,
                h('td', { class: 'num' }, `#${row.id}`),
                h('td', null,
                  h('div', { class: 'ticket-cell-channel' },
                    h('span', { class: 'mono' }, `#${row.channelName || 'ticket'}`),
                    row.categoryName && h('span', { class: 'badge badge-info' }, row.categoryName))),
                h('td', null, row.username || row.userId || '—'),
                h('td', null, row.claimedByName || (row.claimedBy ? row.claimedBy : h('span', { class: 'muted' }, '—'))),
                h('td', null, row.closedByName || row.closedBy || '—'),
                h('td', { class: 'num' }, dur),
                h('td', { class: 'num' }, number(row.messageCount ?? 0)),
                h('td', { class: 'nowrap' }, ratingBadge(row.rating, row.ratingNote)),
                h('td', {
                  class: 'nowrap muted',
                  title: row.closedAt ? new Date(row.closedAt).toLocaleString() : '',
                }, row.closedAt ? ago(row.closedAt) : '—'),
                h('td', { class: 'nowrap' },
                  button('View', {
                    kind: 'secondary',
                    small: true,
                    icon: 'eye',
                    onclick: () => openTranscript(row.id),
                  })));
            })))),
        remaining > 0 && h('div', { class: 'action-row' },
          button(st.loadingMore ? 'Loading…' : `Load more (${number(remaining)} remaining)`, {
            kind: 'secondary',
            small: true,
            disabled: st.loadingMore,
            onclick: () => loadList({ reset: false }),
          })));
    }

    tableWrap.replaceChildren(content);
  }

  async function loadList({ reset = true } = {}) {
    const seq = ++st.listSeq;
    if (reset) {
      st.loading = true;
      st.error = null;
    } else {
      st.loadingMore = true;
    }
    renderList();

    try {
      const offset = reset ? 0 : st.transcripts.length;
      const qs = new URLSearchParams({
        limit: String(TRANSCRIPT_PAGE_SIZE),
        offset: String(offset),
        q: st.q.trim(),
        category: st.category,
      });
      const res = await ctx.fetch(`/tickets/transcripts?${qs}`);
      if (seq !== st.listSeq) return;
      const incoming = Array.isArray(res?.transcripts) ? res.transcripts : [];
      st.transcripts = reset ? incoming : [...st.transcripts, ...incoming];
      st.total = Number(res?.total ?? st.transcripts.length);
      if (res?.stats && typeof res.stats === 'object') st.stats = res.stats;
      st.error = null;
    } catch (error) {
      if (seq !== st.listSeq) return;
      if (reset) st.error = error.message;
      else ctx.toast(error.message, 'error');
    } finally {
      if (seq === st.listSeq) {
        st.loading = false;
        st.loadingMore = false;
        renderStats();
        renderList();
      }
    }
  }

  async function openTranscript(id, { updateUrl = true } = {}) {
    const seq = ++st.detailSeq;
    st.activeId = String(id);
    st.detail = null;
    st.detailError = null;
    st.detailLoading = true;
    if (updateUrl) syncTranscriptUrl(st.activeId);
    renderViewer();
    viewerWrap.scrollIntoView?.({ block: 'nearest' });

    try {
      const res = await ctx.fetch(`/tickets/transcripts/${encodeURIComponent(id)}`);
      if (seq !== st.detailSeq) return;
      st.detail = res;
      st.detailError = null;
    } catch (error) {
      if (seq !== st.detailSeq) return;
      st.detailError = error.message;
    } finally {
      if (seq === st.detailSeq) {
        st.detailLoading = false;
        renderViewer();
      }
    }
  }

  renderStats();
  renderList();
  loadList({ reset: true });

  const deepLinkId = new URLSearchParams(location.search).get('transcript');
  if (deepLinkId && deepLinkId.trim()) {
    openTranscript(deepLinkId.trim(), { updateUrl: false });
  }

  return section;
}

// ---- Exported Tickets v2 page definition ----------------------------------------------------

export const ticketsPage = {
  key: 'tickets',
  module: 'tickets',
  label: 'Tickets',
  icon: 'ticket',
  group: 'Tools',
  intro: 'Create multi-category ticket panels with optional intake modal questions, claim locks, star ratings, and searchable transcripts.',

  form(ctx) {
    const panels = ctx.get('tickets.panels') ?? [];
    const publishingIndex = ctx.ui.ticketPublishing;

    const publishPanel = async (i) => {
      ctx.ui.ticketPublishing = i;
      ctx.refresh();
      try {
        const res = await ctx.post(`/tickets/panels/${i}/publish`, {});
        ctx.ui.ticketPublishing = null;
        if (res?.settings) ctx.applySaved(res.settings);
        else ctx.refresh();
        const ch = ctx.channel(panels[i]?.channel);
        ctx.toast(
          panels[i]?.messageId
            ? `Updated ticket panel${ch ? ` in #${ch}` : ''}.`
            : `Posted ticket panel${ch ? ` in #${ch}` : ''}.`,
          'success',
        );
      } catch (error) {
        ctx.ui.ticketPublishing = null;
        ctx.toast(error.message, 'error');
        ctx.refresh();
      }
    };

    const defaultsGroup = group(
      'Defaults & workflow',
      'Fallback settings shared by every panel unless a ticket category overrides them.',
      select(ctx, 'tickets.category', 'Default category', 'New ticket channels are created here.', channelOptions(ctx.data, ['category']), { none: 'No category' }),
      multi(ctx, 'tickets.supportRoles', 'Default support team', 'These roles can see every ticket. Members with Manage Channels always can.', roleOptions(ctx.data), { max: 10 }),
      select(ctx, 'tickets.logChannel', 'Transcript log channel', 'Closed tickets are logged here with a summary and transcript.', channelOptions(ctx.data), { none: 'Off' }),
      text(ctx, 'tickets.message', 'Default first message', 'Posted inside each new ticket channel.', { multiline: true, rows: 3, max: 2000, tokens: MEMBER_TOKENS }),
      count(ctx, 'tickets.limit', 'Open tickets per member', null, { min: 1, max: 5 }),
      toggle(ctx, 'tickets.ratings', 'Post-close star ratings', 'Ask members for a 1–5 star rating in DMs after a ticket closes.'),
      toggle(ctx, 'tickets.claimLock', 'Claim lock', 'Lock claimed tickets so only the claimer or admins can unclaim.'),
    );

    const panelGroups = panels.map((panel, i) => {
      const base = `tickets.panels.${i}`;
      const types = panel.types ?? [];
      const isPublishing = publishingIndex === i;
      const hasNamedType = types.some((ty) => ty.label?.trim());
      const blocked = ctx.dirty()
        ? 'Save your changes first.'
        : !panel.channel
          ? 'Pick a channel first.'
          : !hasNamedType
            ? 'Add at least one ticket type with a label.'
            : null;

      return group(
        panel.title?.trim() || `Panel ${i + 1}`,
        panel.messageId
          ? 'Posted. Publishing again updates the same Discord message.'
          : 'Not posted yet. Save your changes, then post the panel.',
        select(ctx, `${base}.channel`, 'Panel channel', 'Where the ticket panel message is posted.', channelOptions(ctx.data)),
        text(ctx, `${base}.title`, 'Panel title', null, { max: 256, required: true, placeholder: 'Need help?' }),
        text(ctx, `${base}.description`, 'Description', null, {
          multiline: true,
          rows: 2,
          max: 2000,
          placeholder: 'Pick a category below to open a private ticket with our team.',
        }),
        segmented(
          ctx,
          `${base}.style`,
          'Panel style',
          'Buttons show up to 5 colored buttons; Dropdown menu uses a Discord select menu with descriptions.',
          [['buttons', 'Buttons'], ['select', 'Dropdown menu']],
          { refresh: true },
        ),
        h('div', { class: 'field field-stacked' },
          h('div', { class: 'field-text' },
            h('span', { class: 'field-label' }, `Ticket types (${types.length}/${MAX_TYPES_PER_PANEL})`),
            h('p', { class: 'field-hint' }, 'Each type opens a ticket with its own optional category, support roles, opening message, and intake form.')),
          h('div', { class: 'field-control' },
            types.length > 0
              ? h('div', { class: 'ticket-types' }, types.map((ty, j) => ticketTypeCard(ctx, panel, i, ty, j)))
              : h('p', { class: 'empty' }, 'No ticket types yet. Add at least one before posting this panel.'))),
        h('div', { class: 'field field-stacked' },
          h('div', { class: 'action-row' },
            button('Add ticket type', {
              icon: 'plus',
              disabled: types.length >= MAX_TYPES_PER_PANEL,
              onclick: () => ctx.set(
                `${base}.types`,
                [...types, starterType('')],
                { refresh: true, focus: fid(`${base}.types.${types.length}.label`) },
              ),
            }),
            button(
              isPublishing ? 'Working…' : panel.messageId ? 'Update panel' : 'Post panel',
              {
                kind: 'primary',
                icon: panel.messageId ? 'refresh-cw' : 'upload',
                disabled: isPublishing || Boolean(blocked),
                onclick: () => publishPanel(i),
              },
            ),
            button('Delete panel', {
              kind: 'ghost',
              icon: 'trash-2',
              onclick: () => ctx.set('tickets.panels', panels.filter((_, k) => k !== i), { refresh: true }),
            }),
            blocked && h('p', { class: 'field-hint' }, blocked))));
    });

    return [
      moduleOff(ctx, 'tickets'),
      defaultsGroup,
      ...panelGroups,
      h('div', { class: 'action-row' },
        button('New ticket panel', {
          icon: 'plus',
          disabled: panels.length >= MAX_PANELS,
          onclick: () => ctx.set(
            'tickets.panels',
            [...panels, starterPanel()],
            { refresh: true, focus: fid(`tickets.panels.${panels.length}.title`) },
          ),
        }),
        panels.length === 0 && h('p', { class: 'field-hint' }, 'No custom panels yet. Create one to post multi-category panels directly from the dashboard.')),
    ];
  },

  preview(ctx) {
    const t = ctx.get('tickets');
    const panels = t.panels ?? [];
    const hasCustomPanel = panels.length > 0;
    const panel = hasCustomPanel ? panels[0] : starterPanel();
    const types = panel.types?.length ? panel.types : [starterType('Support', 'General questions and help from our team')];
    const firstType = types[0];
    const isSelect = panel.style === 'select';

    const panelMsg = bot(ctx, {
      where: hasCustomPanel
        ? where(ctx, panel.channel, 'No panel channel picked')
        : { icon: 'hash', text: 'Create a panel or use /ticket panel' },
      embeds: [{
        color: ctx.color('primary'),
        title: `${ctx.e('ticket')} ${panel.title?.trim() || 'Need help?'}`,
        text: panel.description || 'Pick a category below to open a private ticket with our team.',
        footer: ctx.me.brand.footer,
      }],
      buttons: isSelect
        ? []
        : types.map((ty, idx) => ({
          label: ty.label?.trim() || `Category ${idx + 1}`,
          emoji: ty.emoji || (idx === 0 ? ctx.e('ticket') : ''),
          style: ty.buttonStyle || 'primary',
        })),
      footnote: hasCustomPanel && panels.length > 1
        ? `Showing panel 1 of ${panels.length}`
        : null,
    });

    if (isSelect) {
      const body = panelMsg.querySelector('.dc-body');
      const selectNode = discordSelectPreview(types, ctx.e('ticket'));
      const foot = body?.querySelector('.dc-footnote');
      if (body && foot) body.insertBefore(selectNode, foot);
      else body?.append(selectNode);
    }

    const effectiveRoles = firstType?.supportRoles?.length ? firstType.supportRoles : (t.supportRoles ?? []);
    const staffMentions = effectiveRoles.map((id) => `<@&${id}>`).join(' ');
    const effectiveMsg = firstType?.message?.trim() || t.message || 'Thanks for reaching out, {user}.';
    const userSlug = slug(ctx.me.user.username, 'member');
    const catLabel = firstType?.label?.trim() || 'Ticket';
    const chanName = hasCustomPanel
      ? `${slug(catLabel, 'ticket')}-${userSlug}`
      : `ticket-${userSlug}`;

    const fields = [
      { name: 'Opened by', value: me(ctx), inline: true },
      { name: 'Status', value: 'Unclaimed', inline: true },
    ];
    for (const [idx, q] of (firstType?.questions ?? []).entries()) {
      fields.push({
        name: q.label?.trim() || `Question ${idx + 1}`,
        value: q.placeholder?.trim() || 'Member response appears here…',
      });
    }

    const footnotes = [];
    if (t.claimLock) footnotes.push('Claim lock on');
    if (t.ratings) footnotes.push('1–5 star DM rating on close');

    const openedMsg = bot(ctx, {
      where: { text: `#${chanName}` },
      content: `${me(ctx)}${staffMentions ? ` ${staffMentions}` : ''}`,
      embeds: [{
        color: ctx.color('primary'),
        title: `${ctx.e('ticket')} ${catLabel}`,
        text: fill(effectiveMsg, ctx.vars),
        fields,
      }],
      buttons: [
        { label: 'Claim', emoji: ctx.e('user'), style: 'secondary' },
        { label: 'Close ticket', emoji: ctx.e('lock'), style: 'danger' },
      ],
      footnote: footnotes.length ? footnotes.join(' · ') : null,
    });

    return [panelMsg, openedMsg];
  },

  extra: (ctx) => createExtraSection(ctx),
};
