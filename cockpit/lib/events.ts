export type RecorderKind = "you" | "atlas" | "tool";

export type FleetEvent = {
  ts: string;
  session: string;
  kind: RecorderKind;
  tool: string;
  summary: string;
  /** true when the tool event is an agent dispatch (Agent/Task) */
  isDispatch: boolean;
};

const DISPATCH_TOOLS = new Set(["Agent", "Task"]);

/** Parse one flight_recorder.jsonl line into a FleetEvent, or null if corrupt. */
export function normalizeLine(line: string): FleetEvent | null {
  const t = line.trim();
  if (!t) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(t);
  } catch {
    return null;
  }
  const kind = d.kind as RecorderKind;
  if (kind !== "you" && kind !== "atlas" && kind !== "tool") return null;
  const tool = typeof d.tool === "string" ? d.tool : "";
  return {
    ts: typeof d.ts === "string" ? d.ts : "",
    session: typeof d.session === "string" ? d.session : "",
    kind,
    tool,
    summary: typeof d.summary === "string" ? d.summary : "",
    isDispatch: kind === "tool" && DISPATCH_TOOLS.has(tool),
  };
}
