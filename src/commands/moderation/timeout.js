import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { canModerate } from '../../features/permissions.js';
import { logAction } from '../../features/modlog.js';
import { formatDuration, parseDuration } from '../../util/duration.js';
import { text } from '../../util/reply.js';

export const MAX_TIMEOUT_MS = 28 * 86400000;

export const data = new SlashCommandBuilder()
  .setName('timeout')
  .setDescription('Stop a member talking for a while')
  .addUserOption((option) =>
    option.setName('user').setDescription('Who').setRequired(true),
  )
  .addStringOption((option) =>
    option
      .setName('duration')
      .setDescription('How long, e.g. 10m, 2h, 1d (max 28d)')
      .setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Why').setMaxLength(400),
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .setContexts(0);

export const botPermissions = ['ModerateMembers'];

export const examples = [
  '/timeout user:@Sam duration:10m reason:cool off',
  '/timeout user:@Sam duration:1d',
];

export async function execute(interaction, ctx) {
  const user = interaction.options.getUser('user');
  const reason = interaction.options.getString('reason') ?? 'No reason given';
  const input = interaction.options.getString('duration');
  const ms = parseDuration(input);

  if (ms === null) {
    return interaction.reply({
      content: text.invalidInput({
        value: input,
        what: 'duration',
        examples: ['10m', '2h', '1d', '1h30m'],
        rule: 'Units are s, m, h and d; the longest is 28d.',
      }),
      flags: MessageFlags.Ephemeral,
    });
  }
  if (ms > MAX_TIMEOUT_MS) {
    return interaction.reply({
      content: `Discord caps timeouts at 28 days, and \`${formatDuration(ms)}\` is longer. Try \`28d\` or less, or \`/ban\`.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const target = await interaction.guild.members.fetch(user.id).catch(() => null);
  const check = canModerate({
    actor: interaction.member,
    target,
    me: interaction.guild.members.me,
    permission: PermissionFlagsBits.ModerateMembers,
    guildOwnerId: interaction.guild.ownerId,
  });
  if (!check.ok) {
    return interaction.reply({ content: check.reason, flags: MessageFlags.Ephemeral });
  }
  // Discord never lets anyone time out an Administrator, whatever the roles.
  if (target.permissions?.has?.(PermissionFlagsBits.Administrator)) {
    return interaction.reply({
      content: 'Discord does not allow timing out members with Administrator.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await target.timeout(ms, `${interaction.user.tag}: ${reason}`);
  await interaction.reply({
    content: `Timed out <@${user.id}> for ${formatDuration(ms)}.`,
    allowedMentions: { parse: [] },
  });
  await logAction(ctx, interaction.guild, {
    action: 'timeout',
    actor: interaction.user,
    target: user,
    reason,
    detail: formatDuration(ms),
  });
}
