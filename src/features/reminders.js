import { formatDuration } from '../util/duration.js';

export const MAX_PER_USER = 25;

export function createReminder(db, { userId, channelId, guildId, message, dueAt }) {
  const count = db
    .prepare('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ?')
    .get(userId).n;
  if (count >= MAX_PER_USER) return null;

  const result = db
    .prepare(
      `INSERT INTO reminders (user_id, channel_id, guild_id, message, due_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(userId, channelId, guildId ?? null, message, dueAt, Date.now());

  return result.lastInsertRowid;
}

export function listReminders(db, userId) {
  return db
    .prepare('SELECT * FROM reminders WHERE user_id = ? ORDER BY due_at')
    .all(userId);
}

export function cancelReminder(db, userId, id) {
  return (
    db.prepare('DELETE FROM reminders WHERE id = ? AND user_id = ?').run(id, userId)
      .changes > 0
  );
}

/**
 * Everything already due. Reminders that came due while the bot was offline are
 * included, because the query is "due_at <= now" rather than a timer.
 */
export function dueReminders(db, now = Date.now()) {
  return db.prepare('SELECT * FROM reminders WHERE due_at <= ? ORDER BY due_at').all(now);
}

export function deleteReminder(db, id) {
  db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
}

export function formatReminderLine(reminder, now = Date.now()) {
  const left = reminder.due_at - now;
  const when = left > 0 ? `in ${formatDuration(left)}` : 'due now';
  return `\`${reminder.id}\` ${when} - ${reminder.message}`;
}

/** Discord answered and refused (channel gone, DMs closed): trying again changes nothing. */
function refused(error) {
  const status = error?.status;
  return status >= 400 && status < 500 && status !== 401 && status !== 429;
}

/**
 * Send one reminder where it was set, or as a direct message when that channel
 * is gone or closed to the bot. Throws what stopped it, so the loop can tell a
 * refusal from a dropped connection.
 */
export async function deliverReminder(client, reminder) {
  // A try that got through but whose answer was lost is not posted twice.
  const once = {
    nonce: `r${reminder.id}-${reminder.due_at}`.slice(0, 25),
    enforceNonce: true,
  };
  try {
    const channel = await client.channels.fetch(reminder.channel_id);
    if (channel?.isTextBased()) {
      await channel.send({
        content: `<@${reminder.user_id}> reminder: ${reminder.message}`,
        allowedMentions: { users: [reminder.user_id] },
        ...once,
      });
      return;
    }
  } catch (error) {
    if (!refused(error)) throw error;
  }
  const user = await client.users.fetch(reminder.user_id);
  await user.send({ content: `Reminder: ${reminder.message}`, ...once });
}

/** How long a reminder that cannot be sent is tried again before it is dropped. */
export const RETRY_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * Poll for due reminders and deliver them. Returns a stop function. The sender
 * is injected so the loop can be tested without a Discord client.
 *
 * A reminder goes once it was sent or Discord refused it. While the network or
 * Discord is down (a laptop that just woke up) it stays for the next pass.
 */
export function startReminderLoop({
  db,
  logger,
  send,
  intervalMs = 30000,
  retryForMs = RETRY_FOR_MS,
}) {
  const failingSince = new Map();
  // One pass at a time: a pass that outlasts the interval (a backlog after
  // downtime, a slow Discord) would otherwise overlap the next, and both
  // would send the reminders neither had deleted yet.
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const reminder of dueReminders(db)) {
        try {
          await send(reminder);
        } catch (error) {
          const since = failingSince.get(reminder.id) ?? Date.now();
          if (!refused(error) && Date.now() - since < retryForMs) {
            if (!failingSince.has(reminder.id)) {
              logger?.warn(
                { err: error, id: reminder.id },
                'reminder not sent, will retry',
              );
              failingSince.set(reminder.id, since);
            }
            continue;
          }
          logger?.warn({ err: error, id: reminder.id }, 'could not deliver reminder');
        }
        failingSince.delete(reminder.id);
        deleteReminder(db, reminder.id);
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    tick().catch((error) => logger?.error({ err: error }, 'reminder loop failed'));
  }, intervalMs);
  timer.unref?.();

  tick().catch((error) => logger?.error({ err: error }, 'reminder catch-up failed'));

  return () => clearInterval(timer);
}
