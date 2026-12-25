import type { OutwardSpec } from "@/lib/outwardGate";

/**
 * PublisherAdapter - the pluggable poster contract (t-223). An adapter is
 * SEND-CAPABLE CODE: it arrives only via a reviewed commit into
 * lib/publishers/registry.ts (static imports - never fs discovery, never
 * config-driven loading). The executor route is the ONLY caller of publish(),
 * and only after assertOutwardIntentApproved + claimOutwardIntentForExecution.
 */
export interface PublisherAdapter {
  /** Registry key, always lowercase - matches OutwardSpec.channel. */
  channel: string;
  /** Human label for approval cards / errors. */
  displayName: string;
  /**
   * Credential NAMES (keys.env keys) this adapter needs to send - names only,
   * never values. The route resolves them via readKeysEnv and fails closed
   * (403 needs-setup) when any is missing; publish() is never called without
   * a full set.
   */
  requiredEnv: string[];
  /**
   * Cheap, side-effect-free shape/size checks for this channel. Throws
   * PublishValidationError on refusal. Runs BOTH at stage time (so a bad spec
   * never reaches the user) and again at execute time (TOCTOU re-check).
   */
  validate(spec: OutwardSpec): void;
  /**
   * Perform the actual send. Only ever invoked by the executor route behind
   * the gate + claim. Receives exactly the creds named in requiredEnv.
   */
  publish(spec: OutwardSpec, creds: Record<string, string>): Promise<PublishResult>;
}

/**
 * What an adapter is allowed to hand back. Deliberately tiny: an id and/or a
 * URL. NEVER creds, NEVER the raw platform response - anything persisted onto
 * the intent or returned to the caller flows from this shape alone.
 */
export interface PublishResult {
  platformPostId?: string;
  url?: string;
}

/** Raised by adapter.validate() when a spec doesn't fit the channel. */
export class PublishValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishValidationError";
  }
}
