import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectPrompt, isBusy } from "./bridge";
import {
  readBlocked,
  writeBlocked,
  clearBlocked,
  buildScan,
  deriveTaskId,
  promptSignature,
  type BlockedPromptEntry,
} from "./blockedPrompts";

let tmpDir: string;
let storePath: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blocked-"));
  storePath = path.join(tmpDir, "blocked_prompts.json");
  process.env.BLOCKED_PROMPTS_PATH = storePath;
});

afterEach(() => {
  delete process.env.BLOCKED_PROMPTS_PATH;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const PROMPT_PANE = [
  "  Bash(npm install left-pad)",
  "",
  "  Do you want to proceed?",
  "  ❯ 1. Yes",
  "    2. No, and tell Claude what to do differently (esc)",
].join("\n");

const IDLE_PANE = "⏺ done.\n\n❯ \n──────────";

const BUSY_PANE = "⏺ Working…\n\n123 tokens esc to interrupt";

function entry(overrides: Partial<BlockedPromptEntry> = {}): BlockedPromptEntry {
  return {
    session: "agent-hermes",
    agent: "hermes",
    taskId: null,
    question: "Do you want to proceed?",
    options: ["1. Yes", "2. No"],
    promptSignature: "sig1",
    firstDetectedAt: "2026-07-07T09:00:00.000Z",
    lastSeenAt: "2026-07-07T09:00:00.000Z",
    alerted: false,
    ...overrides,
  };
}

describe("blockedPrompts store", () => {
  it("readBlocked returns empty set when the store does not exist yet", () => {
    expect(readBlocked()).toEqual([]);
  });

  it("writeBlocked persists atomically and readBlocked reads it back", () => {
    writeBlocked([entry()]);
    expect(fs.existsSync(storePath)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(storePath, "utf-8"));
    expect(raw.blocked).toHaveLength(1);
    expect(readBlocked()[0].session).toBe("agent-hermes");
  });

  it("readBlocked tolerates a corrupt file (never throws)", () => {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(storePath, "{ not json", "utf-8");
    expect(readBlocked()).toEqual([]);
  });

  it("clearBlocked removes a single session's entry and leaves others", () => {
    writeBlocked([entry({ session: "agent-hermes" }), entry({ session: "agent-mnemosyne", promptSignature: "sig2" })]);
    clearBlocked("agent-hermes");
    const remaining = readBlocked();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].session).toBe("agent-mnemosyne");
  });

  it("clearBlocked on an absent session is a harmless no-op", () => {
    writeBlocked([entry()]);
    clearBlocked("agent-nobody");
    expect(readBlocked()).toHaveLength(1);
  });
});

