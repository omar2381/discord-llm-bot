import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getSettings, setSettings } from '../../features/guildSettings.js';
import {
  botCanManageRole,
  dangerousRoleReason,
  isDangerousRole,
} from '../../features/permissions.js';

export const data = new SlashCommandBuilder()
  .setName('autorole')
  .setDescription('Give everyone who joins a role')
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Pick the role')
      .addRoleOption((option) =>
        option.setName('role').setDescription('The role').setRequired(true),
      ),
  )
  .addSubcommand((sub) => sub.setName('disable').setDescription('Stop assigning a role'))
  .addSubcommand((sub) => sub.setName('status').setDescription('Show the current role'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
  .setContexts(0);

export const examples = ['/autorole set role:@Member', '/autorole status'];

export async function execute(interaction, ctx) {
  const sub = interaction.options.getSubcommand();
  const ephemeral = { flags: MessageFlags.Ephemeral };

  if (sub === 'set') {
    const role = interaction.options.getRole('role');

    if (role.id === interaction.guildId) {
      return interaction.reply({
        content: 'Everyone has @everyone already. Pick another role.',
        ...ephemeral,
      });
    }
    if (isDangerousRole(role)) {
      return interaction.reply({
        content: dangerousRoleReason(role, 'to everyone who joins'),
        allowedMentions: { parse: [] },
        ...ephemeral,
      });
    }
    const check = botCanManageRole({ me: interaction.guild.members.me, role });
    if (!check.ok) return interaction.reply({ content: check.reason, ...ephemeral });

    setSettings(ctx.db, interaction.guildId, { autorole_id: role.id });
    return interaction.reply({
      content: `New members will get <@&${role.id}>.`,
      allowedMentions: { parse: [] },
      ...ephemeral,
    });
  }

  if (sub === 'disable') {
    setSettings(ctx.db, interaction.guildId, { autorole_id: null });
    return interaction.reply({ content: 'Auto-role is off.', ...ephemeral });
  }

  const settings = getSettings(ctx.db, interaction.guildId);
  if (!settings.autorole_id) {
    return interaction.reply({
      content: 'Auto-role is off. `/autorole set role:@Member` turns it on.',
      ...ephemeral,
    });
  }

  // Say now if joining members would silently not get it.
  const role = interaction.guild.roles.cache.get(settings.autorole_id);
  const problem = !role
    ? 'That role has been deleted, so nobody gets it. Pick another with `/autorole set`.'
    : (() => {
        const check = botCanManageRole({ me: interaction.guild.members.me, role });
        return check.ok
          ? null
          : `New members will not get it right now.\n${check.reason}`;
      })();
  return interaction.reply({
    content: [`New members get <@&${settings.autorole_id}>.`, problem]
      .filter(Boolean)
      .join('\n'),
    allowedMentions: { parse: [] },
    ...ephemeral,
  });
}
