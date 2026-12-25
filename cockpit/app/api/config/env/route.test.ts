import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  existsSync: vi.fn(),
}));

import { readFileSync, existsSync } from "node:fs";

describe("GET /api/config/env", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("masks every value not on the allowlist and never returns a secret", async () => {
    const names = ["TOKEN", "PASSWORD", "SECRET", "APIKEY", "OPENAI_APIKEY", "GH_PAT", "SENTRY_DSN",
      "SESSION_COOKIE", "AUTH", "BASIC_AUTH", "JWT", "BEARER", "ADMIN_PW", "REDIS_URI", "MONGO_URI",
      "DB_CONN_STRING", "PRIVATE_KEY_PEM", "SIGNING_KEY_B64", "TELEGRAM_BOT_TOKEN_2",
      "OPENROUTER_API_KEY", "ATLAS_NTFY_TOPIC", "SLACK_WEBHOOK", "ATLAS_NTFY_URL"];
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
      [
        "# comment line",
        ...names.map((n) => `export ${n}="leak-${n}"`),
        'export ATLAS_HOME="/home/test/atlas-agent-kit"',
        "export OPENROUTER_API_KEY", // bare re-export - no value, skipped
      ].join("\n")
    );

    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.clone().json());
    expect(text).not.toContain("leak-");
    const body = await res.json();
    const byKey = Object.fromEntries(body.env.map((e: { key: string; value: string }) => [e.key, e.value]));
    for (const n of names) expect(byKey[n], n).toBe("***");
    expect(byKey.ATLAS_HOME).toBe("/home/test/atlas-agent-kit");
  });

  it("marks all entries as non-editable", async () => {
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
      'export ATLAS_HOME="/home/test/atlas-agent-kit"'
    );

    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.json();
    expect(body.env[0].editable).toBe(false);
  });

  it("returns empty array when keys.env is missing", async () => {
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);

    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.json();
    expect(body.env).toEqual([]);
  });
});
