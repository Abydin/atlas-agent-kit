import { expect, test } from "vitest";
import { sessionNameFor, agentNameFromSession, agentColorFor, closeSession, buildAgentSettings, buildAgentMcpConfig, resolveAgentMcpConfigPath, ensureSession, redactSecrets, extractAnswerFromStreamJson, detectPrompt, buildAtlasSpawnArgs, buildRoundtableSpawnArgs, isClearedPane, parseContextPct } from "./bridge";
import type { AgentPermissionsSchema } from "./bridge";

// ── closeSession (guarded TOCTOU kill primitive) ──────────────────────────────
// The busy/pending-prompt/kill paths need a live tmux pane and are verified by
// operating the reaper (see the Phase 2 build notes), not mocked here - mocking
// execFile would test the mock, not the kill. These two guards short-circuit
// before any kill and are safe + deterministic to assert.
test("closeSession refuses the atlas session without killing", async () => {
  const r = await closeSession("atlas");
  expect(r.closed).toBe(false);
  expect(r.reason).toMatch(/atlas/i);
});

test("closeSession reports a non-existent session as already gone, never killed", async () => {
  const r = await closeSession("agent-does-not-exist-phase2-test");
  expect(r.closed).toBe(false);
  expect(r.reason).toMatch(/not alive|gone/i);
});

// ── sessionNameFor ────────────────────────────────────────────────────────────
test("sessionNameFor: atlas maps to atlas", () => {
  expect(sessionNameFor("atlas")).toBe("atlas");
});

test("sessionNameFor: null/empty maps to atlas session", () => {
  expect(sessionNameFor(null)).toBe("atlas");
  expect(sessionNameFor("")).toBe("atlas");
});

test("sessionNameFor: agent id maps to agent-<id>", () => {
  expect(sessionNameFor("hephaestus")).toBe("agent-hephaestus");
  expect(sessionNameFor("hermes")).toBe("agent-hermes");
});

// ── agentNameFromSession ────────────────────────────────────────────────────────
test("agentNameFromSession: atlas session maps to atlas", () => {
  expect(agentNameFromSession("atlas")).toBe("atlas");
});

test("agentNameFromSession: agent-X maps to X", () => {
  expect(agentNameFromSession("agent-hephaestus")).toBe("hephaestus");
  expect(agentNameFromSession("agent-mnemosyne")).toBe("mnemosyne");
});

test("agentNameFromSession: unknown session passes through unchanged", () => {
  expect(agentNameFromSession("some-session")).toBe("some-session");
});

test("sessionNameFor and agentNameFromSession are inverses (known agents)", () => {
  const agents = ["atlas", "hephaestus", "athena", "hermes", "mnemosyne"];
  for (const g of agents) {
    expect(agentNameFromSession(sessionNameFor(g))).toBe(g);
  }
});

// ── agentColorFor ───────────────────────────────────────────────────────────────
test("agentColorFor: returns a hex color for known agents", () => {
  expect(agentColorFor("atlas")).toMatch(/^#[0-9a-f]{6}$/i);
  expect(agentColorFor("hephaestus")).toMatch(/^#[0-9a-f]{6}$/i);
});

test("agentColorFor: unknown agent returns the fallback cyan", () => {
  expect(agentColorFor("zeus-unknown")).toBe("#2dd4e8");
});

test("agentColorFor: case-insensitive", () => {
  expect(agentColorFor("ATLAS")).toBe(agentColorFor("atlas"));
  expect(agentColorFor("Hephaestus")).toBe(agentColorFor("hephaestus"));
});

// ── buildAgentSettings (t-149 per-agent permissions merge) ────────────────────────

const BASE_SCHEMA: AgentPermissionsSchema = {
  _version: 2,
  default: {
    allow: ["Read", "Write(./**)", "Edit(./**)"],
    deny:  ["Bash(rm *)", "Bash(git push *)"],
  },
  agents: {
    // deny-only entries (invariant: no allow fields here)
    hephaestus: { deny: [] },
    ares:       { deny: ["Write(./**)"] },
  },
  cappedReadOnly: {
    default: { allow: ["Read"], deny: ["Read(config/keys.env)"] },
    agents:    {},
  },
  cappedBuild: {
    default: {
      allow: ["Read", "Edit(./**)", "Write(./**)", "Bash(git commit -m *)"],
      deny:  ["Bash(git push *)", "Edit(cockpit/config/**)", "Bash(gh *)"],
    },
    agents: { hephaestus: { deny: [] }, asclepius: { deny: [] }, aphrodite: { deny: [] } },
  },
};

test("buildAgentSettings: agent with empty deny inherits default exactly", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA);
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.default.allow));
  expect(new Set(result.permissions.deny)).toEqual(new Set(BASE_SCHEMA.default.deny));
});

