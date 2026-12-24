import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { getSettings, setSettings } from '../../features/guildSettings.js';
import {
  DEFAULT_WELCOME,
  PLACEHOLDERS,
  renderWelcome,
  unknownPlaceholders,
} from '../../features/welcome.js';
import { missingIn } from '../../features/permissions.js';
import { text } from '../../util/reply.js';

export const data = new SlashCommandBuilder()
  .setName('welcome')
  .setDescription('Greet people when they join')
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Pick the channel and the message')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Where to post')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName('message')
          .setDescription('Supports {user} {username} {server} {memberCount}')
          .setMaxLength(1000),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('test').setDescription('Show what it will look like, only to you'),
  )
  .addSubcommand((sub) => sub.setName('disable').setDescription('Stop greeting people'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(0);

export const examples = [
  '/welcome set channel:#welcome message:Welcome {user} to {server}!',
  '/welcome test',
];

export async function execute(interaction, ctx) {
  const sub = interaction.options.getSubcommand();
  const ephemeral = { flags: MessageFlags.Ephemeral };

  if (sub === 'set') {
    const channel = interaction.options.getChannel('channel');
    const message = interaction.options.getString('message') ?? DEFAULT_WELCOME;

    // The greeting is an embed, so Embed Links matters as much as Send.
    const missing = missingIn(channel, interaction.guild.members.me, [
      'ViewChannel',
      'SendMessages',
      'EmbedLinks',
    ]);
    if (missing.length) {
      return interaction.reply({
        content: text.botMissing(missing, {
          botRole: interaction.guild.members.me?.roles?.highest,
          channelId: channel.id,
          purpose: 'to greet people there',
        }),
        ...ephemeral,
      });
    }

    const unknown = unknownPlaceholders(message);
    if (unknown.length) {
      return interaction.reply({
        content: `I do not know ${unknown.map((p) => `\`${p}\``).join(', ')}. I can fill ${PLACEHOLDERS.map((p) => `\`${p}\``).join(' ')}, e.g. \`Welcome {user} to {server}!\``,
        ...ephemeral,
      });
    }

    setSettings(ctx.db, interaction.guildId, {
      welcome_channel_id: channel.id,
      welcome_message: message,
    });

    return interaction.reply({
      content: `New members will be greeted in <#${channel.id}>. Try \`/welcome test\`.`,
      ...ephemeral,
    });
  }

  if (sub === 'disable') {
    setSettings(ctx.db, interaction.guildId, { welcome_channel_id: null });
    return interaction.reply({ content: 'Welcome messages are off.', ...ephemeral });
  }

  const settings = getSettings(ctx.db, interaction.guildId);
  if (!settings.welcome_channel_id) {
    return interaction.reply({
      content: 'No welcome message is set. `/welcome set channel:#welcome` turns it on.',
      ...ephemeral,
    });
  }

  const preview = renderWelcome(settings.welcome_message, {
    userId: interaction.user.id,
    username: interaction.user.username,
    serverName: interaction.guild.name,
    memberCount: interaction.guild.memberCount,
  });

  return interaction.reply({
    content: `New members will see this in <#${settings.welcome_channel_id}>:\n\n${preview}`,
    allowedMentions: { parse: [] },
    ...ephemeral,
  });
}
