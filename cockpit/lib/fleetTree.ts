// t-312: the dispatch-tree derive logic now lives in lib/agentActivity.ts (presence +
// completion + status enrichment, joined from sidecars/transcripts/ledger). This file
// stays as the stable import surface for the route + component so neither had to change
// its import path - it just re-exports the richer types/values.
export {
  buildAgentActivity as buildFleetTree,
  scanTranscript,
  type AgentActivity,
  type Subagent,
  type FleetTree,
} from "@/lib/agentActivity";
