import { describeAiError } from '../../ai/errors.js';
import { playTurn, summariseCampaign } from '../../ai/dm/index.js';
import { getCampaign, needsSummary } from './campaigns.js';
import { partyFor } from './characters.js';
import { splitMessage } from '../../util/splitMessage.js';

/**
 * One dungeon-master turn, from a player's action to messages on screen.
 *
 * Shared by /begin and by plain talking in the thread, so both behave the same.
 * Turns are serialised per campaign: two people typing at once would otherwise
 * run two generations against the same state and the second would overwrite the
 * first's hit points.
 */
const inFlight = new Set();

export function isBusy(campaignId) {
  return inFlight.has(campaignId);
}

export async function takeTurn({ ctx, campaign, action, actor }) {
  if (!ctx.ai.enabled) {
    return {
      refused:
        'The dungeon master needs the AI, which is turned off on this bot (no OLLAMA_URL is set). Everything else still works.',
    };
  }
  if (campaign.status !== 'active') {
    return {
      refused:
        campaign.status === 'paused'
          ? 'The campaign is paused. `/campaign resume` to carry on.'
          : 'This campaign has ended.',
    };
  }
  if (!partyFor(ctx.db, campaign.id).length) {
    return { refused: 'Nobody has a character yet. `/character create` first.' };
  }
  if (inFlight.has(campaign.id)) {
    return { refused: 'One at a time - I am still writing the last bit.' };
  }

  inFlight.add(campaign.id);
  try {
    // Counted now, not from `campaign`: /begin read that before it deferred.
    const countBefore = getCampaign(ctx.db, campaign.id)?.turn_count ?? 0;
    const result = await playTurn({
      ollama: ctx.ai.ollama,
      db: ctx.db,
      campaign,
      action,
      actor,
    });

    // Compress the log occasionally so the prompt stays a constant size.
    const after = getCampaign(ctx.db, campaign.id);
    if (after && needsSummary(countBefore, after.turn_count)) {
      summariseCampaign({ ollama: ctx.ai.ollama, db: ctx.db, campaign: after }).catch(
        (error) => ctx.logger.warn({ err: error }, 'campaign summary failed'),
      );
    }

    return { ...result, chunks: splitMessage(result.narration) };
  } catch (error) {
    const described = describeAiError(error, {
      who: 'dm',
      model: ctx.config?.ai?.model,
      timeoutMs: ctx.config?.ai?.timeoutMs,
    });
    ctx.logger[described.level](
      { err: error, campaign: campaign.id, kind: described.kind },
      'dungeon master turn failed',
    );
    return { refused: described.message, failure: described };
  } finally {
    inFlight.delete(campaign.id);
  }
}

/** Dice and consequences, shown under the narration so nothing is hidden. */
export function footerFor({ rolls, events }) {
  const lines = [...rolls, ...events];
  if (!lines.length) return null;
  return lines.map((line) => `-# ${line}`).join('\n');
}
