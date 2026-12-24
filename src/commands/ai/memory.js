import { EmbedBuilder, MessageFlags, SlashCommandBuilder, time } from 'discord.js';
import { COLOURS } from '../../util/style.js';
import { EMBED_DESCRIPTION_LIMIT, fitLines } from '../../util/splitMessage.js';
import {
  clearFacts,
  forgetById,
  hasOptedOut,
  optIn,
  optOut,
  recallFacts,
} from '../../ai/memory.js';

export const data = new SlashCommandBuilder()
  .setName('memory')
  .setDescription('What the AI remembers about you')
  .addSubcommand((sub) => sub.setName('view').setDescription('See what it remembers'))
  .addSubcommand((sub) =>
    sub
      .setName('forget')
      .setDescription('Forget one thing')
      .addIntegerOption((option) =>
        option
          .setName('id')
          .setDescription('The number shown by /memory view')
          .setRequired(true)
          .setMinValue(1),
      ),
  )
  .addSubcommand((sub) => sub.setName('clear').setDescription('Forget everything'))
  .addSubcommand((sub) =>
    sub
      .setName('optout')
      .setDescription('Stop the AI remembering you, and delete what it has'),
  )
  .addSubcommand((sub) => sub.setName('optin').setDescription('Allow it again'))
  .setContexts(0);

export const examples = ['/memory view', '/memory forget id:3', '/memory optout'];

export async function execute(interaction, ctx) {
  const sub = interaction.options.getSubcommand();
  const scope = { guildId: interaction.guildId, userId: interaction.user.id };
  const ephemeral = { flags: MessageFlags.Ephemeral };

  if (sub === 'optout') {
    optOut(ctx.db, interaction.user.id);
    return interaction.reply({
      content: 'Done. I have deleted what I knew and will not remember anything new.',
      ...ephemeral,
    });
  }

  if (sub === 'optin') {
    optIn(ctx.db, interaction.user.id);
    return interaction.reply({ content: 'I can remember things again.', ...ephemeral });
  }

  if (sub === 'clear') {
    const removed = clearFacts(ctx.db, scope);
    return interaction.reply({
      content: `Forgot ${removed} thing${removed === 1 ? '' : 's'}.`,
      ...ephemeral,
    });
  }

  if (sub === 'forget') {
    const id = interaction.options.getInteger('id');
    const removed = forgetById(ctx.db, { ...scope, id });
    return interaction.reply({
      content: removed
        ? `Forgot \`${id}\`.`
        : `I have nothing numbered \`${id}\` about you. \`/memory view\` shows the numbers.`,
      ...ephemeral,
    });
  }

  if (hasOptedOut(ctx.db, interaction.user.id)) {
    return interaction.reply({
      content: 'You have opted out, so I remember nothing about you.',
      ...ephemeral,
    });
  }

  const facts = recallFacts(ctx.db, { ...scope, limit: 50 });
  if (!facts.length) {
    return interaction.reply({
      content:
        'I do not remember anything about you here. I only remember what you ask me to, e.g. mention me with "remember that I like pizza".',
      ...ephemeral,
    });
  }

  const embed = new EmbedBuilder()
    .setColor(COLOURS.brand)
    .setTitle('What I remember about you')
    .setDescription(
      fitLines(
        facts.map(
          (fact) =>
            `\`${fact.id}\` ${fact.fact} _(${time(Math.floor(fact.created_at / 1000), 'R')})_`,
        ),
        EMBED_DESCRIPTION_LIMIT,
      ),
    )
    .setFooter({
      text: 'Use /memory forget id:<number>, or /memory optout to stop entirely.',
    });

  return interaction.reply({ embeds: [embed], ...ephemeral });
}
