import { paths } from "@/lib/paths";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
};

export async function GET(_req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await params;
  const target = path.resolve(paths.projectorAssets, ...parts);
  if (!target.startsWith(path.resolve(paths.projectorAssets) + path.sep) || !existsSync(target))
    return new Response("not found", { status: 404 });
  const ext = path.extname(target).toLowerCase();
  return new Response(readFileSync(target), {
    headers: {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
