import { describe, it, expect } from "vitest";
import {
  resolveAgentRoute,
  describeAgentRoute,
  DeferredAgentError,
  ParkedAgentError,
  type ModelRoutingTable,
} from "./modelRouting";

/** ISO stamp `mins` from now, UTC 'Z'. */
function inMin(mins: number): string {
  return new Date(Date.now() + mins * 60_000).toISOString();
}

// A minimal table mirroring config/model-routing.json's shape, kept local so
// these tests don't depend on the real file's contents drifting over time.
const table: ModelRoutingTable = {
  default: { provider: "local", model: "qwen3:8b" },
  agents: {
    hephaestus: {
      normal: { provider: "claude", model: "sonnet" },
      capped: { provider: "defer" },
    },
    hermes: {
      normal: { provider: "claude", model: "sonnet" },
      capped: { provider: "openrouter", model: "minimax/minimax-m2.5:free" },
    },
    apollo: {
      normal: { provider: "claude", model: "sonnet" },
      capped: { provider: "local", model: "qwen3:8b" },
    },
  },
};

describe("resolveAgentRoute - normal state", () => {
  it("returns the claude provider with no env/args when not capped", () => {
    const route = resolveAgentRoute("hephaestus", { table, runtime: { claude_capped: false } });
    expect(route.provider).toBe("claude");
    expect(route.env).toEqual({});
    expect(route.args).toEqual([]);
  });

  it("is case-insensitive on agent id", () => {
    const route = resolveAgentRoute("HEPHAESTUS", { table, runtime: { claude_capped: false } });
    expect(route.provider).toBe("claude");
  });
});