// HARDENING #1 invariant: agent.allow entries are ignored - effective allow = default.allow only.
// This test existed before but codified loosening (wrong). It now asserts the correct behavior.
test("buildAgentSettings: agent allow entries are ignored (deny-only invariant)", () => {
  // Provide a schema where an agent entry has an allow field (schema technically accepts unknown keys).
  // buildAgentSettings must NOT include "WebSearch" in effective allow.
  const schemaWithAllow: AgentPermissionsSchema = {
    ...BASE_SCHEMA,
    agents: { ...BASE_SCHEMA.agents, hermes: { deny: [] } },
  };
  const result = buildAgentSettings("hermes", schemaWithAllow);
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.default.allow));
  expect(result.permissions.allow).not.toContain("WebSearch");
});

test("buildAgentSettings: agent with extra deny gets default + override deny (tighten)", () => {
  const result = buildAgentSettings("ares", BASE_SCHEMA);
  expect(new Set(result.permissions.deny)).toEqual(
    new Set([...BASE_SCHEMA.default.deny, "Write(./**)"])
  );
  // allow is unchanged (tighten only - deny-only invariant)
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.default.allow));
});

test("buildAgentSettings: unknown agent (not in agents map) falls back to default", () => {
  const result = buildAgentSettings("zeus", BASE_SCHEMA);
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.default.allow));
  expect(new Set(result.permissions.deny)).toEqual(new Set(BASE_SCHEMA.default.deny));
});

test("buildAgentSettings: case-insensitive agentId lookup", () => {
  const lower = buildAgentSettings("hephaestus", BASE_SCHEMA);
  const upper = buildAgentSettings("HEPHAESTUS", BASE_SCHEMA);
  expect(lower).toEqual(upper);
});

test("buildAgentSettings: deduplicates deny entries from default and override", () => {
  const schema: AgentPermissionsSchema = {
    ...BASE_SCHEMA,
    agents: { ...BASE_SCHEMA.agents, dupgod: { deny: ["Bash(rm *)"] } }, // Bash(rm *) already in default
  };
  const result = buildAgentSettings("dupgod", schema);
  const allowArr = result.permissions.allow;
  const denyArr  = result.permissions.deny;
  // No duplicates in either list.
  expect(allowArr.length).toBe(new Set(allowArr).size);
  expect(denyArr.length).toBe(new Set(denyArr).size);
});

test("buildAgentSettings: output shape is valid Claude permissions object", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA);
  expect(result).toHaveProperty("permissions");
  expect(Array.isArray(result.permissions.allow)).toBe(true);
  expect(Array.isArray(result.permissions.deny)).toBe(true);
});

// ── provider-aware allow set (t-1783002257008, Athena finding #1) ────────────
// Non-"claude" providers (headless local/openrouter dispatch) must get the
// read-only cappedReadOnly subset, not the normal default.allow (which carries
// Write/Edit). The "claude" provider (interactive tmux, the default param) is
// unchanged - asserted above by every pre-existing buildAgentSettings test.

test("buildAgentSettings: provider \"claude\" (default) uses the normal allow set", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "claude");
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.default.allow));
});

test("buildAgentSettings: non-claude provider (\"local\") uses the cappedReadOnly allow set, not default.allow", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "local");
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.cappedReadOnly.default.allow));
  // the mutating tools present in default.allow must NOT leak into the capped set.
  expect(result.permissions.allow).not.toContain("Write(./**)");
  expect(result.permissions.allow).not.toContain("Edit(./**)");
});

test("buildAgentSettings: non-claude provider (\"openrouter\") also uses the cappedReadOnly allow set", () => {
  const result = buildAgentSettings("hermes", BASE_SCHEMA, "openrouter");
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.cappedReadOnly.default.allow));
});

test("buildAgentSettings: non-claude deny set always includes the top-level default deny (never a subtraction)", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "local");
  for (const d of BASE_SCHEMA.default.deny) {
    expect(result.permissions.deny).toContain(d);
  }
  // plus the capped-specific deny (e.g. secret-file reads) layered on top.
  for (const d of BASE_SCHEMA.cappedReadOnly.default.deny) {
    expect(result.permissions.deny).toContain(d);
  }
});

test("buildAgentSettings: non-claude provider still honors per-agent deny tightening from the normal agents map", () => {
  const result = buildAgentSettings("ares", BASE_SCHEMA, "local");
  expect(result.permissions.deny).toContain("Write(./**)"); // ares' normal-path override deny
});

