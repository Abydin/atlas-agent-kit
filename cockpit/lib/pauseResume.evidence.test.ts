import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveAgentRoute, ParkedAgentError, type ModelRoutingTable } from "./modelRouting";
import { park, listActive } from "./parkedDispatch";

// EVIDENCE harness (t-1783075223971): drives the REAL routing resolver + REAL park
// store against simulated cap stamps. Proves a/b/d without a real cap or any spawn/spend.
const table: ModelRoutingTable = {
  default: { provider: "local", model: "qwen3:8b" },
  agents: {
    hermes: { normal: { provider: "claude", model: "sonnet" }, capped: { provider: "openrouter", model: "minimax/minimax-m3" } },
  },
};
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe("EVIDENCE (a) short reset -> PARK, not openrouter", () => {
  it("gap=+18min, enabled -> ParkedAgentError (never selects the openrouter capped route)", () => {
    let parked = false;
    let provider = "";
    try {
      const r = resolveAgentRoute("hermes", {
        table,
        runtime: { claude_capped: true, claude_capped_until: inMin(18), pause_resume_enabled: true },
      });
      provider = r.provider;
    } catch (e) {
      parked = e instanceof ParkedAgentError;
    }
    console.log(`  [a] +18min short reset -> parked=${parked} (provider selected="${provider}")`);
    expect(parked).toBe(true);
    expect(provider).toBe(""); // never reached openrouter
  });
});

describe("EVIDENCE (b) long reset -> capped fallback (openrouter), unchanged", () => {
  it("gap=+120min -> openrouter capped route, no park", () => {
    const r = resolveAgentRoute("hermes", {
      table,
      runtime: { claude_capped: true, claude_capped_until: inMin(120), pause_resume_enabled: true },
    });
    console.log(`  [b] +120min long reset -> provider=${r.provider} model=${r.model}`);
    expect(r.provider).toBe("openrouter");
  });
});

describe("EVIDENCE (d) reset-time missing -> safe default = capped fallback", () => {
  it("open-ended cap (no until) -> openrouter, never parks", () => {
    const r = resolveAgentRoute("hermes", {
      table,
      runtime: { claude_capped: true, pause_resume_enabled: true },
    });
    console.log(`  [d] no until -> provider=${r.provider} (fail-safe: no park)`);
    expect(r.provider).toBe("openrouter");
  });

  it("disabled kill-switch on a short reset -> openrouter (instant revert)", () => {
    const r = resolveAgentRoute("hermes", {
      table,
      runtime: { claude_capped: true, claude_capped_until: inMin(18), pause_resume_enabled: false },
    });
    console.log(`  [d'] short reset but pause_resume_enabled=false -> provider=${r.provider}`);
    expect(r.provider).toBe("openrouter");
  });
});

describe("EVIDENCE park store durability", () => {
  it("a parked entry is written to disk and survives (idempotent re-park)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ev-park-"));
    process.env.PARKED_DISPATCHES_PATH = path.join(tmp, "parked.json");
    process.env.PAUSE_RESUME_LOG = path.join(tmp, "pr.log");
    try {
      const e1 = park({ target: "agent", agent: "hermes", taskId: "t-ev", question: "do it", resumeAfter: inMin(18) });
      const e2 = park({ target: "agent", agent: "hermes", taskId: "t-ev", question: "again", resumeAfter: inMin(18) });
      const onDisk = JSON.parse(fs.readFileSync(process.env.PARKED_DISPATCHES_PATH!, "utf8"));
      console.log(`  [durability] parkId=${e1.parkId} rewrite-noop=${e1.parkId === e2.parkId} onDisk=${onDisk.parked.length} entry`);
      expect(e1.parkId).toBe(e2.parkId);
      expect(onDisk.parked).toHaveLength(1);
      expect(listActive()).toHaveLength(1);
    } finally {
      delete process.env.PARKED_DISPATCHES_PATH;
      delete process.env.PAUSE_RESUME_LOG;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
