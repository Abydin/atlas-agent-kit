// Pure parser for logs/morning_brief.log - an append-only log where each run of
// gen_brief writes one entry starting with a `[<weekday> <mon> <day> <time> <tz>
// <year>] --- brief ---` header line. The Reports "Morning brief" panel used to
// dump this whole multi-day file as one monospace wall; this splits it into
// per-day groups (a day can have several entries - cron runs a few times a day)
// so the UI can render the most recent day expanded and older days collapsed.
//
// Deliberately tolerant: if the text doesn't contain a single recognisable
// header, parseBriefDays returns [] and the caller falls back to the raw view
// rather than guessing at a shape that isn't there.

const HEADER_RE = /^\[(\w{3}) (\w{3})\s+(\d{1,2}) (\d{2}:\d{2}:\d{2}) (\S+) (\d{4})\] --- brief ---\s*$/;

export interface BriefEntry {
  /** The original header line, unmodified. */
  headerRaw: string;
  /** HH:MM:SS from the header, for display. */
  time: string;
  /** Everything between this header and the next (or EOF), trailing blanks trimmed. */
  body: string;
}

export interface BriefDay {
  /** Stable grouping key, e.g. "2026-Jun-10". Not guaranteed sortable across months. */
  key: string;
  /** Human label, e.g. "Wed Jun 10, 2026". */
  label: string;
  entries: BriefEntry[];
}

/**
 * Split a raw morning-brief log into day groups, newest day first. Entries
 * within a day keep their original (chronological) order. Returns [] if no
 * header line is found at all - callers should treat that as "can't parse,
 * show raw".
 */
export function parseBriefDays(raw: string): BriefDay[] {
  const lines = raw.split("\n");
  const headers: { idx: number; match: RegExpMatchArray }[] = [];
  lines.forEach((line, idx) => {
    const m = line.match(HEADER_RE);
    if (m) headers.push({ idx, match: m });
  });
  if (headers.length === 0) return [];

  const byKey = new Map<string, BriefDay>();
  const order: string[] = [];

  headers.forEach(({ idx, match }, i) => {
    const [, weekday, month, day, time, , year] = match;
    const nextIdx = i + 1 < headers.length ? headers[i + 1].idx : lines.length;
    const bodyLines = lines.slice(idx + 1, nextIdx);
    while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === "") bodyLines.pop();

    const key = `${year}-${month}-${day.padStart(2, "0")}`;
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: `${weekday} ${month} ${day}, ${year}`, entries: [] };
      byKey.set(key, group);
      order.push(key);
    }
    group.entries.push({ headerRaw: lines[idx], time, body: bodyLines.join("\n") });
  });

  return order.map((k) => byKey.get(k)!).reverse();
}

/** `- [ ]` / `- [x]` checklist line -> { checked, text }, or null if the line isn't one. */
export function parseChecklistLine(line: string): { checked: boolean; text: string } | null {
  const m = line.match(/^\s*-\s\[( |x|X)\]\s?(.*)$/);
  if (!m) return null;
  return { checked: m[1].toLowerCase() === "x", text: m[2] };
}

/** `OVERDUE:` lines get visually flagged in the parsed view. */
export function isOverdueLine(line: string): boolean {
  return /^\s*OVERDUE:/i.test(line);
}
