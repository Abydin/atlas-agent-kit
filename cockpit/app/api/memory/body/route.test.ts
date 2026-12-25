import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

/**
 * t-341 item 6: read-only "current body of a memory" lookup, confined to a
 * known memory root by the same predicate apply_distill.py's apply_update
 * enforces before a write (lib/memoryRoots.ts). Uses REAL fs against a real
 * tmpdir (never mocked) since the whole point under test is realpath-based
 * confinement -- a mocked fs would hide exactly the bug this guards against.
 */

import { GET } from "./route";

function req(qs: string) {
  return new Request(`http://x/api/memory/body${qs}`);
}

describe("GET /api/memory/body", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "memory-body-route-test-"));
    process.env.DISTILL_MEMORY_ROOT = tmp;
  });

  afterEach(() => {
    delete process.env.DISTILL_MEMORY_ROOT;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("400s when path is missing", async () => {
    const res = await GET(req(""));
    expect(res.status).toBe(400);
  });

  it("returns the current body for a file under a known (test-seam) root", async () => {
    const folder = path.join(tmp, "atlas-agent-kit");
    fs.mkdirSync(folder, { recursive: true });
    const filePath = path.join(folder, "feedback-existing.md");
    fs.writeFileSync(
      filePath,
      "---\nname: feedback-existing\ndescription: seed\nmetadata:\n  type: feedback\n---\n\nExisting body content.\n",
    );

    const res = await GET(req(`?path=${encodeURIComponent(filePath)}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.body).toContain("Existing body content.");
  });

  it("404s when the path is under a known root but the file doesn't exist", async () => {
    const folder = path.join(tmp, "atlas-agent-kit");
    fs.mkdirSync(folder, { recursive: true });
    const missing = path.join(folder, "does-not-exist.md");
    const res = await GET(req(`?path=${encodeURIComponent(missing)}`));
    expect(res.status).toBe(404);
  });

  it("403s a path outside every known memory root -- the same confinement apply_distill.py enforces before a write", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "memory-body-outside-"));
    const poisoned = path.join(outside, "not-a-real-memory.md");
    fs.writeFileSync(poisoned, "attacker-controlled content");

    const res = await GET(req(`?path=${encodeURIComponent(poisoned)}`));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("403s a real file outside the root reached via a symlink INSIDE the root (realpath confinement, not string-prefix)", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "memory-body-symlink-outside-"));
    const secret = path.join(outside, "secret.md");
    fs.writeFileSync(secret, "should never be readable through the memory endpoint");

    const folder = path.join(tmp, "atlas-agent-kit");
    fs.mkdirSync(folder, { recursive: true });
    const link = path.join(folder, "looks-like-a-memory.md");
    fs.symlinkSync(secret, link);

    const res = await GET(req(`?path=${encodeURIComponent(link)}`));
    expect(res.status).toBe(403);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});