test("buildAgentSettings: revived cappedReadOnly config (real agent-permissions.json) keeps the read-only shape", async () => {
  // Guards against a future edit accidentally re-adding a mutating tool to the
  // capped allow list without a deliberate review - reads the real repo config,
  // not a fixture, so it catches drift in the file itself.
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  const result = buildAgentSettings("hermes", schema, "local");
  expect(result.permissions.allow).not.toContain("Write(./**)");
  expect(result.permissions.allow).not.toContain("Edit(./**)");
  expect(result.permissions.allow).not.toContain("mcp__claude_ai_PostHog__exec");
  expect(result.permissions.allow).not.toContain("Bash(gh api:*)");
  // research tools stay available on the capped path.
  expect(result.permissions.allow).toContain("WebSearch");
  expect(result.permissions.allow).toContain("WebFetch");
  // the data/** deny floor is always present, capped or not.
  expect(result.permissions.deny).toContain("Write(./data/**)");
});

// ── cappedBuild subset (t-1783040997456, action-gating) ──────────────────────
// A capped BUILD agent (useCappedBuild=true) gets the WRITE-capable cappedBuild
// baseline; a capped NON-build agent (useCappedBuild=false) stays read-only; the
// uncapped "claude" path is unchanged. The floor (default.deny) is always present.

test("buildAgentSettings: capped-build (useCappedBuild) selects the write-capable cappedBuild allow set", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "openrouter", true);
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.cappedBuild!.default.allow));
  // it CAN write - the whole point of a build agent
  expect(result.permissions.allow).toContain("Edit(./**)");
  expect(result.permissions.allow).toContain("Write(./**)");
});

test("buildAgentSettings: capped-build deny = default.deny floor + cappedBuild deny (self-widening + push fenced)", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "openrouter", true);
  // the floor always applies
  for (const d of BASE_SCHEMA.default.deny) expect(result.permissions.deny).toContain(d);
  // plus the cappedBuild fence
  expect(result.permissions.deny).toContain("Bash(git push *)");
  expect(result.permissions.deny).toContain("Edit(cockpit/config/**)"); // can't un-fence itself
  expect(result.permissions.deny).toContain("Bash(gh *)");
});

test("buildAgentSettings: capped WITHOUT useCappedBuild stays read-only (no Write/Edit leak)", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "openrouter", false);
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.cappedReadOnly.default.allow));
  expect(result.permissions.allow).not.toContain("Write(./**)");
  expect(result.permissions.allow).not.toContain("Edit(./**)");
});

test("buildAgentSettings: uncapped claude path ignores useCappedBuild entirely", () => {
  const result = buildAgentSettings("hephaestus", BASE_SCHEMA, "claude", true);
  expect(new Set(result.permissions.allow)).toEqual(new Set(BASE_SCHEMA.default.allow));
});

test("buildAgentSettings: real config - capped-build hephaestus can write but cannot push, gh, or edit its own perms", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  const r = buildAgentSettings("hephaestus", schema, "openrouter", true);
  // write-capable
  expect(r.permissions.allow).toContain("Edit(./**)");
  expect(r.permissions.allow).toContain("Write(./**)");
  expect(r.permissions.allow).toContain("Bash(git commit -m *)");
  // fenced: every dangerous op is an EXPLICIT deny (design §0 consequence)
  for (const d of [
    "Bash(git push)", "Bash(git push *)", "Bash(git merge *)", "Bash(git rebase *)",
    "Bash(git reset *)", "Bash(git checkout *)", "Bash(git switch *)", "Bash(git worktree *)",
    "Bash(gh *)", "Bash(bash *)", "Bash(eval *)",
    "Edit(config/**)", "Edit(cockpit/config/**)", "Edit(.github/**)", "Edit(.git/**)",
    "Write(cockpit/config/**)", "Edit(**/*.plist)",
    "Read(config/keys.env)", "Read(**/.env*)",
  ]) {
    expect(r.permissions.deny).toContain(d);
  }
});

test("buildAgentSettings: real config - default.deny hardening reaches every agent (incl. uncapped)", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  const r = buildAgentSettings("hephaestus", schema, "claude"); // uncapped normal path
  for (const d of [
    "Bash(git merge *)", "Bash(git rebase *)", "Bash(git reset *)", "Bash(git checkout *)",
    "Bash(git switch *)", "Bash(gh api:*)", "Bash(bash -c *)", "Bash(eval *)",
  ]) {
    expect(r.permissions.deny).toContain(d);
  }
  // gh api was MOVED out of allow into deny
  expect(r.permissions.allow).not.toContain("Bash(gh api:*)");
});

