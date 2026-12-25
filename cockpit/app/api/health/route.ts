import { readFileSync } from "node:fs";
import { join } from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Identity-aware health endpoint (Phase 0, t-126).
//
// This route does NOT decide "healthy" - it only EXPOSES identity:
//   - bootId : the per-boot nonce exported by scripts/start-cockpit.sh
//              (COCKPIT_BOOT_ID=$(uuidgen)) before it execs the server.
//   - buildId: the Next build id, read from .next/BUILD_ID at request time.
//
// The watchdog (scripts/reconcile_loops.py) compares the served bootId
// against logs/cockpit_boot_id (written by the same wrapper). A squatter or
// stale instance can answer 200 but cannot carry the launchd-managed nonce,
// so the served-nonce == file-nonce equality IS the identity check.
export async function GET() {
  const bootId = process.env.COCKPIT_BOOT_ID ?? null;

  let buildId: string | null = null;
  try {
    buildId = readFileSync(join(process.cwd(), ".next", "BUILD_ID"), "utf-8").trim();
  } catch {
    buildId = null;
  }

  return Response.json({
    ok: true,
    bootId,
    buildId,
    pid: process.pid,
    ts: new Date().toISOString(),
    // Real Node process uptime in seconds (g-002) - replaces the old browser
    // page-session-age stat, which reset on every refresh and wasn't actually
    // Atlas/cockpit uptime at all.
    uptimeSeconds: process.uptime(),
  });
}
