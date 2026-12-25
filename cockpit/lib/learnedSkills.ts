/**
 * Parser for an agent's `skills/learned.md` file (see agents/SKILL-FORMAT.md).
 *
 * The distilled format has three sections:
 *   ## Distilled skills               -- durable patterns, ### subsections (the "skills" surface)
 *   ## Recent raw lessons (undigested) -- task-dated entries appended by learn.py (secondary, changelog-y)
 *   ## PLAYBOOK -- ...                 -- frozen playbook block
 *
 * Older / not-yet-migrated files have no section headers at all -- in that case we fall back to
 * treating every top-level `## ` block as a dated lesson (the pre-distillation behavior), so
 * nothing crashes and nothing silently disappears.
 */

export type DistilledSkill = { title: string; body: string };
export type RawLesson = { date: string; task: string; lesson: string };

export type ParsedLearned = {
  /** True when the file matches the SKILL-FORMAT.md section structure. */
  distilledFormat: boolean;
  distilled: DistilledSkill[];
  recentLessons: RawLesson[];
  playbook: string | null;
  /** Only populated when distilledFormat is false: the old flat date/task/lesson list. */
  legacyLessons: RawLesson[];
};

function splitDatedEntries(body: string): RawLesson[] {
  const out: RawLesson[] = [];
  for (const s of body.split(/\n## /).slice(1)) {
    const nl = s.indexOf("\n");
    const head = (nl < 0 ? s : s.slice(0, nl)).trim();
    const entryBody = nl < 0 ? "" : s.slice(nl + 1).trim();
    if (!entryBody) continue; // not a dated entry (e.g. a stray "## " with no body)
    const [date, ...rest] = head.split(" · ");
    out.push({ date: date.trim(), task: rest.join(" · ").trim(), lesson: entryBody });
  }
  return out;
}

/** Split "## Distilled skills" body into its ### subsections. */
function splitDistilled(body: string): DistilledSkill[] {
  const trimmed = body.trim();
  if (!trimmed || /^none distilled yet\.?$/i.test(trimmed)) return [];
  const skills: DistilledSkill[] = [];
  for (const s of trimmed.split(/\n(?=### )/)) {
    if (!s.startsWith("### ")) continue;
    const nl = s.indexOf("\n");
    const title = (nl < 0 ? s.slice(4) : s.slice(4, nl)).trim();
    const skillBody = nl < 0 ? "" : s.slice(nl + 1).trim();
    if (title) skills.push({ title, body: skillBody });
  }
  return skills;
}

/**
 * Slice the raw text between a heading (matched by `headingRe`, searched from `from`) and the
 * next known section heading (or end of string). Section bodies can themselves contain "## "
 * lines (e.g. dated entries under Recent raw lessons), so this can't rely on a generic
 * "split before every \n## " -- it has to know the fixed set of top-level headings.
 */
function sliceSection(raw: string, headingRe: RegExp, nextHeadingRes: RegExp[]): string | null {
  const m = headingRe.exec(raw);
  if (!m) return null;
  const start = m.index;
  let end = raw.length;
  for (const nextRe of nextHeadingRes) {
    nextRe.lastIndex = 0;
    const search = raw.slice(start + m[0].length);
    const nm = nextRe.exec(search);
    if (nm) end = Math.min(end, start + m[0].length + nm.index);
  }
  return raw.slice(start, end);
}

const DISTILLED_HEADING = /^## Distilled skills.*$/m;
const RECENT_HEADING = /^## Recent raw lessons.*$/m;
const PLAYBOOK_HEADING = /^## PLAYBOOK.*$/m;

export function parseLearnedMd(raw: string): ParsedLearned {
  const distilledSection = sliceSection(raw, DISTILLED_HEADING, [RECENT_HEADING, PLAYBOOK_HEADING]);
  const recentSection = sliceSection(raw, RECENT_HEADING, [PLAYBOOK_HEADING]);
  const playbookSection = sliceSection(raw, PLAYBOOK_HEADING, []);

  if (!distilledSection && !recentSection && !playbookSection) {
    return {
      distilledFormat: false,
      distilled: [],
      recentLessons: [],
      playbook: null,
      legacyLessons: splitDatedEntries(raw),
    };
  }

  const distilled = distilledSection
    ? splitDistilled(distilledSection.replace(DISTILLED_HEADING, ""))
    : [];

  let recentLessons: RawLesson[] = [];
  if (recentSection) {
    // Strip the heading, the explanatory comment line(s) in parens, and the trailing
    // "---" separator (before ## PLAYBOOK), keeping only dated entries in between.
    const body = recentSection
      .replace(RECENT_HEADING, "")
      .replace(/^\s*\([^\n]*\)\s*\n?/, "")
      .replace(/\n---[\s\S]*$/, "");
    recentLessons = splitDatedEntries("\n" + body);
  }

  let playbook: string | null = null;
  if (playbookSection) {
    const fence = playbookSection.match(/```([\s\S]*?)```/);
    playbook = fence ? fence[1].trim() : playbookSection.replace(PLAYBOOK_HEADING, "").trim();
  }

  return { distilledFormat: true, distilled, recentLessons, playbook, legacyLessons: [] };
}