describe("resolveAgentRoute - capped state", () => {
  it("throws DeferredAgentError for a build/review agent when capped", () => {
    expect(() =>
      resolveAgentRoute("hephaestus", { table, runtime: { claude_capped: true } }),
    ).toThrow(DeferredAgentError);
  });

  it("DeferredAgentError message names the agent and the until time", () => {
    try {
      resolveAgentRoute("hephaestus", {
        table,
        runtime: { claude_capped: true, claude_capped_until: "2099-01-01T00:00:00" },
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(DeferredAgentError);
      expect((err as DeferredAgentError).agent).toBe("hephaestus");
      expect((err as DeferredAgentError).message).toMatch(/deferred until cap lifts/i);
      expect((err as DeferredAgentError).message).toContain("2099-01-01T00:00:00");
    }
  });

  it("routes to openrouter with the Anthropic-native env triple when capped", () => {
    const route = resolveAgentRoute("hermes", { table, runtime: { claude_capped: true } });
    expect(route.provider).toBe("openrouter");
    expect(route.model).toBe("minimax/minimax-m2.5:free");
    expect(route.env.ANTHROPIC_BASE_URL).toBe("https://openrouter.ai/api");
    // ANTHROPIC_API_KEY must be explicitly empty string, not absent.
    expect(route.env.ANTHROPIC_API_KEY).toBe("");
    expect(route.args).toEqual(["--model", "minimax/minimax-m2.5:free"]);
  });

  it("routes to local ollama with the local env triple when capped", () => {
    const route = resolveAgentRoute("apollo", { table, runtime: { claude_capped: true } });
    expect(route.provider).toBe("local");
    expect(route.model).toBe("qwen3:8b");
    expect(route.env).toEqual({
      ANTHROPIC_BASE_URL: "http://localhost:11434",
      ANTHROPIC_AUTH_TOKEN: "ollama",
      ANTHROPIC_API_KEY: "",
    });
    expect(route.args).toEqual(["--model", "qwen3:8b"]);
  });

  // t-1782999949297 hardening: a stray real ANTHROPIC_API_KEY in the parent process
  // env must never let a "local"-routed agent slip through to the real Anthropic API -
  // the routing table is the sole authority, so this must be explicitly cleared, not
  // just absent from the object (matches the openrouter branch's existing test above).
  it("explicitly clears ANTHROPIC_API_KEY for the local branch (not merely absent)", () => {
    const route = resolveAgentRoute("apollo", { table, runtime: { claude_capped: true } });
    expect(route.env.ANTHROPIC_API_KEY).toBe("");
  });
});

describe("resolveAgentRoute - short-reset PARK (t-1783075223971)", () => {
  const rt = (over: Record<string, unknown>) => ({ claude_capped: true, ...over });

  it("parks (ParkedAgentError) a capped agent when the reset is short + enabled", () => {
    // hermes' capped route is openrouter; a SHORT reset must PARK, not use it.
    expect(() =>
      resolveAgentRoute("hermes", { table, runtime: rt({ claude_capped_until: inMin(18) }) }),
    ).toThrow(ParkedAgentError);
  });

  it("parks even a defer agent on a short reset (park short-circuits the defer branch)", () => {
    // hephaestus' capped route is defer; short reset must PARK, not defer.
    try {
      resolveAgentRoute("hephaestus", { table, runtime: rt({ claude_capped_until: inMin(10) }) });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ParkedAgentError);
      expect((err as ParkedAgentError).agent).toBe("hephaestus");
      expect((err as ParkedAgentError).until).toContain("T");
    }
  });

  it("does NOT park on a LONG reset - uses the existing capped fallback (openrouter)", () => {
    const route = resolveAgentRoute("hermes", { table, runtime: rt({ claude_capped_until: inMin(120) }) });
    expect(route.provider).toBe("openrouter");
  });

  it("does NOT park a long-reset defer agent - still throws DeferredAgentError", () => {
    expect(() =>
      resolveAgentRoute("hephaestus", { table, runtime: rt({ claude_capped_until: inMin(120) }) }),
    ).toThrow(DeferredAgentError);
  });

  it("does NOT park when pause_resume_enabled is false (kill-switch) - capped fallback", () => {
    const route = resolveAgentRoute("hermes", {
      table,
      runtime: rt({ claude_capped_until: inMin(18), pause_resume_enabled: false }),
    });
    expect(route.provider).toBe("openrouter");
  });

  it("does NOT park on an unknown/open-ended cap (no until) - capped fallback", () => {
    const route = resolveAgentRoute("hermes", { table, runtime: rt({}) });
    expect(route.provider).toBe("openrouter");
  });

  it("does NOT park when uncapped", () => {
    const route = resolveAgentRoute("hermes", { table, runtime: { claude_capped: false } });
    expect(route.provider).toBe("claude");
  });
});

describe("resolveAgentRoute - cap expiry", () => {
  it("falls back to normal routing once claude_capped_until has passed", () => {
    const route = resolveAgentRoute("hephaestus", {
      table,
      runtime: { claude_capped: true, claude_capped_until: "2020-01-01T00:00:00" },
    });
    expect(route.provider).toBe("claude"); // did not defer - cap expired
  });
});

describe("resolveAgentRoute - unknown agent", () => {
  it("falls back to the table default when not capped", () => {
    const route = resolveAgentRoute("zeus", { table, runtime: { claude_capped: false } });
    expect(route.provider).toBe("local");
    expect(route.model).toBe("qwen3:8b");
  });

  it("falls back to the table default when capped too (default has no capped/normal split)", () => {
    const route = resolveAgentRoute("zeus", { table, runtime: { claude_capped: true } });
    expect(route.provider).toBe("local");
    expect(route.model).toBe("qwen3:8b");
  });
});

// t-1783001114895: describeAgentRoute backs AgentDetail's ModelRoutingPanel and the fleet
// cards' capped chip - it must never throw (unlike resolveAgentRoute) and must expose
// both the normal and capped table entries so the UI can show "what would happen" on
// either side of the cap switch, including the "defer" case as data rather than an error.
describe("describeAgentRoute - non-throwing display view", () => {
  it("does not throw for a defer agent while capped, and reports it as the effective route", () => {
    const info = describeAgentRoute("hephaestus", { table, runtime: { claude_capped: true } });
    expect(info.capped).toBe(true);
    expect(info.effective.provider).toBe("defer");
    expect(info.cappedFallback.provider).toBe("defer");
    expect(info.normal).toEqual({ provider: "claude", model: "sonnet" });
  });

  it("effective route mirrors normal when not capped", () => {
    const info = describeAgentRoute("hephaestus", { table, runtime: { claude_capped: false } });
    expect(info.capped).toBe(false);
    expect(info.effective).toEqual({ provider: "claude", model: "sonnet" });
    expect(info.cappedFallback).toEqual({ provider: "defer" });
  });

  it("effective route mirrors cappedFallback when capped for a non-defer agent", () => {
    const info = describeAgentRoute("hermes", { table, runtime: { claude_capped: true } });
    expect(info.effective).toEqual({ provider: "openrouter", model: "minimax/minimax-m2.5:free" });
  });

  it("surfaces claude_capped_until for display", () => {
    const info = describeAgentRoute("hermes", {
      table,
      runtime: { claude_capped: true, claude_capped_until: "2099-01-01T00:00:00" },
    });
    expect(info.cappedUntil).toBe("2099-01-01T00:00:00");
  });

  it("lowercases the agent id and falls back to the table default for unknown agents", () => {
    const info = describeAgentRoute("ZEUS", { table, runtime: { claude_capped: false } });
    expect(info.agent).toBe("zeus");
    expect(info.normal).toEqual({ provider: "local", model: "qwen3:8b" });
    expect(info.effective).toEqual({ provider: "local", model: "qwen3:8b" });
  });
});
