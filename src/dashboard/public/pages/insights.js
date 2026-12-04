// Live server analytics ("Insights") dashboard page.
// Strict CSP: plain ES module, DOM built with h() and document.createElementNS, no inline styles.
import { alert, button, group, h, icon, number } from '/ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const RANGES = [
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
];

function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function shortDate(isoDay) {
  const parts = String(isoDay ?? '').split('-');
  if (parts.length !== 3) return isoDay;
  const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  if (Number.isNaN(date.getTime())) return isoDay;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function niceMax(maxVal) {
  if (maxVal <= 0) return 4;
  if (maxVal <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(maxVal));
  const scaled = maxVal / pow;
  const step = scaled <= 1.2 ? 1.2 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return Math.ceil(step * pow);
}

function formatAxis(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

function peakInfo(series, field) {
  let best = { day: null, value: 0 };
  for (const row of series) {
    const v = Number(row[field] ?? 0);
    if (v > best.value) best = { day: row.day, value: v };
  }
  return best;
}

function xTickIndices(len) {
  if (len <= 1) return [0];
  if (len <= 7) return Array.from({ length: len }, (_, i) => i);
  const mid = Math.floor((len - 1) / 2);
  return [0, Math.floor(mid / 2), mid, Math.floor((mid + len - 1) / 2), len - 1];
}

function buildAxisFrame(width, height, pad, maxY, series) {
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const layers = [];

  for (const frac of [0, 0.5, 1]) {
    const y = pad.top + plotH * (1 - frac);
    layers.push(
      svgEl('line', {
        class: frac === 0 ? 'chart-axis-base' : 'chart-grid',
        x1: pad.left,
        y1: y.toFixed(1),
        x2: width - pad.right,
        y2: y.toFixed(1),
      }),
      svgEl('text', {
        class: 'chart-label chart-label-y',
        x: pad.left - 8,
        y: (y + 4).toFixed(1),
        'text-anchor': 'end',
      }, formatAxis(maxY * frac)),
    );
  }

  const len = series.length;
  const indices = xTickIndices(len);
  for (const idx of indices) {
    const row = series[idx];
    if (!row) continue;
    const x = len === 1 ? pad.left + plotW / 2 : pad.left + (idx / (len - 1)) * plotW;
    const anchor = idx === 0 ? 'start' : idx === len - 1 ? 'end' : 'middle';
    layers.push(svgEl('text', {
      class: 'chart-label chart-label-x',
      x: x.toFixed(1),
      y: height - 6,
      'text-anchor': anchor,
    }, shortDate(row.day)));
  }

  return { plotW, plotH, layers };
}

function lineAreaChart(series, { field, label, tone, days }) {
  const width = 600;
  const height = 180;
  const pad = { top: 14, right: 14, bottom: 26, left: 42 };
  const values = series.map((r) => Number(r[field] ?? 0));
  const total = values.reduce((a, b) => a + b, 0);
  const rawMax = Math.max(0, ...values);
  const maxY = niceMax(rawMax);
  const peak = peakInfo(series, field);

  const { plotW, plotH, layers } = buildAxisFrame(width, height, pad, maxY, series);
  const len = series.length;
  const xAt = (i) => (len <= 1 ? pad.left + plotW / 2 : pad.left + (i / (len - 1)) * plotW);
  const yAt = (v) => pad.top + plotH - (v / maxY) * plotH;

  const points = values.map((v, i) => [xAt(i), yAt(v), v, series[i].day]);
  const linePath = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const baseY = (pad.top + plotH).toFixed(1);
  const areaPath = points.length
    ? `${linePath} L${points[points.length - 1][0].toFixed(1)} ${baseY} L${points[0][0].toFixed(1)} ${baseY} Z`
    : '';

  const showDots = len <= 31;
  const dots = showDots
    ? points.map(([x, y, v, day]) => svgEl('circle', {
      class: `chart-dot chart-dot-${tone}`,
      cx: x.toFixed(1),
      cy: y.toFixed(1),
      r: len <= 10 ? 3.5 : 2.2,
    }, svgEl('title', {}, `${shortDate(day)}: ${number(v)} ${label.toLowerCase()}`)))
    : [];

  const summary = peak.value > 0
    ? `${label} over the last ${days} days: ${number(total)} total, peak ${number(peak.value)} on ${shortDate(peak.day)}.`
    : `${label} over the last ${days} days: no activity recorded yet.`;

  return svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': summary,
    preserveAspectRatio: 'xMidYMid meet',
  },
  svgEl('title', {}, summary),
  ...layers,
  areaPath && svgEl('path', { class: `chart-area chart-area-${tone}`, d: areaPath }),
  linePath && svgEl('path', { class: `chart-line chart-line-${tone}`, d: linePath }),
  ...dots);
}

