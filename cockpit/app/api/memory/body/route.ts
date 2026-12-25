import fs from "node:fs";
import { isUnderKnownMemoryRoot } from "@/lib/memoryRoots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * t-341 item 6: read-only "what does this memory currently say" lookup, so
 * ApprovalsView can render the TARGET's existing body next to a pending
 * UPDATE, not just the incoming diff. Reuses the same confinement
 * predicate apply_distill.py's apply_update enforces before a write
 * (lib/memoryRoots.ts mirrors apply_distill.py:58-65), so this endpoint
 * can't be used to read arbitrary files off the box either.
 *
 * Because apply_update APPENDS rather than replaces, the caller must render
 * this as "existing content, unchanged" plus "this block will be appended",
 * never a red/green replace-diff, which would misrepresent what actually
 * happens on approve.
 */
export async function GET(req: Request) {
  const targetPath = new URL(req.url).searchParams.get("path");
  if (!targetPath) {
    return Response.json({ ok: false, error: "path is required" }, { status: 400 });
  }
  if (!isUnderKnownMemoryRoot(targetPath)) {
    return Response.json({ ok: false, error: "path is outside every known memory root" }, { status: 403 });
  }
  try {
    const body = fs.readFileSync(targetPath, "utf-8");
    return Response.json({ ok: true, path: targetPath, body });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.code === "ENOENT") {
      return Response.json({ ok: false, error: "memory file not found" }, { status: 404 });
    }
    console.error("[api/memory/body] GET failed:", err);
    return Response.json({ ok: false, error: "failed to read memory file" }, { status: 500 });
  }
}