describe("promptSignature", () => {
  it("is stable for the same content and differs for different content", () => {
    const a = promptSignature({ raw: "Do you want to proceed?", options: ["1. Yes", "2. No"] });
    const b = promptSignature({ raw: "Do you want to proceed?", options: ["1. Yes", "2. No"] });
    const c = promptSignature({ raw: "Do you want to proceed?", options: ["1. Yes", "2. No, and tell Claude"] });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("deriveTaskId", () => {
  it("returns the open (non-terminal) taskId for the session", () => {
    const ledger = [
      { session: "agent-hermes", taskId: "t-1", status: "dispatched", ts: "2026-07-07T08:00:00Z" },
    ];
    expect(deriveTaskId("agent-hermes", ledger)).toBe("t-1");
  });

  it("returns null once the open taskId has a terminal record", () => {
    const ledger = [
      { session: "agent-hermes", taskId: "t-1", status: "dispatched", ts: "2026-07-07T08:00:00Z" },
      { session: "agent-hermes", taskId: "t-1", status: "done", ts: "2026-07-07T08:05:00Z" },
    ];
    expect(deriveTaskId("agent-hermes", ledger)).toBeNull();
  });

  it("returns null (best-effort) when there is no matching ledger record", () => {
    expect(deriveTaskId("agent-hermes", [])).toBeNull();
  });

  it("picks the most recently-timestamped still-open taskId across multiple", () => {
    const ledger = [
      { session: "agent-hermes", taskId: "t-1", status: "dispatched", ts: "2026-07-07T07:00:00Z" },
      { session: "agent-hermes", taskId: "t-2", status: "dispatched", ts: "2026-07-07T09:00:00Z" },
    ];
    expect(deriveTaskId("agent-hermes", ledger)).toBe("t-2");
  });
});

describe("buildScan (pure sweep builder)", () => {
  const fixedNow = (t: string) => () => t;

  it("detects a real blocked prompt and creates a new entry (not yet alerted)", () => {
    const result = buildScan(
      [{ session: "agent-hermes", pane: PROMPT_PANE }],
      [],
      [],
      detectPrompt,
      isBusy,
      fixedNow("2026-07-07T09:00:00.000Z"),
    );
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0].session).toBe("agent-hermes");
    expect(result.blocked[0].agent).toBe("hermes");
    expect(result.blocked[0].firstDetectedAt).toBe(result.blocked[0].lastSeenAt);
    expect(result.blocked[0].alerted).toBe(false);
    expect(result.toAlert).toHaveLength(0); // scan 1 never alarms
  });

  it("skips a busy pane even if it superficially matches (mid-generation, not a live prompt)", () => {
    const result = buildScan([{ session: "agent-hermes", pane: BUSY_PANE }], [], [], detectPrompt, isBusy);
    expect(result.blocked).toHaveLength(0);
  });

  it("ignores an idle pane (no prompt)", () => {
    const result = buildScan([{ session: "agent-hermes", pane: IDLE_PANE }], [], [], detectPrompt, isBusy);
    expect(result.blocked).toHaveLength(0);
  });

  it("never detects on the atlas session even if the pane content would match", () => {
    const result = buildScan([{ session: "atlas", pane: PROMPT_PANE }], [], [], detectPrompt, isBusy);
    expect(result.blocked).toHaveLength(0);
  });

  it("2-sweep confirmation gate: does NOT alarm on scan 1, DOES alarm once persisted into scan 2", () => {
    const scan1 = buildScan(
      [{ session: "agent-hermes", pane: PROMPT_PANE }],
      [],
      [],
      detectPrompt,
      isBusy,
      fixedNow("2026-07-07T09:00:00.000Z"),
    );
    expect(scan1.toAlert).toHaveLength(0);

    const scan2 = buildScan(
      [{ session: "agent-hermes", pane: PROMPT_PANE }],
      scan1.blocked,
      [],
      detectPrompt,
      isBusy,
      fixedNow("2026-07-07T09:30:00.000Z"),
    );
    expect(scan2.toAlert).toHaveLength(1);
    expect(scan2.blocked[0].alerted).toBe(true);
    expect(scan2.blocked[0].firstDetectedAt).toBe("2026-07-07T09:00:00.000Z"); // carried forward
    expect(scan2.blocked[0].lastSeenAt).toBe("2026-07-07T09:30:00.000Z");
  });

  it("does not re-alarm on a 3rd sweep once already alerted", () => {
    const scan1 = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], [], [], detectPrompt, isBusy, fixedNow("2026-07-07T09:00:00.000Z"));
    const scan2 = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], scan1.blocked, [], detectPrompt, isBusy, fixedNow("2026-07-07T09:30:00.000Z"));
    const scan3 = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], scan2.blocked, [], detectPrompt, isBusy, fixedNow("2026-07-07T10:00:00.000Z"));
    expect(scan3.toAlert).toHaveLength(0);
    expect(scan3.blocked[0].alerted).toBe(true);
  });

  it("rebuild-each-pass: a session that is no longer blocked (answered/died) drops out of the set", () => {
    const scan1 = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], [], [], detectPrompt, isBusy, fixedNow("2026-07-07T09:00:00.000Z"));
    // next sweep: session gone from the live-panes list entirely (died) or pane is idle (answered)
    const scan2 = buildScan([], scan1.blocked, [], detectPrompt, isBusy, fixedNow("2026-07-07T09:30:00.000Z"));
    expect(scan2.blocked).toHaveLength(0);
  });

  it("a changed prompt on the same session gets a new signature, new firstDetectedAt, and re-arms the alarm", () => {
    const scan1 = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], [], [], detectPrompt, isBusy, fixedNow("2026-07-07T09:00:00.000Z"));
    const scan2 = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], scan1.blocked, [], detectPrompt, isBusy, fixedNow("2026-07-07T09:30:00.000Z"));
    expect(scan2.blocked[0].alerted).toBe(true);

    const CHANGED_PANE = [
      "  Bash(rm -rf build)",
      "",
      "  Do you want to proceed?",
      "  ❯ 1. Yes",
      "    2. No, and tell Claude something different (esc)",
    ].join("\n");
    const scan3 = buildScan([{ session: "agent-hermes", pane: CHANGED_PANE }], scan2.blocked, [], detectPrompt, isBusy, fixedNow("2026-07-07T10:00:00.000Z"));
    expect(scan3.blocked).toHaveLength(1);
    expect(scan3.blocked[0].promptSignature).not.toBe(scan2.blocked[0].promptSignature);
    expect(scan3.blocked[0].firstDetectedAt).toBe("2026-07-07T10:00:00.000Z");
    expect(scan3.blocked[0].alerted).toBe(false); // new signature, fresh gate
    expect(scan3.toAlert).toHaveLength(0); // not yet, needs its own 2nd sweep
  });

  it("carries taskId derived from the ledger onto a new entry", () => {
    const ledger = [{ session: "agent-hermes", taskId: "t-457", status: "dispatched", ts: "2026-07-07T08:00:00Z" }];
    const result = buildScan([{ session: "agent-hermes", pane: PROMPT_PANE }], [], ledger, detectPrompt, isBusy);
    expect(result.blocked[0].taskId).toBe("t-457");
  });

  it("handles multiple independently-blocked sessions in one pass", () => {
    const result = buildScan(
      [
        { session: "agent-hermes", pane: PROMPT_PANE },
        { session: "agent-mnemosyne", pane: PROMPT_PANE },
        { session: "agent-athena", pane: IDLE_PANE },
      ],
      [],
      [],
      detectPrompt,
      isBusy,
    );
    expect(result.blocked.map((b) => b.session).sort()).toEqual(["agent-hermes", "agent-mnemosyne"]);
  });
});
