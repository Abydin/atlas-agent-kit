import { expect, test } from "vitest";
import { parsePantheon, parseAgentCharter } from "./pantheon";

const SAMPLE = `
## Roster
| Agent | Status | Role | Color | Voice | File |
|---|---|---|---|---|---|
| Atlas | coordinator | arbiter / commander | \`#343A40\` | \`bm_george\` | (the persona itself) |
| Hephaestus | CORE | builder / coder | \`#E8590C\` | \`bm_lewis\` | \`hephaestus/AGENT.md\` |
| Ares | future | security / red-team | \`#C92A2A\` | \`am_onyx\` | \`ares/AGENT.md\` |
`;

test("parses every roster row into a typed agent", () => {
  const agents = parsePantheon(SAMPLE);
  expect(agents).toHaveLength(3);
  expect(agents[0]).toEqual({ name: "Atlas", status: "coordinator", role: "arbiter / commander", color: "#343A40" });
  expect(agents[1].color).toBe("#E8590C");
  expect(agents[2].name).toBe("Ares");
});

test("ignores the header and separator rows", () => {
  expect(parsePantheon(SAMPLE).find((g) => g.name === "Agent")).toBeUndefined();
});

const CHARTER = `---
agent: Hephaestus
role: builder / coder
---

# Hephaestus - the Builder

You are **Hephaestus**, agent of the forge.

## What you do
- Write and edit code.

## Boundaries
- You implement; you do not decide architecture (that's Athena) or merge/ship consequential changes (Atlas escalates).
- No blanket auto-approve. Destructive/irreversible actions stop and escalate to Atlas.
- Return a **clean result** (the diff + what you verified), not your full internal monologue.

## Conflict
If Athena rejects your build, state your case once.

## Skills - your toolkit
- \`superpowers:test-driven-development\` - invoke BEFORE writing implementation code for any feature or bugfix.
- \`bmad-quick-dev\` - fast-path implementation for small, well-defined tickets.

## Learning
After a task, append what you learned.
`;

test("parseAgentCharter extracts Boundaries bullets, stopping at the next heading", () => {
  const { boundaries } = parseAgentCharter(CHARTER);
  expect(boundaries).toHaveLength(3);
  expect(boundaries[0]).toContain("you do not decide architecture");
  // markdown bold markers stripped for plain display
  expect(boundaries[2]).not.toContain("**");
});

test("parseAgentCharter extracts Skills toolkit bullets as tools", () => {
  const { tools } = parseAgentCharter(CHARTER);
  expect(tools).toHaveLength(2);
  expect(tools[0]).toContain("superpowers:test-driven-development");
  expect(tools[1]).toContain("bmad-quick-dev");
});

test("parseAgentCharter returns empty arrays when sections are absent", () => {
  const result = parseAgentCharter("# No sections here\nJust prose.");
  expect(result.boundaries).toEqual([]);
  expect(result.tools).toEqual([]);
});
