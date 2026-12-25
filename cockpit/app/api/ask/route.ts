import fs from "node:fs";
import path from "node:path";
import { paths } from "@/lib/paths";
import {
  type Runtime,
  type ChatMessage,
  readRuntime,
  isClaudeCapped,
  callOpenRouterPython,
  callClaudeWithFailover,
} from "@/lib/model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ASK_SCRIPT = path.join(
  process.env.ATLAS_HOME || path.resolve(process.cwd(), ".."),
  "scripts",
  "atlas_ask.py",
);

/* ---------- task context assembly ------------------------------------------ */

interface Subtask {
  n?: number;
  desc?: string;
  agent?: string;
  done?: boolean;
}

interface Task {
  id: string;
  agent?: string;
  agentColor?: string;
  project?: string;
  desc?: string;
  col?: string;
  progress?: number;
  notes?: string;
  subtasks?: Subtask[];
  createdAt?: string;
  updatedAt?: string;
  priority?: string;
  tags?: string[];
  meta?: Record<string, unknown>;
  relatedTask?: string;
  [key: string]: unknown;
}

function assembleTaskContext(task: Task): string {
  const lines: string[] = [
    `Task ID: ${task.id}`,
    `Assigned agent: ${task.agent ?? "unknown"}`,
    `Project: ${task.project ?? "unknown"}`,
    `Status/column: ${task.col ?? "unknown"}`,
    `Progress: ${task.progress ?? 0}%`,
    `Description: ${task.desc ?? ""}`,
  ];

  if (task.priority) lines.push(`Priority: ${task.priority}`);
  if (task.notes?.trim()) lines.push(`Notes: ${task.notes}`);
  if (task.tags?.length) lines.push(`Tags: ${task.tags.join(", ")}`);
  if (task.relatedTask) lines.push(`Related task: ${task.relatedTask}`);
  if (task.createdAt) lines.push(`Created: ${task.createdAt}`);
  if (task.updatedAt) lines.push(`Updated: ${task.updatedAt}`);

  if (task.subtasks?.length) {
    lines.push("\nSubtasks:");
    for (const s of task.subtasks) {
      const status = s.done ? "[done]" : "[pending]";
      lines.push(`  ${s.n ?? "?"} ${status} (${s.agent ?? "?"}) ${s.desc ?? ""}`);
    }
  }

  if (task.meta && typeof task.meta === "object") {
    const meta = task.meta as Record<string, unknown>;
    const metaParts = Object.entries(meta)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`);
    if (metaParts.length) lines.push(`Meta: ${metaParts.join(", ")}`);
  }

  return lines.join("\n");
}

function buildSystemPrompt(grounding: string): string {
  return `You are Atlas, orchestrator and persistent assistant. A team member is asking you about a specific task. Answer concisely and directly from the task context below. No hedging, no padding. If the context doesn't contain enough information to answer fully, say so briefly.

TASK CONTEXT:
${grounding}`;
}

/* ---------- entity context builders ---------------------------------------- */

// v1: task only. Leave clear insertion points for future entity types.
function buildContext(entityType: string, entityId: string): { task: Task | null; grounding: string } | null {
  if (entityType !== "task") return null; // v2+: add project, agent, milestone, etc.

  let tasks: Task[] = [];
  try {
    const store = JSON.parse(fs.readFileSync(paths.tasks, "utf-8"));
    tasks = store.tasks ?? [];
  } catch {
    return null;
  }

  const task = tasks.find((t) => t.id === entityId) ?? null;
  if (!task) return null;

  return { task, grounding: assembleTaskContext(task) };
}

/* ---------- route ---------------------------------------------------------- */

export async function POST(req: Request) {
  let body: { entityType?: string; entityId?: string; question?: string; messages?: ChatMessage[] };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "bad-request" }, { status: 400 });
  }

  const { entityType = "task", entityId, question, messages } = body;

  if (!entityId) {
    return Response.json({ ok: false, error: "entityId required" }, { status: 400 });
  }

  // Accept either a bare `question` (single-turn) or a full `messages` array (multi-turn)
  const turns: ChatMessage[] = messages?.length
    ? messages
    : question?.trim()
      ? [{ role: "user", content: question.trim() }]
      : [];

  if (!turns.length) {
    return Response.json({ ok: false, error: "question or messages required" }, { status: 400 });
  }

  // Build grounding context
  const ctx = buildContext(entityType, entityId);
  if (!ctx) {
    if (entityType !== "task") {
      return Response.json(
        { ok: false, error: `entity type '${entityType}' not supported in v1` },
        { status: 400 },
      );
    }
    return Response.json(
      { ok: false, error: `task '${entityId}' not found` },
      { status: 404 },
    );
  }

  const systemPrompt = buildSystemPrompt(ctx.grounding);
  const rt: Runtime = readRuntime();
  const capped = isClaudeCapped(rt);

  let answer: string;
  let modelPath: string;

  let failedOver = false;
  try {
    if (capped) {
      // $0: OpenRouter :free via Python shim (self-loads keys.env)
      answer = await callOpenRouterPython(systemPrompt, turns, ASK_SCRIPT);
      modelPath = `openrouter-free (${rt.openrouter_model ?? "openai/gpt-oss-120b:free"})`;
    } else {
      // $0: claude CLI headless (Max subscription, stateless, no tmux pollution).
      // t-311: a live usage-wall hit mid-request (runtime.json hadn't caught up yet,
      // or hasn't been probed since) fails over to OpenRouter instead of a bare 502 -
      // see callClaudeWithFailover; any OTHER failure still surfaces as a real 502.
      const result = await callClaudeWithFailover(systemPrompt, turns, ASK_SCRIPT);
      answer = result.answer;
      modelPath = result.failedOver ? result.modelPath : "claude-headless (-p)";
      failedOver = result.failedOver;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `model call failed: ${msg}` }, { status: 502 });
  }

  return Response.json({
    ok: true,
    answer,
    modelPath,
    capped: capped || failedOver,
    entityType,
    entityId,
  });
}
