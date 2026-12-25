import type { PublisherAdapter } from "@/lib/publishers/types";
import { mockAdapter } from "@/lib/publishers/mock";

/**
 * Publisher registry - STATIC in-module map (t-223, Athena's design). An
 * adapter is send-capable code, so it arrives ONLY via an explicit import +
 * entry here in a reviewed commit. NO fs discovery, NO config-driven loading,
 * NO runtime registration hook - a channel that isn't written into this file
 * does not exist, and nothing an agent writes to disk or config can add one.
 *
 * This layer registers exactly ONE adapter: the no-network mock. Nothing in
 * this commit can post anywhere.
 */
const ADAPTERS: ReadonlyMap<string, PublisherAdapter> = new Map<string, PublisherAdapter>([
  [mockAdapter.channel, mockAdapter],
]);

/** Resolve a channel (case-insensitive) to its adapter; undefined = fail-closed. */
export function getPublisher(channel: string): PublisherAdapter | undefined {
  return ADAPTERS.get((channel || "").toLowerCase());
}

/** The complete, closed set of send-capable channels. */
export function listChannels(): string[] {
  return Array.from(ADAPTERS.keys());
}
