// Branding and defaults for your bot.
//
// Rebrand the bot by editing this file: change the name, colors and links below and restart.
// Everything here can also be changed live from the dashboard (Bot settings page, bot owners only).
// Dashboard changes are saved in the database and take priority over this file.
// Secrets (token, client secret, Lavalink password) go in `.env`, never here.

export default {
  brand: {
    // Shown in embeds, the help menu and the dashboard.
    name: 'Melon',
    // Small text at the bottom of info embeds.
    footer: 'Melon • melondev.shop',
    // Optional links shown in /botinfo and /help. Leave empty to hide.
    website: 'https://melondev.shop',
    support: '',
  },

  // Embed colors. Every color in the bot comes from here (or from the dashboard).
  colors: {
    primary: '#3fb950',
    success: '#2ea043',
    error: '#e5484d',
    warning: '#f5a524',
    info: '#4493f8',
  },

  // Bot status shown in the member list.
  // status: online | idle | dnd | invisible
  // type: Playing | Listening | Watching | Competing | Custom
  presence: {
    status: 'online',
    type: 'Custom',
    text: '/help • melondev.shop',
  },
};
