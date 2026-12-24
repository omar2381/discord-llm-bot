import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getSettings, setSettings } from '../../features/guildSettings.js';
import { notice } from '../../util/reply.js';

export const data = new SlashCommandBuilder()
  .setName('ai')
  .setDescription('Whether the AI answers in this server')
  .addSubcommand((sub) => sub.setName('enable').setDescription('Let the AI answer'))
  .addSubcommand((sub) => sub.setName('disable').setDescription('Stop the AI answering'))
  .addSubcommand((sub) =>
    sub.setName('status').setDescription('Show the setting and whether the AI is up'),
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(0);

export const examples = ['/ai status', '/ai disable'];

export const AI_OFF_FOR_ADMINS =
  'The AI is turned off on this bot: OLLAMA_URL is not set. The bot owner can set it in `.env` and restart the bot. Everything else still works.';

/**
 * The status lines, written for whoever has to fix it. Pure, for tests.
 * With Ollama started on demand, "not running" is the normal idle state for a
 * local server, so it is not reported as a fault.
 */
export function statusLines({ enabledHere, model, health, canStart }) {
  const lines = [
    `In this server: ${enabledHere ? 'on' : 'off (turn it on with `/ai enable`)'}`,
    `Model: \`${model}\``,
  ];
  if (health.ok) {
    lines.push('AI server (Ollama): running');
    if (!health.hasModel) {
      lines.push(
        `The model is not downloaded yet. The bot owner can run \`ollama pull ${model}\`.`,
      );
    }
  } else if (canStart) {
    lines.push('AI server (Ollama): not running. I start it on the next AI request.');
  } else {
    lines.push(
      'AI server (Ollama): not reachable. The bot owner should check that it is running and that OLLAMA_URL points at it.',
    );
  }
  return lines;
}

export async function execute(interaction, ctx) {
  const sub = interaction.options.getSubcommand();

  if (!ctx.config.ai.enabled) return interaction.reply(notice(AI_OFF_FOR_ADMINS));

  if (sub === 'status') {
    // The health check can take up to five seconds; Discord allows three.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const settings = getSettings(ctx.db, interaction.guildId);
    const health = await ctx.ai.ollama.health();
    return interaction.editReply(
      statusLines({
        enabledHere: Boolean(settings.ai_enabled),
        model: ctx.config.ai.model,
        health,
        canStart: Boolean(ctx.ai.server?.canStart),
      }).join('\n'),
    );
  }

  setSettings(ctx.db, interaction.guildId, { ai_enabled: sub === 'enable' ? 1 : 0 });
  return interaction.reply(
    notice(
      sub === 'enable'
        ? 'The AI is on in this server. Mention me or use `/ask`.'
        : 'The AI is off in this server. Everything else keeps working.',
    ),
  );
}
