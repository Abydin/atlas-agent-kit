"use client";
import { useEffect, useState } from "react";
import type { FleetEvent } from "@/lib/events";

const MAX = 200; // ring buffer cap

export function useEventStream(): FleetEvent[] {
  const [events, setEvents] = useState<FleetEvent[]>([]);
  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onmessage = (m) => {
      try {
        const e = JSON.parse(m.data) as FleetEvent;
        setEvents((prev) => [...prev.slice(-(MAX - 1)), e]);
      } catch {
        /* ignore malformed frame */
      }
    };
    return () => es.close();
  }, []);
  return events;
}
