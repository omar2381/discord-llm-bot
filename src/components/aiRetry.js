import { MessageFlags } from 'discord.js';
import {
  AI_DISABLED_MESSAGE,
  RETRY_TTL_MS,
  aiAllowed,
  answer,
  retryComponents,
} from '../ai/index.js';
import { notice } from '../util/reply.js';

export const prefix = 'airetry';

const EXPIRED = `This Retry has expired (it lasts ${RETRY_TTL_MS / 60000} minutes and does not survive a restart). Ask again.`;

/**
 * The Retry button under a timed-out or offline AI answer. Only the person who
 * asked can press it, and pressing it asks the same question again as them,
 * with their permissions and their rate limit, exactly like asking anew.
 */
export async function execute(interaction, ctx) {
  const [, id] = interaction.customId.split(':');

  if (!ctx.ai.enabled) return interaction.reply(notice(AI_DISABLED_MESSAGE));

  const claim = ctx.ai.retries.claim(id, interaction.user.id);
  if (claim.error === 'not_yours') {
    return interaction.reply(notice('Only the person who asked can retry this.'));
  }
  if (claim.error) {
    // Drop the dead button so nobody else tries it, then say why.
    await interaction.update({ components: [] });
    return interaction.followUp(notice(EXPIRED));
  }

  const check = aiAllowed({
    ctx,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    userId: interaction.user.id,
  });
  if (!check.ok) {
    ctx.ai.retries.restore(claim.action);
    return interaction.reply(notice(check.reason));
  }

  const { prompt, isPrivate } = claim.action.args;
  await interaction.update({
    content: 'Trying again...',
    components: [],
    allowedMentions: { parse: [] },
  });

  const result = await answer({
    ctx,
    prompt,
    member: interaction.member,
    channel: interaction.channel,
    guild: interaction.guild,
    checked: true,
  });

  if (result.refused) {
    return interaction.editReply({
      content: result.refused,
      components: retryComponents(ctx, {
        result,
        userId: interaction.user.id,
        prompt,
        isPrivate,
      }),
      allowedMentions: { parse: [] },
    });
  }

  const [first, ...rest] = result.chunks;
  await interaction.editReply({
    content: first,
    components: result.rows,
    allowedMentions: { parse: [] },
  });
  for (const chunk of rest) {
    await interaction.followUp({
      content: chunk,
      flags: isPrivate ? MessageFlags.Ephemeral : undefined,
      allowedMentions: { parse: [] },
    });
  }
}
