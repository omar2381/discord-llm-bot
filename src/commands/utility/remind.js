import { MessageFlags, SlashCommandBuilder, time } from 'discord.js';
import {
  MAX_DURATION_MS,
  MIN_DURATION_MS,
  formatDuration,
  parseDuration,
} from '../../util/duration.js';
import {
  MAX_PER_USER,
  cancelReminder,
  createReminder,
  formatReminderLine,
  listReminders,
} from '../../features/reminders.js';
import { text } from '../../util/reply.js';
import { fitLines } from '../../util/splitMessage.js';

export const data = new SlashCommandBuilder()
  .setName('remind')
  .setDescription('Have the bot nudge you later')
  .addSubcommand((sub) =>
    sub
      .setName('me')
      .setDescription('Set a reminder')
      .addStringOption((option) =>
        option
          .setName('in')
          .setDescription('How long from now, e.g. 10m, 2h30m, 1d')
          .setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName('message')
          .setDescription('What to remind you about')
          .setRequired(true)
          .setMaxLength(500),
      ),
  )
  .addSubcommand((sub) => sub.setName('list').setDescription('Your pending reminders'))
  .addSubcommand((sub) =>
    sub
      .setName('cancel')
      .setDescription('Cancel one of your reminders')
      .addIntegerOption((option) =>
        option
          .setName('id')
          .setDescription('The id shown by /remind list')
          .setRequired(true),
      ),
  );

export const cooldownSeconds = 3;

export const examples = [
  '/remind me in:10m message:stretch',
  '/remind me in:2h30m message:call home',
  '/remind list',
  '/remind cancel id:4',
];

export async function execute(interaction, ctx) {
  const sub = interaction.options.getSubcommand();

  if (sub === 'me') {
    const input = interaction.options.getString('in');
    const ms = parseDuration(input);
    if (ms === null) {
      return interaction.reply({
        content: text.invalidInput({
          value: input,
          what: 'duration',
          examples: ['10m', '2h30m', '1d'],
          rule: 'Units are s, m, h and d.',
        }),
        flags: MessageFlags.Ephemeral,
      });
    }
    if (ms < MIN_DURATION_MS) {
      return interaction.reply({
        content: 'The shortest reminder is one minute. Try `1m` or more.',
        flags: MessageFlags.Ephemeral,
      });
    }
    if (ms > MAX_DURATION_MS) {
      return interaction.reply({
        content: 'The longest reminder is a year. Try `365d` or less.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const dueAt = Date.now() + ms;
    const id = createReminder(ctx.db, {
      userId: interaction.user.id,
      channelId: interaction.channelId,
      guildId: interaction.guildId,
      message: interaction.options.getString('message'),
      dueAt,
    });

    if (id === null) {
      return interaction.reply({
        content: `You already have ${MAX_PER_USER} reminders pending. Cancel one first.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    return interaction.reply({
      content: `Reminder \`${id}\` set for ${time(Math.floor(dueAt / 1000), 'R')} (${formatDuration(ms)}).`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'list') {
    const reminders = listReminders(ctx.db, interaction.user.id);
    return interaction.reply({
      content: reminders.length
        ? fitLines(reminders.map((reminder) => formatReminderLine(reminder)))
        : 'You have no reminders pending. `/remind me in:10m message:stretch` sets one.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'cancel') {
    const id = interaction.options.getInteger('id');
    const removed = cancelReminder(ctx.db, interaction.user.id, id);
    return interaction.reply({
      content: removed
        ? `Cancelled reminder \`${id}\`.`
        : `No reminder \`${id}\` of yours. Check \`/remind list\`.`,
      flags: MessageFlags.Ephemeral,
    });
  }
}
