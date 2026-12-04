// Dashboard page for importing data from other bots. Only what can actually be read is offered.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, no inline scripts or styles.
import { alert, button, group, h, number } from '/ui.js';

const fact = (label, value) => h('div', null, h('dt', null, label), h('dd', { class: 'mono' }, value));

export const importPage = {
  key: 'import', label: 'Import', icon: 'download', group: 'Tools',
  intro: 'Bring member XP over from another bot. Imports only read data; existing values are never lowered.',
  form(ctx) {
    const ranked = ctx.data.stats.ranked;
    const summary = ctx.ui.mee6Result;
    const busy = Boolean(ctx.ui.mee6Busy);
    const run = async (e) => {
      e.currentTarget.disabled = true;
      ctx.ui.mee6Busy = true;
      ctx.toast('Reading the MEE6 leaderboard. On a big server this can take a minute.', 'info', 'loader-circle');
      try {
        const res = await ctx.post('/import/mee6', {});
        ctx.ui.mee6Result = res.summary;
        ctx.toast(`Read ${number(res.summary.players)} players and raised XP for ${number(res.summary.raised)}.`, 'success');
      } catch (error) {
        ctx.ui.mee6Result = null;
        ctx.toast(error.message, 'error');
      }
      ctx.ui.mee6Busy = false;
      ctx.refresh();
    };
    return [
      group('Levels from MEE6', 'MEE6 stores its own XP curve, so each player is mapped by level: the Melon XP for that level, plus their progress inside it. Members Melon already has more XP for are left alone, so importing twice changes nothing the second time.',
        h('div', { class: 'field field-stacked' },
          h('p', { class: 'field-hint' }, `Melon currently has XP for ${number(ranked)} members in this server.`),
          h('div', { class: 'action-row' },
            button(busy ? 'Importing…' : 'Import levels from MEE6', { kind: 'primary', icon: busy ? 'loader-circle' : 'download', disabled: busy, onclick: run })),
          h('p', { class: 'field-hint' }, 'MEE6 must still be in this server, with levels turned on and its leaderboard public. A private leaderboard is refused, and the note above says what to change.'))),
      summary && group('Last import', 'Counts from the run you just did.',
        h('dl', { class: 'facts facts-compact' },
          fact('Players read', number(summary.players)),
          fact('XP raised', number(summary.raised)),
          fact('Already higher', number(summary.kept)),
          fact('Pages read', number(summary.pages))),
        (summary.skipped > 0 || summary.truncated) && alert('warn', 'triangle-alert',
          h('p', null,
            summary.skipped > 0 ? `${number(summary.skipped)} entries were skipped because they had no usable Discord ID. ` : '',
            summary.truncated ? 'The leaderboard has more than 100,000 players, so only the first 100 pages were read.' : ''))),
      group('What can be imported', null,
        h('div', { class: 'field field-stacked' },
          h('p', { class: 'field-hint' }, 'Only the level leaderboard has a public read-only API. MEE6 does not publish welcome messages, automod rules, reaction roles or other settings, so Melon cannot copy them. Set those up in the dashboard instead.'),
          h('p', { class: 'field-hint' }, 'Other bots can be imported the same way if they offer a public export. Nothing is scraped or guessed.'))),
    ];
  },
};
