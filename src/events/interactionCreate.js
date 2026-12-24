import { Events, InteractionContextType } from 'discord.js';
import { Cooldown } from '../util/cooldown.js';
import { guardDeadline, runAutocomplete } from '../util/deadline.js';
import {
  describeInteraction,
  notice,
  respond,
  text,
  userMessageFor,
} from '../util/reply.js';

export const name = Events.InteractionCreate;

const cooldowns = new Map();

/**
 * A command registered for servers only (`setContexts(0)`). Discord hides those
 * in DMs once registered, but an old registration or a stale client can still
 * send one, and every such command reads `interaction.guild`.
 */
export function isGuildOnly(command) {
  const contexts = command?.data?.contexts;
  return (
    Boolean(command?.guildOnly) ||
    (Array.isArray(contexts) &&
      contexts.length > 0 &&
      contexts.every((c) => c === InteractionContextType.Guild))
  );
}

/**
 * The permissions the bot is missing for this command, here. `botPermissions`
 * is an array of PermissionFlagsBits names, or a function of the interaction
 * for commands whose subcommands need different ones. `appPermissions` is what
 * Discord resolved for the bot in this channel, overrides included.
 */
export function missingBotPermissions(command, interaction) {
  const wanted =
    typeof command?.botPermissions === 'function'
      ? command.botPermissions(interaction)
      : command?.botPermissions;
  if (!wanted?.length || !interaction.inGuild?.()) return [];
  const have = interaction.appPermissions;
  if (!have) return [];
  return wanted.filter((flag) => !have.has(flag));
}

const botRoleOf = (interaction) => interaction.guild?.members?.me?.roles?.highest;

/** Run a handler with the 3-second safety net and the error reply. */
async function run(interaction, ctx, kind, handler) {
  const guard = guardDeadline(interaction, {
    onAutoDefer: (how) =>
      ctx.logger.warn(
        { ...describeInteraction(interaction), how },
        `${kind} was slow to answer; deferred for it`,
      ),
  });
  try {
    await handler();
  } catch (error) {
    ctx.logger.error(
      { err: error, ...describeInteraction(interaction) },
      `${kind} failed`,
    );
    await respond(
      interaction,
      notice(userMessageFor(error, { botRole: botRoleOf(interaction) })),
      { logger: ctx.logger },
    );
    return;
  } finally {
    guard.stop();
  }

  // A handler that returned without answering leaves Discord showing "This
  // interaction failed", or, if the safety net deferred for it, a "thinking..."
  // that never ends. Close it off and say so in the log.
  const component = Boolean(interaction.isMessageComponent?.());
  const silent = !interaction.deferred && !interaction.replied;
  const stuck = guard.autoDeferred && !interaction.replied && !component;
  if (silent || stuck) {
    ctx.logger.warn(
      describeInteraction(interaction),
      `${kind} returned without answering`,
    );
    if (component) {
      await interaction.deferUpdate().catch(() => {});
    } else {
      await respond(interaction, notice('Nothing to show for that.'), {
        logger: ctx.logger,
      });
    }
  }
}

export async function execute(interaction, ctx) {
  try {
    await route(interaction, ctx);
  } catch (error) {
    // Only reachable if the routing itself breaks; never leave it unanswered.
    ctx.logger.error(
      { err: error, ...describeInteraction(interaction) },
      'interaction routing failed',
    );
    if (!interaction.isAutocomplete?.()) {
      await respond(interaction, notice(text.failed()), { logger: ctx.logger });
    }
  }
}

async function route(interaction, ctx) {
  if (interaction.isAutocomplete?.()) {
    const command = ctx.commands.get(interaction.commandName);
    await runAutocomplete(
      interaction,
      () =>
        typeof command?.autocomplete === 'function'
          ? command.autocomplete(interaction, ctx)
          : interaction.respond([]),
      { logger: ctx.logger },
    );
    return;
  }

  if (interaction.isCommand?.()) {
    const command = ctx.commands.get(interaction.commandName);
    if (!command) return respond(interaction, notice(text.unknownCommand()));

    if (isGuildOnly(command) && !interaction.inGuild()) {
      return respond(interaction, notice(text.guildOnly()));
    }

    const missing = missingBotPermissions(command, interaction);
    if (missing.length) {
      return respond(
        interaction,
        notice(text.botMissing(missing, { botRole: botRoleOf(interaction) })),
      );
    }

    if (command.cooldownSeconds) {
      let limiter = cooldowns.get(command.data.name);
      if (!limiter) {
        limiter = new Cooldown(command.cooldownSeconds);
        cooldowns.set(command.data.name, limiter);
      }
      if (limiter.check(interaction.user.id) > 0) {
        return respond(
          interaction,
          notice(
            text.cooldown({
              commandName: command.data.name,
              readyAt: limiter.readyAt(interaction.user.id),
            }),
          ),
        );
      }
    }

    return run(interaction, ctx, 'command', () => command.execute(interaction, ctx));
  }

  if (
    interaction.isButton?.() ||
    interaction.isAnySelectMenu?.() ||
    interaction.isModalSubmit?.()
  ) {
    const prefix = String(interaction.customId ?? '').split(':')[0];
    const handler = ctx.components.get(prefix);
    if (!handler) {
      ctx.logger.info(describeInteraction(interaction), 'unknown component');
      return respond(interaction, notice(text.expiredComponent()));
    }
    return run(interaction, ctx, 'component', () => handler.execute(interaction, ctx));
  }
}
