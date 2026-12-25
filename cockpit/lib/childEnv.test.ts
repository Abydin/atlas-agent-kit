import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { childEnv, execFileClean, captureApproverToken, getApproverState } from "./childEnv";
import { runWithStdin } from "./model";

const KEEP = { ...process.env };
const GKEY = Symbol.for("atlas.cockpit.approver");
afterEach(() => {
  process.env = { ...KEEP };
  delete (globalThis as Record<symbol, unknown>)[GKEY];
});

function tokenFile(content: string, mode = 0o600): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tok-"));
  const f = path.join(dir, "t");
  writeFileSync(f, content);
  chmodSync(f, mode);
  return f;
}

const approverLines = (env: NodeJS.ProcessEnv) =>
  execFileSync("/usr/bin/env", { env, encoding: "utf-8" })
    .split("\n")
    .filter((l) => l.startsWith("COCKPIT_APPROVER")).length;

describe("childEnv", () => {
  it("strips the token and the token file path but keeps other vars and extras", () => {
    process.env.COCKPIT_APPROVER_TOKEN = "sekret";
    process.env.COCKPIT_APPROVER_TOKEN_FILE = "/x/y";
    process.env.FOO_KEEP = "1";
    const e = childEnv({ EXTRA: "x", COCKPIT_APPROVER_TOKEN: "also" });
    expect(e.COCKPIT_APPROVER_TOKEN).toBeUndefined();
    expect(e.COCKPIT_APPROVER_TOKEN_FILE).toBeUndefined();
    expect(e.FOO_KEEP).toBe("1");
    expect(e.EXTRA).toBe("x");
  });

  it("a real child sees 0 approver variables", () => {
    process.env.COCKPIT_APPROVER_TOKEN = "sekret";
    process.env.COCKPIT_APPROVER_TOKEN_FILE = "/x/y";
    expect(approverLines(childEnv())).toBe(0);
  });

  it("runWithStdin and execFileClean children see 0 approver variables", async () => {
    process.env.COCKPIT_APPROVER_TOKEN = "sekret";
    process.env.COCKPIT_APPROVER_TOKEN_FILE = "/x/y";
    const out = await runWithStdin("/usr/bin/env", [], "");
    expect(out.split("\n").filter((l) => l.startsWith("COCKPIT_APPROVER")).length).toBe(0);
    const r = (await execFileClean("/usr/bin/env", [])) as unknown as { stdout: string };
    expect(r.stdout.split("\n").filter((l) => l.startsWith("COCKPIT_APPROVER")).length).toBe(0);
  });

  it("capture removes both variables from process.env", () => {
    process.env.COCKPIT_APPROVER_TOKEN = "sekret";
    process.env.COCKPIT_APPROVER_TOKEN_FILE = "/x/y";
    captureApproverToken();
    expect(process.env.COCKPIT_APPROVER_TOKEN).toBeUndefined();
    expect(process.env.COCKPIT_APPROVER_TOKEN_FILE).toBeUndefined();
  });
});

describe("getApproverState", () => {
  it("is disabled only when nothing was configured", () => {
    delete process.env.COCKPIT_APPROVER_TOKEN;
    delete process.env.COCKPIT_APPROVER_TOKEN_FILE;
    expect(getApproverState()).toEqual({ enabled: false, token: "" });
  });

  it("env-var mode yields the token, before and after capture", () => {
    process.env.COCKPIT_APPROVER_TOKEN = "sekret";
    expect(getApproverState()).toEqual({ enabled: true, token: "sekret" });
    captureApproverToken();
    expect(getApproverState()).toEqual({ enabled: true, token: "sekret" });
  });

  it("capture in one module graph is visible from a separate module graph", async () => {
    process.env.COCKPIT_APPROVER_TOKEN = "sekret";
    vi.resetModules();
    const a = await import("./childEnv");
    a.captureApproverToken();
    expect(process.env.COCKPIT_APPROVER_TOKEN).toBeUndefined();
    vi.resetModules();
    const b = await import("./childEnv");
    expect(b).not.toBe(a);
    expect(b.getApproverState()).toEqual({ enabled: true, token: "sekret" });
  });

  it("file mode reads a 0600 file, trims it, and survives capture across module graphs", async () => {
    process.env.COCKPIT_APPROVER_TOKEN_FILE = tokenFile("filetok\n");
    vi.resetModules();
    (await import("./childEnv")).captureApproverToken();
    vi.resetModules();
    expect((await import("./childEnv")).getApproverState()).toEqual({ enabled: true, token: "filetok" });
  });

  it("denies (enabled, empty token) for empty, whitespace-only, missing and too-open files", () => {
    for (const f of [tokenFile(""), tokenFile("  \n\t"), "/nonexistent/path/tok", tokenFile("x", 0o644)]) {
      process.env.COCKPIT_APPROVER_TOKEN_FILE = f;
      expect(getApproverState(), f).toEqual({ enabled: true, token: "" });
      captureApproverToken();
      expect(getApproverState(), f).toEqual({ enabled: true, token: "" });
      process.env.COCKPIT_APPROVER_TOKEN_FILE = f;
    }
  });

  it("refuses a symlink to a valid 0600 token file (fails closed)", () => {
    const real = tokenFile("filetok");
    const link = path.join(path.dirname(real), "link");
    symlinkSync(real, link);
    process.env.COCKPIT_APPROVER_TOKEN_FILE = link;
    expect(getApproverState()).toEqual({ enabled: true, token: "" });
  });

  it("refuses a directory", () => {
    const d = path.join(mkdtempSync(path.join(tmpdir(), "tok-")), "d");
    mkdirSync(d, { mode: 0o700 });
    process.env.COCKPIT_APPROVER_TOKEN_FILE = d;
    expect(getApproverState()).toEqual({ enabled: true, token: "" });
  });

  it("refuses a file owned by another uid (fails closed)", () => {
    const f = tokenFile("filetok");
    const real = process.getuid!;
    // pretend we are a different user than the file owner
    process.getuid = () => real.call(process) + 1;
    try {
      process.env.COCKPIT_APPROVER_TOKEN_FILE = f;
      expect(getApproverState()).toEqual({ enabled: true, token: "" });
    } finally {
      process.getuid = real;
    }
    expect(getApproverState().token).toBe("filetok");
  });

  it("refuses a FIFO without blocking", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tok-"));
    const f = path.join(dir, "fifo");
    execFileSync("/usr/bin/mkfifo", [f]);
    process.env.COCKPIT_APPROVER_TOKEN_FILE = f;
    expect(getApproverState()).toEqual({ enabled: true, token: "" });
  });

  it("warns once at startup, without any token value, when the file is unusable", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.COCKPIT_APPROVER_TOKEN_FILE = tokenFile("supersecretvalue", 0o644);
    captureApproverToken();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain("supersecretvalue");
    warn.mockRestore();
  });

  it("does not warn for a valid file", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.COCKPIT_APPROVER_TOKEN_FILE = tokenFile("ok-token");
    captureApproverToken();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("denies for an empty or whitespace env token", () => {
    for (const v of ["", "   "]) {
      process.env.COCKPIT_APPROVER_TOKEN = v;
      expect(getApproverState().enabled).toBe(true);
      expect(getApproverState().token).toBe("");
    }
  });
});
