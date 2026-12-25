import { expect, test, describe } from "vitest";
import {
  validateAgentSpec,
  renderAgentMd,
  renderLearnedMd,
  renderNativeDef,
  insertPantheonRow,
  removePantheonRow,
  upsertVoices,
  removeVoices,
  upsertCharacterPrompt,
  removeCharacterPrompt,
  upsertRelationshipsJson,
  removeRelationshipsJson,
  upsertModelRouting,
  removeModelRouting,
  upsertAgentPermissions,
  removeAgentPermissions,
  type AgentSpec,
} from "./agentWriter";

const ALLOWED_VOICES = [
  "af_bella", "af_heart", "af_sky", "am_echo", "am_eric", "am_fenrir",
  "am_liam", "am_michael", "am_onyx", "am_puck", "bf_alice", "bf_emma",
  "bf_isabella", "bf_lily", "bm_daniel",
];

function baseSpec(over: Partial<AgentSpec> = {}): AgentSpec {
  return {
    name: "Testbot",
    slug: "testbot",
    role: "test fixture / throwaway",
    status: "active",
    color: "#3366CC",
    voice: "am_puck",
    reportsTo: "Atlas",
    description: "A throwaway agent used to verify the builder end to end.",
    body: "You are **Testbot**, the throwaway. You exist to prove the pipeline.",
    characterPrompt: "You are Testbot. You speak in test fixtures.",
    soul: {
      trait: "Synthetic - exists only to verify.",
      sound: "Flat, robotic, deliberately boring.",
      secret: "Knows it will be deleted.",
      shadow: "Lingers in the manifest if cleanup is sloppy.",
      needs: "A clean DELETE.",
      fx: "none",
      line: "Beep. Works. Delete me.",
      speed: 1.0,
    },
    relationships: {
      bonds: [],
      respects: ["hephaestus"],
      tense: [],
      conflict: [],
      distant: [],
      secret_influence: "Wants to be removed cleanly.",
      shadow_trigger: "When left behind in the manifest.",
    },
    model: "sonnet",
    modelCapped: "defer",
    tools: ["Read", "Grep", "Bash"],
    denyExtra: [],
    ...over,
  };
}

const PANTHEON_FIXTURE = `## Roster
Voice column = the canonical Kokoro voice.

| Agent | Status | Role | Color | Voice | File |
|---|---|---|---|---|---|
| Atlas | coordinator | arbiter / commander | \`#343A40\` | \`bm_daniel\`+bass | (the persona itself) |
| Hephaestus | CORE | builder / coder | \`#E8590C\` | \`am_fenrir\` | \`hephaestus/AGENT.md\` |
| Auxesis | active | growth | \`#82C91E\` | \`af_sky\` | \`auxesis/AGENT.md\` |

> **15 agents.** Voices re-cast 2026-06-14 to match each deity's character.

## Role boundaries
`;

