"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

interface UseResizableRailOptions {
  key: string;          // localStorage key prefix
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  defaultCollapsed?: boolean;
}

interface UseResizableRailReturn {
  width: number;
  collapsed: boolean;
  dragging: boolean;
  mounted: boolean;
  setCollapsed: (v: boolean) => void;
  startDrag: (e: ReactPointerEvent<HTMLDivElement>, side: "left" | "right") => void;
}

/**
 * Shared hook for resizable + collapsible sidebar rails.
 * - Persists width + collapsed state to localStorage.
 * - Defers hydration to avoid SSR mismatch.
 * - Disables width transition during drag to prevent lag.
 * - Pointer-capture based drag (works across the whole window).
 */
export function useResizableRail({
  key,
  defaultWidth,
  minWidth,
  maxWidth,
  defaultCollapsed = false,
}: UseResizableRailOptions): UseResizableRailReturn {
  const [mounted, setMounted] = useState(false);
  const [width, setWidth] = useState(defaultWidth);
  const [collapsed, setCollapsedState] = useState(defaultCollapsed);
  const [dragging, setDragging] = useState(false);

  // Hydrate from localStorage after mount (avoids SSR mismatch)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const { width: w, collapsed: c } = JSON.parse(raw);
        if (typeof w === "number") setWidth(Math.min(maxWidth, Math.max(minWidth, w)));
        if (typeof c === "boolean") setCollapsedState(c);
      }
    } catch {}
    setMounted(true);
  }, [key, minWidth, maxWidth]);

  // Persist whenever width or collapsed changes (after mount)
  useEffect(() => {
    if (!mounted) return;
    try {
      localStorage.setItem(key, JSON.stringify({ width, collapsed }));
    } catch {}
  }, [key, width, collapsed, mounted]);

  const setCollapsed = useCallback((v: boolean) => {
    setCollapsedState(v);
  }, []);

  // Drag refs (avoid stale closures)
  const dragRef = useRef<{ startX: number; startW: number; side: "left" | "right" } | null>(null);

  const startDrag = useCallback((e: ReactPointerEvent<HTMLDivElement>, side: "left" | "right") => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startW: width, side };
    setDragging(true);

    // Capture so pointermove fires even outside the handle
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragRef.current) return;
      const delta = ev.clientX - dragRef.current.startX;
      // NavRail (right edge): delta positive = wider
      // RightRail (left edge): delta positive = narrower
      const newW =
        side === "right"
          ? dragRef.current.startW + delta
          : dragRef.current.startW - delta;
      setWidth(Math.min(maxWidth, Math.max(minWidth, newW)));
    };

    const onUp = () => {
      dragRef.current = null;
      setDragging(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [width, minWidth, maxWidth]);

  return { width, collapsed, dragging, mounted, setCollapsed, startDrag };
}
