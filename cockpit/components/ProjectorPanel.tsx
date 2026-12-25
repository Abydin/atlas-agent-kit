"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useResizableRail } from "@/hooks/useResizableRail";
import { RailHandle } from "@/components/NavRail";
import { relativeTime } from "@/lib/feedTime";
import type { Slide } from "@/lib/projector/types";
import { SlideBody, getRenderer } from "@/lib/projector/renderers";
import { Whiteboard } from "@/components/projector/Whiteboard";

interface RoomState {
  current: Slide | null;
  history: Slide[];
}

/* ---- salvaged from ProjectorShell.tsx: the mount/unmount easing curve -- */
export const PROJECTOR_EASE = "cubic-bezier(0.22,1,0.36,1)";

/* ---- type badge styling -------------------------------------------------- */

function TypeBadge({ type }: { type: string }) {
  const meta = getRenderer(type);
  return (
    <span
      className="font-mono text-[8px] leading-none rounded px-1.5 py-[3px] tracking-wider font-semibold"
      style={{ background: `${meta.color}22`, color: meta.color, border: `1px solid ${meta.color}44` }}
    >
      {meta.label}
    </span>
  );
}

/* ---- history strip --------------------------------------------------------- */

function HistoryStrip({
  history,
  currentId,
  onSelect,
}: {
  history: Slide[];
  currentId: string | undefined;
  onSelect: (id: string) => void;
}) {
  if (history.length === 0) return null;
  return (
    <div
      className="flex shrink-0 gap-1.5 overflow-x-auto px-3 py-2"
      style={{ borderBottom: "1px solid var(--line)" }}
    >
      {history.map((s) => {
        const meta = getRenderer(s.type);
        const active = s.id === currentId;
        return (
          <button
            key={s.id}
            onClick={() => onSelect(s.id)}
            title={s.title}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 h-[28px] text-[9px] font-mono transition-colors"
            style={{
              border: `1px solid ${active ? meta.color : "var(--line)"}`,
              background: active ? `${meta.color}18` : "transparent",
              color: active ? meta.color : "var(--muted)",
              maxWidth: 140,
            }}
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: s.projectedBy === "owner" ? "var(--text)" : meta.color }}
            />
            <span className="truncate">{s.title}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ---- data hook -------------------------------------------------------------- */

function useProjectorRoom(roomId: string) {
  const [state, setState] = useState<RoomState>({ current: null, history: [] });

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/projectors?room=${encodeURIComponent(roomId)}`);
      if (r.ok) setState(await r.json());
    } catch {}
  }, [roomId]);

  useEffect(() => {
    load();
    const id = setInterval(load, 10_000); // slow safety-net poll, not live-sync (§2)
    return () => clearInterval(id);
  }, [load]);

  const clear = useCallback(async () => {
    setState((s) => ({ current: null, history: s.history }));
    try {
      await fetch("/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomId, action: "clear" }),
      });
    } catch {}
  }, [roomId]);

  const select = useCallback(async (slideId: string) => {
    const found = state.history.find((s) => s.id === slideId);
    if (found) setState((s) => ({ ...s, current: found }));
    try {
      await fetch("/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomId, action: "select", slideId }),
      });
    } catch {}
    load();
  }, [roomId, state.history, load]);

  return { state, load, clear, select };
}

/* ---- current-slide header + footer ----------------------------------------- */

function CurrentSlide({ slide, roomId, onClear }: { slide: Slide | null; roomId: string; onClear: () => void }) {
  const slideBodyRef = useRef<HTMLDivElement>(null);
  if (!slide) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center text-center px-6">
        <div>
          <p className="text-sm" style={{ color: "var(--muted)" }}>
            The screen is dark.
          </p>
          <p className="mt-1 text-[0.68rem] text-zinc-600">
            Project a task, report, or note to begin.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 flex items-center gap-2 px-3 py-2.5" style={{ borderBottom: "1px solid var(--line)" }}>
        <TypeBadge type={slide.type} />
        <span className="text-[12px] font-bold truncate" style={{ color: "var(--text)" }}>{slide.title}</span>
      </div>
      <div className="px-3 pt-1.5">
        <span className="readout !text-[0.58rem]" style={{ color: "var(--muted)" }}>
          projected by {slide.projectedBy} · {relativeTime(new Date(slide.ts).toISOString())}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div ref={slideBodyRef}>
          <SlideBody slide={slide} />
        </div>
        <Whiteboard slide={slide} roomId={roomId} authorColor="var(--text)" slideBodyRef={slideBodyRef} />
      </div>
      <div className="shrink-0 p-2.5" style={{ borderTop: "1px solid var(--line)" }}>
        <button
          onClick={onClear}
          className="w-full rounded-lg py-1.5 text-[11px] font-mono transition-colors"
          style={{ border: "1px solid var(--line)", color: "var(--muted)" }}
        >
          Clear
        </button>
      </div>
    </div>
  );
}

/* ---- panel content (shared between docked + overlay layouts) --------------- */

function PanelContent({ roomId, width }: { roomId: string; width: number }) {
  const { state, clear, select } = useProjectorRoom(roomId);
  return (
    <div className="flex flex-col min-h-0 flex-1 overflow-hidden" style={{ width }}>
      <div className="shrink-0 flex items-center gap-2 px-3 pt-3 pb-2" style={{ borderBottom: "1px solid var(--line)" }}>
        <span className="text-[11px] font-bold text-[var(--text)] leading-none">Projector</span>
        <span className="font-mono text-[9px] text-[var(--muted)] leading-none ml-1">the wall screen</span>
      </div>
      <HistoryStrip history={state.history} currentId={state.current?.id} onSelect={select} />
      <CurrentSlide slide={state.current} roomId={roomId} onClear={clear} />
    </div>
  );
}

/* ---- ProjectorPanel: desktop docked rail + narrow-width overlay ------------ */

const COLLAPSED_W = 0;

export function ProjectorPanel({ roomId }: { roomId: string }) {
  const { width, collapsed, dragging, mounted, setCollapsed, startDrag } = useResizableRail({
    key: "cockpit:projector-panel",
    defaultWidth: 340,
    minWidth: 260,
    maxWidth: 480,
    defaultCollapsed: false,
  });
  const [overlayOpen, setOverlayOpen] = useState(false);
  const displayW = collapsed ? COLLAPSED_W : (mounted ? width : 340);

  return (
    <>
      {/* Desktop (lg:+): docked rail, same mechanics as RightRail */}
      <aside
        className="hidden lg:flex relative shrink-0 flex-col overflow-visible"
        style={{
          width: displayW,
          borderLeft: collapsed ? "none" : "1px solid var(--line)",
          transition: dragging ? "none" : `width 200ms ${PROJECTOR_EASE}`,
        }}
      >
        {!collapsed && <PanelContent roomId={roomId} width={displayW} />}
        <RailHandle
          side="left"
          collapsed={collapsed}
          dragging={dragging}
          onStartDrag={(e) => startDrag(e, "left")}
          onToggleCollapse={() => setCollapsed(!collapsed)}
        />
      </aside>

      {/* Narrow / tablet + mobile (< lg): slim tab strip that opens an overlay */}
      <div className="lg:hidden">
        <button
          onClick={() => setOverlayOpen(true)}
          className="fixed right-0 top-1/2 z-40 flex w-10 -translate-y-1/2 flex-col items-center gap-1.5 rounded-l-lg py-3 glass border border-r-0 border-[var(--line)]"
          title="Open projector"
        >
          <span
            className="readout !text-[0.55rem]"
            style={{ writingMode: "vertical-rl", color: "var(--muted)" }}
          >
            PROJECTOR
          </span>
        </button>

        {overlayOpen && (
          <div className="fixed inset-0 z-50" onClick={() => setOverlayOpen(false)}>
            <div
              onClick={(e) => e.stopPropagation()}
              className="glass fixed inset-y-0 right-0 flex w-[85%] max-w-sm flex-col border-l border-[var(--line)]"
              style={{ transition: `transform 220ms ${PROJECTOR_EASE}` }}
            >
              <div className="shrink-0 flex items-center justify-between px-3 py-2" style={{ borderBottom: "1px solid var(--line)" }}>
                <span className="text-[11px] font-bold" style={{ color: "var(--text)" }}>Projector</span>
                <button onClick={() => setOverlayOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)] text-lg leading-none">✕</button>
              </div>
              <PanelContent roomId={roomId} width={9999} />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
