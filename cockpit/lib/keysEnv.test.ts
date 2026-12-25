import { describe, it, expect, vi, beforeEach } from "vitest";

/* In-memory keys.env content the mocked fs serves - tests never read the real
 * config/keys.env (which is exactly the file agents are fenced away from).
 * content === null simulates a missing file (ENOENT). */
const H = vi.hoisted(() => ({ content: null as string | null }));

function fakeRead(): string {
  if (H.content === null) {
    const err = new Error("ENOENT: no such file") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
  return H.content;
}

vi.mock("node:fs", async (orig) => {
  const real = (await orig()) as typeof import("node:fs");
  return {
    ...real,
    default: { ...real, readFileSync: fakeRead },
    readFileSync: fakeRead,
  };
});

import { readKeysEnv } from "@/lib/keysEnv";

beforeEach(() => {
  H.content = null;
});

describe("readKeysEnv - shell-sourced keys.env parser", () => {
  it('reads an export KEY="value" line (double-quoted)', () => {
    H.content = 'export OPENROUTER_API_KEY="sk-or-v1-abc123"\n';
    expect(readKeysEnv(["OPENROUTER_API_KEY"])).toEqual({
      OPENROUTER_API_KEY: "sk-or-v1-abc123",
    });
  });

  it("reads single-quoted and bare values, trimming whitespace", () => {
    H.content = [
      "export A_TOKEN='tok-single'",
      "B_TOKEN=bare-value   ",
      'export C_TOKEN =  "  padded  "',
    ].join("\n");
    expect(readKeysEnv(["A_TOKEN", "B_TOKEN", "C_TOKEN"])).toEqual({
      A_TOKEN: "tok-single",
      B_TOKEN: "bare-value",
      C_TOKEN: "padded",
    });
  });

  it("omits names that are absent, empty, or commented out", () => {
    H.content = [
      'export PRESENT="yes"',
      'export EMPTY=""',
      '# export COMMENTED="nope"',
    ].join("\n");
    const out = readKeysEnv(["PRESENT", "EMPTY", "COMMENTED", "MISSING"]);
    expect(out).toEqual({ PRESENT: "yes" });
  });

  it("does not confuse a name that is a suffix of another (word boundary)", () => {
    H.content = 'export NOT_MY_KEY="wrong"\nexport MY_KEY="right"\n';
    expect(readKeysEnv(["MY_KEY"])).toEqual({ MY_KEY: "right" });
  });

  it("returns {} when the file is missing (fail-closed, never throws)", () => {
    H.content = null; // ENOENT
    expect(readKeysEnv(["ANYTHING"])).toEqual({});
  });

  it("returns {} for an empty name list", () => {
    H.content = 'export X="1"';
    expect(readKeysEnv([])).toEqual({});
  });
});
