import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import {
  ATLAS_PERMISSION_MODES,
  ATLAS_PERMISSION_MODE_KEY,
  readAtlasPermissionMode,
  isRelaxedPermissionMode,
} from "@/lib/permissionMode";
import { restartAtlasSession, sessionAlive, capturePane, isBusy, detectPrompt } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * t-267: the Atlas session's --permission-mode.
 *
 * GET  -> { mode, relaxed, alive, modes } - the CURRENT persisted mode (fail-safe
 *         "default" when runtime.json has no key), so the UI is never ambiguous
 *         about which gate Atlas is running behind.
 * POST -> { mode, force? } - validate STRICTLY against the known modes (unknown =
 *         400, never coerced). restartAtlasSession kills the atlas tmux session
 *         UNCONDITIONALLY (--permission-mode is a launch flag; no live toggle
 *         exists) - unlike closeSession's guarded kill for agent sessions, there was
 *         no busy/prompt check here, so a mode change mid-generation or over a
 *         pending permission prompt silently dropped the in-flight turn (t-278).
 *         Re-use the SAME isBusy/detectPrompt checks closeSession uses: if the
 *         atlas pane is busy or sitting at a pending prompt AND the caller hasn't
 *         passed `force: true`, refuse with 409 and persist NOTHING (persist-then-
 *         bail would drift the saved mode from the session actually running).
 *         `force: true` (an explicit, human-confirmed re-POST) or an idle pane
 *         proceeds exactly as before: persist, then kill + cold-respawn.
 *         bypassPermissions is only ever reachable by an explicit, exact POST of
 *         that string - nothing here defaults toward it.
 *
 * DoS note: like every other cockpit route, this is unauthenticated on localhost -
 * a local kill-loop against this endpoint is possible. Same known, accepted
 * surface as the rest of the app; not fixed here (t-278 scope is the busy-guard).
 */
export async function GET(): Promise<Response> {
  const mode = readAtlasPermissionMode();
  return Response.json({
    mode,
    relaxed: isRelaxedPermissionMode(mode),
    alive: await sessionAlive("atlas"),
    modes: ATLAS_PERMISSION_MODES,
  });
}

export async function POST(req: Request): Promise<Response> {
  let mode: unknown;
  let force: unknown;
  try {
    ({ mode, force } = await req.json());
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  if (typeof mode !== "string" || !(ATLAS_PERMISSION_MODES as ReadonlyArray<string>).includes(mode)) {
    return Response.json(
      { ok: false, error: `mode must be one of: ${ATLAS_PERMISSION_MODES.join(", ")}` },
      { status: 400 },
    );
  }

  // t-278 busy-guard: check BEFORE persisting/restarting - see restartAtlasSession
  // in bridge.ts for why the kill below is unconditional and needs this gate.
  if (force !== true) {
    const pane = await capturePane(40).catch(() => "");
    if (isBusy(pane) || detectPrompt(pane)) {
      return Response.json(
        { ok: false, busy: true, needsConfirm: true, reason: "Atlas is mid-task; switching modes will interrupt it" },
        { status: 409 },
      );
    }
  }

  try {
    // Persist FIRST - restartAtlasSession's respawn reads the mode back from
    // runtime.json, so the write must land before the kill.
    const current = readJsonStore<Record<string, unknown>>(paths.runtime, {});
    writeJsonAtomic(paths.runtime, { ...current, [ATLAS_PERMISSION_MODE_KEY]: mode });
  } catch (err) {
    console.error("[api/atlas/permission-mode] persist failed:", err);
    return Response.json({ ok: false, error: "failed to persist mode" }, { status: 500 });
  }

  try {
    const { killed } = await restartAtlasSession();
    return Response.json({ ok: true, mode, relaxed: isRelaxedPermissionMode(mode), restarted: killed });
  } catch (err) {
    // Mode is persisted; the next ensureSession picks it up even if this respawn
    // failed - surface that honestly instead of a bare 500.
    console.error("[api/atlas/permission-mode] respawn failed:", err);
    return Response.json({
      ok: true,
      mode,
      relaxed: isRelaxedPermissionMode(mode),
      restarted: false,
      warning: "mode saved, but the Atlas session did not respawn; it will start in the new mode on next use",
    });
  }
}
