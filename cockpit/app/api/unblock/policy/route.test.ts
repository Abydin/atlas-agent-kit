import { describe, it, expect } from "vitest";
import { GET } from "./route";

describe("GET /api/unblock/policy", () => {
  it("parses the real config files and returns the expected shape", async () => {
    const res = await GET();
    expect(res.status).toBe(200);

    const body = await res.json();

    expect(Array.isArray(body.allow)).toBe(true);
    expect(Array.isArray(body.deny)).toBe(true);
    expect(body.allow.length).toBeGreaterThan(0);
    expect(body.deny.length).toBeGreaterThan(0);
    expect(body.allow.every((p: unknown) => typeof p === "string")).toBe(true);
    expect(body.deny.every((p: unknown) => typeof p === "string")).toBe(true);

    // real repo policy has known entries (config/unblock_policy.json) - sanity check
    // the read actually pulled from disk rather than returning a default/empty shape.
    expect(body.deny).toContain("git(?:\\s+\\S+){0,4}?\\s+push\\b");
    expect(body.allow).toContain("git\\s+status");

    expect(typeof body.enabled).toBe("boolean");
    // fail-closed default per runtime.json's _comment: should be false unless
    // The user has deliberately armed it.
    expect(body.enabled).toBe(false);

    expect(body.plistLoaded === null || typeof body.plistLoaded === "boolean").toBe(true);
  });
});
