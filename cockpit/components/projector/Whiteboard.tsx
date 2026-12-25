"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Annotation, Slide } from "@/lib/projector/types";
import { toNorm, toPixel, type Box } from "@/lib/projector/annotate";
import { resolveLineBox } from "@/lib/projector/resolveAnchor";
import { WhiteboardToolbar, type WhiteboardTool } from "@/components/projector/WhiteboardToolbar";

const LASER_FADE_MS = 1500;
const AUTHOR = "owner";

function makeId() {
  return `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** SVG path `d` for a freehand point list, using pixel coordinates. */
function pathFor(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  const [head, ...rest] = points;
  return `M${head.x},${head.y} ` + rest.map((p) => `L${p.x},${p.y}`).join(" ");
}

interface LaserTrace {
  id: string;
  x: number;
  y: number;
  bornAt: number;
}

/* ---- rendering a single persisted/optimistic stroke ------------------- */

function StrokeShape({ annotation, box }: { annotation: Annotation; box: Box }) {
  const color = annotation.color || "var(--text)";
  switch (annotation.tool) {
    case "pen": {
      const pts = (annotation.points ?? []).map((p) => toPixel(box, p));
      return <path d={pathFor(pts)} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" opacity={0.92} />;
    }
    case "highlight": {
      if (annotation.rect) {
        const p1 = toPixel(box, [annotation.rect.x, annotation.rect.y]);
        const p2 = toPixel(box, [annotation.rect.x + annotation.rect.w, annotation.rect.y + annotation.rect.h]);
        return <rect x={Math.min(p1.x, p2.x)} y={Math.min(p1.y, p2.y)} width={Math.abs(p2.x - p1.x)} height={Math.abs(p2.y - p1.y)} fill={color} opacity={0.28} rx={3} />;
      }
      const pts = (annotation.points ?? []).map((p) => toPixel(box, p));
      return <path d={pathFor(pts)} fill="none" stroke={color} strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" opacity={0.32} />;
    }
    case "arrow": {
      if (!annotation.from || !annotation.to) return null;
      const from = toPixel(box, annotation.from);
      const to = toPixel(box, annotation.to);
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const headLen = 9;
      const wing = 0.5;
      const p1 = { x: to.x - headLen * Math.cos(angle - wing), y: to.y - headLen * Math.sin(angle - wing) };
      const p2 = { x: to.x - headLen * Math.cos(angle + wing), y: to.y - headLen * Math.sin(angle + wing) };
      return (
        <g stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={0.92}>
          <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
          <path d={`M${to.x},${to.y} L${p1.x},${p1.y} M${to.x},${to.y} L${p2.x},${p2.y}`} />
        </g>
      );
    }
    case "rect": {
      if (!annotation.rect) return null;
      const p1 = toPixel(box, [annotation.rect.x, annotation.rect.y]);
      const p2 = toPixel(box, [annotation.rect.x + annotation.rect.w, annotation.rect.y + annotation.rect.h]);
      return (
        <rect
          x={Math.min(p1.x, p2.x)} y={Math.min(p1.y, p2.y)}
          width={Math.abs(p2.x - p1.x)} height={Math.abs(p2.y - p1.y)}
          fill="none" stroke={color} strokeWidth={2} rx={2} opacity={0.92}
        />
      );
    }
    case "ellipse": {
      if (!annotation.rect) return null;
      const p1 = toPixel(box, [annotation.rect.x, annotation.rect.y]);
      const p2 = toPixel(box, [annotation.rect.x + annotation.rect.w, annotation.rect.y + annotation.rect.h]);
      const cx = (p1.x + p2.x) / 2;
      const cy = (p1.y + p2.y) / 2;
      return <ellipse cx={cx} cy={cy} rx={Math.abs(p2.x - p1.x) / 2} ry={Math.abs(p2.y - p1.y) / 2} fill="none" stroke={color} strokeWidth={2} opacity={0.92} />;
    }
    case "text": {
      if (!annotation.at || !annotation.text) return null;
      const p = toPixel(box, annotation.at);
      return (
        <text x={p.x} y={p.y} fill={color} fontSize={12} fontFamily="var(--font-mono, monospace)" style={{ paintOrder: "stroke", stroke: "var(--bg, #0b0f14)", strokeWidth: 3 }}>
          {annotation.text}
        </text>
      );
    }
    default:
      return null;
  }
}

/* ---- agent annotations anchored to a source line (not a drawn point) ----- */

/** Reshapes a line-anchored annotation's tool geometry to hug a resolved
 * pixel box, converting through normalized coords for consistency with
 * pointer-drawn strokes. */
function shapeAroundBox(annotation: Annotation, resolved: { x: number; y: number; w: number; h: number }, box: Box): Annotation {
  if (annotation.tool === "rect" || annotation.tool === "ellipse") {
    const pad = 4;
    const x = resolved.x - pad;
    const y = resolved.y - pad;
    const [nx, ny] = toNorm(box, { x, y });
    return { ...annotation, rect: { x: nx, y: ny, w: (resolved.w + pad * 2) / (box.width || 1), h: (resolved.h + pad * 2) / (box.height || 1) } };
  }
  // arrow (and any other tool): point in from up-left toward the line's left edge
  const to = toNorm(box, { x: resolved.x, y: resolved.y + resolved.h / 2 });
  const from = toNorm(box, { x: Math.max(0, resolved.x - 60), y: Math.max(0, resolved.y - 30) });
  return { ...annotation, tool: "arrow", from, to };
}

/** An agent annotation whose `anchor` names a source line rather than carrying
 * its own drawn geometry. Resolves the line to a box on every render (cheap
 * DOM query) so it stays glued to the code as the panel resizes or the
 * slide's shiki markup mounts; falls back to a pinned corner callout when
 * the line can't be found (slide not code, or the line no longer exists). */
function LineAnchoredMark({
  annotation,
  line,
  slideBodyEl,
  box,
  calloutIndex,
}: {
  annotation: Annotation;
  line: number;
  slideBodyEl: HTMLElement | null;
  box: Box;
  calloutIndex: number;
}) {
  const resolved = slideBodyEl ? resolveLineBox(slideBodyEl, line) : null;
  if (!resolved) {
    const color = annotation.color || "var(--text)";
    const label = annotation.text || "agent pointed here";
    const y = 10 + calloutIndex * 26;
    return (
      <g opacity={0.92}>
        <rect x={8} y={y} width={Math.min(240, 16 + label.length * 6.4)} height={20} rx={4} fill="var(--bg, #0b0f14)" stroke={color} strokeWidth={1} />
        <text x={16} y={y + 14} fill={color} fontSize={11} fontFamily="var(--font-mono, monospace)">{label}</text>
      </g>
    );
  }
  return <StrokeShape annotation={shapeAroundBox(annotation, resolved, box)} box={box} />;
}

/* ---- the overlay -------------------------------------------------------- */

export function Whiteboard({
  slide,
  roomId,
  authorColor,
  slideBodyRef,
}: {
  slide: Slide;
  roomId: string;
  authorColor: string;
  /** Ref to the DOM node that hosts the rendered slide (e.g. shiki's
   * `.line`-spans for code/diff slides), so line-anchored agent annotations
   * can be resolved to a pixel box. Optional: without it, line anchors fall
   * back to the corner callout for every annotation. */
  slideBodyRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box>({ width: 0, height: 0 });
  const [tool, setTool] = useState<WhiteboardTool | null>(null);
  const [localAnnotations, setLocalAnnotations] = useState<Annotation[]>([]);
  const [drawing, setDrawing] = useState<{ points: [number, number][]; from?: [number, number] } | null>(null);
  const [dragTo, setDragTo] = useState<[number, number] | null>(null);
  const [laser, setLaser] = useState<LaserTrace[]>([]);

  // Reset optimistic overlay whenever the underlying slide (or its persisted
  // marks) changes so we don't show stale/duplicated strokes.
  useEffect(() => {
    setLocalAnnotations([]);
  }, [slide.id, slide.annotations]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // Also watch the slide body: its size changes when shiki's async markup
    // mounts (empty -> full code), which is when line-anchored agent marks
    // first become resolvable. Re-running `update` re-renders the overlay,
    // which re-resolves every line anchor against the fresh DOM.
    const bodyEl = slideBodyRef?.current;
    if (bodyEl) ro.observe(bodyEl);
    return () => ro.disconnect();
  }, [slideBodyRef]);

  // Laser dots fade on their own clock, independent of pointer state.
  useEffect(() => {
    if (laser.length === 0) return;
    const id = setInterval(() => {
      const now = Date.now();
      setLaser((cur) => cur.filter((l) => now - l.bornAt < LASER_FADE_MS));
    }, 100);
    return () => clearInterval(id);
  }, [laser.length]);

  const annotations = useMemo(
    () => [...(slide.annotations ?? []), ...localAnnotations],
    [slide.annotations, localAnnotations]
  );

  const persist = useCallback(
    async (annotation: Annotation) => {
      setLocalAnnotations((cur) => [...cur, annotation]);
      try {
        await fetch("/api/projectors", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: roomId, action: "annotate", slideId: slide.id, annotation }),
        });
      } catch {
        // best-effort: optimistic stroke stays visible even if the POST failed
      }
    },
    [roomId, slide.id]
  );

  const clearBoard = useCallback(async () => {
    setLocalAnnotations([]);
    try {
      await fetch("/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomId, action: "clearAnnotations", slideId: slide.id }),
      });
    } catch {}
  }, [roomId, slide.id]);

  const eraseLast = useCallback(async () => {
    const all = [...(slide.annotations ?? []), ...localAnnotations];
    const mine = all.filter((a) => a.author === AUTHOR);
    if (mine.length === 0) return;
    const kept = all.filter((a) => a !== mine[mine.length - 1]);
    setLocalAnnotations([]);
    // v1 eraser: replace the board minus the author's last stroke, replayed
    // via clear + re-annotate so history stays a single non-ephemeral trail.
    try {
      await fetch("/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomId, action: "clearAnnotations", slideId: slide.id }),
      });
      for (const annotation of kept) {
        await fetch("/api/projectors", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: roomId, action: "annotate", slideId: slide.id, annotation }),
        });
      }
      setLocalAnnotations(kept);
    } catch {}
  }, [roomId, slide.id, slide.annotations, localAnnotations]);

  const pointFromEvent = useCallback(
    (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } => {
      const rect = e.currentTarget.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    },
    []
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!tool) return;
      const p = pointFromEvent(e);
      e.currentTarget.setPointerCapture(e.pointerId);
      if (tool === "laser") {
        setLaser((cur) => [...cur, { id: makeId(), x: p.x, y: p.y, bornAt: Date.now() }]);
        return;
      }
      if (tool === "pen" || tool === "highlight") {
        setDrawing({ points: [toNorm(box, p)] });
      } else if (tool === "arrow" || tool === "rect" || tool === "ellipse") {
        setDrawing({ points: [], from: toNorm(box, p) });
        setDragTo(toNorm(box, p));
      } else if (tool === "text") {
        const text = window.prompt("Callout text");
        if (text && text.trim()) {
          void persist({
            id: makeId(), tool: "text", author: AUTHOR, color: authorColor,
            at: toNorm(box, p), text: text.trim(), ts: Date.now(),
          });
        }
        setTool(null);
      }
    },
    [tool, box, pointFromEvent, persist, authorColor]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!tool || !drawing) return;
      const p = pointFromEvent(e);
      if (tool === "laser") return;
      if (tool === "pen" || tool === "highlight") {
        setDrawing((cur) => (cur ? { ...cur, points: [...cur.points, toNorm(box, p)] } : cur));
      } else if (tool === "arrow" || tool === "rect" || tool === "ellipse") {
        setDragTo(toNorm(box, p));
      }
    },
    [tool, drawing, box, pointFromEvent]
  );

  const handlePointerUp = useCallback(() => {
    if (!tool || tool === "laser" || tool === "text" || !drawing) {
      setDrawing(null);
      setDragTo(null);
      return;
    }
    if (tool === "pen" || tool === "highlight") {
      if (drawing.points.length > 1) {
        void persist({ id: makeId(), tool, author: AUTHOR, color: authorColor, points: drawing.points, ts: Date.now() });
      }
    } else if ((tool === "arrow" || tool === "rect" || tool === "ellipse") && drawing.from && dragTo) {
      if (tool === "arrow") {
        void persist({ id: makeId(), tool: "arrow", author: AUTHOR, color: authorColor, from: drawing.from, to: dragTo, ts: Date.now() });
      } else {
        const [x1, y1] = drawing.from;
        const [x2, y2] = dragTo;
        const rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
        void persist({ id: makeId(), tool, author: AUTHOR, color: authorColor, rect, ts: Date.now() });
      }
    }
    setDrawing(null);
    setDragTo(null);
  }, [tool, drawing, dragTo, persist, authorColor]);

  const liveAnnotation: Annotation | null = useMemo(() => {
    if (!tool || !drawing) return null;
    if (tool === "pen" || tool === "highlight") {
      return { id: "__live", tool, author: AUTHOR, color: authorColor, points: drawing.points, ts: 0 };
    }
    if (drawing.from && dragTo) {
      if (tool === "arrow") return { id: "__live", tool: "arrow", author: AUTHOR, color: authorColor, from: drawing.from, to: dragTo, ts: 0 };
      if (tool === "rect" || tool === "ellipse") {
        const [x1, y1] = drawing.from;
        const [x2, y2] = dragTo;
        return { id: "__live", tool, author: AUTHOR, color: authorColor, rect: { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }, ts: 0 };
      }
    }
    return null;
  }, [tool, drawing, dragTo, authorColor]);

  const interactive = tool !== null;

  return (
    <div ref={containerRef} className="absolute inset-0" style={{ pointerEvents: "none" }}>
      <svg
        width="100%"
        height="100%"
        className="absolute inset-0"
        style={{ pointerEvents: interactive ? "auto" : "none", touchAction: "none" }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
      >
        {(() => {
          let calloutIndex = 0;
          return annotations.map((a) =>
            a.anchor?.kind === "line" ? (
              <LineAnchoredMark
                key={a.id}
                annotation={a}
                line={a.anchor.line}
                slideBodyEl={slideBodyRef?.current ?? null}
                box={box}
                calloutIndex={calloutIndex++}
              />
            ) : (
              <StrokeShape key={a.id} annotation={a} box={box} />
            )
          );
        })()}
        {liveAnnotation && <StrokeShape annotation={liveAnnotation} box={box} />}
        {laser.map((l) => {
          const age = Date.now() - l.bornAt;
          const opacity = Math.max(0, 1 - age / LASER_FADE_MS);
          return (
            <g key={l.id} opacity={opacity}>
              <circle cx={l.x} cy={l.y} r={9} fill="#f43f5e" opacity={0.25} />
              <circle cx={l.x} cy={l.y} r={4} fill="#f43f5e" />
            </g>
          );
        })}
      </svg>
      <WhiteboardToolbar
        activeTool={tool}
        onSelectTool={setTool}
        onErase={eraseLast}
        onClear={clearBoard}
      />
    </div>
  );
}
