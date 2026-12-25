import type { OutwardSpec } from "@/lib/outwardGate";
import { PublishValidationError, type PublisherAdapter, type PublishResult } from "@/lib/publishers/types";

/**
 * mock - the NO-NETWORK proof adapter (t-223 credential-free core). It "posts"
 * into an in-memory sink and nowhere else: no socket, no child process, no fs.
 * It exists so the entire gate → registry → creds → claim → publish pipe is
 * provable end-to-end with zero credentials and zero blast radius. Real
 * adapters land later, one reviewed commit each.
 */

/** Content cap so validate-at-stage has a real refusal to exercise. */
export const PUBLISH_MOCK_MAX_CONTENT = 10_000;

interface SinkPost {
  target: string;
  content: string;
  agent: string;
  at: string;
}

/**
 * In-memory test sink. `failWith` arms the next publish() to throw - the
 * failure-path hook for at-most-once / sanitizer tests.
 */
export const mockSink = {
  posts: [] as SinkPost[],
  failWith: null as Error | null,
  reset() {
    this.posts = [];
    this.failWith = null;
  },
};

export const mockAdapter: PublisherAdapter = {
  channel: "mock",
  displayName: "Mock (in-memory, no network)",
  requiredEnv: [], // credential-free by design - nothing to leak

  validate(spec: OutwardSpec): void {
    if (spec.channel !== "mock") {
      throw new PublishValidationError(
        `mock adapter refuses channel "${spec.channel}" - no cross-channel dispatch`,
      );
    }
    if (!spec.target) throw new PublishValidationError("mock: target required");
    if (!spec.content) throw new PublishValidationError("mock: content required");
    if (spec.content.length > PUBLISH_MOCK_MAX_CONTENT) {
      throw new PublishValidationError(
        `mock: content exceeds ${PUBLISH_MOCK_MAX_CONTENT} chars (${spec.content.length})`,
      );
    }
  },

  async publish(spec: OutwardSpec): Promise<PublishResult> {
    if (mockSink.failWith) {
      const err = mockSink.failWith;
      mockSink.failWith = null; // one-shot arm
      throw err;
    }
    const id = `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    mockSink.posts.push({
      target: spec.target,
      content: spec.content,
      agent: spec.agent,
      at: new Date().toISOString(),
    });
    return { platformPostId: id, url: `mock://${spec.target}/${id}` };
  },
};
