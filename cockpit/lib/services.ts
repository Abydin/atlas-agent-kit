import { execFileClean } from "@/lib/childEnv";

const run = execFileClean;

/** All atlas launchd agents. Held here so unloaded ones still appear (grey/stopped). */
export const CANONICAL = [
  "com.atlas.stt",
  "com.atlas.tts",
  "com.atlas.cockpit",
  "com.atlas.terminal",
  "com.atlas.morningbrief",
  "com.atlas.wakeword",
];

export type ServiceRow = {
  label: string;
  pid: number | null;
  status: number | null;
  running: boolean;
};

/** Human label used in Config's Services section, e.g. "com.atlas.stt" -> "stt". */
export function labelFor(label: string): string {
  return label.replace(/^com\.atlas\./, "");
}

/**
 * Every canonical atlas launchd agent, cross-referenced against `launchctl list`.
 * Agents not currently loaded still appear, with running: false - the store has
 * no "intentionally disabled" concept, so callers that need to distinguish that
 * must do so themselves (there is no signal for it today).
 */
export async function getServiceRows(): Promise<ServiceRow[]> {
  const loaded: Map<string, ServiceRow> = new Map();
  try {
    const { stdout } = await run("/bin/launchctl", ["list"], { timeout: 4000 });
    for (const line of stdout.split("\n")) {
      if (!line.includes("atlas")) continue;
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const [rawPid, rawStatus, label] = parts;
      const pid = rawPid === "-" ? null : parseInt(rawPid, 10);
      const status = rawStatus === "-" ? null : parseInt(rawStatus, 10);
      loaded.set(label, { label, pid, status, running: pid !== null });
    }
  } catch {
    // no atlas agents loaded - loaded stays empty
  }

  return CANONICAL.map(
    (label) => loaded.get(label) ?? { label, pid: null, status: null, running: false }
  );
}
