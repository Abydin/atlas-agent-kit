"use client";

/**
 * ForceGraphCanvas.tsx
 *
 * Thin client-only wrapper around react-force-graph-2d. Kept in its own
 * file so the parent can `next/dynamic({ ssr: false })` it - the canvas
 * force-sim touches `window`/`document` at import time and breaks SSR.
 *
 * All graph "meaning" (colors, sizing, filtering, highlight logic) is
 * computed in KnowledgeGraphView and passed in as plain data + accessor
 * callbacks; this file only owns the canvas painting + forwarding refs.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import ForceGraph2D, { type ForceGraphMethods, type NodeObject, type LinkObject } from "react-force-graph-2d";
import type { GraphNode } from "@/lib/knowledgeGraph";

export interface SimNode extends GraphNode {
  degree: number;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number;
  fy?: number;
}

export interface SimLink {
  source: string | SimNode;
  target: string | SimNode;
  kind: string;
}

export type GraphHandle = ForceGraphMethods<NodeObject<SimNode>, LinkObject<SimNode, SimLink>>;

const LABEL_ZOOM_THRESHOLD = 2.2;

export const ForceGraphCanvas = forwardRef<
  GraphHandle,
  {
    width: number;
    height: number;
    nodes: SimNode[];
    links: SimLink[];
    nodeColor: (n: SimNode) => string;
    linkColor: (l: SimLink) => string;
    linkWidth: (l: SimLink) => number;
    isDim: (id: string) => boolean;
    isLinkDim: (l: SimLink) => boolean;
    isFocused: (id: string) => boolean;
    onNodeHover: (n: SimNode | null) => void;
    onNodeClick: (n: SimNode) => void;
    onBackgroundClick: () => void;
  }
>(function ForceGraphCanvas(
  {
    width,
    height,
    nodes,
    links,
    nodeColor,
    linkColor,
    linkWidth,
    isDim,
    isLinkDim,
    isFocused,
    onNodeHover,
    onNodeClick,
    onBackgroundClick,
  },
  ref,
) {
  const graphData = useMemo(() => ({ nodes, links }), [nodes, links]);
  const innerRef = useRef<GraphHandle | undefined>(undefined);
  useImperativeHandle(ref, () => innerRef.current as GraphHandle, []);

  // Mirror of the currently-hovered node id, kept in a ref (not state) so
  // the background-click handler below can read it synchronously.
  const hoveredIdRef = useRef<string | null>(null);
  const handleHover = useCallback(
    (n: SimNode | null) => {
      hoveredIdRef.current = n ? String(n.id) : null;
      onNodeHover(n);
    },
    [onNodeHover],
  );

  // Spread the sim out - defaults are far too tight for 165 nodes at this
  // density; a stronger negative charge + longer link distance gives the
  // "graphify" open, breathable layout instead of a tight hairball. Charge
  // scales mildly with node count so a filtered-down subset doesn't fly
  // apart while the full 165-node graph still gets a wide spread. Re-runs
  // whenever the node set size changes (filter toggles), not on every tick.
  useEffect(() => {
    const g = innerRef.current;
    if (!g) return;
    const n = nodes.length || 1;
    const chargeStrength = -Math.max(140, Math.min(260, 100 + n * 0.85));
    // distanceMax kept bounded - an unbounded/very large max lets
    // low-degree outlier nodes (weak link pull, nothing else holding them)
    // get flung far past the viewport, which forces zoomToFit to zoom out
    // so far the main cluster shrinks to a speck. Capping repulsion range
    // plus a moderate center pull keeps everything within one framed mass.
    g.d3Force("charge")?.strength(chargeStrength).distanceMax(650);
    g.d3Force("link")?.distance(75).strength(0.85);

    // The stock "center" force is isotropic (pulls x/y toward origin
    // equally), so the sim always settles into a circle - on a landscape
    // canvas that leaves the left/right thirds empty even after
    // zoomToFit, since the fit is bounded by the shorter (height) axis.
    // Swap it for an aspect-aware pull so the settled shape stretches
    // toward the canvas's own proportions instead.
    const aspect = width > 0 && height > 0 ? width / height : 1;
    const kx = 0.045 / Math.max(1, aspect);
    const ky = 0.045 * Math.max(1, aspect);
    const aspectCenterForce = (alpha: number) => {
      for (const node of nodes) {
        if (node.x != null) node.vx = (node.vx ?? 0) - node.x * kx * alpha;
        if (node.y != null) node.vy = (node.vy ?? 0) - node.y * ky * alpha;
      }
    };
    g.d3Force("center", aspectCenterForce as unknown as never);
    g.d3ReheatSimulation();
  }, [nodes, width, height]);

  // Auto fit-to-view once the sim settles on initial load / data change -
  // the user shouldn't have to click "Fit to view" just to see the graph.
  // Guarded by a ref (not state) so it fires exactly once per node-set
  // change and doesn't fight a manual zoom/pan mid-simulation.
  //
  // We trigger this two ways: react-force-graph-2d's onEngineStop callback
  // (the "correct" hook) AND a timer fallback pinned just past cooldownTime.
  // In testing, onEngineStop did not reliably fire with autoPauseRedraw
  // false on this dataset size - the timer guarantees the fit still happens
  // even if the engine-stop event never lands; the ref guard means whichever
  // fires first wins and the other becomes a no-op.
  const hasAutoFitRef = useRef(false);
  const doAutoFit = useCallback(() => {
    if (hasAutoFitRef.current) return;
    hasAutoFitRef.current = true;
    innerRef.current?.zoomToFit(400, 50);
  }, []);
  useEffect(() => {
    hasAutoFitRef.current = false;
    const t = setTimeout(doAutoFit, 8300);
    return () => clearTimeout(t);
  }, [nodes, doAutoFit]);

  const paintNode = useCallback(
    (node: NodeObject<SimNode>, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const n = node as SimNode;
      if (n.x == null || n.y == null) return;
      const r = 3.5 + Math.min(n.degree, 24) * 0.55;
      const dim = isDim(n.id);
      const focused = isFocused(n.id);
      const color = nodeColor(n);

      ctx.save();
      ctx.globalAlpha = dim ? 0.16 : 1;

      if (focused) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 5, 0, 2 * Math.PI);
        ctx.strokeStyle = color;
        ctx.globalAlpha = dim ? 0.16 : 0.55;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = dim ? 0.16 : 1;
      }

      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();

      // Subtle inner ring for readability against the color fill
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = "rgba(7,11,17,0.55)";
      ctx.stroke();

      // Labels: always for focused, on hover-neighbourhood (not dim), or once zoomed in enough
      const showLabel = focused || (!dim && (globalScale > LABEL_ZOOM_THRESHOLD || r > 8));
      if (showLabel) {
        const fontSize = Math.max(10, 11 / globalScale) * (globalScale > LABEL_ZOOM_THRESHOLD ? 1 : globalScale / LABEL_ZOOM_THRESHOLD);
        ctx.font = `${focused ? 600 : 500} ${fontSize}px "Chakra Petch", ui-sans-serif, system-ui`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const label = n.label.length > 28 ? `${n.label.slice(0, 27)}…` : n.label;
        const ty = n.y + r + 3;
        // faint backing plate so labels stay legible over lines/nodes
        const metrics = ctx.measureText(label);
        ctx.fillStyle = "rgba(7,11,17,0.72)";
        ctx.fillRect(n.x - metrics.width / 2 - 3, ty - 1, metrics.width + 6, fontSize + 3);
        ctx.fillStyle = focused ? "#eef4fa" : "rgba(223,231,239,0.88)";
        ctx.fillText(label, n.x, ty);
      }
      ctx.restore();
    },
    [nodeColor, isDim, isFocused],
  );

  const paintPointerArea = useCallback(
    (node: NodeObject<SimNode>, color: string, ctx: CanvasRenderingContext2D) => {
      const n = node as SimNode;
      if (n.x == null || n.y == null) return;
      const r = 3.5 + Math.min(n.degree, 24) * 0.55;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    },
    [],
  );

  return (
    // Deliberately NOT passing `onBackgroundClick` into ForceGraph2D itself:
    // force-graph has a quirk where, once onBackgroundClick is set, ANY
    // pointermove while the button is down (even the sub-pixel jitter a
    // trackpad/synthetic click produces) gets misread as a drag-pan and
    // swallows the click entirely - for BOTH background and node clicks,
    // since they share the same pointerup gate. Handling the
    // "clicked empty space" case ourselves at the DOM level sidesteps it.
    <div
      onClick={() => {
        if (!hoveredIdRef.current) onBackgroundClick();
      }}
      style={{ width, height }}
    >
    <ForceGraph2D<SimNode, SimLink>
      ref={innerRef}
      width={width}
      height={height}
      graphData={graphData}
      backgroundColor="rgba(0,0,0,0)"
      // The sim settles and stops ticking after cooldownTime - but our
      // hover/dim/focus/drag interactions need the canvas (and its
      // pointer-hit shadow canvas) to keep repainting after that, or
      // clicks silently hit stale node positions and highlight state
      // visually freezes. Small CPU cost at 165 nodes; worth it for
      // correct interaction.
      autoPauseRedraw={false}
      nodeRelSize={1}
      nodeLabel={() => ""}
      nodeCanvasObject={paintNode}
      nodePointerAreaPaint={paintPointerArea}
      linkColor={(l) => (isLinkDim(l as SimLink) ? "rgba(90,105,125,0.06)" : linkColor(l as SimLink))}
      linkWidth={(l) => linkWidth(l as SimLink)}
      linkDirectionalParticles={0}
      linkCurvature={0.06}
      cooldownTime={8000}
      d3AlphaDecay={0.02}
      d3VelocityDecay={0.35}
      onEngineStop={doAutoFit}
      onNodeHover={(n) => handleHover((n as SimNode) ?? null)}
      onNodeClick={(n) => onNodeClick(n as SimNode)}
      onNodeDragEnd={(n) => {
        const node = n as SimNode;
        node.fx = node.x;
        node.fy = node.y;
      }}
      enableNodeDrag
      enableZoomInteraction
      enablePanInteraction
    />
    </div>
  );
});