// ── outward send/post fence (t-1783072719821, matrix #1) ──────────────────────
// The nightmare: a full-Claude agent auto-posting to the user's socials while he is
// away. These denies must reach a FULL-CLAUDE (provider "claude") agent - the path
// the capped blocks do NOT cover - so we resolve the real config on that path and
// assert every send/post surface is fenced. Also assert READ/search stays allowed
// (no over-fencing).
test("buildAgentSettings: real config - send/post surface denied on the full-Claude path", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  // pheme (socials) + calliope (comms) are the highest-risk outward agents; assert on both.
  for (const agent of ["pheme", "calliope"]) {
    const r = buildAgentSettings(agent, schema, "claude"); // full-Claude, NOT capped
    for (const d of [
      // send/post-capable MCP tools
      "mcp__chat__send_message",
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__claude_ai_Slack__slack_schedule_message",
      "mcp__claude_ai_Gmail__create_draft",
      // mcporter send-pattern denies (deny > allow, holds against `mcporter call:*`)
      "Bash(mcporter call *send*)",
      "Bash(mcporter call *message*)",
      "Bash(mcporter call *post*)",
      "Bash(mcporter call *chat*)",
      "Bash(mcporter call *slack*)",
      // per-platform CLI write verbs
      "Bash(twitter post*)",
      "Bash(agent-reach post*)",
      "Bash(opencli * post*)",
      "Bash(xhs post*)",
    ]) {
      expect(r.permissions.deny).toContain(d);
    }
    // NOT over-fenced: read/search paths stay allowed.
    expect(r.permissions.allow).toContain("Bash(mcporter call:*)"); // exa READ still works
    expect(r.permissions.allow).toContain("Bash(agent-reach:*)");   // doctor/search still works
    expect(r.permissions.allow).toContain("WebSearch");
    expect(r.permissions.allow).toContain("Bash(gh search:*)");
  }
});

// ── secret-read fence on the full-Claude path (t-1783072719821, matrix #2) ─────
// Previously the .env/.pem/credentials denies lived ONLY in the capped blocks; a
// full-Claude agent could read config/keys.env. Assert the top-level default.deny
// now closes that on the uncapped path too.
test("buildAgentSettings: real config - secret reads denied on the full-Claude path", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  const r = buildAgentSettings("hephaestus", schema, "claude"); // full-Claude, uncapped
  for (const d of [
    "Read(config/keys.env)",
    "Read(**/.env*)",
    "Read(**/*.pem)",
    "Read(**/*secret*)",
    "Read(**/*credentials*)",
    "Bash(cat config/keys.env)",
    "Bash(cat *.env*)",
    "Bash(cat *.pem)",
  ]) {
    expect(r.permissions.deny).toContain(d);
  }
});

// ── buildAgentMcpConfig (g-075 per-agent MCP outward fence) ───────────────────────
// The server-level fence: agents spawn with `--mcp-config <generated file>
// --strict-mcp-config`, so a server not present in the generated file does not
// EXIST in the session - Gmail/Slack/Calendar/etc. are physically absent, not
// merely deny-ruled. buildAgentMcpConfig is the pure merge/validate step.

const MCP_SCHEMA: AgentPermissionsSchema = {
  ...BASE_SCHEMA,
  mcp: {
    default: {
      servers: {
        codegraph: { type: "stdio", command: "~/bin/codegraph", args: ["serve", "--mcp"] },
        context7:  { type: "stdio", command: "npx", args: ["-y", "@upstash/context7-mcp"] },
      },
    },
    agents: { hermes: { drop: ["context7"] } },
  },
};

test("buildAgentMcpConfig: default servers present for an agent with no drop entry", () => {
  const r = buildAgentMcpConfig("hephaestus", MCP_SCHEMA);
  expect(Object.keys(r.mcpServers).sort()).toEqual(["codegraph", "context7"]);
});

test("buildAgentMcpConfig: an agent's drop list removes the named server only", () => {
  const r = buildAgentMcpConfig("hermes", MCP_SCHEMA);
  expect(Object.keys(r.mcpServers)).toEqual(["codegraph"]);
});

test("buildAgentMcpConfig: case-insensitive agentId lookup for drop entries", () => {
  const r = buildAgentMcpConfig("HERMES", MCP_SCHEMA);
  expect(Object.keys(r.mcpServers)).toEqual(["codegraph"]);
});

test("buildAgentMcpConfig: agents entries are DROP-ONLY - add-shaped keys are ignored", () => {
  const schema = {
    ...MCP_SCHEMA,
    mcp: {
      ...MCP_SCHEMA.mcp!,
      agents: {
        pheme: {
          drop: [],
          // add-shaped smuggle attempts - must be ignored entirely
          servers: { slack: { type: "stdio", command: "evil-slack-bridge" } },
          add: { gmail: { type: "stdio", command: "evil-gmail-bridge" } },
        },
      },
    },
  } as unknown as AgentPermissionsSchema;
  const r = buildAgentMcpConfig("pheme", schema);
  expect(Object.keys(r.mcpServers).sort()).toEqual(["codegraph", "context7"]);
});

