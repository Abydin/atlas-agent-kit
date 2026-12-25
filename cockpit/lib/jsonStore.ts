import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Shared JSON-file-store primitives used by every route under app/api that
 * persists state to disk (tasks, teams, research, approvals, runtime config,
 * etc). Two invariants enforced here, in one place, so no store route can
 * silently regress:
 *
 *  - writeJsonAtomic: temp-file + renameSync so a crash mid-write can never
 *    leave a store half-written / corrupted. mkdir's the parent dir first,
 *    since stores live under data/, logs/, and config/.
 *  - readJsonStore: distinguishes "file doesn't exist yet" (fine, return the
 *    caller's empty/default shape) from "file exists but failed to parse"
 *    (corruption - throw, so the route can turn it into a logged HTTP 500
 *    instead of silently pretending the store is empty).
 */

/** Error code Node's fs throws for a missing file. */
function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "ENOENT"
  );
}

/** Atomic JSON write: temp file + rename, so a crash mid-write can't corrupt the store. */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8");
  renameSync(tmp, filePath);
}

/**
 * Read + parse a JSON store. Missing file -> `fallback` (first run / nothing
 * written yet). Existing-but-unparseable file -> throws, so the caller can
 * fail loudly (500 + log) instead of masking corruption as an empty store.
 */
export function readJsonStore<T>(filePath: string, fallback: T): T {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf-8");
  } catch (err) {
    if (isEnoent(err)) return fallback;
    throw err;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `corrupt JSON store at ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}
