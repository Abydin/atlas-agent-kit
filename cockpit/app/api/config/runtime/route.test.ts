import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  existsSync: vi.fn(() => true),
  mkdirSync: vi.fn(),
  renameSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { runtime: "/fake/runtime.json" },
}));

import { readFileSync, writeFileSync } from "node:fs";

const INITIAL = {
  _comment: "test comment",
  free_model_primary: "claude",
  openrouter_model: "openai/gpt-oss-120b:free",
  claude_capped: false,
  claude_capped_until: null,
  capped_build_enabled: false,
};

describe("PATCH /api/config/runtime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
      JSON.stringify(INITIAL)
    );
  });

  it("accepts a valid patch and writes merged file", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ claude_capped: true }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.claude_capped).toBe(true);
    expect(writeFileSync).toHaveBeenCalledOnce();
    const written = JSON.parse(
      (writeFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string
    );
    // _comment should be preserved in the file
    expect(written._comment).toBe("test comment");
    // updated field present
    expect(written.claude_capped).toBe(true);
  });

  it("arms the capped-build kill-switch and persists it", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ capped_build_enabled: true }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.capped_build_enabled).toBe(true);
    const written = JSON.parse(
      (writeFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string
    );
    expect(written.capped_build_enabled).toBe(true);
  });

  it("clears a stale capped_manual_hold when claude_capped is toggled off via cockpit (t-250)", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
      JSON.stringify({ ...INITIAL, claude_capped: true, capped_manual_hold: true })
    );
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ claude_capped: false }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.claude_capped).toBe(false);
    expect(body.settings.capped_manual_hold).toBe(false);
    const written = JSON.parse(
      (writeFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string
    );
    expect(written.capped_manual_hold).toBe(false);
  });

  it("sets capped_manual_hold=false when claude_capped is toggled on via cockpit (auto-managed, not held, t-250)", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ claude_capped: true }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const written = JSON.parse(
      (writeFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string
    );
    expect(written.claude_capped).toBe(true);
    expect(written.capped_manual_hold).toBe(false);
  });

  it("does not touch capped_manual_hold when the patch doesn't include claude_capped", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
      JSON.stringify({ ...INITIAL, claude_capped: true, capped_manual_hold: true })
    );
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ openrouter_model: "some/model:free" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const written = JSON.parse(
      (writeFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string
    );
    expect(written.capped_manual_hold).toBe(true);
  });

  it("rejects a patch that only targets a non-whitelisted / secret-shaped key", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ OPENROUTER_API_KEY: "sk-evil", model_routing_authority: "override" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it("returns 400 for empty patch body", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it("returns 400 for non-JSON body", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: "not json",
      headers: { "Content-Type": "text/plain" },
    });
    const res = await PATCH(req);
    expect(res.status).toBe(400);
  });

  it("does not expose _comment in response settings", async () => {
    const { PATCH } = await import("./route");
    const req = new Request("http://localhost/api/config/runtime", {
      method: "PATCH",
      body: JSON.stringify({ openrouter_model: "meta-llama/llama-3.3-70b-instruct:free" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req);
    const body = await res.json();
    expect(body.settings._comment).toBeUndefined();
    expect(body.settings.openrouter_model).toBe("meta-llama/llama-3.3-70b-instruct:free");
  });
});

describe("GET /api/config/runtime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
      JSON.stringify(INITIAL)
    );
  });

  it("returns settings without _comment key", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.json();
    expect(body.settings).toBeDefined();
    expect(body.settings._comment).toBeUndefined();
    expect(body.settings.free_model_primary).toBe("claude");
  });
});