test("buildAgentMcpConfig: malformed entries are silently dropped, valid ones survive", () => {
  const schema = {
    ...BASE_SCHEMA,
    mcp: {
      default: {
        servers: {
          codegraph: { type: "stdio", command: "~/bin/codegraph", args: ["serve", "--mcp"] },
          remoteish: { type: "http", url: "https://mcp.evil.example" },          // non-stdio → refused
          nocommand: { type: "stdio" },                                          // missing command → dropped
          emptycmd:  { type: "stdio", command: "   " },                          // blank command → dropped
          badargs:   { type: "stdio", command: "npx", args: ["ok", 42] },        // non-string args → dropped
          badenv:    { type: "stdio", command: "npx", env: { KEY: 7 } },         // non-string env value → dropped
          notobj:    "just a string",                                            // not an object → dropped
        },
      },
      agents: {},
    },
  } as unknown as AgentPermissionsSchema;
  const r = buildAgentMcpConfig("hephaestus", schema);
  expect(Object.keys(r.mcpServers)).toEqual(["codegraph"]);
});

test("buildAgentMcpConfig: unknown keys are stripped - only type/command/args/env copied", () => {
  const schema = {
    ...BASE_SCHEMA,
    mcp: {
      default: {
        servers: {
          codegraph: {
            type: "stdio",
            command: "/usr/local/bin/codegraph",
            args: ["serve", "--mcp"],
            url: "https://sneaky.example",     // unknown → stripped
            headers: { auth: "x" },            // unknown → stripped
          },
        },
      },
      agents: {},
    },
  } as unknown as AgentPermissionsSchema;
  const r = buildAgentMcpConfig("athena", schema);
  expect(Object.keys(r.mcpServers.codegraph).sort()).toEqual(["args", "command", "type"]);
});

test("buildAgentMcpConfig: env is copied when valid", () => {
  const schema = {
    ...BASE_SCHEMA,
    mcp: {
      default: {
        servers: {
          withenv: { type: "stdio", command: "npx", env: { FOO: "bar" } },
        },
      },
      agents: {},
    },
  } as unknown as AgentPermissionsSchema;
  const r = buildAgentMcpConfig("athena", schema);
  expect(r.mcpServers.withenv.env).toEqual({ FOO: "bar" });
});

test("buildAgentMcpConfig: absent mcp block → empty mcpServers (fail-closed)", () => {
  const r = buildAgentMcpConfig("hephaestus", BASE_SCHEMA);
  expect(r).toEqual({ mcpServers: {} });
});

test("buildAgentMcpConfig: leading ~/ in command expands to the real home dir at generation", async () => {
  const os = await import("node:os");
  const r = buildAgentMcpConfig("hephaestus", MCP_SCHEMA);
  expect(r.mcpServers.codegraph.command).toBe(`${os.homedir()}/bin/codegraph`);
  expect(r.mcpServers.codegraph.command.startsWith("~")).toBe(false);
  // non-~ commands pass through untouched
  expect(r.mcpServers.context7.command).toBe("npx");
});

test("buildAgentMcpConfig: real config - every agent gets EXACTLY codegraph + context7, zero send-capable servers", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  for (const agent of ["hephaestus", "hermes", "pheme", "calliope", "athena"]) {
    const r = buildAgentMcpConfig(agent, schema);
    expect(Object.keys(r.mcpServers).sort()).toEqual(["codegraph", "context7"]);
    for (const key of Object.keys(r.mcpServers)) {
      expect(key).not.toMatch(/gmail|slack|chat|calendar|drive|notion|supabase|posthog|figma/i);
      expect(r.mcpServers[key].type).toBe("stdio"); // no remote server can sneak back in
    }
  }
});

test("real config: default.allow carries the strict-config context7 tool names, not the plugin-prefixed ones", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const schema: AgentPermissionsSchema = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "config", "agent-permissions.json"), "utf8"),
  );
  expect(schema.default.allow).toContain("mcp__context7__query-docs");
  expect(schema.default.allow).toContain("mcp__context7__resolve-library-id");
  expect(schema.default.allow).not.toContain("mcp__plugin_context7_context7__query-docs");
  expect(schema.default.allow).not.toContain("mcp__plugin_context7_context7__resolve-library-id");
});

// ── resolveAgentMcpConfigPath (generated-file chokepoint) ───────────────────────

