import fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { TextDecoder } from "node:util";

/**
 * TS mirror of scripts/apply_distill.py's memory folders +
 * _assert_under_known_root. Both sides read the same config file
 * (ATLAS_MEMORY_CONFIG), so there is one source of truth for the folder set.
 *
 * Used by app/api/memory/body/route.ts (t-341 item 6) to confine a
 * read-only "show me the current body" lookup to a real memory root, the
 * same confinement apply_distill.py's apply_update enforces before a write.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Explicit shared whitespace set: see scripts/memory_config.py. JS trim()
// and Python strip() do not agree on NEL, BOM and separator controls.
const CONFIG_WHITESPACE_ONLY = /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$/u;

function isConfigString(value: unknown): value is string {
  // Unicode mode matches lone surrogates here, not valid surrogate pairs.
  return typeof value === "string" && !CONFIG_WHITESPACE_ONLY.test(value)
    && !/[\u0000\ud800-\udfff]/u.test(value);
}

function isSupportedPath(value: unknown): value is string {
  return isConfigString(value) &&
    (value.startsWith("/") || value === "~" || value.startsWith("~/"));
}

// The no-env fallback assumes the conventional cockpit working directory;
// configured root paths never depend on which process launched from where.
const ATLAS_HOME_DIR = isSupportedPath(process.env.ATLAS_HOME)
  ? expandHome(process.env.ATLAS_HOME)
  : path.resolve(process.cwd(), "..");

function appendPath(base: string, suffix: string): string {
  return base.endsWith("/") ? base + suffix : base + "/" + suffix;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.entries(value).every(
    ([key, item]) => isConfigString(key) && isConfigString(item)
  );
}

function owns(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Folder key -> directory. Defaults to two folders under ATLAS_HOME/memory.
 * Override by pointing ATLAS_MEMORY_CONFIG at a JSON file shaped like
 * config/memory-roots.example.json ({"folders": {"key": "/path"}}). The Python
 * side (scripts/memory_config.py) reads the same file, so the two stay in sync.
 */
function loadFolders(): Record<string, string> {
  const fallback: Record<string, string> = {
    home: appendPath(ATLAS_HOME_DIR, "memory/home"),
    kit: appendPath(ATLAS_HOME_DIR, "memory/kit"),
  };
  const cfg = process.env.ATLAS_MEMORY_CONFIG;
  if (!isSupportedPath(cfg)) return fallback;
  try {
    // Match Python's strict UTF-8 read. Do not replace invalid byte sequences
    // with U+FFFD, or consume a BOM which Python's JSON parser rejects.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(fs.readFileSync(expandHome(cfg)));
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return fallback;
    // Keep acceptance and fallback aligned with scripts/memory_config.py.
    const folders = owns(parsed, "folders") ? parsed.folders : fallback;
    if (!isStringRecord(folders) || !owns(folders, "home")
      || !Object.values(folders).every(isSupportedPath)) return fallback;
    if (owns(parsed, "project_roots")) {
      const roots = parsed.project_roots;
      if (!isStringRecord(roots) || !Object.keys(roots).every(isSupportedPath)
        || Object.values(roots).some((key) => !owns(folders, key))) {
        return fallback;
      }
    }
    return folders;
  } catch {
    // unreadable config: fall back to the defaults rather than widening access
  }
  return fallback;
}

export const DEFAULT_MEMORY_FOLDERS: Record<string, string> = loadFolders();

function expandHome(p: string): string {
  if (p === "~" || p.startsWith("~/")) {
    // Match POSIX expanduser: preserve the raw suffix (including symlink/..)
    // until the filesystem resolves it. path.join would collapse it first.
    const home = (process.env.HOME ?? homedir()).replace(/\/+$/, "");
    return home + p.slice(1) || "/";
  }
  return p;
}

/** Realpaths of every folder a read/write is ever allowed to touch: each
 * DEFAULT_MEMORY_FOLDERS entry, plus DISTILL_MEMORY_ROOT (the test seam)
 * when set, mirrors apply_distill.py's _known_roots(). */
function knownRoots(): string[] {
  const candidates = Object.values(DEFAULT_MEMORY_FOLDERS);
  const override = process.env.DISTILL_MEMORY_ROOT;
  if (override) candidates.push(override);
  const roots: string[] = [];
  for (const candidate of candidates) {
    try {
      const real = fs.realpathSync.native(expandHome(candidate));
      if (fs.statSync(real).isDirectory()) roots.push(real);
    } catch {
      // Not an existing directory. A read cannot access an actual file
      // beneath it; never widen the boundary with lexical normalization.
    }
  }
  return roots;
}

/** True iff `targetPath`'s realpath lives under one of the known memory
 * roots. Mirrors apply_distill.py's _assert_under_known_root, a poisoned
 * path outside every known root (e.g. ~/.claude/CLAUDE.md) must never be
 * readable through this endpoint either, not just unwritable.
 *
 * Confinement is checked against the PARENT directory's realpath, not the
 * file itself, apply_distill.py only ever calls its equivalent after an
 * os.path.isfile() check, but this is a read-only lookup that must also be
 * able to tell "confined but missing" (404) apart from "outside every root"
 * (403) for a caller like app/api/memory/body/route.ts. Resolving the
 * directory still catches a symlinked FILE that itself points outside a
 * root (the file's own realpath would differ from directory-join, and gets
 * compared below), since the directory check alone wouldn't catch that. */
export function isUnderKnownMemoryRoot(targetPath: string): boolean {
  const expanded = expandHome(targetPath);
  const dir = path.dirname(expanded);
  let realDir: string;
  try {
    realDir = fs.realpathSync.native(dir);
  } catch {
    return false; // parent directory doesn't even exist -- nothing to confine against
  }
  const roots = knownRoots();
  const dirConfined = roots.some((root) => realDir === root || realDir.startsWith(root + path.sep));
  if (!dirConfined) return false;

  // If the file itself exists (possibly as a symlink), also confine its
  // OWN realpath, a symlink inside a known root pointing outside one must
  // still be refused.
  try {
    const realFile = fs.realpathSync.native(expanded);
    return roots.some((root) => realFile === root || realFile.startsWith(root + path.sep));
  } catch {
    return true; // directory confined, file just doesn't exist yet -- caller 404s
  }
}
