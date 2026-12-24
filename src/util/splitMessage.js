export const DISCORD_LIMIT = 2000;

/**
 * Split text into chunks Discord will accept, preferring to break at blank
 * lines, then line breaks, then spaces, and only cutting mid-word when a single
 * run of characters is longer than the limit on its own.
 */
export function splitMessage(text, limit = DISCORD_LIMIT) {
  const input = String(text ?? '').trim();
  if (!input) return [];
  if (input.length <= limit) return [input];

  const chunks = [];
  let rest = input;

  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = -1;

    for (const separator of ['\n\n', '\n', ' ']) {
      cut = window.lastIndexOf(separator);
      if (cut > limit * 0.3) {
        cut += separator.length;
        break;
      }
      cut = -1;
    }

    if (cut === -1) cut = limit;

    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }

  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

export const EMBED_DESCRIPTION_LIMIT = 4096;
export const EMBED_FIELD_LIMIT = 1024;

/**
 * Join list lines into one string that fits `limit` (a message is 2000, an
 * embed description 4096, a field 1024), dropping whole lines from the end and
 * saying how many were left out. Discord rejects the whole reply when anything
 * is one character over, so a long list must shrink rather than fail.
 */
export function fitLines(lines, limit = DISCORD_LIMIT, { separator = '\n', more } = {}) {
  const all = lines.map(String);
  const moreLine = (n) => (more ? more(n) : `...and ${n} more.`);
  let used = 0;
  let kept = 0;
  for (const line of all) {
    const next = used + (kept ? separator.length : 0) + line.length;
    const left = all.length - kept - 1;
    const tail = left > 0 ? separator.length + moreLine(left).length : 0;
    if (next + tail > limit) break;
    used = next;
    kept++;
  }
  if (kept === all.length) return all.join(separator);
  if (kept === 0) {
    const tail = moreLine(all.length - 1);
    const room = limit - separator.length - tail.length - 1;
    return `${all[0].slice(0, Math.max(0, room))}…${all.length > 1 ? `${separator}${tail}` : ''}`.slice(
      0,
      limit,
    );
  }
  return `${all.slice(0, kept).join(separator)}${separator}${moreLine(all.length - kept)}`;
}
