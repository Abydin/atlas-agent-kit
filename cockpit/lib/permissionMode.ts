import fs from "node:fs";
import { paths } from "@/lib/paths";

/**
 * Atlas session --permission-mode handling (t-267).
 *
 * The interactive `atlas` tmux session is spawned in TWO places that must stay in
 * lockstep: bridge.ts ensureSession (cockpit ask-bar cold spawn) and
 * agent/atlas_session.sh (the ttyd web-terminal path). Both read the SAME key -
 * `atlas_permission_mode` in config/runtime.json (paths.runtime, the canonical
 * runtime-switch store) - so whichever side spawns first, the one shared session
 * gets the same flag.
 *
 * SECURITY INVARIANT: the resolved mode is NEVER anything but what runtime.json
 * explicitly and validly says. Every failure path - missing file, corrupt JSON,
 * absent key, junk value - resolves to the safe "default". bypassPermissions can
 * only ever be reached by an explicit, validated write of that exact string.
 * Keep the shell-side allowlist in agent/atlas_session.sh in sync with this list.
 */
export const ATLAS_PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "plan",
  "bypassPermissions",
  "auto",
  "manual",
] as const;

export type AtlasPermissionMode = (typeof ATLAS_PERMISSION_MODES)[number];

/** Runtime.json key the mode persists under. */
export const ATLAS_PERMISSION_MODE_KEY = "atlas_permission_mode";

/** Coerce an unknown value to a known mode; anything unrecognized is "default". */
export function normalizeAtlasPermissionMode(v: unknown): AtlasPermissionMode {
  return (ATLAS_PERMISSION_MODES as ReadonlyArray<unknown>).includes(v)
    ? (v as AtlasPermissionMode)
    : "default";
}

/**
 * Read the persisted mode from runtime.json. Fail-safe: any read/parse problem or
 * unknown value resolves to "default" (never bypass) - a fresh runtime.json with
 * no key is the explicit "default" case.
 */
export function readAtlasPermissionMode(file: string = paths.runtime): AtlasPermissionMode {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    return normalizeAtlasPermissionMode(raw[ATLAS_PERMISSION_MODE_KEY]);
  } catch {
    return "default";
  }
}

/**
 * Modes where the permission gate is relaxed (Claude can act without asking).
 * The UI renders these with a warning tint so it is never ambiguous that the
 * gate is down.
 */
export function isRelaxedPermissionMode(mode: string): boolean {
  return mode === "bypassPermissions" || mode === "auto";
}
