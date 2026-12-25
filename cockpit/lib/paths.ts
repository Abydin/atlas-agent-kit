import path from "node:path";

export const ATLAS_HOME =
  process.env.ATLAS_HOME || path.resolve(process.cwd(), "..");

export const CLAUDE_HOME =
  process.env.CLAUDE_HOME || path.join(process.env.HOME || "", ".claude");

export const paths = {
  pantheon: path.join(ATLAS_HOME, "agents", "PANTHEON.md"),
  rulings: path.join(ATLAS_HOME, "agents", "RULINGS.md"),
  flightRecorder: path.join(ATLAS_HOME, "logs", "flight_recorder.jsonl"),
  conversations: path.join(ATLAS_HOME, "logs", "conversations.jsonl"),
  dispatchLedger: path.join(ATLAS_HOME, "logs", "dispatch_ledger.jsonl"),
  agentResults: path.join(ATLAS_HOME, "logs", "agent_results"),
  brief: path.join(ATLAS_HOME, "logs", "morning_brief.log"),
  watchState: path.join(ATLAS_HOME, "logs", "watch_state.json"),
  projects: path.join(ATLAS_HOME, "data", "projects.json"),
  tasks: path.join(ATLAS_HOME, "data", "tasks.json"),
  milestones: path.join(ATLAS_HOME, "data", "about-milestones.json"),
  teams: path.join(ATLAS_HOME, "data", "teams.json"),
  runtime: path.join(ATLAS_HOME, "config", "runtime.json"),
  modelRouting: path.join(ATLAS_HOME, "config", "model-routing.json"),
  keysEnv: path.join(ATLAS_HOME, "config", "keys.env"),
  modelsCatalog: path.join(ATLAS_HOME, "data", "models-catalog.json"),
  openrouterCache: path.join(ATLAS_HOME, "data", "openrouter-catalog-cache.json"),
  agentRelationships: path.join(ATLAS_HOME, "agents", "relationships.json"),
  claudeProjects: path.join(CLAUDE_HOME, "projects"),
  roundtable: path.join(ATLAS_HOME, "data", "roundtable.json"),
  gaps: path.join(ATLAS_HOME, "data", "gaps.json"),
  approvals: path.join(ATLAS_HOME, "data", "approvals.json"),
  tasksArchive: path.join(ATLAS_HOME, "data", "tasks_archive.json"),
  machineHealth: path.join(ATLAS_HOME, "data", "machine_health.json"),
  projectors: path.join(ATLAS_HOME, "data", "projectors.json"),
  projectorAssets: path.join(ATLAS_HOME, "data", "projector-assets"),
  parkedDispatches: path.join(ATLAS_HOME, "logs", "parked_dispatches.json"),
  pauseResumeLog: path.join(ATLAS_HOME, "logs", "pause_resume.log"),
  reports: path.join(ATLAS_HOME, "data", "reports.jsonl"),
  blockedPrompts: path.join(ATLAS_HOME, "data", "blocked_prompts.json"),
  unblockPolicy: path.join(ATLAS_HOME, "config", "unblock_policy.json"),
  sessions: path.join(ATLAS_HOME, "data", "sessions.json"),
  // export-graph only reads knowledge.db + local $ATLAS_HOME JSON, never cloud-synced,
  // so plain system python3 is fine here (unlike the launchd update trigger,
  // which does read cloud-synced memory dirs and needs the TCC-granted venv python).
  atlasKnow: path.join(ATLAS_HOME, "scripts", "atlas_know.py"),
  atlasKnowPython: "/usr/bin/python3",
};
