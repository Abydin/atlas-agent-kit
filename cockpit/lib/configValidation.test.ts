import { describe, it, expect } from "vitest";
import { validateRuntimePatch, isSecretKey } from "./configValidation";

describe("validateRuntimePatch", () => {
  it("accepts valid free_model_primary string", () => {
    const result = validateRuntimePatch({ free_model_primary: "claude" });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.free_model_primary).toBe("claude");
  });

  it("accepts valid free_model_primary boolean", () => {
    const result = validateRuntimePatch({ free_model_primary: false });
    expect(result.valid).toBe(true);
  });

  it("accepts valid openrouter_model slug", () => {
    const result = validateRuntimePatch({ openrouter_model: "openai/gpt-oss-120b:free" });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.openrouter_model).toBe("openai/gpt-oss-120b:free");
  });

  it("accepts valid claude_capped boolean", () => {
    const result = validateRuntimePatch({ claude_capped: true });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.claude_capped).toBe(true);
  });

  it("accepts valid claude_capped_until ISO string", () => {
    const result = validateRuntimePatch({ claude_capped_until: "2026-06-30T20:00:00" });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.claude_capped_until).toBe("2026-06-30T20:00:00");
  });

  it("accepts null claude_capped_until to clear", () => {
    const result = validateRuntimePatch({ claude_capped_until: null });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.claude_capped_until).toBeNull();
  });

  it("rejects empty patch body", () => {
    const result = validateRuntimePatch({});
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/at least one/i);
  });

  it("rejects non-object", () => {
    const result = validateRuntimePatch("string");
    expect(result.valid).toBe(false);
  });

  it("rejects invalid ISO string for claude_capped_until", () => {
    const result = validateRuntimePatch({ claude_capped_until: "not-a-date" });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/ISO/i);
  });

  it("strips unknown keys - result is still valid with only known fields", () => {
    const result = validateRuntimePatch({ free_model_primary: "claude", secret_key: "sk-1234" });
    expect(result.valid).toBe(true);
    if (result.valid) expect((result.data as Record<string, unknown>).secret_key).toBeUndefined();
  });

  it("accepts valid capped_build_enabled boolean (arm)", () => {
    const result = validateRuntimePatch({ capped_build_enabled: true });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.capped_build_enabled).toBe(true);
  });

  it("accepts valid capped_build_enabled boolean (disarm)", () => {
    const result = validateRuntimePatch({ capped_build_enabled: false });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.capped_build_enabled).toBe(false);
  });

  it("rejects non-boolean capped_build_enabled", () => {
    const result = validateRuntimePatch({ capped_build_enabled: "true" });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/boolean/i);
  });

  it("accepts a positive short_reset_threshold_min", () => {
    const result = validateRuntimePatch({ short_reset_threshold_min: 45 });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.data.short_reset_threshold_min).toBe(45);
  });

  it("rejects a non-positive / non-number short_reset_threshold_min", () => {
    expect(validateRuntimePatch({ short_reset_threshold_min: 0 }).valid).toBe(false);
    expect(validateRuntimePatch({ short_reset_threshold_min: -5 }).valid).toBe(false);
    expect(validateRuntimePatch({ short_reset_threshold_min: "30" }).valid).toBe(false);
  });

  it("accepts pause_resume_enabled boolean (both arms)", () => {
    const on = validateRuntimePatch({ pause_resume_enabled: true });
    const off = validateRuntimePatch({ pause_resume_enabled: false });
    expect(on.valid).toBe(true);
    expect(off.valid).toBe(true);
    if (off.valid) expect(off.data.pause_resume_enabled).toBe(false);
  });

  it("rejects non-boolean pause_resume_enabled", () => {
    const result = validateRuntimePatch({ pause_resume_enabled: "yes" });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/boolean/i);
  });

  it("rejects a patch containing only a secret-shaped key - nothing whitelisted survives", () => {
    const result = validateRuntimePatch({ OPENROUTER_API_KEY: "sk-evil", ANTHROPIC_API_KEY: "sk-2" });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/at least one/i);
  });

  it("rejects an attempt to write a path-traversal-style key alongside a real field - only the real field is kept", () => {
    const result = validateRuntimePatch({
      free_model_primary: "claude",
      "../keys.env": "OPENROUTER_API_KEY=sk-evil",
    });
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(Object.keys(result.data)).toEqual(["free_model_primary"]);
    }
  });
});

describe("validateRuntimePatch: atlas_permission_mode (t-267)", () => {
  it("accepts every known launch mode", () => {
    for (const m of ["default", "acceptEdits", "plan", "bypassPermissions", "auto", "manual"]) {
      const result = validateRuntimePatch({ atlas_permission_mode: m });
      expect(result.valid).toBe(true);
      if (result.valid) expect(result.data.atlas_permission_mode).toBe(m);
    }
  });

  it("rejects an unknown mode string outright (never coerced to bypass)", () => {
    const result = validateRuntimePatch({ atlas_permission_mode: "yolo" });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/atlas_permission_mode/);
  });

  it("rejects a non-string mode", () => {
    expect(validateRuntimePatch({ atlas_permission_mode: true }).valid).toBe(false);
    expect(validateRuntimePatch({ atlas_permission_mode: 1 }).valid).toBe(false);
  });
});

describe("isSecretKey", () => {
  it("marks API keys as secret", () => {
    expect(isSecretKey("OPENROUTER_API_KEY")).toBe(true);
    expect(isSecretKey("ANTHROPIC_API_KEY")).toBe(true);
    expect(isSecretKey("DEEPSEEK_API_KEY")).toBe(true);
  });

  it("marks tokens and secrets as secret", () => {
    expect(isSecretKey("WEBUI_SECRET_KEY")).toBe(true);
    expect(isSecretKey("ATLAS_TERM_PASS")).toBe(true);
  });

  it("marks topics, passwords, passphrases, credentials, webhooks and URLs as secret", () => {
    for (const k of ["ATLAS_NTFY_TOPIC", "DB_PASSWORD", "SSH_PASSPHRASE", "GOOGLE_CREDENTIALS", "SLACK_WEBHOOK", "ATLAS_NTFY_URL", "db_url"]) {
      expect(isSecretKey(k), k).toBe(true);
    }
  });

  it("masks every unlisted name, including ones with no secret-looking suffix", () => {
    const names = ["TOKEN", "PASSWORD", "SECRET", "APIKEY", "OPENAI_APIKEY", "GH_PAT", "SENTRY_DSN",
      "SESSION_COOKIE", "AUTH", "BASIC_AUTH", "JWT", "BEARER", "ADMIN_PW", "REDIS_URI", "MONGO_URI",
      "DB_CONN_STRING", "PRIVATE_KEY_PEM", "SIGNING_KEY_B64", "TELEGRAM_BOT_TOKEN_2", "SOMETHING_NEW"];
    for (const k of names) expect(isSecretKey(k), k).toBe(true);
  });

  it("allows safe keys", () => {
    expect(isSecretKey("ATLAS_HOME")).toBe(false);
    expect(isSecretKey("ATLAS_VOICE_ENABLED")).toBe(false);
  });
});
