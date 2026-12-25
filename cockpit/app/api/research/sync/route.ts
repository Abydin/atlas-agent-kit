import path from "node:path";
import { capturePane, isBusy, sessionAlive, sessionNameFor } from "@/lib/bridge";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ATLAS_HOME = process.env.ATLAS_HOME || path.resolve(process.cwd(), "..");
const LOG_PATH = path.join(ATLAS_HOME, "logs", "research.json");

interface Followup {
  id: string;
  question: string;
  answer?: string;
  timestamp: string;
  status: "pending" | "complete";
}
interface ResearchEntry {
  id: string;
  target: string;
  report: string;
  depth: string;
  format: string;
  timestamp: string;
  agent: string;
  feedback?: unknown;
  followups?: Followup[];
}
interface Store {
  entries: ResearchEntry[];
}

function readStore(): Store {
  return readJsonStore<Store>(LOG_PATH, { entries: [] });
}

// TUI chrome we never want bleeding into a captured answer.
const CHROME = [
  /Claude Code v/,
  /Using .*\/model/,
  /Opus 4\.8 \|/,
  /for agents$/,
  /cwd:/i,
  /esc to interrupt/i,
  /^\s*[╭╮╰╯│─]+\s*$/,
];
function isChrome(line: string): boolean {
  if (/[▐▛▜▝▘█▌▎]/.test(line)) return true;
  return CHROME.some((re) => re.test(line));
}

interface Block {
  ask: string; // user turn, all wrapped lines joined (carries "Question: <q>")
  reply: string; // the agent's reply that followed it, up to the next user turn
}

/**
 * Parse a captured agent pane into ask→reply blocks.
 * A `❯` user turn (plus its wrapped continuation lines) is the ask; every `⏺`
 * turn that follows, until the next `❯`, is the reply. Unlike lib/bridge's
 * parseTranscript (which keeps only the first line of a user turn), this joins the
 * whole user turn so a long "[Research followup] … | Question: <q>" survives -
 * that question text is what ties a pane reply back to the right followup record.
 */
function parseBlocks(pane: string): Block[] {
  const blocks: Block[] = [];
  let mode: "none" | "ask" | "reply" = "none";
  let ask: string[] = [];
  let reply: string[] = [];
  const flush = () => {
    if (ask.length) blocks.push({ ask: ask.join(" "), reply: reply.join("\n").trim() });
    ask = [];
    reply = [];
  };
  for (const raw of pane.split("\n")) {
    const t = raw.trim();
    if (t.startsWith("❯")) {
      flush(); // a new ask closes the previous ask→reply pair
      mode = "ask";
      const u = t.replace(/^❯\s*/, "").trim();
      if (u && !u.startsWith("/")) ask.push(u);
      else mode = "none"; // a slash-command / bare prompt is not a real ask
      continue;
    }
    if (t.startsWith("⏺")) {
      if (mode === "ask" || mode === "reply") {
        mode = "reply";
        reply.push(t.replace(/^⏺\s*/, "").trim());
      }
      continue;
    }
    if (!t || isChrome(t) || t.startsWith("✻") || t.startsWith("·")) continue;
    if (mode === "ask") ask.push(t);
    else if (mode === "reply") reply.push(t);
  }
  flush();
  return blocks.filter((b) => b.ask);
}

/**
 * The reply for one followup: the LAST ask block that carries both the entry's
 * topic and this followup's question, paired with the agent reply that followed it.
 * null until a non-empty reply has actually landed.
 */
function answerFor(blocks: Block[], target: string, question: string): string | null {
  const topic = target.slice(0, 30);
  const q = question.trim();
  let found: string | null = null;
  for (const b of blocks) {
    if (b.ask.includes(topic) && b.ask.includes(q) && b.reply) found = b.reply;
  }
  return found;
}

export async function POST() {
  let store: Store;
  try {
    store = readStore();
  } catch (err) {
    console.error("[api/research/sync] store read failed:", err);
    return Response.json({ error: "research store is corrupted" }, { status: 500 });
  }

  // agents that have at least one unanswered followup
  const agents = new Set<string>();
  for (const e of store.entries) {
    if ((e.followups ?? []).some((f) => !f.answer)) agents.add((e.agent ?? "hermes").toLowerCase());
  }
  if (agents.size === 0) return Response.json({ ok: true, changed: false });

  // capture each relevant agent's pane once
  const panes = new Map<string, Block[]>();
  for (const agent of agents) {
    const session = sessionNameFor(agent);
    if (!(await sessionAlive(session))) continue;
    const pane = await capturePane(500, session);
    if (isBusy(pane)) continue; // mid-generation - wait for it to settle
    panes.set(agent, parseBlocks(pane));
  }

  let changed = false;
  for (const e of store.entries) {
    const blocks = panes.get((e.agent ?? "hermes").toLowerCase());
    if (!blocks) continue;
    for (const fu of e.followups ?? []) {
      if (fu.answer) continue;
      const answer = answerFor(blocks, e.target, fu.question);
      if (!answer) continue;
      fu.answer = answer;
      fu.status = "complete";
      changed = true;
    }
  }

  if (changed) writeJsonAtomic(LOG_PATH, store);
  return Response.json({ ok: true, changed });
}
