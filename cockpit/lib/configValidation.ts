import {
  ATLAS_PERMISSION_MODES,
  type AtlasPermissionMode,
} from "@/lib/permissionMode";

export type RuntimePatch = {
  free_model_primary?: string | boolean;
  openrouter_model?: string;
  claude_capped?: boolean;
  claude_capped_until?: string | null;
  capped_build_enabled?: boolean;
  short_reset_threshold_min?: number;
  pause_resume_enabled?: boolean;
  capped_manual_hold?: boolean;
  atlas_permission_mode?: AtlasPermissionMode;
};

/**
 * Whitelist of runtime.json keys the cockpit is ever allowed to write.
 * validateRuntimePatch strips anything not on this list - see loop below.
 * Keep in sync with the `if ("<key>" in raw)` blocks in this file.
 */
export const EDITABLE_RUNTIME_KEYS = [
  "free_model_primary",
  "openrouter_model",
  "claude_capped",
  "claude_capped_until",
  "capped_build_enabled",
  "short_reset_threshold_min",
  "pause_resume_enabled",
  "capped_manual_hold",
  "atlas_permission_mode",
] as const;

type ValidationResult =
  | { valid: true; data: RuntimePatch }
  | { valid: false; error: string };

/** ISO 8601 datetime - loose check: must parse to a finite Date */
function isIsoDate(v: string): boolean {
  const d = new Date(v);
  return !isNaN(d.getTime());
}

/**
 * Validate a PATCH body for runtime settings.
 * Strips unknown keys - only the four known safe fields pass through.
 * Returns error if no known field is present.
 */
export function validateRuntimePatch(body: unknown): ValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { valid: false, error: "body must be a JSON object" };
  }

  const raw = body as Record<string, unknown>;
  const data: RuntimePatch = {};

  if ("free_model_primary" in raw) {
    const v = raw.free_model_primary;
    if (typeof v !== "string" && typeof v !== "boolean") {
      return { valid: false, error: "free_model_primary must be a string or boolean" };
    }
    data.free_model_primary = v;
  }

  if ("openrouter_model" in raw) {
    const v = raw.openrouter_model;
    if (typeof v !== "string" || v.trim() === "") {
      return { valid: false, error: "openrouter_model must be a non-empty string" };
    }
    data.openrouter_model = v.trim();
  }

  if ("claude_capped" in raw) {
    const v = raw.claude_capped;
    if (typeof v !== "boolean") {
      return { valid: false, error: "claude_capped must be a boolean" };
    }
    data.claude_capped = v;
  }

  if ("claude_capped_until" in raw) {
    const v = raw.claude_capped_until;
    if (v === null) {
      data.claude_capped_until = null;
    } else if (typeof v === "string") {
      if (!isIsoDate(v)) {
        return {
          valid: false,
          error: "claude_capped_until must be a valid ISO datetime string or null",
        };
      }
      data.claude_capped_until = v;
    } else {
      return { valid: false, error: "claude_capped_until must be an ISO datetime string or null" };
    }
  }

  if ("capped_build_enabled" in raw) {
    const v = raw.capped_build_enabled;
    if (typeof v !== "boolean") {
      return { valid: false, error: "capped_build_enabled must be a boolean" };
    }
    data.capped_build_enabled = v;
  }

  if ("short_reset_threshold_min" in raw) {
    const v = raw.short_reset_threshold_min;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      return { valid: false, error: "short_reset_threshold_min must be a positive number (minutes)" };
    }
    data.short_reset_threshold_min = v;
  }

  if ("pause_resume_enabled" in raw) {
    const v = raw.pause_resume_enabled;
    if (typeof v !== "boolean") {
      return { valid: false, error: "pause_resume_enabled must be a boolean" };
    }
    data.pause_resume_enabled = v;
  }

  // t-250 review fix #2: recognized as a real, typed field (not silently
  // stripped as unknown) so a patch touching it never gets dropped-and-lost.
  // The cockpit UI itself never exposes a control for this - route.ts's PATCH
  // handler is the actual owner of hold-clearing semantics whenever
  // claude_capped is also in the same patch; see the comment there.
  if ("capped_manual_hold" in raw) {
    const v = raw.capped_manual_hold;
    if (typeof v !== "boolean") {
      return { valid: false, error: "capped_manual_hold must be a boolean" };
    }
    data.capped_manual_hold = v;
  }

  // t-267: the Atlas session's --permission-mode. STRICT enum check - an unknown
  // string is a hard 400, never silently normalized (normalization-to-default is
  // the READ side's fail-safe; the WRITE side refuses so a typo can't silently
  // land as "default" when the operator meant something else).
  if ("atlas_permission_mode" in raw) {
    const v = raw.atlas_permission_mode;
    if (typeof v !== "string" || !(ATLAS_PERMISSION_MODES as ReadonlyArray<string>).includes(v)) {
      return {
        valid: false,
        error: `atlas_permission_mode must be one of: ${ATLAS_PERMISSION_MODES.join(", ")}`,
      };
    }
    data.atlas_permission_mode = v as AtlasPermissionMode;
  }

  if (Object.keys(data).length === 0) {
    return { valid: false, error: "body must contain at least one known field to update" };
  }

  return { valid: true, data };
}

/**
 * Allowlist of env names whose values are safe to show. Every other name is
 * treated as a secret (value masked), so a new or oddly named credential
 * cannot leak by missing a suffix pattern.
 */
const NON_SECRET_KEYS = new Set([
  "ATLAS_HOME", "ATLAS_VOICE_ENABLED", "ATLAS_VOICE_HOST", "ATLAS_PYTHON",
  "ATLAS_MEMORY_CONFIG", "ATLAS_EM_DASH_EXEMPT", "ATLAS_FFMPEG_BIN",
  "COCKPIT_PORT", "COCKPIT_DEV_PORT", "COCKPIT_EXTRA_ORIGINS",
  "LAUNCHCTL_BIN", "TMUX_BIN", "GIT_BIN", "PNPM", "AGENT_CWD", "NODE_ENV", "TZ", "LANG",
]);

/** True unless the name is on the explicit non-secret allowlist. */
export function isSecretKey(name: string): boolean {
  return !NON_SECRET_KEYS.has(name.trim().toUpperCase());
}
