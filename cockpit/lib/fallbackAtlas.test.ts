import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildFallbackAtlasSettings, type AgentPermissionsSchema } from "./bridge";

/**
 * t-253 (t-245 S2): the fallbackAtlas process-boundary fence - design
 * docs/design-orchestrator-failover-t245.md §4.3, with the CORRECTED t-248
 * deny set (Task/Agent/Workflow all deny-listed; Bash(claude*) is the
 * load-bearing back-door deny).
 *
 * Two layers of proof:
 *   1. pure-function semantics against a minimal fixture schema
 *      (composition: allow = cappedReadOnly.allow ∪ fallbackAtlas.allow;
 *      deny = default.deny ∪ cappedReadOnly.deny ∪ fallbackAtlas.deny;
 *      absent block = throw, fail-closed);
 *   2. drift-guard against the REAL cockpit/config/agent-permissions.json
 *      (no mock - the exact schema the spawn path reads), asserting every
 *      load-bearing deny + the exactly-two helper allows resolve into the
 *      generated settings.
 */

const FIXTURE: AgentPermissionsSchema = {
  _version: 2,
  default: {
    allow: ["Read", "Write(./**)", "Edit(./**)", "WebSearch"],
    deny: ["Bash(rm *)", "Bash(git push *)", "Write(./data/**)"],
  },
  agents: {},
  cappedReadOnly: {
    default: {
      allow: ["Read", "Grep", "Glob", "Bash(ls *)", "WebSearch"],
      deny: ["Read(config/keys.env)", "Read(**/.env*)"],
    },
    agents: {},
  },
  fallbackAtlas: {
    default: {
      allow: ["Bash($ATLAS_HOME/bin/agent-dispatch *)", "Bash($ATLAS_HOME/bin/queue-intent *)"],
      deny: ["Task", "Agent", "Workflow", "Write", "Edit", "Bash(claude*)"],
    },
  },
};

describe("buildFallbackAtlasSettings - fixture semantics", () => {
  it("allow = cappedReadOnly baseline plus EXACTLY the helper allows", () => {
    const { permissions } = buildFallbackAtlasSettings(FIXTURE);
    for (const rule of FIXTURE.cappedReadOnly.default.allow) {
      expect(permissions.allow).toContain(rule);
    }
    expect(permissions.allow).toContain("Bash($ATLAS_HOME/bin/agent-dispatch *)");
    expect(permissions.allow).toContain("Bash($ATLAS_HOME/bin/queue-intent *)");
    // nothing beyond baseline + helpers - set equality, not just inclusion
    expect(new Set(permissions.allow)).toEqual(
      new Set([
        ...FIXTURE.cappedReadOnly.default.allow,
        ...FIXTURE.fallbackAtlas!.default.allow,
      ]),
    );
  });

  it("never inherits default.allow write powers (Write/Edit absent from allow)", () => {
    const { permissions } = buildFallbackAtlasSettings(FIXTURE);
    expect(permissions.allow).not.toContain("Write(./**)");
    expect(permissions.allow).not.toContain("Edit(./**)");
  });

  it("deny = default floor ∪ cappedReadOnly secrets ∪ fallbackAtlas denies", () => {
    const { permissions } = buildFallbackAtlasSettings(FIXTURE);
    const expected = [
      ...FIXTURE.default.deny,
      ...FIXTURE.cappedReadOnly.default.deny,
      ...FIXTURE.fallbackAtlas!.default.deny,
    ];
    for (const rule of expected) {
      expect(permissions.deny).toContain(rule);
    }
  });

  it("throws (fail-closed) when the fallbackAtlas block is absent", () => {
    const { fallbackAtlas: _omit, ...rest } = FIXTURE;
    expect(() => buildFallbackAtlasSettings(rest as AgentPermissionsSchema)).toThrow(
      /fallbackAtlas/,
    );
  });
});

