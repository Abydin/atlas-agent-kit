"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EdgeKind, GraphData, GraphEdge, GraphNode, NodeType } from "@/lib/knowledgeGraph";
import type { GraphHandle, SimLink, SimNode } from "./ForceGraphCanvas";

const ForceGraphCanvas = dynamic(
  () => import("./ForceGraphCanvas").then((m) => m.ForceGraphCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="grid h-full place-items-center">
        <p className="readout text-[var(--muted)]">Booting force sim…</p>
      </div>
    ),
  },
);

// ─── constants (data contract - do not change) ────────────────────────────────

const NODE_COLOR: Record<NodeType, string> = {
  user: "#2dd4e8",
  feedback: "#fbbf24",
  project: "#34d399",
  reference: "#a78bfa",
  agent: "#E8590C",
  memory: "#94a3b8",
  unknown: "#7b8a9c",
};

const EDGE_COLOR: Record<EdgeKind, string> = {
  link: "rgba(120,150,180,0.28)",
  bonded: "rgba(251,191,36,0.55)",
  respects: "rgba(52,211,153,0.42)",
  tense: "rgba(251,113,133,0.45)",
  conflict: "rgba(239,68,68,0.60)",
  distant: "rgba(100,116,139,0.20)",
  bridge: "rgba(232,89,12,0.38)",
};

const EDGE_WIDTH: Record<EdgeKind, number> = {
  link: 0.6,
  bonded: 1.4,
  respects: 1,
  tense: 1,
  conflict: 1.6,
  distant: 0.5,
  bridge: 1,
};

const NODE_TYPES: NodeType[] = ["agent", "project", "feedback", "reference", "memory", "user", "unknown"];
const EDGE_KINDS: EdgeKind[] = ["link", "bonded", "respects", "tense", "conflict", "distant", "bridge"];

// ─── small presentational pieces ──────────────────────────────────────────────

function LegendSwatch({
  label,
  color,
  shape,
  active,
  onClick,
}: {
  label: string;
  color: string;
  shape: "dot" | "line";
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-full px-2 py-1 text-[0.6rem] capitalize transition-opacity"
      style={{ opacity: active ? 1 : 0.35 }}
      title={active ? `Hide ${label}` : `Show ${label}`}
    >
      {shape === "dot" ? (
        <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
      ) : (
        <span className="inline-block h-[2px] w-3.5 shrink-0" style={{ background: color }} />
      )}
      <span className="readout !text-[0.58rem] !tracking-normal text-[var(--muted)]">{label}</span>
    </button>
  );
}

