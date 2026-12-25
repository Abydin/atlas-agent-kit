import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { SLIDE_TYPES, isValidSlideType, type Annotation, type Slide, type SlideType } from "@/lib/projector/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Room-keyed projector store - the "wall screen" for the Round Table (and,
 * forward-compatibly, future per-agent rooms). One current slide per room plus
 * a capped history of what's been shown. Slides are snapshots taken at
 * projection time, not live subscriptions - see docs/projector-design.md §2.
 */

interface RoomState {
  current: Slide | null;
  history: Slide[];
}

interface ProjectorStore {
  rooms: Record<string, RoomState>;
}

const HISTORY_CAP = 12;
const EMPTY_ROOM: RoomState = { current: null, history: [] };

function readStore(): ProjectorStore {
  return readJsonStore<ProjectorStore>(paths.projectors, { rooms: {} });
}

function writeStore(store: ProjectorStore): void {
  writeJsonAtomic(paths.projectors, store);
}

function roomOf(store: ProjectorStore, room: string): RoomState {
  return store.rooms[room] ?? EMPTY_ROOM;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const room = searchParams.get("room");
  if (!room) {
    return Response.json({ error: "room required" }, { status: 400 });
  }
  try {
    return Response.json(roomOf(readStore(), room));
  } catch (err) {
    console.error("[api/projectors] GET failed:", err);
    return Response.json({ error: "projector store is corrupted" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let body: Partial<Slide> & { room?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.room || !body.type || !body.ref || !body.title || body.projectedBy === undefined) {
    return Response.json(
      { error: "room, type, ref, title, projectedBy required" },
      { status: 400 }
    );
  }
  if (!isValidSlideType(body.type as string)) {
    return Response.json({ error: `type must be one of ${SLIDE_TYPES.join(", ")}` }, { status: 400 });
  }
  try {
    const store = readStore();
    const room = roomOf(store, body.room);
    const slide: Slide = {
      id: `slide-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: body.type as SlideType,
      ref: body.ref,
      title: body.title,
      snapshot: body.snapshot ?? null,
      annotations: [],
      projectedBy: body.projectedBy,
      ts: Date.now(),
    };
    // Dedup by ref: re-projecting the same entity (a task id, a url) promotes
    // it instead of stacking duplicate history chips. Skip dedup for generic
    // refs ("inline" code, empty) where the ref does not identify a unique
    // artifact -- two different inline snippets are genuinely separate slides.
    const dupKey = slide.ref && slide.ref !== "inline" ? slide.ref : null;
    const priorHistory = dupKey
      ? room.history.filter((s) => s.ref !== dupKey)
      : room.history;
    const history = [slide, ...priorHistory].slice(0, HISTORY_CAP);
    store.rooms[body.room] = { current: slide, history };
    writeStore(store);
    return Response.json(store.rooms[body.room], { status: 201 });
  } catch (err) {
    console.error("[api/projectors] POST failed:", err);
    return Response.json({ error: "projector store is corrupted" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  let body: {
    room?: string;
    action?: "clear" | "select" | "annotate" | "clearAnnotations" | "reset";
    slideId?: string;
    annotation?: Annotation;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.room || !body.action) {
    return Response.json({ error: "room and action required" }, { status: 400 });
  }
  try {
    const store = readStore();
    const room = roomOf(store, body.room);

    if (body.action === "clear") {
      store.rooms[body.room] = { current: null, history: room.history };
      writeStore(store);
      return Response.json(store.rooms[body.room]);
    }

    // reset wipes the whole room -- current AND history. "clear" only takes down
    // the current slide but keeps the history strip; "reset" empties everything.
    if (body.action === "reset") {
      store.rooms[body.room] = { current: null, history: [] };
      writeStore(store);
      return Response.json(store.rooms[body.room]);
    }

    if (body.action === "select") {
      if (!body.slideId) {
        return Response.json({ error: "slideId required for select" }, { status: 400 });
      }
      const found = room.history.find((s) => s.id === body.slideId);
      if (!found) {
        return Response.json({ error: "slide not found in history" }, { status: 404 });
      }
      store.rooms[body.room] = { current: found, history: room.history };
      writeStore(store);
      return Response.json(store.rooms[body.room]);
    }

    if (body.action === "annotate" || body.action === "clearAnnotations") {
      if (!body.slideId) {
        return Response.json({ error: "slideId required" }, { status: 400 });
      }
      if (body.action === "annotate" && (!body.annotation || body.annotation.ephemeral)) {
        return Response.json({ error: "a non-ephemeral annotation is required" }, { status: 400 });
      }
      const apply = (s: Slide): Slide =>
        s.id !== body.slideId
          ? s
          : {
              ...s,
              annotations:
                body.action === "clearAnnotations" ? [] : [...(s.annotations ?? []), body.annotation!],
            };
      const next: RoomState = {
        current: room.current ? apply(room.current) : null,
        history: room.history.map(apply),
      };
      store.rooms[body.room] = next;
      writeStore(store);
      return Response.json(next);
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (err) {
    console.error("[api/projectors] PATCH failed:", err);
    return Response.json({ error: "projector store is corrupted" }, { status: 500 });
  }
}