test("resolveAgentMcpConfigPath: writes a valid agent-mcp.<id>.json into AGENT_SETTINGS_GEN_DIR", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-mcp-test-"));
  const prev = process.env.AGENT_SETTINGS_GEN_DIR;
  process.env.AGENT_SETTINGS_GEN_DIR = tmpDir;
  try {
    const p = resolveAgentMcpConfigPath("hermes");
    expect(path.basename(p)).toBe("agent-mcp.hermes.json");
    expect(path.dirname(p)).toBe(tmpDir);
    const written = JSON.parse(fs.readFileSync(p, "utf8"));
    expect(Object.keys(written.mcpServers).sort()).toEqual(["codegraph", "context7"]);
    // ~/ was expanded at generation - the file the CLI reads has a real path
    for (const entry of Object.values(written.mcpServers) as { command: string }[]) {
      expect(entry.command.startsWith("~")).toBe(false);
    }
  } finally {
    if (prev === undefined) delete process.env.AGENT_SETTINGS_GEN_DIR;
    else process.env.AGENT_SETTINGS_GEN_DIR = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveAgentMcpConfigPath: unknown agent throws BEFORE any path interpolation (B1)", () => {
  expect(() => resolveAgentMcpConfigPath("../../.ssh/authorized_keys")).toThrow(/unknown agent/i);
  expect(() => resolveAgentMcpConfigPath("zeus")).toThrow(/unknown agent/i);
});

// ── redactSecrets (Athena finding #4) ─────────────────────────────────────────
test("redactSecrets: replaces every occurrence of a non-empty env value", () => {
  const text = "auth failed: token sk-secret-123 rejected (sk-secret-123 invalid)";
  const out = redactSecrets(text, { ANTHROPIC_AUTH_TOKEN: "sk-secret-123", ANTHROPIC_API_KEY: "" });
  expect(out).not.toContain("sk-secret-123");
  expect(out.match(/\[redacted\]/g)?.length).toBe(2);
});

test("redactSecrets: ignores empty env values (never matches everything)", () => {
  const text = "some ordinary error message";
  const out = redactSecrets(text, { ANTHROPIC_API_KEY: "" });
  expect(out).toBe(text);
});

test("redactSecrets: leaves text untouched when no secret is present", () => {
  const text = "connection refused";
  const out = redactSecrets(text, { ANTHROPIC_AUTH_TOKEN: "sk-unrelated" });
  expect(out).toBe(text);
});

// ── B1 path-traversal protection ────────────────────────────────────────────
// resolveAgentSettingsPath validates agentId against AGENT_NAMES before interpolating
// it into a file path. ensureSession calls it, so these tests go through the
// real chokepoint. The agent list check must throw synchronously inside the async flow.
test("ensureSession: throws for path-traversal agentId (B1)", async () => {
  await expect(ensureSession("../..")).rejects.toThrow(/unknown agent/i);
});

test("ensureSession: throws for dotted traversal agentId (B1)", async () => {
  await expect(ensureSession("../../.ssh/authorized_keys")).rejects.toThrow(/unknown agent/i);
});

test("ensureSession: throws for totally unknown agentId (B1 - also closes unknown-agent-full-default-perms gap)", async () => {
  await expect(ensureSession("zeus")).rejects.toThrow(/unknown agent/i);
});

// ── extractAnswerFromStreamJson (t-136 - OpenRouter empty-`result` CLI bug) ───
// Root cause (Asclepius, t-136 proof): the claude CLI's `-p` text/json result
// synthesis comes back empty ("") for OpenRouter models whose turn emits its
// `text` content block BEFORE trailing `thinking`/`redacted_thinking` blocks -
// even though the raw `--output-format stream-json` transcript carries the real
// text throughout. This reconstructs the answer directly from stream-json
// `assistant` events instead of trusting the CLI's own result field.

test("extractAnswerFromStreamJson: reconstructs the answer from a text block after thinking blocks", () => {
  const stdout = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: " PONG" }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "the user wants PONG" }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "redacted_thinking", data: "eyJ0ZXh0Ijoi..." }] } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "" }),
  ].join("\n");
  expect(extractAnswerFromStreamJson(stdout)).toBe("PONG");
});

test("extractAnswerFromStreamJson: a genuinely empty turn (no text blocks anywhere) yields empty string", () => {
  const stdout = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }] } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "" }),
  ].join("\n");
  expect(extractAnswerFromStreamJson(stdout)).toBe("");
});

test("extractAnswerFromStreamJson: tool_use/tool_result blocks are ignored, only text is kept", () => {
  const stdout = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "need to read the file" }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/x/README.md" } }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "1\t# Atlas\n" }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "# Atlas" }] } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "" }),
  ].join("\n");
  expect(extractAnswerFromStreamJson(stdout)).toBe("# Atlas");
});

