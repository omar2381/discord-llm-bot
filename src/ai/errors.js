import { OllamaBusyError, OllamaUnavailableError } from './ollama.js';

/**
 * One table from "what went wrong with the model" to what the person sees,
 * shared by the assistant and the dungeon master so the two never drift. Each
 * entry says whether a retry could help (the caller then offers a Retry
 * button) and how loudly to log it. Error messages from Ollama go to the log,
 * never to Discord.
 */

/**
 * @param {Error} error
 * @param {object} options
 * @param {'assistant' | 'dm'} [options.who]
 * @param {string} [options.model]
 * @param {number} [options.timeoutMs]
 * @returns {{ kind: string, message: string, retry: boolean, level: 'warn' | 'error' }}
 */
export function describeAiError(error, { who = 'assistant', model, timeoutMs } = {}) {
  const dm = who === 'dm';
  const subject = dm ? 'The dungeon master' : 'The AI';
  const rest = dm ? '' : ' Everything else still works.';

  if (error instanceof OllamaBusyError) {
    return {
      kind: 'busy',
      message: `${subject} is busy with other requests. Try again in a moment.`,
      retry: true,
      level: 'warn',
    };
  }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    const seconds = timeoutMs ? ` ${Math.round(timeoutMs / 1000)}s` : '';
    return {
      kind: 'timeout',
      message: dm
        ? `The dungeon master took longer than${seconds} to answer, so I stopped waiting. Try again, or say it more plainly.`
        : `The AI took longer than${seconds} to answer, so I stopped waiting. Try again, or ask something shorter.`,
      retry: true,
      level: 'warn',
    };
  }
  if (error instanceof OllamaUnavailableError) {
    return error.startFailed
      ? {
          kind: 'start_failed',
          message: `${subject} could not start: I tried to start the AI server (Ollama) and it did not come up.${rest} Try again in a minute; if it keeps failing, the bot owner should check that \`ollama serve\` runs on the bot's computer.`,
          retry: true,
          level: 'error',
        }
      : {
          kind: 'unreachable',
          message: `${subject} is offline: the AI server (Ollama) is not reachable right now.${rest} Try again in a minute; if it keeps happening, the bot owner should check that Ollama is running.`,
          retry: true,
          level: 'warn',
        };
  }
  if (error?.modelMissing) {
    const name = model ? `\`${model}\`` : 'the configured model';
    return {
      kind: 'model_missing',
      message: `${subject} model ${name} is not downloaded on the AI server yet.${rest} The bot owner can fix it with \`ollama pull ${model ?? '<model>'}\`.`,
      retry: false,
      level: 'error',
    };
  }
  if (error?.contextTooSmall) {
    return {
      kind: 'context',
      message: dm
        ? 'The story has grown longer than I can hold. Ask the bot owner to raise AI_NUM_CTX.'
        : 'That is more than I can read at once. Ask something shorter.',
      retry: false,
      level: 'warn',
    };
  }
  return {
    kind: 'failed',
    message: dm
      ? 'The dungeon master has lost their notes (an error, now logged). Try again.'
      : 'The AI hit an error and could not answer. It has been logged; try again.',
    retry: true,
    level: 'error',
  };
}
