import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  park,
  listDue,
  claim,
  complete,
  revert,
  reclaimStale,
  listActive,
  summarizeParked,
  STALE_CLAIM_MS,
  MAX_RETRIES,
} from "./parkedDispatch";

let tmpDir: string;
let storePath: string;

function inMin(mins: number): string {
  return new Date(Date.now() + mins * 60_000).toISOString();
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parked-"));
  storePath = path.join(tmpDir, "parked_dispatches.json");
  process.env.PARKED_DISPATCHES_PATH = storePath;
  process.env.PAUSE_RESUME_LOG = path.join(tmpDir, "pause_resume.log");
});

afterEach(() => {
  delete process.env.PARKED_DISPATCHES_PATH;
  delete process.env.PAUSE_RESUME_LOG;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("parkedDispatch.park", () => {
  it("persists an agent-target park to disk", () => {
    const e = park({ target: "agent", agent: "hermes", taskId: "t-1", question: "do X", resumeAfter: inMin(10) });
    expect(e.status).toBe("parked");
    expect(e.parkId).toMatch(/^pk-/);
    expect(fs.existsSync(storePath)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8"));
    expect(raw.parked).toHaveLength(1);
  });

  it("is idempotent on (taskId, agent) - a re-park no-ops to the same entry", () => {
    const a = park({ target: "agent", agent: "hermes", taskId: "t-1", question: "q", resumeAfter: inMin(10) });
    const b = park({ target: "agent", agent: "hermes", taskId: "t-1", question: "q again", resumeAfter: inMin(10) });
    expect(b.parkId).toBe(a.parkId);
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8"));
    expect(raw.parked).toHaveLength(1);
  });

  it("session-target idempotent on sessionName", () => {
    park({ target: "session", agent: "atlas", sessionName: "atlas", taskId: null, question: "resume me", resumeAfter: inMin(5) });
    park({ target: "session", agent: "atlas", sessionName: "atlas", taskId: null, question: "resume me 2", resumeAfter: inMin(5) });
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8"));
    expect(raw.parked).toHaveLength(1);
  });
});

describe("parkedDispatch.claim - exactly-once", () => {
  it("only the FIRST claim of a parkId succeeds (no double-dispatch)", () => {
    const e = park({ target: "agent", agent: "hermes", taskId: "t-1", question: "q", resumeAfter: inMin(-1) });
    const first = claim(e.parkId);
    const second = claim(e.parkId);
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it("complete archives the entry out of the active set", () => {
    const e = park({ target: "agent", agent: "hermes", taskId: "t-1", question: "q", resumeAfter: inMin(-1) });
    claim(e.parkId);
    complete(e.parkId);
    expect(listActive()).toHaveLength(0);
  });
});

describe("parkedDispatch.listDue", () => {
  it("returns only parked entries whose resumeAfter has passed", () => {
    park({ target: "agent", agent: "a", taskId: "t-due", question: "q", resumeAfter: inMin(-1) });
    park({ target: "agent", agent: "b", taskId: "t-future", question: "q", resumeAfter: inMin(30) });
    const due = listDue();
    expect(due.map((d) => d.taskId)).toEqual(["t-due"]);
  });
});

describe("parkedDispatch.revert - retry + fallback", () => {
  it("reverts a resuming entry back to parked and bumps retries", () => {
    const e = park({ target: "agent", agent: "a", taskId: "t-1", question: "q", resumeAfter: inMin(-1) });
    claim(e.parkId);
    const out = revert(e.parkId);
    expect(out).toBe("parked");
    const active = listActive();
    expect(active[0].retries).toBe(1);
    expect(active[0].status).toBe("parked");
  });

  it("gives up (fallback) after MAX_RETRIES", () => {
    const e = park({ target: "agent", agent: "a", taskId: "t-1", question: "q", resumeAfter: inMin(-1) });
    let out = "parked";
    for (let i = 0; i < MAX_RETRIES; i++) {
      claim(e.parkId);
      out = revert(e.parkId);
    }
    expect(out).toBe("fallback");
    expect(listActive()).toHaveLength(0);
  });
});

describe("parkedDispatch.reclaimStale - stuck 'resuming' backstop", () => {
  it("reverts a stale 'resuming' claim back to parked", () => {
    const e = park({ target: "agent", agent: "a", taskId: "t-1", question: "q", resumeAfter: inMin(-1) });
    claim(e.parkId);
    // backdate the claim beyond the stale window
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8"));
    raw.parked[0].claimedAt = new Date(Date.now() - STALE_CLAIM_MS - 1000).toISOString();
    fs.writeFileSync(storePath, JSON.stringify(raw));
    const n = reclaimStale();
    expect(n).toBe(1);
    expect(listActive()[0].status).toBe("parked");
  });

  it("does NOT reclaim a fresh 'resuming' claim", () => {
    const e = park({ target: "agent", agent: "a", taskId: "t-1", question: "q", resumeAfter: inMin(-1) });
    claim(e.parkId);
    expect(reclaimStale()).toBe(0);
  });
});

describe("parkedDispatch.summarizeParked - cockpit read model", () => {
  it("summarizes active parks with soonest resume time", () => {
    park({ target: "agent", agent: "a", taskId: "t-1", question: "q", resumeAfter: inMin(20) });
    park({ target: "agent", agent: "b", taskId: "t-2", question: "q", resumeAfter: inMin(5) });
    const s = summarizeParked();
    expect(s.count).toBe(2);
    expect(s.soonestResumeAt).toBe(s.entries.map((e) => e.resumeAfter).sort()[0]);
  });

  it("empty store -> count 0, never throws", () => {
    const s = summarizeParked();
    expect(s.count).toBe(0);
    expect(s.entries).toEqual([]);
  });
});
