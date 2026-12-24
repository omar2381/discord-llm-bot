/**
 * Runtime permission checks for moderation.
 *
 * setDefaultMemberPermissions already hides a command from members who may not
 * use it, but that is a client-side convenience: it can be overridden per
 * channel, and the AI tools in phase 5 reach the same actions without going
 * through a slash command at all. So every action re-checks here.
 *
 * Written against plain shapes rather than discord.js classes so it can be
 * tested with objects. The reasons name the permission or role involved and
 * how to fix it, because "I can't" alone sends people to ask the owner.
 */

import { permissionName, text } from '../util/reply.js';

const nameOf = (member) => member?.displayName ?? member?.user?.username ?? 'That member';

/**
 * Can `actor` moderate `target`, with `me` (the bot) carrying it out?
 * Returns { ok: true } or { ok: false, reason } with a message fit to show.
 */
export function canModerate({ actor, target, me, permission, guildOwnerId }) {
  if (!target) return { ok: false, reason: 'I cannot find that member.' };
  if (target.id === actor.id)
    return { ok: false, reason: 'You cannot do that to yourself.' };
  if (target.id === me.id) return { ok: false, reason: 'I will not do that to myself.' };
  if (target.id === guildOwnerId) {
    return { ok: false, reason: 'That is the server owner.' };
  }

  if (permission && !actor.permissions.has(permission)) {
    return { ok: false, reason: text.memberMissing([permission]) };
  }

  // The owner outranks everyone, so skip the role comparison for them only.
  if (actor.id !== guildOwnerId && !isAbove(actor, target)) {
    const role = target.roles.highest?.name;
    return {
      ok: false,
      reason: `${nameOf(target)} has a role${role ? ` (**${role}**)` : ''} as high as yours or higher, so you cannot moderate them.`,
    };
  }
  if (!isAbove(me, target)) {
    return {
      ok: false,
      reason: text.roleAboveBot({
        role: target.roles.highest,
        botRole: me.roles.highest,
        what: `act on ${nameOf(target)}`,
      }),
    };
  }

  return { ok: true };
}

/** Is `a` strictly higher in the role list than `b`? */
export function isAbove(a, b) {
  return a.roles.highest.position > b.roles.highest.position;
}

const DANGEROUS = [
  'Administrator',
  'ManageGuild',
  'ManageRoles',
  'ManageChannels',
  'ManageWebhooks',
  'BanMembers',
  'KickMembers',
  'ModerateMembers',
  'MentionEveryone',
];

/**
 * A role the bot should refuse to hand out from a menu or an AI tool, because
 * giving it away would let someone escalate past the person who set it up.
 */
export function isDangerousRole(role) {
  if (role.managed) return true;
  return DANGEROUS.some((flag) => role.permissions.has(flag));
}

/** Which of the dangerous permissions a role carries, for the refusal text. */
export function dangerousPermissionsOf(role) {
  return DANGEROUS.filter((flag) => role.permissions.has(flag));
}

/** Why a role cannot be handed out, naming what makes it dangerous. */
export function dangerousRoleReason(role, where = 'from a menu') {
  const name = role.name ? `**${role.name}**` : 'That role';
  if (role.managed) {
    return `${name} is managed by an integration, so nobody can hand it out ${where}.`;
  }
  const flags = dangerousPermissionsOf(role).map((flag) => permissionName(flag));
  return `${name} carries ${flags.join(', ')}, which I will not hand out ${where}: anyone could take it. Pick a role without moderator powers.`;
}

/**
 * The permissions the bot lacks in one channel, overrides included. `flags` are
 * PermissionFlagsBits names. If the channel cannot be checked at all, every
 * flag counts as missing (as the commands did before).
 */
export function missingIn(channel, me, flags) {
  const have = channel?.permissionsFor?.(me);
  if (!have) return flags;
  return flags.filter((flag) => !have.has(flag));
}

/** Can the bot add or remove this role at all? */
export function botCanManageRole({ me, role }) {
  if (!me.permissions.has('ManageRoles')) {
    return {
      ok: false,
      reason: text.botMissing(['ManageRoles'], { botRole: me.roles.highest }),
    };
  }
  if (role.managed) {
    return {
      ok: false,
      reason:
        'That role is managed by an integration (a bot, boosts or a subscription), so nobody can assign it by hand.',
    };
  }
  if (me.roles.highest.position <= role.position) {
    return {
      ok: false,
      reason: text.roleAboveBot({
        role,
        botRole: me.roles.highest,
        what: 'assign or remove it',
      }),
    };
  }
  return { ok: true };
}
