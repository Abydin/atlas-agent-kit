import { describe, it, expect, vi, beforeEach } from "vitest";

// t-291: sendToSession's slash-command busy-wait branch, isolated with a mocked
// execFile so the sequencing (capture-pane before send-keys, and only for a leading
// `/`) is deterministic and doesn't need a live tmux pane. bridge.test.ts
// deliberately keeps real-tmux tests unmocked (see its header comment) - this file
// is scoped narrowly to the new branch's call ordering, same pattern as
// headlessDispatch.test.ts's execFileMock.

const execFileMock = vi.fn();
vi.mock("node:child_process", () => ({
  execFile: (...args: unknown[]) => execFileMock(...args),
}));

/** Grabs whatever trailing arg is the (err, {stdout, stderr}) callback, regardless
 * of whether execFile was invoked with an options object before it. */
function callback(args: unknown[]): (err: unknown, res: { stdout: string; stderr: string }) => void {
  return args[args.length - 1] as (err: unknown, res: { stdout: string; stderr: string }) => void;
}

const BUSY_PANE = "✻ Cogitating… (esc to interrupt · 1234 tokens)";
const IDLE_PANE = "❯ ";

beforeEach(() => {
  execFileMock.mockReset();
});

describe("sendToSession - plain messages", () => {
  it("submits immediately with no capture-pane busy check", async () => {
    execFileMock.mockImplementation((_bin: string, argv: string[], ...rest: unknown[]) => {
      callback(rest)(null, { stdout: "", stderr: "" });
    });
    const { sendToSession } = await import("./bridge");
    await sendToSession("hello there", "test-session");
    const kinds = execFileMock.mock.calls.map((c) => (c[1] as string[])[0]);
    expect(kinds).not.toContain("capture-pane");
    expect(kinds.filter((k) => k === "send-keys")).toHaveLength(2); // text, then Enter
  });
});

describe("sendToSession - slash commands (t-291)", () => {
  it("waits for the pane to go idle before submitting a slash command", async () => {
    let captures = 0;
    execFileMock.mockImplementation((_bin: string, argv: string[], ...rest: unknown[]) => {
      if (argv[0] === "capture-pane") {
        captures += 1;
        // busy on the first poll, idle from the second poll onward
        callback(rest)(null, { stdout: captures === 1 ? BUSY_PANE : IDLE_PANE, stderr: "" });
        return;
      }
      callback(rest)(null, { stdout: "", stderr: "" });
    });
    const { sendToSession } = await import("./bridge");
    await sendToSession("/clear", "test-session");
    expect(captures).toBeGreaterThanOrEqual(2); // saw busy, then re-polled until idle
    // The literal-text submit (send-keys -l) must not fire until AFTER the busy
    // check resolved idle. A leading Escape send-keys (the t-291b interrupt that
    // frees a busy/queued prompt) is allowed BEFORE the first capture-pane.
    const argvs = execFileMock.mock.calls.map((c) => c[1] as string[]);
    const firstCapture = argvs.findIndex((a) => a[0] === "capture-pane");
    const textSend = argvs.findIndex((a) => a[0] === "send-keys" && a.includes("-l"));
    expect(firstCapture).toBeGreaterThanOrEqual(0);
    expect(textSend).toBeGreaterThan(firstCapture);
  });

  it("submits right away when the pane is already idle", async () => {
    execFileMock.mockImplementation((_bin: string, argv: string[], ...rest: unknown[]) => {
      if (argv[0] === "capture-pane") {
        callback(rest)(null, { stdout: IDLE_PANE, stderr: "" });
        return;
      }
      callback(rest)(null, { stdout: "", stderr: "" });
    });
    const { sendToSession } = await import("./bridge");
    await sendToSession("/clear", "test-session");
    const captures = execFileMock.mock.calls.filter((c) => (c[1] as string[])[0] === "capture-pane");
    expect(captures).toHaveLength(1); // one poll, saw idle, moved straight on
  });
});
