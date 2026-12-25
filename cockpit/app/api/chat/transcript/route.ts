import {
  capturePane,
  detectPrompt,
  parseTranscript,
  parseContextPct,
  isBusy,
  isClearedPane,
  sessionAlive,
  sessionNameFor,
} from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const agent = new URL(req.url).searchParams.get("agent");
  const session = sessionNameFor(agent);
  if (!(await sessionAlive(session))) {
    return Response.json({
      alive: false,
      busy: false,
      messages: [],
      approvalPrompt: null,
      contextPct: null,
    });
  }
  const pane = await capturePane(500, session);
  // t-265: detect a LIVE native permission prompt so the chat UI can render inline
  // Approve/Deny buttons instead of hanging (typing "1. Yes" would go out as a chat
  // message, not a menu keypress). Scan only the pane tail - a scrolled-up, already
  // answered prompt in the 500-line history must never re-arm the buttons.
  const tail = pane.trimEnd().split("\n").slice(-40).join("\n");
  const messages = parseTranscript(pane);
  // t-290: an empty parse is ambiguous - parseTranscript also returns [] for a
  // transient mid-generation redraw or a not-yet-painted mode-change respawn.
  // Only call it a genuine clear when the pane has actually settled empty
  // (isClearedPane) AND there really are zero turns, so CommandSpine's t-267
  // hold-prev guard can tell a real /clear apart from those transients.
  const cleared = messages.length === 0 && isClearedPane(pane);
  return Response.json({
    alive: true,
    busy: isBusy(pane),
    messages,
    cleared,
    approvalPrompt: detectPrompt(tail),
    // t-289: surface the TUI status line's "Context: N% used" so the cockpit
    // chat panel shows context-window usage instead of it being invisible
    // chrome that parseTranscript strips. null when a fresh/cleared session
    // hasn't printed the segment yet (see parseContextPct).
    contextPct: parseContextPct(pane),
  });
}
