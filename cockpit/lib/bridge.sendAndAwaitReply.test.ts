import { describe, it, expect, vi } from "vitest";
import { sendAndAwaitReply, SESSION } from "./bridge";

// Realistic Claude-TUI pane fragments. sendAndAwaitReply runs the REAL parseTranscript,
// isBusy, isReady and detectPrompt against these; only capture/send/sessionAlive/
// waitForReady are injected via io.
//
// sendAndAwaitReply now stamps every sent prompt with a unique per-call nonce
// (`[[rt-<ts>-<rand>]] <prompt>`) and anchors on the nonce, not the prompt prefix (t-1b
// nonce-anchor fix - the old prefix-only probe was identical across rounds whenever the
// caller reused the same prompt prefix, e.g. FACILITATOR_SYSTEM, and could match a PRIOR
// round's still-in-window echo). These fixtures can't know the nonce ahead of time (it's
// generated inside the function), so every pane that needs to echo "our" send embeds the
// `{{NONCE}}` placeholder; scriptedIo's capture() substitutes it with whatever nonce the
// injected `send` actually received, read straight off `send.mock.calls`.
//
// The prompt used across these tests is "system\n\nsynthesize".
const PROMPT = "system\n\nsynthesize";
const ECHO = "❯ [[{{NONCE}}]] system  synthesize";

// Idle, painted input box, zero turns in scrollback (a fresh baseline, pre-send).
const BASELINE = [
  "────────────────────────────────",
  "❯ ",
  "────────────────────────────────",
].join("\n");

// Prompt has echoed as a you-turn but the reply hasn't started yet.
const ECHO_ONLY = [ECHO].join("\n");

// Mid-generation after the echo: a new ⏺ turn has begun but the spinner + "esc to
// interrupt" marker means isBusy() is true, so this must NOT be accepted as complete.
const ECHO_BUSY = [
  ECHO,
  "⏺ Synthesizing the table's conclusion",
  "✻ Synthesizing… (↓ 120 tokens · esc to interrupt)",
].join("\n");

// Tool-step lull (R2): not busy (no spinner/token markers) but the input box has NOT
// repainted (no frame rules, no live ❯ prompt row) - isReady() must read false here so
// this can't be mistaken for a settled reply.
const ECHO_IDLE_GAP = [ECHO, "⏺ Gathering context from three sources"].join("\n");

// Settled: the reply is complete and the idle input box is repainted below it (no busy
// markers in the tail), so isBusy() is false, isReady() is true, and detectPrompt() is null.
const ECHO_SETTLED = [
  ECHO,
  "⏺ The table agreed to ship the warm session.",
  "────────────────────────────────",
  "❯ ",
  "────────────────────────────────",
].join("\n");

// A transient clear/repaint mid-poll: parseTranscript returns zero turns (no anchor).
const EMPTY = "";

/**
 * Build an io whose capture() returns the given panes in order, repeating the last one.
 * Any `{{NONCE}}` placeholder in a pane is substituted with the nonce actually sent (read
 * off the injected `send` mock's most recent call - send always runs before capture in
 * sendAndAwaitReply, so the args are already recorded by the time capture is invoked).
 * sessionAlive and waitForReady default to always-true so tests can focus on the
 * capture-driven detection loop; override either to exercise R3/R4.
 */
type SendFn = (text: string, session: string) => Promise<boolean>;
type SessionAliveFn = (session: string) => Promise<boolean>;
type WaitForReadyFn = (session: string, timeoutMs?: number) => Promise<boolean>;

function scriptedIo(
  panes: string[],
  overrides: {
    send?: ReturnType<typeof vi.fn<SendFn>>;
    sessionAlive?: ReturnType<typeof vi.fn<SessionAliveFn>>;
    waitForReady?: ReturnType<typeof vi.fn<WaitForReadyFn>>;
  } = {},
) {
  let i = 0;
  const send = overrides.send ?? vi.fn<SendFn>(async () => true);
  const capture = vi.fn(async (_lines: number, _session: string) => {
    const pane = panes[Math.min(i++, panes.length - 1)];
    const lastSent = send.mock.calls.at(-1)?.[0] ?? "";
    const nonceMatch = lastSent.match(/^\[\[(rt-[a-z0-9]+-[a-z0-9]+)\]\]/);
    const nonce = nonceMatch ? nonceMatch[1] : "NO-NONCE-SENT-YET";
    return pane.split("{{NONCE}}").join(nonce);
  });
  const sessionAlive = overrides.sessionAlive ?? vi.fn<SessionAliveFn>(async () => true);
  const waitForReady = overrides.waitForReady ?? vi.fn<WaitForReadyFn>(async () => true);
  return { io: { capture, send, sessionAlive, waitForReady }, capture, send, sessionAlive, waitForReady };
}

