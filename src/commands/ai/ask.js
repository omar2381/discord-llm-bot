import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { aiAllowed, answer, deliverToInteraction } from '../../ai/index.js';
import { notice } from '../../util/reply.js';

export const data = new SlashCommandBuilder()
  .setName('ask')
  .setDescription('Ask the AI assistant something')
  .addStringOption((option) =>
    option
      .setName('prompt')
      .setDescription('Your question')
      .setRequired(true)
      .setMaxLength(1500),
  )
  .addBooleanOption((option) =>
    option.setName('private').setDescription('Only you see the answer'),
  )
  .setContexts(0);

export const examples = [
  '/ask prompt:What is a good name for a pet frog?',
  '/ask prompt:Remind me in 10 minutes to stretch private:True',
];

export async function execute(interaction, ctx) {
  const isPrivate = interaction.options.getBoolean('private') ?? false;
  const prompt = interaction.options.getString('prompt');

  // Refuse before deferring, so "the AI is off" or "slow down" is a private
  // notice rather than a public message in the channel.
  const check = aiAllowed({
    ctx,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    userId: interaction.user.id,
  });
  if (!check.ok) return interaction.reply(notice(check.reason));

  await interaction.deferReply(isPrivate ? { flags: MessageFlags.Ephemeral } : {});

  const result = await answer({
    ctx,
    prompt,
    member: interaction.member,
    channel: interaction.channel,
    guild: interaction.guild,
    checked: true,
  });

  await deliverToInteraction(interaction, ctx, result, { prompt, isPrivate });
}
