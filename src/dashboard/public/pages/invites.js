// Dashboard page for the Invite tracker module.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, no inline scripts or styles.
import { alert, button, count, fid, group, h, icon, message, number, roleOptions, select, toggle } from '/ui.js';

const DEFAULT_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';
const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const me = (ctx) => `<@${ctx.me.user.id}>`;
const where = (ctx, channelId, missing) => (channelId ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` } : { icon: 'triangle-alert', text: missing });

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  return alert('warn', 'power', `${ctx.me.modules[key].label} is off in this server. Switch it on next to the page title to use it.`);
}

function inviteLeaderboardBlock(ctx) {
  let page = 1;
  const rows = h('tbody');
  const more = button('Show more', { small: true });
  const add = (list) => {
    for (const r of list) {
      rows.append(h('tr', null,
        h('td', { class: 'num' }, `#${r.rank}`),
        h('td', null, h('span', { class: 'who' }, h('img', { class: 'avatar-sm', src: r.avatarUrl ?? DEFAULT_AVATAR, alt: '', loading: 'lazy' }), r.name)),
        h('td', { class: 'num' }, number(r.total)),
        h('td', { class: 'num' }, number(r.regular)),
        h('td', { class: 'num' }, number(r.leaves)),
        h('td', { class: 'num' }, number(r.fakes))));
    }
    more.hidden = list.length < 10;
  };
  more.addEventListener('click', async () => {
    more.disabled = true;
    try {
      page += 1;
      add(await ctx.fetch(`/invites/leaderboard?page=${page}`));
    } catch (error) {
      ctx.toast(error.message, 'error');
    }
    more.disabled = false;
  });

  const body = h('div', { class: 'loading' }, icon('loader-circle', 'icon spin'), 'Loading…');
  const section = h('section', { class: 'block' },
    h('header', { class: 'block-head' },
      h('h2', { class: 'pixel' }, 'Invite leaderboard'),
      h('p', { class: 'group-intro' }, 'Total = Regular − Left − Fake.')),
    body);

  ctx.fetch('/invites/leaderboard?page=1').then((first) => {
    if (!first.length) {
      body.replaceWith(h('p', { class: 'empty' }, 'No tracked invites yet. Counts appear here as new members join.'));
      return;
    }
    add(first);
    body.replaceWith(h('div', null,
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col', class: 'num' }, 'Rank'),
          h('th', { scope: 'col' }, 'Member'),
          h('th', { scope: 'col', class: 'num' }, 'Total'),
          h('th', { scope: 'col', class: 'num' }, 'Regular'),
          h('th', { scope: 'col', class: 'num' }, 'Left'),
          h('th', { scope: 'col', class: 'num' }, 'Fake'))),
        rows)),
      h('div', { class: 'action-row' }, more)));
  }, (error) => body.replaceWith(alert('error', 'triangle-alert', error.message)));

  return section;
}

export const invitesPage = {
  key: 'invites',
  module: 'invites',
  label: 'Invite tracker',
  icon: 'user-plus',
  group: 'Community',
  intro: 'Tracks which invite each new member used, counts joins, leaves and new accounts, and hands out reward roles. Members check counts with /invites stats and /invites leaderboard.',

  form(ctx) {
    const inv = ctx.get('invites');
    const roles = roleOptions(ctx.data, { assignable: true });
    return [
      moduleOff(ctx, 'invites'),
      !ctx.data.botPermissions?.manageGuild && alert('warn', 'triangle-alert', 'The bot needs the Manage Server permission to read invites. Give its role Manage Server in Server Settings › Roles.'),
      group('Tracking', 'Total invites = regular joins − leaves − fake accounts. You can also use {inviter} (display name, no ping) and {invites} in Welcome messages.',
        count(ctx, 'invites.fakeAgeDays', 'Fake account age', 'Accounts younger than this when they join count as fake and are excluded from the total. 0 turns fake detection off.', { min: 0, max: 365, unit: 'days' }),
        toggle(ctx, 'invites.log', 'Log invite joins', 'Posts who invited each new member to the server log channel when Logging is turned on.')),
      group('Reward roles', 'Roles given when a member reaches an invite total.',
        inv.rewards.map((r, i) => h('div', { class: 'item item-reward' },
          count(ctx, `invites.rewards.${i}.invites`, 'Invites', null, { min: 1, max: 10000, compact: true }),
          select(ctx, `invites.rewards.${i}.role`, 'Role', null, roles, { none: 'Pick a role', compact: true }),
          button(null, { kind: 'ghost', icon: 'trash-2', aria: `Remove the ${r.invites} invites reward`, onclick: () => ctx.set('invites.rewards', inv.rewards.filter((_, j) => j !== i), { refresh: true }) }))),
        h('div', { class: 'field field-stacked' }, h('div', { class: 'action-row' },
          button('Add a reward', { icon: 'plus', disabled: inv.rewards.length >= 50, onclick: () => ctx.set('invites.rewards', [...inv.rewards, { invites: (inv.rewards.at(-1)?.invites ?? 0) + 5, role: null }], { refresh: true, focus: fid(`invites.rewards.${inv.rewards.length}.invites`) }) }))),
        inv.rewards.length > 0 && toggle(ctx, 'invites.stackRewards', 'Keep earlier rewards', 'When off, members only keep the role for their highest invite reward.')),
    ];
  },

  preview(ctx) {
    const inv = ctx.get('invites');
    const logOn = ctx.get('modules.logging');
    const logChannel = ctx.get('logging.channel');
    const firstReward = inv.rewards.find((r) => r.role);
    const items = [
      bot(ctx, {
        embeds: [{
          color: ctx.color('primary'),
          title: `${ctx.e('link')} ${ctx.me.user.username}`,
          thumbnail: ctx.member.avatar,
          text: '**12** total invites',
          fields: [
            { name: 'Regular', value: '15', inline: true },
            { name: 'Left', value: '2', inline: true },
            { name: 'Fake', value: '1', inline: true },
          ],
          footer: 'Total = Regular − Left − Fake',
        }],
        footnote: firstReward
          ? `Reply to /invites stats · @${ctx.role(firstReward.role) ?? 'deleted-role'} unlocked at ${number(firstReward.invites)} invites`
          : 'Reply to /invites stats',
      }),
    ];

    if (inv.log) {
      const logWhere = logOn
        ? where(ctx, logChannel, 'No log channel. Pick one on the Logging page.')
        : { icon: 'triangle-alert', text: 'Logging module is off.' };
      const fields = [{ name: 'Invited by', value: `${me(ctx)} · code \`melon\` (**12** total)`, inline: true }];
      if (inv.fakeAgeDays > 0) {
        fields.push({ name: 'Flag', value: `${ctx.e('warning')} New account (< ${inv.fakeAgeDays}d)`, inline: true });
      }
      items.push(bot(ctx, {
        where: logWhere,
        embeds: [{
          color: ctx.color(inv.fakeAgeDays > 0 ? 'warning' : 'info'),
          author: { name: 'new_member', icon: DEFAULT_AVATAR },
          text: `${ctx.e('link')} @new_member (new_member) **joined via invite**`,
          fields,
          footer: 'ID 400000000000000099',
        }],
      }));
    }

    return items;
  },

  extra: (ctx) => inviteLeaderboardBlock(ctx),
};