// ── drift-guard against the REAL schema file ─────────────────────────────────
const realSchema: AgentPermissionsSchema = JSON.parse(
  readFileSync(new URL("../config/agent-permissions.json", import.meta.url), "utf8"),
);

/** The corrected t-248 deny set - every entry is load-bearing (see design §4.3). */
const LOAD_BEARING_DENIES = [
  // subagent spawners: Task/Agent alias one door, Workflow is a SECOND door (t-248)
  "Task",
  "Agent",
  "Workflow",
  "RemoteTrigger",
  // write tools
  "Write",
  "Edit",
  "NotebookEdit",
  // git mutations
  "Bash(git commit*)",
  "Bash(git push*)",
  "Bash(git checkout*)",
  "Bash(git restore*)",
  "Bash(git reset*)",
  // network/system/self-respawn back doors - Bash(claude*) is THE linchpin:
  // t-248 proved a fallback with Bash could run `claude -p` to spawn fresh
  // unfenced agents no tool-deny can touch.
  "Bash(curl *)",
  "Bash(launchctl *)",
  "Bash(ssh *)",
  "Bash(claude*)",
  // t-254 (S3, Athena S2 follow-up #1) - outbound-egress exfil vector closed:
  // the fallback continues in-flight work from LOCAL state (repo/board/ledger/
  // codegraph); live web research is delegated to Hermes via agent-dispatch, who
  // runs with his OWN fenced settings (incl. web). Deny beats the cappedReadOnly
  // baseline allow, so these override the inherited WebSearch/WebFetch allows.
  "WebFetch",
  "WebSearch",
];

describe("fallbackAtlas fence - REAL agent-permissions.json", () => {
  it("real schema has the fallbackAtlas block", () => {
    expect(realSchema.fallbackAtlas?.default).toBeTruthy();
  });

  it("every corrected t-248 deny resolves into the generated deny set", () => {
    const { permissions } = buildFallbackAtlasSettings(realSchema);
    for (const rule of LOAD_BEARING_DENIES) {
      expect(permissions.deny).toContain(rule);
    }
  });

  it("default deny floor (data/**, secrets) resolves in", () => {
    const { permissions } = buildFallbackAtlasSettings(realSchema);
    expect(permissions.deny).toContain("Write(./data/**)");
    expect(permissions.deny).toContain("Edit(./data/**)");
    expect(permissions.deny).toContain("Read(config/keys.env)");
    expect(permissions.deny).toContain("Read(**/.env*)");
    expect(permissions.deny).toContain("Read(**/*secret*)");
  });

  it("allow is the cappedReadOnly read-only baseline + exactly the two helpers", () => {
    const { permissions } = buildFallbackAtlasSettings(realSchema);
    expect(new Set(permissions.allow)).toEqual(
      new Set([
        ...realSchema.cappedReadOnly.default.allow,
        "Bash($ATLAS_HOME/bin/agent-dispatch *)",
        "Bash($ATLAS_HOME/bin/queue-intent *)",
      ]),
    );
  });

  it("no write/exec affordance leaks into allow", () => {
    const { permissions } = buildFallbackAtlasSettings(realSchema);
    for (const bad of ["Write(./**)", "Edit(./**)", "Skill", "Bash(echo *)", "Bash(grep *)", "Bash(rg *)"]) {
      expect(permissions.allow).not.toContain(bad);
    }
  });

  // ── t-254 (S3): dispatchAllowlist - the closed target set bin/agent-dispatch
  // enforces. Config-driven, but NEVER the fallback itself, NEVER a
  // cappedBuild-role agent (v1 failover is read-only END-TO-END), never Ares.
  it("dispatchAllowlist exists, is non-empty, and excludes self + build-role agents", () => {
    const allow = realSchema.fallbackAtlas?.dispatchAllowlist;
    expect(Array.isArray(allow)).toBe(true);
    expect((allow as string[]).length).toBeGreaterThan(0);
    for (const never of ["atlas", "hephaestus", "asclepius", "aphrodite", "ares"]) {
      expect(allow).not.toContain(never);
    }
  });
});
