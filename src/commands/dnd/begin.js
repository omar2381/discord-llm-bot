import { SlashCommandBuilder } from 'discord.js';
import { campaignForChannel } from '../../features/dnd/campaigns.js';
import { footerFor, takeTurn } from '../../features/dnd/play.js';
import { notice, respond } from '../../util/reply.js';

export const data = new SlashCommandBuilder()
  .setName('begin')
  .setDescription('Open the scene, once the party has characters')
  .setContexts(0);

export const cooldownSeconds = 10;

export const examples = ['/begin'];

export async function execute(interaction, ctx) {
  const campaign = campaignForChannel(ctx.db, interaction.channelId);
  if (!campaign) {
    return interaction.reply(
      notice(
        'Run this inside a campaign thread. `/campaign list` shows them; `/campaign start` makes one.',
      ),
    );
  }

  await interaction.deferReply();

  const result = await takeTurn({ ctx, campaign, action: null, actor: null });
  // Only the person who pressed it needs to know why nothing happened.
  if (result.refused) return respond(interaction, notice(result.refused), ctx);

  const [first, ...rest] = result.chunks;
  await interaction.editReply({ content: first, allowedMentions: { parse: [] } });

  for (const chunk of rest) {
    await interaction.followUp({ content: chunk, allowedMentions: { parse: [] } });
  }

  const footer = footerFor(result);
  if (footer)
    await interaction.followUp({ content: footer, allowedMentions: { parse: [] } });
}
