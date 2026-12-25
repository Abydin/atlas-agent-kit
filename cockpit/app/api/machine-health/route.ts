import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Machine health endpoint - Phase 1 (OBSERVE only, no gate).
//
// GET reads data/machine_health.json (written by scripts/machine_probe.py).
// Adds a computed top-level `stale` boolean: true when updatedAt is older
// than MACHINE_STALE_SECONDS (default 180s - 3 missed 60s probes).
//
// File absent / unreadable → returns empty shell with stale:true.
// Cockpit is read-only; Python is the sole writer of this file.

const STALE_SECONDS = parseInt(
  process.env.MACHINE_STALE_SECONDS ?? "180",
  10,
);

export async function GET() {
  try {
    const raw = readFileSync(paths.machineHealth, "utf-8");
    const data = JSON.parse(raw) as {
      updatedAt?: string | null;
      hosts?: Record<string, unknown>;
      history?: unknown[];
    };

    const updatedAt = data.updatedAt ?? null;
    let stale = true;
    if (updatedAt) {
      const ageMs = Date.now() - new Date(updatedAt).getTime();
      stale = ageMs / 1000 > STALE_SECONDS;
    }

    return Response.json({ ...data, stale });
  } catch {
    // File absent (first run) or parse error - return empty shell.
    return Response.json({
      stale: true,
      updatedAt: null,
      hosts: {},
      history: [],
    });
  }
}