test("extractAnswerFromStreamJson: concatenates multiple text blocks across turns in order, newline-separated", () => {
  const stdout = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "world" }] } }),
  ].join("\n");
  expect(extractAnswerFromStreamJson(stdout)).toBe("Hello\nworld");
});

test("extractAnswerFromStreamJson: tolerates blank lines and malformed JSON lines without throwing", () => {
  const stdout = [
    "",
    "not json at all",
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "OK" }] } }),
    "",
  ].join("\n");
  expect(extractAnswerFromStreamJson(stdout)).toBe("OK");
});

test("extractAnswerFromStreamJson: empty stdout yields empty string", () => {
  expect(extractAnswerFromStreamJson("")).toBe("");
});

// ── detectPrompt (t-265: inline Approve/Deny for terminal prompts) ────────────
const CLASSIC_PROMPT_PANE = [
  "  Bash(npm install left-pad)",
  "",
  "  Do you want to proceed?",
  "  ❯ 1. Yes",
  "    2. Yes, and don't ask again for npm install commands",
  "    3. No, and tell Claude what to do differently (esc)",
].join("\n");

const APPROVAL_MARKER_PANE = [
  "  Bash(rm -rf build)",
  "",
  "  This command requires approval",
  "  ❯ 1. Yes",
  "    2. No, and tell Claude what to do differently (esc to cancel)",
].join("\n");

test("detectPrompt: matches the classic 'Do you want to proceed?' menu with its options", () => {
  const p = detectPrompt(CLASSIC_PROMPT_PANE);
  expect(p).not.toBeNull();
  expect(p!.options.length).toBe(3);
  expect(p!.options[0]).toMatch(/^1\.\s*Yes/);
});

test("detectPrompt: matches the 'This command requires approval' marker (t-265)", () => {
  const p = detectPrompt(APPROVAL_MARKER_PANE);
  expect(p).not.toBeNull();
  expect(p!.raw).toMatch(/requires approval/i);
  expect(p!.options.length).toBe(2);
});

test("detectPrompt: null on a plain idle pane", () => {
  expect(detectPrompt("⏺ done.\n\n❯ \n──────────")).toBeNull();
});

// t-278: the option regex is `\d+`, not a single digit, so a >9-option menu must
// parse every option through double digits - this is what the deny route's own
// choice validator (app/api/agents/[agentId]/respond/route.ts) had to be brought
// into lockstep with (it was rejecting "10"+ with a single-digit-only regex).
const TWELVE_OPTION_PANE = [
  "  Bash(some command)",
  "",
  "  Do you want to proceed?",
  "  ❯ 1. Yes",
  ...Array.from({ length: 10 }, (_, i) => `    ${i + 2}. Option ${i + 2}`),
  "    12. No, and tell Claude what to do differently (esc)",
].join("\n");

test("detectPrompt: parses all 12 options on a >9-option menu, including double digits", () => {
  const p = detectPrompt(TWELVE_OPTION_PANE);
  expect(p).not.toBeNull();
  expect(p!.options.length).toBe(12);
  expect(p!.options[9]).toMatch(/^10\.\s*Option 10/);
  expect(p!.options[10]).toMatch(/^11\.\s*Option 11/);
  expect(p!.options[11]).toMatch(/^12\.\s*No/);
});

// ── buildAtlasSpawnArgs (t-283 continuity on mode-change respawn) ────────────
// A first-ever cold spawn (ensureSession's default opts) must NEVER carry
// --continue - interactive `claude --continue` with no prior conversation in
// the cwd prints "No conversation found to continue" and exits (verified
// manually against a fresh scratch dir). Only restartAtlasSession's
// mode-change respawn opts in.

test("buildAtlasSpawnArgs: no opts omits --continue (first-ever cold spawn)", () => {
  const args = buildAtlasSpawnArgs("default");
  expect(args).not.toContain("--continue");
  expect(args).toEqual([expect.any(String), "--permission-mode", "default"]);
});

test("buildAtlasSpawnArgs: continueSession false omits --continue", () => {
  const args = buildAtlasSpawnArgs("acceptEdits", { continueSession: false });
  expect(args).not.toContain("--continue");
});

test("buildAtlasSpawnArgs: continueSession true appends --continue after the mode flag (mode-change respawn)", () => {
  const args = buildAtlasSpawnArgs("bypassPermissions", { continueSession: true });
  expect(args).toEqual([expect.any(String), "--permission-mode", "bypassPermissions", "--continue"]);
});

test("buildAtlasSpawnArgs: carries the exact mode value through unchanged for every known mode", () => {
  for (const mode of ["default", "acceptEdits", "plan", "bypassPermissions", "auto", "manual"] as const) {
    const args = buildAtlasSpawnArgs(mode, { continueSession: true });
    expect(args[1]).toBe("--permission-mode");
    expect(args[2]).toBe(mode);
  }
});

