import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { createOllamaServer } from './ollama-server.js';
import { createOllama } from './ollama.js';
import { describeAiError } from './errors.js';
import { PendingActions } from './pending.js';
import { runAgent } from './agent.js';
import { AI_DISABLED_MESSAGE } from './prompts.js';
import { getSettings } from '../features/guildSettings.js';
import { Cooldown } from '../util/cooldown.js';
import { splitMessage } from '../util/splitMessage.js';
import { notice, respond, text } from '../util/reply.js';

export { AI_DISABLED_MESSAGE };

export const RETRY_TTL_MS = 10 * 60 * 1000;

async function healthOf(url) {
  try {
    const response = await fetch(`${String(url).replace(/\/+$/, '')}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    return { ok: response.ok };
  } catch {
    return { ok: false };
  }
}

/**
 * Everything the AI needs, built once and hung off ctx. When AI is off this is
 * still created, with `enabled: false`, so callers can ask rather than guard on
 * the config in a dozen places.
 */
export function createAi(config) {
  if (!config.ai.enabled) {
    return { enabled: false };
  }

  // Ollama is not a background service on this Mac: start it on the first
  // request and stop it after idleMinutes without one.
  const server = createOllamaServer({
    url: config.ai.url,
    model: config.ai.model,
    idleMs: config.ai.idleMinutes * 60_000,
    health: () => healthOf(config.ai.url),
  });
  const ollama = createOllama({
    url: config.ai.url,
    model: config.ai.model,
    timeoutMs: config.ai.timeoutMs,
    numCtx: config.ai.numCtx,
    server,
  });
  const pending = new PendingActions();
  // Questions that failed in a way a retry could fix, behind a Retry button
  // only the asker can press. In memory, like confirmations: after a restart
  // the button says it has expired.
  const retries = new PendingActions({ ttlMs: RETRY_TTL_MS });
  setInterval(() => {
    pending.sweep();
    retries.sweep();
  }, 60_000).unref?.();

  // One generation per minute per user by default; the owner is exempt.
  const limiter = new Cooldown(Math.ceil(60 / config.ai.rateLimitPerMin));

  return { enabled: true, ollama, server, pending, retries, limiter };
}

/** Is the AI allowed to answer here, and by this person? */
export function aiAllowed({ ctx, guildId, channelId, userId }) {
  if (!ctx.ai.enabled) return { ok: false, reason: AI_DISABLED_MESSAGE };

  const settings = getSettings(ctx.db, guildId);
  if (!settings.ai_enabled) {
    return {
      ok: false,
      reason:
        'The AI is switched off in this server. Someone with Manage Server can turn it on with `/ai enable`.',
    };
  }

  const allowed = ctx.config.ai.allowedChannelIds;
  if (allowed.length && !allowed.includes(channelId)) {
    return {
      ok: false,
      reason: 'The AI only answers in certain channels on this bot, and this is not one.',
    };
  }

  if (userId !== ctx.config.ownerId) {
    const wait = ctx.ai.limiter.check(userId);
    if (wait > 0) {
      return {
        ok: false,
        reason: text.cooldown({ readyAt: ctx.ai.limiter.readyAt(userId) }),
      };
    }
  }

  return { ok: true };
}

/** Read recent channel messages as conversation turns for the model. */
export async function recentHistory(channel, { limit, botId, excludeId }) {
  if (limit <= 0) return [];
  const fetched = await channel.messages.fetch({ limit: Math.min(limit, 50) });

  return [...fetched.values()]
    .filter((message) => message.id !== excludeId && message.content)
    .reverse()
    .map((message) => ({
      fromBot: message.author.id === botId,
      authorName: message.member?.displayName ?? message.author.username,
      content: message.content,
    }));
}

export function confirmationRow(pending, number = null) {
  const suffix = number ? ` ${number}` : '';
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`aiconfirm:yes:${pending.id}`)
      .setLabel(`Confirm${suffix}`)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`aiconfirm:no:${pending.id}`)
      .setLabel(`Cancel${suffix}`)
      .setStyle(ButtonStyle.Secondary),
  );
}

/**
 * What the buttons will do, written by the bot rather than the model, and put
 * first in the message that carries them. The model's text alone could say
 * "press Confirm to see the summary" over a button that deletes messages.
 */
export function confirmationNotice(pending) {
  if (!pending.length) return '';
  const numbered = pending.length > 1;
  const lines = pending.map(
    (item, i) => `${numbered ? `${i + 1}. ` : '- '}${item.description}`,
  );
  return `**Waiting for your confirmation** (only you can press it):\n${lines.join('\n')}`;
}

/**
 * Ask the model and deliver the answer. Shared by /ask and by mentions, so both
 * behave identically: same rate limit, same splitting, same confirmations, and
 * never a ping from model output.
 */
export async function answer({
  ctx,
  message,
  prompt,
  member,
  channel,
  guild,
  checked = false,
}) {
  // `checked`: the caller already ran aiAllowed (and spent the rate limit), so
  // it could refuse privately before deferring.
  if (!checked) {
    const check = aiAllowed({
      ctx,
      guildId: guild.id,
      channelId: channel.id,
      userId: member.id,
    });
    if (!check.ok) return { refused: check.reason };
  }

  const history = await recentHistory(channel, {
    limit: ctx.config.ai.maxHistory,
    botId: ctx.client.user.id,
    excludeId: message?.id,
  }).catch(() => []);

  let result;
  try {
    result = await runAgent({
      ollama: ctx.ai.ollama,
      db: ctx.db,
      config: ctx.config,
      pending: ctx.ai.pending,
      guild,
      channel,
      member,
      prompt,
      history,
      botName: ctx.client.user.username,
    });
  } catch (error) {
    const failure = describeAiError(error, {
      who: 'assistant',
      model: ctx.config.ai.model,
      timeoutMs: ctx.config.ai.timeoutMs,
    });
    ctx.logger[failure.level](
      { err: error, kind: failure.kind, guildId: guild.id, userId: member.id },
      'AI answer failed',
    );
    return { refused: failure.message, failure };
  }

  const notice = confirmationNotice(result.pending);
  const chunks = splitMessage(notice ? `${notice}\n\n${result.content}` : result.content);
  const numbered = result.pending.length > 1;
  const rows = result.pending.map((item, i) =>
    confirmationRow(item, numbered ? i + 1 : null),
  );

  return {
    chunks: chunks.length ? chunks : ['...'],
    confirmations: result.pending,
    rows,
  };
}

/** A Retry button for one stored question; the id is the retry store's. */
export function retryRow(id) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`airetry:${id}`)
      .setLabel('Retry')
      .setStyle(ButtonStyle.Secondary),
  );
}

/**
 * The buttons to put under a failed answer: a Retry the asker alone can press,
 * when the failure is one a retry could fix (a timeout, a busy or sleeping
 * Ollama), otherwise none.
 */
export function retryComponents(ctx, { result, userId, prompt, isPrivate = false }) {
  if (!result?.failure?.retry || !ctx.ai.retries) return [];
  const id = ctx.ai.retries.add({
    requesterId: userId,
    toolName: 'retry',
    args: { prompt, isPrivate },
    description: 'retry a question',
  });
  return [retryRow(id)];
}

/**
 * Show an answer() result on a deferred interaction: the first chunk replaces
 * the "thinking..." placeholder, the rest follow. A failure is shown only to
 * the asker, with a Retry button when a retry could help.
 */
export async function deliverToInteraction(
  interaction,
  ctx,
  result,
  { prompt, isPrivate },
) {
  if (result.refused) {
    const components = retryComponents(ctx, {
      result,
      userId: interaction.user.id,
      prompt,
      isPrivate,
    });
    return respond(interaction, notice(result.refused, { components }), {
      logger: ctx.logger,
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

export function canSendIn(channel, me) {
  return Boolean(channel?.permissionsFor?.(me)?.has(PermissionFlagsBits.SendMessages));
}