function DetailPanel({
  node,
  linkedNodes,
  onClose,
  onJump,
}: {
  node: GraphNode;
  linkedNodes: { node: GraphNode; kind: EdgeKind }[];
  onClose: () => void;
  onJump: (id: string) => void;
}) {
  const color = NODE_COLOR[node.type];
  return (
    <div className="glass flex h-full flex-col gap-3 overflow-y-auto rounded-xl p-4" style={{ borderLeft: `3px solid ${color}` }}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-display text-sm font-semibold leading-snug" style={{ color }}>
            {node.label}
          </p>
          <p className="readout mt-0.5 !text-[0.5rem] !tracking-normal capitalize" style={{ color }}>
            {node.type} · {linkedNodes.length} link{linkedNodes.length === 1 ? "" : "s"}
          </p>
        </div>
        <button onClick={onClose} className="shrink-0 text-xs text-[var(--muted)] hover:text-[var(--text)]">
          ✕
        </button>
      </div>

      {node.description && <p className="text-xs leading-relaxed text-[var(--muted)]">{node.description}</p>}

      {node.preview && (
        <p className="border-t border-[var(--line)] pt-3 text-[0.65rem] leading-relaxed text-[var(--muted)]">
          {node.preview}
          {node.preview.length >= 300 ? "…" : ""}
        </p>
      )}

      {linkedNodes.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5 border-t border-[var(--line)] pt-3">
          <p className="readout !text-[0.5rem] !tracking-normal text-[var(--muted)]">Linked nodes</p>
          <div className="flex flex-col gap-1">
            {linkedNodes.map(({ node: ln, kind }) => (
              <button
                key={ln.id}
                onClick={() => onJump(ln.id)}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/[0.05]"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: NODE_COLOR[ln.type] }} />
                <span className="truncate text-xs text-[var(--text)]">{ln.label}</span>
                <span className="readout ml-auto shrink-0 !text-[0.48rem] !tracking-normal text-[var(--muted)]">{kind}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── main view ────────────────────────────────────────────────────────────────

export function KnowledgeGraphView() {
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState(false);
  const [activeTypes, setActiveTypes] = useState<Set<NodeType>>(new Set(NODE_TYPES));
  const [activeKinds, setActiveKinds] = useState<Set<EdgeKind>>(new Set(EDGE_KINDS));
  const [search, setSearch] = useState("");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dims, setDims] = useState({ w: 600, h: 500 });

  const graphRef = useRef<GraphHandle | null>(null);

  useEffect(() => {
    fetch("/api/knowledge/graph")
      .then((r) => r.json())
      .then((d: GraphData) => setData(d))
      .catch(() => setError(true));
  }, []);

  // Callback ref (not a plain useEffect(..., [])) - this component returns
  // an early "Loading…" placeholder while `data` is null, so the real
  // wrapper div doesn't exist yet on first mount. A `[]`-deps effect that
  // reads wrapRef.current at that point observes nothing and, since it
  // never re-runs, the ResizeObserver is never attached once the div
  // finally mounts - the canvas is stuck at the {w:600,h:500} fallback
  // forever. A callback ref fires exactly when the node attaches/detaches,
  // regardless of which render path produced it, so it's the right tool
  // here - that's the actual bug behind "canvas only using a small patch."
  const roRef = useRef<ResizeObserver | null>(null);
  const wrapRef = useCallback((el: HTMLDivElement | null) => {
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const e = entries[0].contentRect;
      setDims({ w: e.width || 600, h: e.height || 500 });
    });
    ro.observe(el);
    roRef.current = ro;
  }, []);

  // ── derived graph structure (stable across hover/selection renders) ──────
  const nodeById = useMemo(() => {
    const m = new Map<string, GraphNode>();
    if (data) for (const n of data.nodes) m.set(n.id, n);
    return m;
  }, [data]);

  const degree = useMemo(() => {
    const m = new Map<string, number>();
    if (data) {
      for (const e of data.edges) {
        m.set(e.source, (m.get(e.source) ?? 0) + 1);
        m.set(e.target, (m.get(e.target) ?? 0) + 1);
      }
    }
    return m;
  }, [data]);

  const adjacency = useMemo(() => {
    const m = new Map<string, { id: string; kind: EdgeKind }[]>();
    if (data) {
      for (const e of data.edges) {
        if (!m.has(e.source)) m.set(e.source, []);
        if (!m.has(e.target)) m.set(e.target, []);
        m.get(e.source)!.push({ id: e.target, kind: e.kind });
        m.get(e.target)!.push({ id: e.source, kind: e.kind });
      }
    }
    return m;
  }, [data]);

  // node objects passed to the sim are STABLE references (kept across
  // type/kind toggles is not required, but across hover/select renders it
  // matters - otherwise the physics would restart every hover).
  const simNodesRef = useRef<Map<string, SimNode>>(new Map());

  const { filteredNodes, filteredLinks } = useMemo(() => {
    if (!data) return { filteredNodes: [] as SimNode[], filteredLinks: [] as SimLink[] };
    const visibleIds = new Set(data.nodes.filter((n) => activeTypes.has(n.type)).map((n) => n.id));

    const nodes: SimNode[] = [];
    for (const n of data.nodes) {
      if (!visibleIds.has(n.id)) continue;
      let sn = simNodesRef.current.get(n.id);
      if (!sn) {
        sn = { ...n, degree: degree.get(n.id) ?? 0 };
        simNodesRef.current.set(n.id, sn);
      } else {
        sn.degree = degree.get(n.id) ?? 0;
      }
      nodes.push(sn);
    }

    const links: SimLink[] = [];
    for (const e of data.edges) {
      if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue;
      if (!activeKinds.has(e.kind)) continue;
      links.push({ source: e.source, target: e.target, kind: e.kind });
    }

    return { filteredNodes: nodes, filteredLinks: links };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, activeTypes, activeKinds, degree]);

  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return new Set<string>();
    return new Set(filteredNodes.filter((n) => n.label.toLowerCase().includes(q)).map((n) => n.id));
  }, [search, filteredNodes]);

  const hoverNeighborIds = useMemo(() => {
    if (!hoveredId) return null;
    const s = new Set<string>([hoveredId]);
    for (const { id } of adjacency.get(hoveredId) ?? []) s.add(id);
    return s;
  }, [hoveredId, adjacency]);

  const isDim = useCallback(
    (id: string) => {
      if (hoverNeighborIds) return !hoverNeighborIds.has(id);
      if (searchMatches.size > 0) return !searchMatches.has(id);
      return false;
    },
    [hoverNeighborIds, searchMatches],
  );

  const isLinkDim = useCallback(
    (l: SimLink) => {
      const s = typeof l.source === "string" ? l.source : l.source.id;
      const t = typeof l.target === "string" ? l.target : l.target.id;
      if (hoverNeighborIds) return !(hoverNeighborIds.has(s) && hoverNeighborIds.has(t));
      if (searchMatches.size > 0) return !(searchMatches.has(s) && searchMatches.has(t));
      return false;
    },
    [hoverNeighborIds, searchMatches],
  );

  const isFocused = useCallback((id: string) => id === selectedId, [selectedId]);

  const selectedNode = selectedId ? nodeById.get(selectedId) ?? null : null;
  const selectedLinked = useMemo(() => {
    if (!selectedNode) return [];
    return (adjacency.get(selectedNode.id) ?? [])
      .map(({ id, kind }) => ({ node: nodeById.get(id), kind }))
      .filter((x): x is { node: GraphNode; kind: EdgeKind } => !!x.node);
  }, [selectedNode, adjacency, nodeById]);

  const jumpTo = useCallback(
    (id: string) => {
      setSelectedId(id);
      const sn = simNodesRef.current.get(id);
      if (sn && sn.x != null && sn.y != null && graphRef.current) {
        graphRef.current.centerAt(sn.x, sn.y, 500);
        graphRef.current.zoom(3, 500);
      }
    },
    [],
  );

  const handleSearchSubmit = useCallback(() => {
    if (searchMatches.size === 0 || !graphRef.current) return;
    if (searchMatches.size === 1) {
      // zoomToFit on a single point has no extent to fit to and blows the
      // zoom out to its clamp - center + fixed zoom instead.
      const id = [...searchMatches][0];
      const sn = simNodesRef.current.get(id);
      if (sn?.x != null && sn.y != null) {
        graphRef.current.centerAt(sn.x, sn.y, 500);
        graphRef.current.zoom(3.5, 500);
      }
      return;
    }
    graphRef.current.zoomToFit(600, 60, (n) => searchMatches.has(String((n as SimNode).id)));
  }, [searchMatches]);

  const toggleType = (t: NodeType) => {
    setActiveTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  };
  const toggleKind = (k: EdgeKind) => {
    setActiveKinds((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  if (error) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <p className="text-sm text-[var(--muted)]">Could not load memory graph.</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <p className="readout text-[var(--muted)]">Loading knowledge graph…</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 p-6 pb-20">
      {/* header */}
      <div className="section-head">
        <h2 className="section-title">Knowledge Graph</h2>
        <span className="readout !tracking-normal text-[var(--accent)]">
          {filteredNodes.length}/{data.nodes.length} nodes · {filteredLinks.length}/{data.edges.length} edges
        </span>
        <span className="rule" />
      </div>

      {/* controls row: search + fit */}
      <div className="flex items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleSearchSubmit()}
          placeholder="Search nodes… (Enter to zoom)"
          className="glass w-64 max-w-full rounded-lg px-3 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--line-strong)] focus:outline-none"
        />
        <button
          onClick={() => graphRef.current?.zoomToFit(600, 40)}
          className="readout rounded-full border border-[var(--line)] px-3 py-1.5 !text-[0.6rem] text-[var(--muted)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--text)]"
        >
          Fit to view
        </button>
        {(activeTypes.size !== NODE_TYPES.length || activeKinds.size !== EDGE_KINDS.length) && (
          <button
            onClick={() => {
              setActiveTypes(new Set(NODE_TYPES));
              setActiveKinds(new Set(EDGE_KINDS));
            }}
            className="readout rounded-full px-3 py-1.5 !text-[0.6rem] text-[var(--accent)] hover:underline"
          >
            Reset filters
          </button>
        )}
      </div>

      {/* legend / type + kind toggles */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-0.5">
          {NODE_TYPES.map((t) => (
            <LegendSwatch
              key={t}
              label={t}
              color={NODE_COLOR[t]}
              shape="dot"
              active={activeTypes.has(t)}
              onClick={() => toggleType(t)}
            />
          ))}
        </div>
        <span className="hidden h-3 w-px bg-[var(--line)] sm:block" />
        <div className="flex flex-wrap items-center gap-0.5">
          {EDGE_KINDS.map((k) => (
            <LegendSwatch
              key={k}
              label={k}
              color={EDGE_COLOR[k]}
              shape="line"
              active={activeKinds.has(k)}
              onClick={() => toggleKind(k)}
            />
          ))}
        </div>
      </div>

      {/* graph + detail panel */}
      <div className="flex min-h-0 flex-1 gap-4">
        <div ref={wrapRef} className="glass relative min-h-0 flex-1 overflow-hidden rounded-[var(--radius-card)]">
          <ForceGraphCanvas
            ref={graphRef}
            width={dims.w}
            height={dims.h}
            nodes={filteredNodes}
            links={filteredLinks}
            nodeColor={(n) => NODE_COLOR[n.type]}
            linkColor={(l) => EDGE_COLOR[l.kind as EdgeKind] ?? EDGE_COLOR.link}
            linkWidth={(l) => EDGE_WIDTH[l.kind as EdgeKind] ?? EDGE_WIDTH.link}
            isDim={isDim}
            isLinkDim={isLinkDim}
            isFocused={isFocused}
            onNodeHover={(n) => setHoveredId(n ? String(n.id) : null)}
            onNodeClick={(n) => jumpTo(String(n.id))}
            onBackgroundClick={() => setSelectedId(null)}
          />
        </div>
        {selectedNode && (
          <div className="hidden w-72 shrink-0 lg:block">
            <DetailPanel
              node={selectedNode}
              linkedNodes={selectedLinked}
              onClose={() => setSelectedId(null)}
              onJump={jumpTo}
            />
          </div>
        )}
      </div>

      {/* mobile detail panel (below graph, since side-by-side needs width) */}
      {selectedNode && (
        <div className="lg:hidden">
          <DetailPanel
            node={selectedNode}
            linkedNodes={selectedLinked}
            onClose={() => setSelectedId(null)}
            onJump={jumpTo}
          />
        </div>
      )}
    </div>
  );
}
