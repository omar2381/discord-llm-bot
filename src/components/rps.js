import { ActionRowBuilder, MessageFlags, StringSelectMenuBuilder } from 'discord.js';
import { choiceOptions, formatResult, getResult } from '../features/rps.js';

export const prefix = 'rps';

const EXPIRED =
  'This challenge has expired (challenges last a day) or was already played. Start one with `/rps`.';

export async function execute(interaction, ctx) {
  const [, action, gameId, challengeId] = interaction.customId.split(':');
  const game = ctx.db.prepare('SELECT * FROM rps_games WHERE id = ?').get(gameId);

  if (!game) {
    return interaction.reply({ content: EXPIRED, flags: MessageFlags.Ephemeral });
  }

  if (action === 'accept') {
    if (interaction.user.id === game.challenger_id) {
      return interaction.reply({
        content: 'You cannot accept your own challenge.',
        flags: MessageFlags.Ephemeral,
      });
    }
    if (game.opponent_id && game.opponent_id !== interaction.user.id) {
      return interaction.reply({
        content: 'This challenge is for someone else.',
        flags: MessageFlags.Ephemeral,
      });
    }

    ctx.db
      .prepare('UPDATE rps_games SET opponent_id = ? WHERE id = ?')
      .run(interaction.user.id, gameId);

    const row = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        // The private menu is another message: remember which one has the Accept button.
        .setCustomId(`rps:choose:${gameId}:${interaction.message.id}`)
        .setPlaceholder('Pick yours')
        .addOptions(choiceOptions()),
    );

    return interaction.reply({
      content: 'Your move. Only you can see this.',
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (action === 'choose') {
    if (interaction.user.id !== game.opponent_id) {
      return interaction.reply({
        content: 'This is not your game. Press Accept on an open challenge to play.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const theirChoice = interaction.values[0];
    const result = getResult(game.choice, theirChoice);
    const message = formatResult(
      result,
      { id: game.challenger_id, choice: game.choice },
      { id: interaction.user.id, choice: theirChoice },
    );

    ctx.db.prepare('DELETE FROM rps_games WHERE id = ?').run(gameId);

    // The result here too: the bot may not be allowed to post in the channel.
    await interaction.update({ content: message, components: [] });

    // Drop the Accept button: the challenge was played.
    const challenge = challengeId
      ? interaction.channel?.messages.edit(challengeId, { components: [] })
      : null;
    await Promise.all([
      interaction.channel?.send({ content: message, allowedMentions: { parse: [] } }),
      // The challenge may have been deleted; nothing to tidy up then.
      challenge?.catch(() => {}),
    ]);
  }
}

/**
 * Challenges nobody accepted pile up, so clear out anything older than a day.
 * Called at startup and hourly from index.js once Phase 6 adds the scheduler;
 * exported now so it can be tested and wired up without changing this file.
 */
export function purgeOldGames(db, maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now()) {
  return db.prepare('DELETE FROM rps_games WHERE created_at < ?').run(now - maxAgeMs)
    .changes;
}