function dualLineChart(series, { days }) {
  const width = 600;
  const height = 180;
  const pad = { top: 14, right: 14, bottom: 26, left: 42 };
  const joins = series.map((r) => Number(r.joins ?? 0));
  const leaves = series.map((r) => Number(r.leaves ?? 0));
  const totalJoins = joins.reduce((a, b) => a + b, 0);
  const totalLeaves = leaves.reduce((a, b) => a + b, 0);
  const maxY = niceMax(Math.max(0, ...joins, ...leaves));

  const { plotW, plotH, layers } = buildAxisFrame(width, height, pad, maxY, series);
  const len = series.length;
  const xAt = (i) => (len <= 1 ? pad.left + plotW / 2 : pad.left + (i / (len - 1)) * plotW);
  const yAt = (v) => pad.top + plotH - (v / maxY) * plotH;

  const pathFor = (vals) => vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`).join(' ');
  const showDots = len <= 31;
  const dotsFor = (vals, tone, word) => (showDots
    ? vals.map((v, i) => svgEl('circle', {
      class: `chart-dot chart-dot-${tone}`,
      cx: xAt(i).toFixed(1),
      cy: yAt(v).toFixed(1),
      r: len <= 10 ? 3.5 : 2.1,
    }, svgEl('title', {}, `${shortDate(series[i].day)}: ${number(v)} ${word}`)))
    : []);

  const summary = `Member joins and leaves over the last ${days} days: ${number(totalJoins)} joins and ${number(totalLeaves)} leaves.`;

  return svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': summary,
    preserveAspectRatio: 'xMidYMid meet',
  },
  svgEl('title', {}, summary),
  ...layers,
  series.length && svgEl('path', { class: 'chart-line chart-line-green', d: pathFor(joins) }),
  series.length && svgEl('path', { class: 'chart-line chart-line-red chart-line-dashed', d: pathFor(leaves) }),
  ...dotsFor(joins, 'green', 'joins'),
  ...dotsFor(leaves, 'red', 'leaves'));
}

function barChart(series, { field, label, unit, tone, days }) {
  const width = 600;
  const height = 180;
  const pad = { top: 14, right: 14, bottom: 26, left: 42 };
  const values = series.map((r) => Number(r[field] ?? 0));
  const total = values.reduce((a, b) => a + b, 0);
  const rawMax = Math.max(0, ...values);
  const maxY = niceMax(rawMax);
  const peak = peakInfo(series, field);

  const { plotW, plotH, layers } = buildAxisFrame(width, height, pad, maxY, series);
  const len = Math.max(1, series.length);
  const slot = plotW / len;
  const barW = Math.max(2, Math.min(28, slot * 0.72));
  const baseY = pad.top + plotH;

  const bars = values.map((v, i) => {
    const hPx = v > 0 ? Math.max(2, (v / maxY) * plotH) : 0;
    const x = pad.left + i * slot + (slot - barW) / 2;
    const y = baseY - hPx;
    return svgEl('rect', {
      class: `chart-bar chart-bar-${tone}`,
      x: x.toFixed(1),
      y: y.toFixed(1),
      width: barW.toFixed(1),
      height: hPx.toFixed(1),
      rx: barW >= 6 ? 1.5 : 0,
    }, svgEl('title', {}, `${shortDate(series[i].day)}: ${number(v)} ${unit}`));
  });

  const summary = peak.value > 0
    ? `${label} over the last ${days} days: ${number(total)} ${unit} total, peak ${number(peak.value)} on ${shortDate(peak.day)}.`
    : `${label} over the last ${days} days: no activity recorded yet.`;

  return svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': summary,
    preserveAspectRatio: 'xMidYMid meet',
  },
  svgEl('title', {}, summary),
  ...layers,
  ...bars);
}

const fact = (label, value, sub) => h('div', null,
  h('dt', null, label),
  h('dd', { class: 'mono' }, value),
  sub && h('p', { class: 'insights-fact-sub' }, sub));

function chartCard(title, totalLabel, svgNode, legend = null, empty = false) {
  return h('section', { class: 'group insights-card' },
    h('header', { class: 'group-head insights-card-head' },
      h('div', null,
        h('h2', { class: 'group-title pixel' }, title),
        legend),
      h('span', { class: 'insights-card-total mono' }, totalLabel)),
    h('div', { class: 'insights-chart-body' },
      svgNode,
      empty && h('p', { class: 'field-hint insights-empty-note' }, 'No activity recorded in this period yet.')));
}

function getState(ctx) {
  return (ctx.ui.insights ??= {
    days: 30,
    loading: false,
    loaded: false,
    error: null,
    payload: null,
  });
}

async function loadAnalytics(ctx, st, days = st.days) {
  st.days = days;
  st.loading = true;
  st.error = null;
  ctx.refresh();
  try {
    const payload = await ctx.fetch(`/analytics?days=${days}`);
    if (st.days !== days) return;
    st.payload = payload;
    st.loaded = true;
  } catch (error) {
    if (st.days !== days) return;
    st.error = error.message;
  } finally {
    if (st.days === days) {
      st.loading = false;
      ctx.refresh();
    }
  }
}

export const insightsPage = {
  key: 'insights',
  module: null,
  label: 'Insights',
  icon: 'activity',
  group: 'Server',
  intro: 'What is happening right now, and daily activity for the last 90 days. New numbers show up within a minute.',
  render(ctx) {
    const st = getState(ctx);
    if (!st.loaded && !st.loading && !st.error) {
      loadAnalytics(ctx, st, st.days);
    }

    const toolbar = h('div', { class: 'insights-toolbar' },
      h('div', { class: 'insights-ranges', role: 'group', 'aria-label': 'Time range' },
        RANGES.map(([days, label]) => h('button', {
          type: 'button',
          class: `btn btn-small ${st.days === days ? 'btn-secondary' : 'btn-ghost'}`,
          'aria-pressed': String(st.days === days),
          disabled: st.loading && st.days === days,
          onclick: () => {
            if (st.days !== days) loadAnalytics(ctx, st, days);
          },
        }, h('span', null, label)))),
      button(st.loading ? 'Refreshing…' : 'Refresh', {
        kind: 'ghost',
        small: true,
        icon: st.loading ? 'loader-circle' : 'refresh-cw',
        disabled: st.loading,
        onclick: () => loadAnalytics(ctx, st, st.days),
      }));

    if (st.error && !st.payload) {
      return h('div', { class: 'insights-page' },
        toolbar,
        alert('error', 'triangle-alert', st.error),
        h('div', { class: 'action-row' }, button('Try again', { kind: 'secondary', icon: 'refresh-cw', onclick: () => loadAnalytics(ctx, st, st.days) })));
    }

    if (!st.payload) {
      return h('div', { class: 'insights-page' },
        toolbar,
        h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), 'Loading analytics…'));
    }

    const { now, totals, series, days } = st.payload;
    const net = (totals.joins ?? 0) - (totals.leaves ?? 0);
    const netText = net > 0 ? `+${number(net)}` : number(net);

    const nowPanel = group('Right now', 'Members, people in voice, and messages sent in the last 5 minutes.',
      h('div', { class: 'field field-stacked' },
        h('dl', { class: 'facts insights-now-facts' },
          fact('Members', number(now.members ?? 0), 'Total in server'),
          fact('In voice', number(now.inVoice ?? 0), 'Active right now'),
          fact('Messages (5m)', number(now.messagesLast5m ?? 0), 'Last 5 minutes'))));

    const totalsStrip = h('dl', { class: 'facts insights-totals' },
      fact(`Messages (${days}d)`, number(totals.messages ?? 0)),
      fact(`Joins (${days}d)`, number(totals.joins ?? 0)),
      fact(`Leaves (${days}d)`, number(totals.leaves ?? 0)),
      fact('Net growth', netText),
      fact('Voice time', `${number(totals.voiceMinutes ?? 0)}m`),
      fact('Commands', number(totals.commands ?? 0)));

    const joinsLegend = h('p', { class: 'insights-legend' },
      h('span', { class: 'insights-legend-item' }, h('span', { class: 'insights-swatch insights-swatch-green', 'aria-hidden': 'true' }), 'Joins'),
      h('span', { class: 'insights-legend-item' }, h('span', { class: 'insights-swatch insights-swatch-red', 'aria-hidden': 'true' }), 'Leaves'));

    return h('div', { class: 'insights-page' },
      st.error && alert('error', 'triangle-alert', st.error),
      nowPanel,
      toolbar,
      totalsStrip,
      h('div', { class: 'insights-grid' },
        chartCard(
          'Messages',
          `${number(totals.messages ?? 0)} total`,
          lineAreaChart(series, { field: 'messages', label: 'Messages', tone: 'green', days }),
          null,
          (totals.messages ?? 0) === 0,
        ),
        chartCard(
          'Member joins & leaves',
          `${netText} net`,
          dualLineChart(series, { days }),
          joinsLegend,
          (totals.joins ?? 0) === 0 && (totals.leaves ?? 0) === 0,
        ),
        chartCard(
          'Voice activity',
          `${number(totals.voiceMinutes ?? 0)} min`,
          barChart(series, { field: 'voiceMinutes', label: 'Voice minutes', unit: 'minutes', tone: 'sky', days }),
          null,
          (totals.voiceMinutes ?? 0) === 0,
        ),
        chartCard(
          'Commands used',
          `${number(totals.commands ?? 0)} runs`,
          barChart(series, { field: 'commands', label: 'Commands used', unit: 'commands', tone: 'gold', days }),
          null,
          (totals.commands ?? 0) === 0,
        )));
  },
};
