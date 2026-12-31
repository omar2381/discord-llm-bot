import { MessageFlags } from 'discord.js';
import { executeConfirmed } from '../ai/agent.js';
import { logAction } from '../features/modlog.js';
import { modlogActionFor } from '../ai/tools.js';
import { PENDING_TTL_MS } from '../ai/pending.js';

const DISCORD_LIMIT = 2000;

/**
 * The message after one of its pending actions was answered: that action's
 * buttons go, the others stay (one answer used to wipe every row, so a second
 * suggested action could no longer be confirmed or cancelled), and a status
 * line is added under the text. Pure, so it can be tested without Discord.
 */
export function afterAnswer(message, id, status) {
  const rows = (message?.components ?? [])
    .filter(
      (row) =>
        !(row.components ?? []).some((c) =>
          String(c.customId ?? c.custom_id ?? '').endsWith(`:${id}`),
        ),
    )
    .map((row) => (typeof row.toJSON === 'function' ? row.toJSON() : row));
  const base = String(message?.content ?? '').trim();
  const joined = base ? `${base}\n\n${status}` : status;
  return { content: joined.length <= DISCORD_LIMIT ? joined : status, components: rows };
}

export const prefix = 'aiconfirm';

// How the last answer left each message. A press carries the message as it was
// when it was pressed: with two actions answered at once, the slower one put
// back the other's buttons and took away its status line.
const latest = new Map();
const KEEP = 50;

function answered(message, id, status) {
  const next = afterAnswer(latest.get(message.id) ?? message, id, status);
  latest.delete(message.id);
  latest.set(message.id, next);
  if (latest.size > KEEP) latest.delete(latest.keys().next().value);
  return { ...next, allowedMentions: { parse: [] } };
}

// Confirmed and still being carried out.
const underWay = new Set();

export async function execute(interaction, ctx) {
  const [, decision, id] = interaction.customId.split(':');

  if (!ctx.ai.enabled) {
    return interaction.reply({
      content: 'The AI is turned off on this bot, so this can no longer be confirmed.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (underWay.has(id)) {
    return interaction.reply({
      content: 'That is already being done.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const claim =
    decision === 'yes'
      ? ctx.ai.pending.claim(id, interaction.user.id)
      : ctx.ai.pending.cancel(id, interaction.user.id);

  if (claim.error === 'not_yours') {
    return interaction.reply({
      content: 'Only the person who asked can answer this.',
      flags: MessageFlags.Ephemeral,
    });
  }
  if (claim.error) {
    // Expired, or from before a restart (confirmations live in memory on
    // purpose). Take the dead buttons off so nobody else presses them.
    await interaction.update(answered(interaction.message, id, 'Expired: not done.'));
    return interaction.followUp({
      content: `This confirmation has expired (they last ${PENDING_TTL_MS / 60000} minutes and do not survive a restart). Ask again.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (decision !== 'yes') {
    return interaction.update(
      answered(interaction.message, id, `Cancelled: ${claim.action.description}.`),
    );
  }

  underWay.add(id);
  let result;
  try {
    await interaction.deferUpdate();
    result = await executeConfirmed({
      action: claim.action,
      toolCtx: {
        db: ctx.db,
        guild: interaction.guild,
        channel: interaction.channel,
        member: interaction.member,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        // The mention this answers, or for /ask the answer itself.
        askedAt: interaction.message.reference?.messageId ?? interaction.message.id,
      },
      member: interaction.member,
      channel: interaction.channel,
      logger: ctx.logger,
    });
  } finally {
    underWay.delete(id);
  }

  if (result.error) {
    return interaction.editReply(
      answered(interaction.message, id, `Not done: ${result.error}`),
    );
  }

  await interaction.editReply(
    answered(interaction.message, id, `Done: ${claim.action.description}.`),
  );

  await logAction(ctx, interaction.guild, {
    action: modlogActionFor(claim.action.toolName),
    actor: interaction.user,
    reason: 'Confirmed from an AI suggestion',
    detail: claim.action.description,
  });
}
