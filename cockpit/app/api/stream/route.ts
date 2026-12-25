import { readFileSync, watch, statSync } from "node:fs";
import { paths } from "@/lib/paths";
import { normalizeLine, type FleetEvent } from "@/lib/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TAIL = 50; // replay the last N events on connect

function readAll(): FleetEvent[] {
  let raw = "";
  try {
    statSync(paths.flightRecorder);
    raw = readFileSync(paths.flightRecorder, "utf-8");
  } catch {
    return [];
  }
  const events: FleetEvent[] = [];
  for (const line of raw.split("\n")) {
    const e = normalizeLine(line);
    if (e) events.push(e);
  }
  return events;
}

export async function GET() {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (e: FleetEvent) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));

      const initial = readAll();
      let seen = initial.length;
      for (const e of initial.slice(-TAIL)) send(e);

      let watcher: ReturnType<typeof watch> | null = null;
      try {
        watcher = watch(paths.flightRecorder, () => {
          const now = readAll();
          // The recorder rewrites the file on each scan; as long as it only
          // grows, slice(seen) emits genuinely new tail events. If it shrinks
          // (full rescan with fewer lines, truncation), reset to avoid
          // negative/garbage slices and re-sync to the new length.
          if (now.length < seen) seen = now.length;
          for (const e of now.slice(seen)) send(e);
          seen = now.length;
        });
      } catch {
        // file may not exist yet; heartbeat keeps the connection open
      }

      const hb = setInterval(
        () => controller.enqueue(encoder.encode(": ping\n\n")),
        15000,
      );

      cleanup = () => {
        clearInterval(hb);
        watcher?.close();
      };
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
