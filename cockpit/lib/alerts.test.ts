import { describe, it, expect, vi, beforeEach } from "vitest";

/* In-memory alerts.jsonl the mocked fs read/append against, so these tests
 * never touch the real logs/alerts.jsonl or hit the network. */
let FILE_LINES: string[] = [];
let CURL_CALLS: unknown[][] = [];
let CURL_SHOULD_FAIL = false;

vi.mock("node:fs", () => ({
  readFileSync: () => {
    if (FILE_LINES.length === 0) {
      const e = new Error("ENOENT") as NodeJS.ErrnoException;
      e.code = "ENOENT";
      throw e;
    }
    return FILE_LINES.join("\n") + "\n";
  },
  appendFileSync: (_path: string, data: string) => {
    FILE_LINES.push(data.trimEnd());
  },
  mkdirSync: () => {},
}));

vi.mock("node:child_process", () => ({
  execFileSync: (bin: string, args: string[]) => {
    CURL_CALLS.push([bin, args]);
    if (CURL_SHOULD_FAIL) throw new Error("curl failed");
    return "200";
  },
}));

import { alertOwner, deliverNtfy, readAlerts } from "@/lib/alerts";

beforeEach(() => {
  FILE_LINES = [];
  CURL_CALLS = [];
  CURL_SHOULD_FAIL = false;
});

describe("alertOwner", () => {
  it("delivers and persists a fresh alert", () => {
    const rec = alertOwner("fence-breach", "critical", "crossRepoGate refused a write", {
      agent: "hephaestus",
      taskId: "t-1",
    });
    expect(rec.delivered).toBe(true);
    expect(rec.deduped).toBe(false);
    expect(CURL_CALLS.length).toBe(1);
    expect(FILE_LINES.length).toBe(1);
    const stored = JSON.parse(FILE_LINES[0]);
    expect(stored.criterion).toBe("fence-breach");
    expect(stored.agent).toBe("hephaestus");
    expect(stored.taskId).toBe("t-1");
  });

  it("dedupes a repeat of the same key inside the window, but still logs it", () => {
    alertOwner("spend", "warn", "spendGate refused an eas build", { dedupeKey: "spend:x" });
    expect(CURL_CALLS.length).toBe(1);
    const rec2 = alertOwner("spend", "warn", "spendGate refused an eas build", {
      dedupeKey: "spend:x",
    });
    expect(rec2.deduped).toBe(true);
    expect(rec2.delivered).toBe(false);
    expect(CURL_CALLS.length).toBe(1); // no second push
    expect(FILE_LINES.length).toBe(2); // but both are logged
  });

  it("does not dedupe once the window has passed", () => {
    const old = { ...JSON.parse("{}"), };
    FILE_LINES.push(
      JSON.stringify({
        id: "al-old",
        ts: new Date(Date.now() - 60 * 60 * 1000).toISOString(), // 1h ago
        criterion: "spend",
        severity: "warn",
        detail: "old",
        dedupeKey: "spend:y",
        deduped: false,
        delivered: true,
        channel: "ntfy",
      }),
    );
    void old;
    const rec = alertOwner("spend", "warn", "spendGate refused again", {
      dedupeKey: "spend:y",
      dedupeWindowMs: 5 * 60 * 1000, // 5 min window, last one was 1h ago
    });
    expect(rec.deduped).toBe(false);
    expect(rec.delivered).toBe(true);
  });

  it("never throws when the curl delivery fails - logs delivered:false instead", () => {
    CURL_SHOULD_FAIL = true;
    const rec = alertOwner("security", "critical", "secret-access attempt");
    expect(rec.delivered).toBe(false);
    expect(FILE_LINES.length).toBe(1);
  });

  it("tolerates a malformed line in the store without throwing", () => {
    FILE_LINES.push("{not json");
    expect(() => alertOwner("stuck-loop", "warn", "task t-9 failed 3x")).not.toThrow();
  });
});

describe("deliverNtfy", () => {
  it("returns true on a clean curl call", () => {
    expect(deliverNtfy("t", "m", "info")).toBe(true);
    expect(CURL_CALLS.length).toBe(1);
  });

  it("returns false without throwing when curl fails", () => {
    CURL_SHOULD_FAIL = true;
    expect(deliverNtfy("t", "m", "critical")).toBe(false);
  });
});

describe("readAlerts", () => {
  it("returns [] when the store is empty", () => {
    expect(readAlerts()).toEqual([]);
  });

  it("returns newest-first and respects the limit", () => {
    for (let i = 0; i < 3; i++) {
      alertOwner("legal", "warn", `attempt ${i}`, { dedupeKey: `legal:${i}` });
    }
    const all = readAlerts(2);
    expect(all.length).toBe(2);
    expect(all[0].detail).toBe("attempt 2");
  });
});
