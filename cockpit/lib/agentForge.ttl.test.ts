import { describe, it, expect } from "vitest";
import { intentTtlMs, INTENT_TTL_MS, coerceSpec, isValidAgentName, planArtifacts } from "@/lib/agentForge";

/**
 * Per-kind intent TTL (t-223, Athena decision 3): an overnight-drafted
 * post.publish must survive to morning approval (24h pending window), while
 * every other intent kind keeps the tight 15-min default. The short
 * POST-APPROVAL execute window is separate - see OUTWARD_EXECUTE_WINDOW_MS
 * in outwardGate.
 */
describe("intentTtlMs - per-kind pending TTL", () => {
  it("gives post.publish a 24h pending window", () => {
    expect(intentTtlMs("post.publish")).toBe(24 * 60 * 60 * 1000);
  });

  it("keeps every other kind on the 15-min default", () => {
    expect(INTENT_TTL_MS).toBe(15 * 60 * 1000);
    expect(intentTtlMs("skill.acquire")).toBe(INTENT_TTL_MS);
    expect(intentTtlMs("agentbuilder.create")).toBe(INTENT_TTL_MS);
    expect(intentTtlMs("message.send")).toBe(INTENT_TTL_MS);
    expect(intentTtlMs(undefined)).toBe(INTENT_TTL_MS);
  });
});

describe("agent name validation", () => {
  it("isValidAgentName follows ^[a-z][a-z0-9-]*$ (case-insensitive display names)", () => {
    expect(isValidAgentName("Hephaestus")).toBe(true);
    expect(isValidAgentName("agent-2")).toBe(true);
    for (const bad of ["", "../x", "a/b", "a b", "2fast", "x.y", "-x"]) expect(isValidAgentName(bad), bad).toBe(false);
  });

  it("coerceSpec returns null for a bad name or slug", () => {
    expect(coerceSpec({ name: "../evil" })).toBeNull();
    expect(coerceSpec({ name: "Fine", slug: "a/b" })).toBeNull();
    expect(coerceSpec({ name: "Fine", slug: "fine" })).not.toBeNull();
  });

  it("planArtifacts refuses a bad slug before touching paths", () => {
    const spec = coerceSpec({ name: "Fine", slug: "fine" })!;
    expect(() => planArtifacts({ ...spec, slug: "../x" })).toThrow(/invalid agent slug/);
  });
});
