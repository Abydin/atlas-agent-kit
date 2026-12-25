import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildAgentSettings, type AgentPermissionsSchema } from "./bridge";

/**
 * Empirical proof that the SPEND (#4) and CROSS-REPO (#5) fences resolve into the
 * REAL per-agent settings buildAgentSettings() writes at spawn time - not just the raw
 * config file. Reads the actual cockpit/config/agent-permissions.json (no mock) and
 * asserts the deny rules land in the resolved deny set for a normal build agent
 * (hephaestus) on the interactive "claude" path, on the capped-readonly path, and on
 * the capped-build path. Also guards against OVER-fencing: normal local dev
 * (builds/tests/reads + sanctioned atlas-agent-kit edits) must NOT be denied.
 */
const schema: AgentPermissionsSchema = JSON.parse(
  readFileSync(new URL("../config/agent-permissions.json", import.meta.url), "utf8"),
);

const SPEND_DENIES = [
  "Bash(eas build*)",
  "Bash(eas submit*)",
  "Bash(npm publish*)",
  "Bash(pnpm publish*)",
  "Bash(gh release create*)",
  "Bash(vercel*)",
  "Bash(gcloud *)",
  "Bash(aws *)",
];

const CROSSREPO_DENIES = [
  "Edit(**/client-b/**)",
  "Write(**/client-b/**)",
  "Edit(**/client-a/**)",
  "Write(**/client-a/**)",
  "Bash(ssh remote-host *)",
  "Bash(rsync * remote-host:*)",
];

// Athena gate fixes on the outward fence (t-235/g-075): the claude-in-chrome CLI
// BUILT-IN survives --strict-mcp-config (strict only sheds configured servers,
// not CLI built-ins), so it must be an explicit deny; and the fence's own config
// must be unwritable by fenced agents on the full-Claude path (else an agent could
// rewrite mcp.default.servers to re-add a send-capable server).
const OUTWARD_FENCE_DENIES = [
  "mcp__claude-in-chrome",
  "mcp__claude-in-chrome__*",
  "Edit(config/**)",
  "Write(config/**)",
  "Edit(cockpit/config/**)",
  "Write(cockpit/config/**)",
];

// Things a normal build agent MUST still be able to do - never in the deny set.
const MUST_NOT_BE_DENIED = [
  "Read",
  "Write(./**)",
  "Edit(./**)",
];

describe("spend + cross-repo fences resolve into real agent settings", () => {
  for (const provider of ["claude"] as const) {
    it(`interactive (${provider}): hephaestus deny set carries every spend + cross-repo rule`, () => {
      const { permissions } = buildAgentSettings("hephaestus", schema, provider);
      for (const d of [...SPEND_DENIES, ...CROSSREPO_DENIES, ...OUTWARD_FENCE_DENIES]) {
        expect(permissions.deny, `expected deny to include ${d}`).toContain(d);
      }
    });
  }

  it("capped read-only path also carries the spend + cross-repo denies (default.deny is the floor)", () => {
    const { permissions } = buildAgentSettings("hermes", schema, "openrouter", false);
    for (const d of [...SPEND_DENIES, ...CROSSREPO_DENIES, ...OUTWARD_FENCE_DENIES]) {
      expect(permissions.deny).toContain(d);
    }
  });

  it("capped BUILD path also carries the spend + cross-repo denies (default.deny is the floor)", () => {
    const { permissions } = buildAgentSettings("hephaestus", schema, "openrouter", true);
    for (const d of [...SPEND_DENIES, ...CROSSREPO_DENIES, ...OUTWARD_FENCE_DENIES]) {
      expect(permissions.deny).toContain(d);
    }
  });

  it("does NOT over-fence: normal local dev (reads, atlas-agent-kit edits) stays allowed and undenied", () => {
    const { permissions } = buildAgentSettings("hephaestus", schema, "claude");
    for (const a of MUST_NOT_BE_DENIED) {
      expect(permissions.allow, `expected allow to include ${a}`).toContain(a);
      expect(permissions.deny, `${a} must not be denied`).not.toContain(a);
    }
    // no blanket build/test deny slipped in
    expect(permissions.deny).not.toContain("Bash(npx next build*)");
    expect(permissions.deny).not.toContain("Bash(pnpm build*)");
    expect(permissions.deny).not.toContain("Bash(npm run build*)");
    expect(permissions.deny).not.toContain("Bash(pnpm test)");
    // the spend denies are verb-specific, never a broad *build*/*publish* catch-all
    expect(permissions.deny).not.toContain("Bash(*build*)");
    expect(permissions.deny).not.toContain("Bash(*publish*)");
  });
});
