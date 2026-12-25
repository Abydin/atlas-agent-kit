/**
 * Canonical set of known agent identifiers. Imported by:
 *   - commands.ts  (matchAgent navigation)
 *   - bridge.ts    (resolveAgentSettingsPath validation - B1 path-traversal fix)
 *   - chat/send/route.ts (400 guard for unknown agent IDs)
 *
 * No UI imports here - this file must remain safe to import in bridge.ts
 * (a server-only module). commands.ts used to own this list; it now re-exports
 * from here so the list lives in exactly one place.
 */
export const AGENT_NAMES: ReadonlyArray<string> = [
  "atlas", "hephaestus", "athena", "hermes", "mnemosyne", "asclepius", "calliope",
  "apollo", "aphrodite", "ares", "hestia", "pheme", "plutus", "auxesis", "phobos",
] as const;
