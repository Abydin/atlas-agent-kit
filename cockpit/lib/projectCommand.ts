/**
 * Parses the Round Table composer's `/project` slash command into a
 * projector-store POST payload. See docs/projector-design.md §3(a).
 *
 * Forms:
 *   /project t-123                        -> task
 *   /project report:brief-2026-07-02      -> report
 *   /project agent:hephaestus               -> agent profile
 *   /project code:const x = 1;            -> code
 *   /project image:https://x/y.png        -> image
 *   /project video:https://x/y.mp4        -> video
 *   /project link:https://x.com           -> link
 *   /project pdf:https://x/y.pdf          -> pdf
 *   /project ## Notes\nfreeform text      -> markdown (anything else)
 */

export type ParsedProjectCommand =
  | { type: "task"; ref: string }
  | { type: "report"; ref: string }
  | { type: "agent"; ref: string }
  | { type: "code"; ref: string }
  | { type: "image"; ref: string }
  | { type: "video"; ref: string }
  | { type: "link"; ref: string }
  | { type: "pdf"; ref: string }
  | { type: "markdown"; ref: string };

const TASK_ID_RE = /^t-\d+$/;

const PREFIXES = [
  { prefix: "report:", type: "report" },
  { prefix: "agent:", type: "agent" },
  { prefix: "code:", type: "code" },
  { prefix: "image:", type: "image" },
  { prefix: "video:", type: "video" },
  { prefix: "link:", type: "link" },
  { prefix: "pdf:", type: "pdf" },
] as const;

/** Returns null if `text` is not a `/project` command. */
export function parseProjectCommand(text: string): ParsedProjectCommand | null {
  const match = /^\/project\b([\s\S]*)$/.exec(text.trim());
  if (!match) return null;
  const rest = match[1].trim();

  if (!rest) return null; // "/project" alone with nothing after it - ignore

  if (TASK_ID_RE.test(rest)) {
    return { type: "task", ref: rest };
  }
  for (const { prefix, type } of PREFIXES) {
    if (rest.startsWith(prefix)) {
      const ref = rest.slice(prefix.length).trim();
      return ref ? { type, ref } : null;
    }
  }
  return { type: "markdown", ref: rest };
}

/** Bare task-id mentions in freeform text, for the auto-follow suggestion chip. */
export function findTaskIdMentions(text: string): string[] {
  const matches = text.match(/\bt-\d+\b/g);
  return matches ? [...new Set(matches)] : [];
}