describe("validateAgentSpec", () => {
  test("accepts a well-formed spec", () => {
    const r = validateAgentSpec(baseSpec(), { existingNames: ["Atlas", "Hephaestus"], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(true);
  });

  test("rejects a slug that is not tmux-safe", () => {
    const r = validateAgentSpec(baseSpec({ slug: "test bot!" }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/slug/i);
  });

  test("rejects a slug starting with a hyphen (tmux flag-like)", () => {
    const r = validateAgentSpec(baseSpec({ slug: "-bot" }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
  });

  test("rejects an existing name case-insensitively", () => {
    const r = validateAgentSpec(baseSpec({ name: "HEPHAESTUS", slug: "hephaestus" }), {
      existingNames: ["Atlas", "Hephaestus"],
      allowedVoices: ALLOWED_VOICES,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/exist/i);
  });

  test("rejects a reserved name (atlas)", () => {
    const r = validateAgentSpec(baseSpec({ name: "Atlas", slug: "atlas" }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
  });

  test("rejects a voice outside the kokoro set", () => {
    const r = validateAgentSpec(baseSpec({ voice: "xx_nope" }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/voice/i);
  });

  test("rejects an invalid hex color", () => {
    const r = validateAgentSpec(baseSpec({ color: "blue" }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/color/i);
  });

  test("rejects an out-of-enum status", () => {
    const r = validateAgentSpec(baseSpec({ status: "legendary" as unknown as AgentSpec["status"] }), {
      existingNames: [],
      allowedVoices: ALLOWED_VOICES,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/status/i);
  });

  test("rejects an empty role", () => {
    const r = validateAgentSpec(baseSpec({ role: "  " }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
  });

  test("rejects a model outside opus/sonnet/haiku", () => {
    const r = validateAgentSpec(baseSpec({ model: "qwen" as unknown as AgentSpec["model"] }), {
      existingNames: [],
      allowedVoices: ALLOWED_VOICES,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/model/i);
  });

  test("rejects an empty tools array", () => {
    const r = validateAgentSpec(baseSpec({ tools: [] }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/tools/i);
  });

  test("accepts modelCapped: 'defer'", () => {
    const r = validateAgentSpec(baseSpec({ modelCapped: "defer" }), { existingNames: [], allowedVoices: ALLOWED_VOICES });
    expect(r.ok).toBe(true);
  });

  test("accepts a modelCapped provider object", () => {
    const r = validateAgentSpec(baseSpec({ modelCapped: { provider: "local", model: "qwen3:8b" } }), {
      existingNames: [],
      allowedVoices: ALLOWED_VOICES,
    });
    expect(r.ok).toBe(true);
  });

  test("rejects a malformed modelCapped", () => {
    const r = validateAgentSpec(baseSpec({ modelCapped: { provider: "nope" } as unknown as AgentSpec["modelCapped"] }), {
      existingNames: [],
      allowedVoices: ALLOWED_VOICES,
    });
    expect(r.ok).toBe(false);
  });
});

describe("renderAgentMd", () => {
  test("emits frontmatter with all charter keys and the body", () => {
    const md = renderAgentMd(baseSpec());
    expect(md).toMatch(/^---\n/);
    expect(md).toContain("agent: Testbot");
    expect(md).toContain("role: test fixture / throwaway");
    expect(md).toContain("status: active");
    expect(md).toContain('color: "#3366CC"');
    expect(md).toContain("voice: am_puck");
    expect(md).toContain("reports_to: Atlas");
    expect(md).toContain("You are **Testbot**");
    // frontmatter closes before body
    expect(md.indexOf("---", 3)).toBeLessThan(md.indexOf("You are **Testbot**"));
  });
});

describe("renderLearnedMd", () => {
  test("emits the learned.md seed header for the agent", () => {
    const md = renderLearnedMd(baseSpec());
    expect(md).toContain("# Testbot - learned skills");
    expect(md).toMatch(/Newest first/);
  });
});

describe("renderNativeDef", () => {
  test("emits name + description + tools + model frontmatter and the body", () => {
    const md = renderNativeDef(baseSpec());
    expect(md).toMatch(/^---\nname: testbot\n/);
    expect(md).toContain("description: A throwaway agent used to verify the builder end to end.");
    expect(md).toContain("tools: Read, Grep, Bash");
    expect(md).toContain("model: sonnet");
    expect(md).toContain("You are **Testbot**");
  });

  test("has no empty tools and always has a model tier (defect 6.0)", () => {
    const md = renderNativeDef(baseSpec());
    expect(md).not.toMatch(/tools:\s*\n/); // never an empty tools line
    expect(md).toMatch(/^model: (opus|sonnet|haiku)$/m);
  });

  test("has NO effort frontmatter field (defect 6.4)", () => {
    const md = renderNativeDef(baseSpec());
    expect(md).not.toMatch(/^effort:/m);
  });

  test("has NO Agent-dispatch recursion line (defect 6.1)", () => {
    const md = renderNativeDef(baseSpec());
    expect(md).not.toMatch(/Agent.{0,20}dispatch/i);
    expect(md).toContain("EMIT `gap: {gap, task_context}`");
  });

  test("has NO duplicated research-routing blob - one pointer line only (defect 6.2)", () => {
    const md = renderNativeDef(baseSpec());
    const matches = md.match(/Research routing/g) ?? [];
    expect(matches.length).toBe(1);
    expect(md).toContain("SPINE.md#research-routing");
  });

  test("inlines the soul trait + shadow directly in the body (defect 6.3)", () => {
    const md = renderNativeDef(baseSpec());
    expect(md).toContain("Synthetic - exists only to verify.");
    expect(md).toContain("Shadow: Lingers in the manifest if cleanup is sloppy.");
    expect(md).not.toMatch(/read your character/i);
  });
});

describe("insertPantheonRow", () => {
  test("inserts a 6-column row after the last roster row and bumps the count", () => {
    const out = insertPantheonRow(PANTHEON_FIXTURE, baseSpec());
    expect(out).toContain("| Testbot | active | test fixture / throwaway | `#3366CC` | `am_puck` | `testbot/AGENT.md` |");
    expect(out).toContain("> **16 agents.**");
    // inserted after Auxesis (the last data row), before the blockquote
    const auxIdx = out.indexOf("| Auxesis ");
    const testIdx = out.indexOf("| Testbot ");
    const quoteIdx = out.indexOf("> **16 agents.**");
    expect(auxIdx).toBeLessThan(testIdx);
    expect(testIdx).toBeLessThan(quoteIdx);
  });

  test("does not append at EOF", () => {
    const out = insertPantheonRow(PANTHEON_FIXTURE, baseSpec());
    expect(out.trimEnd().endsWith("## Role boundaries")).toBe(true);
  });
});

describe("removePantheonRow", () => {
  test("is the inverse of insertPantheonRow", () => {
    const inserted = insertPantheonRow(PANTHEON_FIXTURE, baseSpec());
    const removed = removePantheonRow(inserted, baseSpec());
    expect(removed).toBe(PANTHEON_FIXTURE);
  });

  test("decrements the count and drops the row", () => {
    const inserted = insertPantheonRow(PANTHEON_FIXTURE, baseSpec());
    const removed = removePantheonRow(inserted, baseSpec());
    expect(removed).not.toContain("| Testbot ");
    expect(removed).toContain("> **15 agents.**");
  });
});

describe("voices upsert/remove", () => {
  test("appends the agent block under agents and round-trips", () => {
    const obj = { agents: { atlas: { voice: "bm_daniel" } } as Record<string, { voice?: string; trait?: string }> };
    const next = upsertVoices(obj, baseSpec());
    expect(next.agents.testbot).toBeDefined();
    expect(next.agents.testbot.voice).toBe("am_puck");
    expect(next.agents.testbot.trait).toBe("Synthetic - exists only to verify.");
    const back = removeVoices(next, baseSpec());
    expect(back.agents.testbot).toBeUndefined();
    expect(back.agents.atlas).toBeDefined();
  });
});

describe("character prompt upsert/remove", () => {
  test("appends the prompt under prompts and round-trips", () => {
    const obj = { prompts: { atlas: "You are Atlas." } as Record<string, string> };
    const next = upsertCharacterPrompt(obj, baseSpec());
    expect(next.prompts.testbot).toBe("You are Testbot. You speak in test fixtures.");
    const back = removeCharacterPrompt(next, baseSpec());
    expect(back.prompts.testbot).toBeUndefined();
  });
});

describe("relationships json (text-level, format-preserving)", () => {
  // mirrors the real file: inline primitive arrays, 4/6-space indent
  const REL = `{
  "version": "1.0",
  "agents": {
    "atlas": {
      "bonds": ["hestia", "mnemosyne"],
      "respects": ["athena", "phobos"]
    },
    "auxesis": {
      "bonds": ["pheme"],
      "respects": ["apollo"]
    }
  },
  "pairing_advice": {
    "recommended": [
      ["athena", "hephaestus"]
    ]
  }
}
`;

  test("inserts the agent block with inline arrays as the last agents entry", () => {
    const out = upsertRelationshipsJson(REL, baseSpec());
    expect(out).toContain(`    "testbot": {`);
    expect(out).toContain(`"respects": ["hephaestus"]`);
    // inserted inside agents, before pairing_advice
    expect(out.indexOf(`"testbot"`)).toBeGreaterThan(out.indexOf(`"auxesis"`));
    expect(out.indexOf(`"testbot"`)).toBeLessThan(out.indexOf(`"pairing_advice"`));
    // did NOT expand the existing inline arrays
    expect(out).toContain(`"bonds": ["hestia", "mnemosyne"]`);
  });

  test("remove is an exact byte inverse of insert", () => {
    const inserted = upsertRelationshipsJson(REL, baseSpec());
    expect(removeRelationshipsJson(inserted, baseSpec())).toBe(REL);
  });

  test("the inserted text still parses as valid JSON", () => {
    const out = upsertRelationshipsJson(REL, baseSpec());
    const parsed = JSON.parse(out);
    expect(parsed.agents.testbot.respects).toEqual(["hephaestus"]);
    expect(parsed.agents.atlas.bonds).toEqual(["hestia", "mnemosyne"]);
  });
});

describe("model-routing json (text-level, column-aligned source preserved)", () => {
  const ROUTING = `{
  "default": { "provider": "local", "model": "qwen3:8b" },
  "agents": {
    "athena":     { "normal": { "provider": "claude", "model": "opus" },   "capped": { "provider": "defer" } },
    "auxesis":    { "normal": { "provider": "claude", "model": "sonnet" }, "capped": { "provider": "local", "model": "qwen3:8b" } }
  }
}
`;

  test("inserts the agent's normal + capped entry as the last agents entry", () => {
    const out = upsertModelRouting(ROUTING, baseSpec({ model: "opus", modelCapped: "defer" }));
    expect(out).toContain(`"testbot": { "normal": { "provider": "claude", "model": "opus" }, "capped": { "provider": "defer" } }`);
    expect(out.indexOf(`"testbot"`)).toBeGreaterThan(out.indexOf(`"auxesis"`));
    // untouched existing rows keep their original column-aligned bytes
    expect(out).toContain(`"athena":     { "normal": { "provider": "claude", "model": "opus" },   "capped": { "provider": "defer" } },`);
  });

  test("renders a capped provider object (not the bare string) when not deferring", () => {
    const out = upsertModelRouting(ROUTING, baseSpec({ modelCapped: { provider: "local", model: "qwen3:8b" } }));
    expect(out).toContain(`"capped": { "provider": "local", "model": "qwen3:8b" }`);
  });

  test("remove is the exact byte inverse of insert", () => {
    const inserted = upsertModelRouting(ROUTING, baseSpec());
    expect(removeModelRouting(inserted, baseSpec())).toBe(ROUTING);
  });

  test("the inserted text still parses as valid JSON", () => {
    const out = upsertModelRouting(ROUTING, baseSpec({ model: "haiku" }));
    const parsed = JSON.parse(out);
    expect(parsed.agents.testbot.normal).toEqual({ provider: "claude", model: "haiku" });
  });
});

describe("agent-permissions json (text-level, unicode-escaped source preserved)", () => {
  const PERMS = `{
  "default": {
    "allow": ["Read"],
    "deny": ["Bash(rm *)"]
  },
  "agents": {
    "_note": "Per-agent overrides \\u2014 DENY ONLY.",
    "atlas": {
      "deny": []
    },
    "hephaestus": {
      "deny": []
    }
  },
  "cappedReadOnly": {
    "default": { "allow": [], "deny": [] },
    "agents": {
      "athena": {
        "deny": []
      }
    }
  }
}
`;

  test("inserts the agent's deny-only entry into the TOP-LEVEL agents object, not cappedReadOnly.agents", () => {
    const out = upsertAgentPermissions(PERMS, baseSpec());
    expect(out.indexOf(`"testbot": {`)).toBeGreaterThan(out.indexOf(`"hephaestus": {`));
    expect(out.indexOf(`"testbot": {`)).toBeLessThan(out.indexOf(`"cappedReadOnly"`));
  });

  test("carries denyExtra into the deny array", () => {
    const out = upsertAgentPermissions(PERMS, baseSpec({ denyExtra: ["Bash(curl *)"] }));
    expect(out).toContain(`"testbot": {\n      "deny": ["Bash(curl *)"]\n    }`);
  });

  test("empty denyExtra renders an empty deny array", () => {
    const out = upsertAgentPermissions(PERMS, baseSpec({ denyExtra: [] }));
    expect(out).toContain(`"testbot": {\n      "deny": []\n    }`);
  });

  test("remove is the exact byte inverse of insert", () => {
    const inserted = upsertAgentPermissions(PERMS, baseSpec());
    expect(removeAgentPermissions(inserted, baseSpec())).toBe(PERMS);
  });

  test("preserves the unescaped em-dash in _note (no JSON.stringify round trip)", () => {
    const out = upsertAgentPermissions(PERMS, baseSpec());
    expect(out).toContain("\\u2014");
  });

  test("the inserted text still parses as valid JSON", () => {
    const out = upsertAgentPermissions(PERMS, baseSpec({ denyExtra: ["Bash(rm *)"] }));
    const parsed = JSON.parse(out);
    expect(parsed.agents.testbot.deny).toEqual(["Bash(rm *)"]);
    expect(parsed.cappedReadOnly.agents.athena.deny).toEqual([]);
  });
});