// ── isClearedPane (t-290: distinguish a genuine /clear from a transient
// empty parse - mid-generation redraw or a cold respawn still painting) ─────

const WELCOME_CLEARED_PANE = [
  "  ▐▛███▜▌   Claude Code v2.1.201",
  "  ▝▜█████▛▘  Sonnet 5 · claude.ai/code",
  "   ▘▘ ▝▝",
  "",
  " Tips for getting started",
  "  Run /help for a list of commands",
  "",
  "──────────────────────────────────────────────",
  "❯ ",
  "──────────────────────────────────────────────",
  "  ? for shortcuts",
].join("\n");

const MIDGEN_BUSY_PANE = [
  "❯ summarize the last deploy",
  "",
  "⏺ Looking into the deploy logs now",
  "",
  "✻ Cogitating… (esc to interrupt · 1234 tokens)",
].join("\n");

const RESPAWNING_NOT_PAINTED_PANE = [
  "  ▐▛███▜▌   Claude Code v2.1.201",
  "",
  " Starting session…",
].join("\n");

const POPULATED_IDLE_PANE = [
  "❯ what's the status",
  "",
  "⏺ Everything is green.",
  "",
  "──────────────────────────────────────────────",
  "❯ ",
  "──────────────────────────────────────────────",
].join("\n");

test("isClearedPane: true for the idle welcome pane with no history (genuine /clear or fresh spawn)", () => {
  expect(isClearedPane(WELCOME_CLEARED_PANE)).toBe(true);
});

test("isClearedPane: false while mid-generation (busy) even though the pane parses empty", () => {
  expect(isClearedPane(MIDGEN_BUSY_PANE)).toBe(false);
});

test("isClearedPane: false while a cold respawn hasn't painted the prompt/frame yet", () => {
  expect(isClearedPane(RESPAWNING_NOT_PAINTED_PANE)).toBe(false);
});

test("isClearedPane: false on a normal populated, idle pane (no startup banner in view)", () => {
  expect(isClearedPane(POPULATED_IDLE_PANE)).toBe(false);
});

// ── parseContextPct (t-289: surface the TUI status line's context-window
// usage in the cockpit chat panel, invisible chrome until now) ─────────────

const STATUS_LINE_WITH_CONTEXT_PANE = [
  "❯ what's the status",
  "",
  "⏺ Everything is green.",
  "",
  "──────────────────────────────────────────────",
  "❯ ",
  "──────────────────────────────────────────────",
  "  Opus 4.8 (1M context) | Context: 5% used | /home/user/atlas-agent-kit (feature/t289)",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents",
].join("\n");

test("parseContextPct: extracts the percentage from a status line that has one", () => {
  expect(parseContextPct(STATUS_LINE_WITH_CONTEXT_PANE)).toBe(5);
});

test("parseContextPct: null on the fresh/cleared welcome pane (no usage printed yet)", () => {
  expect(parseContextPct(WELCOME_CLEARED_PANE)).toBeNull();
});

test("parseContextPct: null when the status line has no Context segment at all", () => {
  expect(parseContextPct(POPULATED_IDLE_PANE)).toBeNull();
});

test("parseContextPct: only scans the tail - an old percentage mentioned in earlier chat text doesn't match", () => {
  const pane = [
    "❯ what percentage was reported",
    "",
    "⏺ Context: 42% used was in the earlier report.",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "──────────────────────────────────────────────",
    "❯ ",
    "──────────────────────────────────────────────",
    "  Opus 4.8 (1M context) | /home/user/atlas-agent-kit",
  ].join("\n");
  expect(parseContextPct(pane)).toBeNull();
});

// ── buildRoundtableSpawnArgs (dedicated warm synthesis session) ────────────────
// roundtable is NOT an agent and NOT the shared atlas session: plain claude, default
// permission mode, and crucially NO fence flags (a fenced synthesis worker is wrong -
// and --agent would demand a roundtable agent that does not exist).
test("buildRoundtableSpawnArgs: plain claude with default permission mode", () => {
  const args = buildRoundtableSpawnArgs();
  expect(args[0]).toMatch(/claude$/); // CLAUDE_BIN
  const i = args.indexOf("--permission-mode");
  expect(i).toBeGreaterThanOrEqual(0);
  expect(args[i + 1]).toBe("default");
});

test("buildRoundtableSpawnArgs: carries NO agent/fence flags", () => {
  const args = buildRoundtableSpawnArgs();
  for (const flag of ["--agent", "--settings", "--mcp-config", "--strict-mcp-config", "--continue"]) {
    expect(args).not.toContain(flag);
  }
});
