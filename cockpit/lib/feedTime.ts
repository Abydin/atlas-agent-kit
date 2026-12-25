/**
 * Pure helpers for the Live Feed: a tiny content hash for stable event ids,
 * and a relative-time formatter. No external dependencies.
 */

/** FNV-1a 32-bit hash, returned as a short base36 string. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Content-based stable id for a feed event: session:role:hash(text). */
export function stableEventId(session: string, role: string, text: string): string {
  return `${session}:${role}:${hashText(text)}`;
}

/**
 * Relative time from an ISO timestamp.
 *  <60s -> "now", <60m -> "Nm", <24h -> "Nh", else "Nd".
 * Falls back to "now" for empty/invalid input.
 */
export function relativeTime(ts: string, now: number = Date.now()): string {
  const then = Date.parse(ts);
  if (Number.isNaN(then)) return "now";
  const sec = Math.max(0, Math.floor((now - then) / 1000));
  if (sec < 60) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}
