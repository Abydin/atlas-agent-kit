import path from "node:path";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ATLAS_HOME = process.env.ATLAS_HOME || path.resolve(process.cwd(), "..");
const LOG_PATH = path.join(ATLAS_HOME, "logs", "research.json");

type Rating = "correct" | "partial" | "wrong";

interface Followup {
  id: string;
  question: string;
  answer?: string;
  timestamp: string;
  status: "pending" | "complete";
}

interface Feedback {
  rating: Rating;
  note?: string;
  timestamp: string;
}

export interface ResearchEntry {
  id: string;
  target: string;
  report: string;
  depth: string;
  format: string;
  timestamp: string;
  agent: string;
  feedback?: Feedback | null;
  followups?: Followup[];
}

interface Store {
  entries: ResearchEntry[];
}

function readStore(): Store {
  return readJsonStore<Store>(LOG_PATH, { entries: [] });
}

function writeStore(store: Store): void {
  writeJsonAtomic(LOG_PATH, store);
}

export async function GET() {
  try {
    return Response.json(readStore());
  } catch (err) {
    console.error("[api/research] store read failed:", err);
    return Response.json({ error: "research store is corrupted" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let body: Partial<ResearchEntry>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.target || !body.report) {
    return Response.json({ error: "target and report required" }, { status: 400 });
  }

  try {
    const store = readStore();
    const entry: ResearchEntry = {
      id: `r-${Date.now()}`,
      timestamp: new Date().toISOString(),
      agent: body.agent ?? "hermes",
      depth: body.depth ?? "Standard",
      format: body.format ?? "Full report",
      target: body.target,
      report: body.report,
      feedback: null,
      followups: [],
    };
    store.entries.unshift(entry); // newest first
    writeStore(store);
    return Response.json(entry, { status: 201 });
  } catch (err) {
    console.error("[api/research] POST failed:", err);
    return Response.json({ error: "research store is corrupted" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  let body: {
    id: string;
    feedback?: Feedback;
    followup?: { question: string; answer?: string };
    resolveFollowup?: { followupId: string; answer: string };
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.id) return Response.json({ error: "id required" }, { status: 400 });

  try {
    const store = readStore();
    const idx = store.entries.findIndex((e) => e.id === body.id);
    if (idx === -1) return Response.json({ error: "entry not found" }, { status: 404 });

    const entry = { ...store.entries[idx] };

    if (body.feedback) {
      entry.feedback = { ...body.feedback, timestamp: new Date().toISOString() };
    }

    if (body.followup) {
      if (!entry.followups) entry.followups = [];
      const fu: Followup = {
        id: `fu-${Date.now()}`,
        question: body.followup.question,
        answer: body.followup.answer,
        timestamp: new Date().toISOString(),
        status: body.followup.answer ? "complete" : "pending",
      };
      entry.followups.push(fu);
    }

    if (body.resolveFollowup) {
      const fu = (entry.followups ?? []).find(
        (f) => f.id === body.resolveFollowup!.followupId
      );
      if (fu) {
        fu.answer = body.resolveFollowup.answer;
        fu.status = "complete";
      }
    }

    store.entries[idx] = entry;
    writeStore(store);
    return Response.json(entry);
  } catch (err) {
    console.error("[api/research] PATCH failed:", err);
    return Response.json({ error: "research store is corrupted" }, { status: 500 });
  }
}
