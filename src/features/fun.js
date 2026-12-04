// Small games and random pickers.
import { randomInt } from 'node:crypto';
import { SlashCommandBuilder } from 'discord.js';
import { note, reply, theme } from '../theme.js';
import { truncate, UserError } from '../util.js';

const pick = (list) => list[randomInt(list.length)];

const ANSWERS = [
  'It is certain.', 'Without a doubt.', 'Yes, definitely.', 'You may rely on it.', 'As I see it, yes.',
  'Most likely.', 'Outlook good.', 'Yes.', 'Signs point to yes.', 'Reply hazy, try again.',
  'Ask again later.', 'Better not tell you now.', 'Cannot predict now.', 'Concentrate and ask again.',
  "Don't count on it.", 'My reply is no.', 'My sources say no.', 'Outlook not so good.', 'Very doubtful.',
];

const say = (interaction, slot, text) => reply(interaction, { embeds: [note(theme(interaction.guildId), slot, text)], allowedMentions: { parse: [] } });

const eightBall = {
  data: new SlashCommandBuilder()
    .setName('8ball')
    .setDescription('Ask the magic 8-ball a question')
    .addStringOption((o) => o.setName('question').setDescription('Your question').setRequired(true).setMaxLength(300)),
  run: (i) => say(i, 'question', `**${i.options.getString('question', true)}**\n${pick(ANSWERS)}`),
};

const coinflip = {
  data: new SlashCommandBuilder().setName('coinflip').setDescription('Flip a coin'),
  run: (i) => say(i, 'coin', `It's **${pick(['heads', 'tails'])}**.`),
};

const roll = {
  data: new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Roll dice')
    .addStringOption((o) => o.setName('dice').setDescription('Like 1d6, 2d20 or d100 (default 1d6)').setMaxLength(10)),
  run(i) {
    const match = (i.options.getString('dice') ?? '1d6').trim().toLowerCase().match(/^(\d{0,2})d(\d{1,4})$/);
    const count = Number(match?.[1] || 1);
    const sides = Number(match?.[2]);
    if (!match || count < 1 || count > 20 || sides < 2 || sides > 1000) throw new UserError('Use dice like 1d6 or 3d20 (up to 20 dice with up to 1000 sides).');
    const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
    const total = rolls.reduce((a, b) => a + b, 0);
    return say(i, 'dice', count === 1 ? `You rolled **${total}**.` : `${rolls.join(' + ')} = **${total}**`);
  },
};

const BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
const rps = {
  data: new SlashCommandBuilder()
    .setName('rps')
    .setDescription('Play rock, paper, scissors')
    .addStringOption((o) => o.setName('choice').setDescription('Your move').setRequired(true).addChoices(
      { name: 'Rock', value: 'rock' }, { name: 'Paper', value: 'paper' }, { name: 'Scissors', value: 'scissors' },
    )),
  run(i) {
    const mine = i.options.getString('choice', true);
    const bot = pick(Object.keys(BEATS));
    let result = "It's a tie.";
    if (BEATS[mine] === bot) result = 'You win!';
    else if (BEATS[bot] === mine) result = 'I win!';
    return say(i, 'dice', `You picked **${mine}**, I picked **${bot}**. ${result}`);
  },
};

const choose = {
  data: new SlashCommandBuilder()
    .setName('choose')
    .setDescription('Let the bot pick for you')
    .addStringOption((o) => o.setName('options').setDescription('Choices separated by commas').setRequired(true).setMaxLength(500)),
  run(i) {
    const options = i.options.getString('options', true).split(',').map((s) => s.trim()).filter(Boolean);
    if (options.length < 2) throw new UserError('Give at least two choices, separated by commas.');
    return say(i, 'question', `I pick **${truncate(pick(options), 200)}**.`);
  },
};

export default {
  name: 'Fun',
  slot: 'dice',
  module: 'fun',
  commands: [eightBall, coinflip, roll, rps, choose],
};
