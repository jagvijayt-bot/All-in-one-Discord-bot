// Dashboard page for the Games module: word scramble rounds and the /game commands.
// Strict CSP: plain ES module, DOM built with h() from /ui.js, no inline scripts or styles.
import { alert, channelOptions, count, dcEmpty, group, h, message, select } from '/ui.js';

const bot = (ctx, props) => message({ author: ctx.bot, names: ctx.names, ...props });
const member = (ctx, props) => message({ author: ctx.member, names: ctx.names, ...props });
const where = (ctx, channelId, missing) => (channelId ? { text: `#${ctx.channel(channelId) ?? 'deleted-channel'}` } : { icon: 'triangle-alert', text: missing });

const GAME_COMMANDS = [
  'wordle', 'hangman', 'scramble', 'minesweeper', '2048', 'memory',
  'battleship', 'blackjack', 'highlow', 'tictactoe', 'connect4',
];

function moduleOff(ctx, key) {
  if (ctx.get(`modules.${key}`)) return null;
  return alert('warn', 'power', `${ctx.me.modules[key].label} is off in this server. Switch it on next to the page title to use it.`);
}

export const gamesPage = {
  key: 'games', module: 'games', label: 'Games', icon: 'gamepad-2', group: 'Community',
  intro: 'Members challenge each other to tic-tac-toe and Connect four on the message, and play Wordle, Hangman, word scrambles and more with /game. Automatic word scramble rounds post themselves in one channel.',
  form(ctx) {
    return [
      moduleOff(ctx, 'games'),
      group('Word scramble', 'Melon posts mixed-up letters, and the first member to type the word wins. Automatic rounds need five messages in the channel since the last round.',
        select(ctx, 'games.scrambleChannel', 'Scramble channel', 'Automatic rounds post here. Pick Off to stop them.', channelOptions(ctx.data, ['text']), { none: 'Off' }),
        count(ctx, 'games.scrambleEvery', 'Minutes between rounds', 'How long to wait after a round before the next one can start.', { min: 5, max: 1440, unit: 'minutes' }),
        count(ctx, 'games.scrambleXp', 'XP for the winner', 'XP given to the first correct answer. Needs the Leveling module. Set 0 for no XP.', { min: 0, max: 1000, unit: 'XP' })),
      group('Game commands', 'Members start every game with /game.',
        h('div', { class: 'field' }, h('p', { class: 'field-hint' },
          GAME_COMMANDS.flatMap((name, index) => [
            index ? ' · ' : '',
            h('code', { class: 'mono' }, `/game ${name}`),
          ])))),
    ];
  },
  preview(ctx) {
    const g = ctx.get('games');
    if (!g.scrambleChannel) return dcEmpty('gamepad-2', 'Pick a scramble channel to turn automatic rounds on.');
    const winner = `<@${ctx.me.user.id}>`;
    const xp = ctx.get('modules.leveling') && g.scrambleXp > 0 ? ` and earns ${g.scrambleXp} XP` : '';
    return [
      bot(ctx, {
        where: where(ctx, g.scrambleChannel),
        embeds: [{
          color: ctx.color('primary'),
          title: `${ctx.e('dice')} Word scramble`,
          text: '`T A N L E P`\nFirst to type the word wins. You have 60 seconds.',
        }],
        footnote: `Every ${g.scrambleEvery} minutes, after 5 messages`,
      }),
      member(ctx, { content: 'planet', reactions: [{ emoji: '✅', count: 1 }], footnote: 'The first correct answer gets a tick' }),
      bot(ctx, { content: `${winner} got it: **planet**${xp}`, footnote: 'Winner announcement' }),
    ];
  },
};
