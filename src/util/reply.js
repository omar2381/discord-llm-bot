import { MessageFlags, PermissionFlagsBits } from 'discord.js';

/**
 * One place for the bot's notices: who may not do what, what is wrong with an
 * input, what to try next. Every notice is ephemeral and pings nobody, so a
 * mistake is never broadcast to the channel. The text builders are pure, so
 * they are tested without Discord.
 */

// Discord's own labels, where they differ from splitting the flag name.
const LABELS = {
  ManageGuild: 'Manage Server',
  ModerateMembers: 'Timeout Members',
  ViewChannel: 'View Channels',
  SendMessagesInThreads: 'Send Messages in Threads',
  UseApplicationCommands: 'Use Application Commands',
  ManageNicknames: 'Manage Nicknames',
  MentionEveryone: 'Mention @everyone, @here, and All Roles',
  ReadMessageHistory: 'Read Message History',
};

const BY_BIT = new Map(
  Object.entries(PermissionFlagsBits).map(([name, bit]) => [bit, name]),
);

/** "ManageRoles" or PermissionFlagsBits.ManageRoles -> "Manage Roles". */
export function permissionName(flag) {
  const key =
    typeof flag === 'bigint' ? (BY_BIT.get(flag) ?? String(flag)) : String(flag);
  return LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2');
}

function boldList(flags) {
  const names = flags.map((flag) => `**${permissionName(flag)}**`);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const roleLabel = (role) => (role?.name ? `**${role.name}**` : 'my role');

export const text = {
  guildOnly: () => 'This command only works inside a server, not in direct messages.',

  /** The bot lacks permissions where it was asked to act. */
  botMissing(flags, { botRole, channelId, purpose = 'to do that' } = {}) {
    const which = boldList(flags);
    const where = channelId ? `in <#${channelId}>` : 'here';
    const overrides = channelId ? `<#${channelId}>'s` : "this channel's";
    return [
      `I need ${which} ${where} ${purpose}.`,
      `Fix: Server Settings → Roles → ${roleLabel(botRole)}, turn on ${which}, and check ${overrides} permission overrides do not take ${flags.length === 1 ? 'it' : 'them'} away.`,
    ].join('\n');
  },

  /** The person asking lacks a permission. */
  memberMissing(flags) {
    return `You need ${boldList(flags)} to do that. A server admin can give it to one of your roles.`;
  },

  /** A role (or a member's top role) sits at or above the bot's top role. */
  roleAboveBot({ role, botRole, what = 'manage it' }) {
    const name = role?.name ? `**${role.name}**` : 'That role';
    return [
      `${name} is not below my highest role (${roleLabel(botRole)}), so Discord will not let me ${what}.`,
      `Fix: Server Settings → Roles, drag ${roleLabel(botRole)} above ${role?.name ? `**${role.name}**` : 'it'}.`,
    ].join('\n');
  },

  /** A per-user cooldown, with a live Discord timestamp for when it lifts. */
  cooldown({ commandName, readyAt }) {
    const when = `<t:${Math.ceil(readyAt / 1000)}:R>`;
    return commandName
      ? `Slow down: you can use \`/${commandName}\` again ${when}.`
      : `Slow down: you can try again ${when}.`;
  },

  /** A button or menu whose state is gone, usually because the bot restarted. */
  expiredComponent: () =>
    'This button has expired (it may be from before the bot restarted). Run the command again.',

  unknownCommand: () =>
    'I do not run that command any more. Discord can take a minute to update the command list.',

  /** Input that could not be read, with an example of input that can. */
  invalidInput({ value, what, examples, rule }) {
    const shown =
      value === undefined || value === null || value === ''
        ? `That is not a ${what} I can read.`
        : `\`${String(value).slice(0, 50).replace(/`/g, "'")}\` is not a ${what} I can read.`;
    const tries = examples?.length
      ? ` Try ${examples.map((e) => `\`${e}\``).join(', ')}.`
      : '';
    return `${shown}${tries}${rule ? ` ${rule}` : ''}`;
  },

  /** An empty list, with the command that would fill it. */
  empty(what, hint) {
    return hint ? `${what} ${hint}` : what;
  },

  failed: () => 'Something went wrong on my side. It has been logged; please try again.',
};

/** An ephemeral, ping-free payload. */
export function notice(content, extra = {}) {
  return {
    content,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
    ...extra,
  };
}

// The interaction was already answered elsewhere, or its 15-minute token ran
// out. Nothing can be sent any more, so these are not worth an error log.
const GONE = new Set([10062, 10015, 40060, 'InteractionAlreadyReplied']);

/**
 * Send a notice whatever state the interaction is in: reply if nothing was
 * sent yet, follow up if it was deferred or answered. Never throws, so it is
 * safe inside error handlers where throwing would hide the first failure.
 */
export async function respond(interaction, payload, { logger } = {}) {
  const body = typeof payload === 'string' ? notice(payload) : payload;
  try {
    // deferReply left a "thinking..." placeholder (deferReply sets `ephemeral`
    // to a boolean; deferUpdate leaves it null). Replace it rather than leave it
    // spinning: edit it if it is already private, otherwise remove it so a
    // private notice is not posted where everyone can see it.
    if (
      interaction.deferred &&
      !interaction.replied &&
      typeof interaction.ephemeral === 'boolean'
    ) {
      const wantsPrivate = Boolean(Number(body.flags ?? 0) & MessageFlags.Ephemeral);
      if (interaction.ephemeral || !wantsPrivate) {
        const rest = { ...body };
        delete rest.flags;
        return await interaction.editReply(rest);
      }
      await interaction.deleteReply().catch(() => {});
      return await interaction.followUp(body);
    }
    if (interaction.deferred || interaction.replied) {
      return await interaction.followUp(body);
    }
    return await interaction.reply(body);
  } catch (error) {
    if (!GONE.has(error?.code)) {
      logger?.warn(
        { err: error, ...describeInteraction(interaction) },
        'could not reply',
      );
    }
    return null;
  }
}

/** Context for log lines: what was used, where, by whom. Never message text. */
export function describeInteraction(interaction) {
  const out = {
    interactionId: interaction?.id,
    guildId: interaction?.guildId ?? null,
    channelId: interaction?.channelId ?? null,
    userId: interaction?.user?.id,
  };
  if (interaction?.commandName) {
    out.command = interaction.commandName;
    const sub = interaction.options?.getSubcommand?.(false);
    if (sub) out.subcommand = sub;
  }
  if (interaction?.customId) out.customId = interaction.customId;
  return out;
}

/**
 * Turn an error thrown while handling an interaction into words for the user.
 * Discord API errors that the user (or a server admin) can do something about
 * are explained; anything else gets the generic line. The error's own message
 * and stack never reach the user.
 */
export function userMessageFor(error, { botRole } = {}) {
  switch (error?.code) {
    case 50013:
      return [
        'Discord refused: I am missing a permission for that here, or the member or role is above my highest role.',
        `Fix: check ${roleLabel(botRole)} in Server Settings → Roles (its permissions and its place in the list) and this channel's permission overrides.`,
      ].join('\n');
    case 50001:
      return 'I cannot see that channel. Give my role **View Channels** there.';
    case 10007:
      return 'That member is not in this server any more.';
    case 10011:
      return 'That role no longer exists.';
    case 10008:
      return 'That message no longer exists.';
    case 10003:
      return 'That channel no longer exists.';
    case 50007:
      return 'I cannot send them a direct message; their DMs are closed.';
    case 50035:
      return 'Discord rejected what I tried to send (something was too long or malformed). Try a shorter input.';
    default:
      return text.failed();
  }
}
