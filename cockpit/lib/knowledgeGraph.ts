/**
 * knowledgeGraph.ts
 *
 * Type definitions only (Slice 2). The full-directory-scan builder that used
 * to live here (parsing every memory dir's markdown on every request) is
 * retired: knowledge.db (built + kept fresh by scripts/atlas_know.py) is now
 * the single owner of this data, and the API route at
 * app/api/knowledge/graph/route.ts is a thin reader that shells out to
 * `atlas-know export-graph --json` for this exact {nodes, edges} shape.
 * These types are the data contract both sides agree on; keep them in sync
 * with atlas_know.py's cmd_export_graph if either side changes.
 */

export type NodeType =
  | "user"
  | "feedback"
  | "project"
  | "reference"
  | "agent"
  | "memory"
  | "unknown";

export interface GraphNode {
  id: string;
  label: string;
  type: NodeType;
  description: string;
  preview: string;
}

export type EdgeKind = "link" | "bonded" | "respects" | "tense" | "conflict" | "distant" | "bridge";

export interface GraphEdge {
  source: string;
  target: string;
  kind: EdgeKind;
  /** Optional: set when atlas-know's own divergence pass could not resolve
   * this edge's target. Informational only, never used to hide the edge. */
  divergence?: number;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}
