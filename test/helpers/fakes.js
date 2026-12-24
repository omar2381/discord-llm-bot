// Minimal stand-ins for discord.js interactions, enforcing the same state rules
// (reply twice throws, editReply before a reply throws) so tests catch the
// mistakes Discord would. Not a mock of discord.js: just enough shape.

const EPHEMERAL = 64;

function alreadyReplied() {
  const error = new Error(
    'The reply to this interaction has already been sent or deferred.',
  );
  error.code = 'InteractionAlreadyReplied';
  return error;
}
function notReplied() {
  const error = new Error('The reply to this interaction has not been sent or deferred.');
  error.code = 'InteractionNotReplied';
  return error;
}

export function fakeInteraction({ kind = 'command', ...overrides } = {}) {
  const calls = [];
  let followUps = 0;
  const interaction = {
    calls,
    id: 'interaction-1',
    user: { id: 'user-1' },
    guildId: 'guild-1',
    channelId: 'channel-1',
    commandName: kind === 'command' || kind === 'autocomplete' ? 'test' : undefined,
    customId: kind === 'button' ? 'thing:1' : undefined,
    deferred: false,
    replied: false,
    ephemeral: null,
    responded: false,
    appPermissions: { has: () => true },
    options: {
      getSubcommand: () => null,
      getString: () => null,
      getFocused: () => '',
      getBoolean: () => null,
      getInteger: () => null,
      getUser: () => null,
    },
    message: { id: 'message-1', content: '', components: [] },
    isAutocomplete: () => kind === 'autocomplete',
    isCommand: () => kind === 'command',
    isChatInputCommand: () => kind === 'command',
    isButton: () => kind === 'button',
    isAnySelectMenu: () => kind === 'select',
    isModalSubmit: () => kind === 'modal',
    isMessageComponent: () => kind === 'button' || kind === 'select',
    isFromMessage: () => false,
    inGuild() {
      return this.guildId !== null;
    },
    async reply(payload) {
      if (this.deferred || this.replied) throw alreadyReplied();
      calls.push(['reply', payload]);
      this.replied = true;
      this.ephemeral = Boolean(Number(payload?.flags ?? 0) & EPHEMERAL);
      return payload?.withResponse
        ? { resource: { message: { id: 'original' } } }
        : undefined;
    },
    async deferReply(options = {}) {
      if (this.deferred || this.replied) throw alreadyReplied();
      calls.push(['deferReply', options]);
      this.deferred = true;
      this.ephemeral = Boolean(Number(options?.flags ?? 0) & EPHEMERAL);
    },
    async deferUpdate() {
      if (this.deferred || this.replied) throw alreadyReplied();
      calls.push(['deferUpdate']);
      this.deferred = true;
    },
    async update(payload) {
      if (this.deferred || this.replied) throw alreadyReplied();
      calls.push(['update', payload]);
      this.replied = true;
    },
    async editReply(payload) {
      if (!this.deferred && !this.replied) throw notReplied();
      calls.push(['editReply', payload]);
      this.replied = true;
      return { id: payload?.message ?? 'original' };
    },
    async followUp(payload) {
      if (!this.deferred && !this.replied) throw notReplied();
      calls.push(['followUp', payload]);
      this.replied = true;
      followUps++;
      return { id: `followup-${followUps}` };
    },
    async deleteReply() {
      if (!this.deferred && !this.replied) throw notReplied();
      calls.push(['deleteReply']);
    },
    async respond(choices) {
      if (this.responded) throw alreadyReplied();
      calls.push(['respond', choices]);
      this.responded = true;
    },
  };
  return Object.assign(interaction, overrides);
}

export const isEphemeral = (payload) => Boolean(Number(payload?.flags ?? 0) & EPHEMERAL);

/** A logger that records what was logged, by level. */
export function recordingLogger() {
  const lines = [];
  const at = (level) => (obj, msg) => {
    lines.push({ level, obj: typeof obj === 'string' ? {} : obj, msg: msg ?? obj });
  };
  return {
    lines,
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
