import {
  ApplicationCommandOptionType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { basename, dirname } from 'node:path';
import { permissionName } from '../../util/reply.js';
import { EMBED_FIELD_LIMIT, fitLines } from '../../util/splitMessage.js';
import { COLOURS } from '../../util/style.js';

export const data = new SlashCommandBuilder()
  .setName('help')
  .setDescription('What this bot can do, or how to use one command')
  .addStringOption((option) =>
    option
      .setName('command')
      .setDescription('A command to explain, with examples')
      .setAutocomplete(true),
  );

export const cooldownSeconds = 3;

export const examples = ['/help', '/help command:remind'];

// The folders under src/commands, in the order and words people look for.
const GROUPS = [
  ['utility', 'Utility'],
  ['fun', 'Games and fun'],
  ['community', 'Welcome and roles'],
  ['moderation', 'Moderation'],
  ['ai', 'AI assistant'],
  ['dnd', 'Dungeons and Dragons'],
];
const GROUP_ORDER = new Map(GROUPS.map(([key], i) => [key, i]));
const GROUP_TITLE = new Map(GROUPS);

// Groups that do nothing without OLLAMA_URL. /character works without it, but
// a campaign cannot start, so the whole group is marked.
const NEEDS_AI = new Set(['ai', 'dnd']);

/** Group loaded commands by the folder they came from, in GROUPS order. */
export function groupCommands(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const group = basename(dirname(entry.path));
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(entry);
  }
  for (const list of groups.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const rank = (key) => GROUP_ORDER.get(key) ?? GROUPS.length;
  return new Map([...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)));
}

/** The permission names a command needs by default, from its builder JSON. */
export function requiredPermissions(json) {
  const raw = json.default_member_permissions;
  if (raw === null || raw === undefined || raw === '') return [];
  const bits = BigInt(raw);
  if (bits === 0n) return ['(server admins only)'];
  return Object.entries(PermissionFlagsBits)
    .filter(([, bit]) => (bits & bit) === bit)
    .map(([name]) => permissionName(name));
}

function entryFor(command) {
  const json = command.data.toJSON();
  return {
    path: command.sourcePath ?? 'misc/unknown.js',
    name: json.name,
    description: json.description,
    json,
    examples: command.examples ?? [],
    cooldownSeconds: command.cooldownSeconds ?? 0,
  };
}

const groupTitle = (key) =>
  GROUP_TITLE.get(key) ?? key.charAt(0).toUpperCase() + key.slice(1);

/** The overview: every command, grouped, one line each. Pure, for tests. */
export function overviewEmbed(entries, { aiEnabled }) {
  const embed = new EmbedBuilder()
    .setColor(COLOURS.brand)
    .setTitle('What I can do')
    .setDescription(
      'Type `/` and pick a command; Discord shows what each option wants. `/help command:<name>` explains one command with examples.',
    );

  for (const [group, commands] of groupCommands(entries)) {
    const lines = commands.map((c) => {
      const perms = requiredPermissions(c.json);
      return `\`/${c.name}\` ${c.description}${perms.length ? ' *(mods)*' : ''}`;
    });
    const off = NEEDS_AI.has(group) && !aiEnabled ? ' (AI off on this bot)' : '';
    embed.addFields({
      name: `${groupTitle(group)}${off}`,
      value: fitLines(lines, EMBED_FIELD_LIMIT),
    });
  }

  embed.setFooter({
    text: aiEnabled
      ? 'Mention me to talk to the AI assistant. (mods) = needs a moderator permission.'
      : 'The AI assistant is turned off on this bot; everything else works. (mods) = needs a moderator permission.',
  });
  return embed;
}

const SUBCOMMAND = ApplicationCommandOptionType.Subcommand;
const GROUP = ApplicationCommandOptionType.SubcommandGroup;

function optionList(options = []) {
  const plain = options.filter((o) => o.type !== SUBCOMMAND && o.type !== GROUP);
  if (!plain.length) return '';
  return plain.map((o) => (o.required ? `${o.name}` : `[${o.name}]`)).join(' ');
}