describe("sendAndAwaitReply", () => {
  it("returns the new assistant turn once it is anchored, complete, and settled", async () => {
    // echoed+busy (rejected) -> settled -> settled (2nd idle poll satisfies settlePolls=2)
    const { io, send } = scriptedIo([ECHO_BUSY, ECHO_SETTLED, ECHO_SETTLED]);
    const text = await sendAndAwaitReply("roundtable", PROMPT, {
      pollIntervalMs: 1,
      settlePolls: 2,
      io,
    });
    expect(text).toBe("The table agreed to ship the warm session.");
    expect(send).toHaveBeenCalledOnce();
    // the sent text is nonce-stamped: "[[rt-<nonce>]] " + the original prompt, unchanged.
    const [sentText, sentSession] = send.mock.calls[0];
    expect(sentText).toMatch(/^\[\[rt-[a-z0-9]+-[a-z0-9]+\]\] system\n\nsynthesize$/);
    expect(sentSession).toBe("roundtable");
  });

  it("does NOT return a mid-generation (busy) turn", async () => {
    // If it wrongly accepted the busy pane it would return "Synthesizing the table's
    // conclusion" instead of the settled reply.
    const { io } = scriptedIo([ECHO_BUSY, ECHO_BUSY, ECHO_SETTLED, ECHO_SETTLED, ECHO_SETTLED]);
    const text = await sendAndAwaitReply("roundtable", PROMPT, { pollIntervalMs: 1, io });
    expect(text).toBe("The table agreed to ship the warm session.");
  });

  it("ignores a transient empty repaint and keeps waiting", async () => {
    const { io } = scriptedIo([EMPTY, ECHO_ONLY, ECHO_SETTLED, ECHO_SETTLED, ECHO_SETTLED]);
    const text = await sendAndAwaitReply("roundtable", PROMPT, { pollIntervalMs: 1, io });
    expect(text).toBe("The table agreed to ship the warm session.");
  });

  it("throws when delivery is not confirmed", async () => {
    const send = vi.fn<SendFn>(async () => false);
    const { io } = scriptedIo([BASELINE], { send });
    await expect(
      sendAndAwaitReply("roundtable", "p", { pollIntervalMs: 1, io }),
    ).rejects.toThrow(/delivery/i);
  });

  it("throws on timeout when no complete reply ever appears", async () => {
    // capture always echoed+busy -> never settles -> the timeout bound must fire.
    const { io } = scriptedIo([ECHO_BUSY]);
    await expect(
      sendAndAwaitReply("roundtable", PROMPT, { timeoutMs: 60, pollIntervalMs: 10, io }),
    ).rejects.toThrow(/within 60ms/);
  });

  // R1: content-anchored detection survives a warm session with prior turns whose
  // baseline scrolls entirely out of the capture window by the time the (long, or
  // multi-part) reply lands. The old count+slice(baselineCount) scheme either
  // truncated the reply or false-timed-out here because it never re-derived which
  // turns were "new" from content - it trusted a stale count against a window that no
  // longer contains what it counted. Content-anchoring only needs the anchor + reply
  // in view, regardless of how many earlier turns are gone.
  it("R1: returns the FULL reply on a warm session whose baseline has scrolled off", async () => {
    const priorTurnsGone = [
      // None of the 5+ prior turns are present - simulates them having scrolled off a
      // long-running session's history. Only the anchor + the new reply remain visible.
      ECHO,
      "⏺ Part one of the synthesis: the table reviewed every proposal in turn.",
      "⏺ Part two of the synthesis: consensus formed around the warm-session design.",
      "────────────────────────────────",
      "❯ ",
      "────────────────────────────────",
    ].join("\n");
    const { io } = scriptedIo([priorTurnsGone, priorTurnsGone]);
    const text = await sendAndAwaitReply("roundtable", PROMPT, {
      pollIntervalMs: 1,
      settlePolls: 2,
      io,
    });
    expect(text).toBe(
      "Part one of the synthesis: the table reviewed every proposal in turn.\n" +
        "Part two of the synthesis: consensus formed around the warm-session design.",
    );
  });

  // R2: a tool-step lull (not busy, but the input box has not repainted) must not be
  // mistaken for settled completion - only isReady (prompt + frame + not busy) with no
  // pending native prompt counts.
  it("R2: does not return at a spurious idle-but-not-ready gap between tool steps", async () => {
    const { io } = scriptedIo([
      ECHO_BUSY,
      ECHO_IDLE_GAP, // not busy, but NOT ready (no repainted input box) - must not settle here
      ECHO_BUSY,
      ECHO_SETTLED,
      ECHO_SETTLED,
    ]);
    const text = await sendAndAwaitReply("roundtable", PROMPT, {
      pollIntervalMs: 1,
      settlePolls: 2,
      io,
    });
    expect(text).toBe("The table agreed to ship the warm session.");
  });

  // R3: a stale in-flight turn must not be mis-attributed as the reply, and the send
  // must not be queued behind a busy turn - wait for ready before baseline+send.
  it("R3: waits for the session to be ready before sending, and fails honestly if it never is", async () => {
    const waitForReady = vi.fn<WaitForReadyFn>(async () => false);
    const send = vi.fn<SendFn>(async () => true);
    const { io } = scriptedIo([ECHO_SETTLED], { waitForReady, send });
    await expect(
      sendAndAwaitReply("roundtable", PROMPT, { pollIntervalMs: 1, io }),
    ).rejects.toThrow(/not ready/i);
    expect(send).not.toHaveBeenCalled();
  });

  // R4: fail fast on a dead session instead of spinning to the full timeout deadline.
  it("R4: throws immediately when the session dies mid-poll, not after the full timeout", async () => {
    let aliveCalls = 0;
    const sessionAlive = vi.fn<SessionAliveFn>(async () => (aliveCalls++ === 0 ? true : false));
    const { io } = scriptedIo([ECHO_BUSY, ECHO_BUSY], { sessionAlive });
    await expect(
      sendAndAwaitReply("roundtable", PROMPT, { timeoutMs: 120_000, pollIntervalMs: 1, io }),
    ).rejects.toThrow(/session died/i);
  });

  // t-1b nonce-anchor fix: T3 (the Round Table Facilitator) prepends an IDENTICAL
  // FACILITATOR_SYSTEM prefix to every round's prompt, so a prefix-derived probe (the old
  // scheme) is the same string across rounds. In a warm multi-round session, "the LAST
  // you-turn matching the probe" could then match a PRIOR round's still-in-window prompt
  // during the brief echo gap before the current prompt paints, returning a STALE reply.
  // This fixture proves the fix: a prior round with the SAME prompt prefix (but a
  // different, already-resolved nonce+reply) sits earlier in the pane; the anchor must
  // land on the CURRENT call's unique nonce and return only the current round's reply.
  it("nonce anchor: never returns a prior round's reply even when the prompt prefix is identical", async () => {
    const SHARED_PREFIX_PROMPT =
      "FACILITATOR_SYSTEM: you convene the round table.\n\nsynthesize round 2 of 3";
    const flattened = SHARED_PREFIX_PROMPT.replace(/\r?\n/g, " ");
    const PRIOR_NONCE = "rt-prior111-stale"; // a fixed, already-resolved nonce from an earlier round
    const send = vi.fn<SendFn>(async () => true);
    const capture = vi.fn(async (_lines: number, _session: string) => {
      const lastSent = send.mock.calls.at(-1)?.[0] ?? "";
      const nonceMatch = lastSent.match(/^\[\[(rt-[a-z0-9]+-[a-z0-9]+)\]\]/);
      const currentNonce = nonceMatch ? nonceMatch[1] : "NO-NONCE-SENT-YET";
      return [
        // PRIOR round: identical prompt prefix, DIFFERENT nonce, already answered.
        `❯ [[${PRIOR_NONCE}]] ${flattened}`,
        "⏺ STALE reply from a prior round that shared this exact prompt prefix.",
        // CURRENT round: same prefix, but this call's own unique nonce.
        `❯ [[${currentNonce}]] ${flattened}`,
        "⏺ Fresh reply for the current round.",
        "────────────────────────────────",
        "❯ ",
        "────────────────────────────────",
      ].join("\n");
    });
    const sessionAlive = vi.fn<SessionAliveFn>(async () => true);
    const waitForReady = vi.fn<WaitForReadyFn>(async () => true);

    const text = await sendAndAwaitReply("roundtable", SHARED_PREFIX_PROMPT, {
      pollIntervalMs: 1,
      settlePolls: 2,
      io: { capture, send, sessionAlive, waitForReady },
    });

    expect(text).toBe("Fresh reply for the current round.");
    // the sent text carries a unique nonce distinct from the prior round's.
    const sentText = send.mock.calls[0][0];
    expect(sentText).toMatch(/^\[\[rt-[a-z0-9]+-[a-z0-9]+\]\] /);
    expect(sentText).not.toContain(PRIOR_NONCE);
  });

  // R5: this function must only drive a dedicated session, never the shared human atlas session.
  it("R5: refuses the shared atlas session", async () => {
    await expect(sendAndAwaitReply(SESSION, PROMPT)).rejects.toThrow(
      /refuses the shared atlas session/i,
    );
  });
});