/** One line per subcommand, groups flattened: "/automod words add word". */
function usageLines(json) {
  const lines = [];
  const walk = (prefix, options) => {
    const subs = (options ?? []).filter((o) => o.type === SUBCOMMAND || o.type === GROUP);
    if (!subs.length) {
      const args = optionList(options);
      lines.push(`\`${prefix}${args ? ` ${args}` : ''}\``);
      return;
    }
    for (const sub of subs) {
      if (sub.type === GROUP) {
        walk(`${prefix} ${sub.name}`, sub.options);
      } else {
        const args = optionList(sub.options);
        lines.push(
          `\`${prefix} ${sub.name}${args ? ` ${args}` : ''}\` ${sub.description}`,
        );
      }
    }
  };
  walk(`/${json.name}`, json.options);
  return lines;
}

/** The detail for one command. Pure, for tests. */
export function detailEmbed(entry, { aiEnabled }) {
  const group = basename(dirname(entry.path));
  const embed = new EmbedBuilder()
    .setColor(COLOURS.brand)
    .setTitle(`/${entry.name}`)
    .setDescription(entry.description)
    .addFields({
      name: 'Usage',
      value: fitLines(usageLines(entry.json), EMBED_FIELD_LIMIT),
    });

  if (entry.examples.length) {
    embed.addFields({
      name: 'Examples',
      value: fitLines(
        entry.examples.map((e) => `\`${e}\``),
        EMBED_FIELD_LIMIT,
      ),
    });
  }

  const notes = [];
  const perms = requiredPermissions(entry.json);
  if (perms.length) notes.push(`Needs ${perms.map((p) => `**${p}**`).join(', ')}.`);
  if (entry.json.contexts?.length === 1 && entry.json.contexts[0] === 0) {
    notes.push('Works in servers, not in DMs.');
  }
  if (entry.cooldownSeconds)
    notes.push(`Once every ${entry.cooldownSeconds}s per person.`);
  if (NEEDS_AI.has(group) && !aiEnabled) {
    notes.push('Needs the AI, which is turned off on this bot.');
  }
  if (notes.length) embed.addFields({ name: 'Good to know', value: notes.join('\n') });

  embed.setFooter({ text: `${groupTitle(group)} · [optional] options in brackets` });
  return embed;
}

/** Autocomplete suggestions: names starting with the query first, then containing it. */
export function suggest(names, query, limit = 25) {
  const q = String(query ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\//, '');
  const sorted = [...names].sort();
  const starts = sorted.filter((n) => n.startsWith(q));
  const contains = sorted.filter((n) => !n.startsWith(q) && n.includes(q));
  return [...starts, ...contains].slice(0, limit);
}

export async function autocomplete(interaction, ctx) {
  const query = interaction.options.getFocused();
  await interaction.respond(
    suggest([...ctx.commands.keys()], query).map((name) => ({
      name: `/${name}`,
      value: name,
    })),
  );
}

export async function execute(interaction, ctx) {
  const aiEnabled = Boolean(ctx.config.ai.enabled);
  const wanted = interaction.options.getString('command')?.trim().replace(/^\//, '');

  if (wanted) {
    const command = ctx.commands.get(wanted.toLowerCase());
    if (!command) {
      const close = suggest([...ctx.commands.keys()], wanted, 3);
      return interaction.reply({
        content: `I have no \`/${wanted.slice(0, 40)}\` command.${close.length ? ` Did you mean ${close.map((n) => `\`/${n}\``).join(', ')}?` : ''} \`/help\` lists them all.`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
    return interaction.reply({
      embeds: [detailEmbed(entryFor(command), { aiEnabled })],
      flags: MessageFlags.Ephemeral,
    });
  }

  const entries = [...ctx.commands.values()].map(entryFor);
  await interaction.reply({
    embeds: [overviewEmbed(entries, { aiEnabled })],
    flags: MessageFlags.Ephemeral,
  });
}
