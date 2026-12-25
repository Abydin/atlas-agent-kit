import { describe, it, expect, beforeEach } from "vitest";
import { getPublisher, listChannels } from "@/lib/publishers/registry";
import { mockAdapter, mockSink, PUBLISH_MOCK_MAX_CONTENT } from "@/lib/publishers/mock";
import { PublishValidationError, type PublisherAdapter } from "@/lib/publishers/types";
import type { OutwardSpec } from "@/lib/outwardGate";

const spec = (over: Partial<OutwardSpec> = {}): OutwardSpec => ({
  agent: "pheme",
  channel: "mock",
  target: "test-sink",
  content: "hello from the forge",
  ...over,
});

beforeEach(() => mockSink.reset());

describe("publishers registry - static, reviewed-commit-only", () => {
  it("resolves the mock adapter by channel", () => {
    const a = getPublisher("mock");
    expect(a).toBe(mockAdapter);
    expect(a!.channel).toBe("mock");
    expect(a!.requiredEnv).toEqual([]); // credential-free by design
  });

  it("is case-insensitive on lookup (channels are lowercase)", () => {
    expect(getPublisher("MOCK")).toBe(mockAdapter);
  });

  it("returns undefined for an unknown channel - no fallback, fail-closed", () => {
    expect(getPublisher("x")).toBeUndefined();
    expect(getPublisher("chat")).toBeUndefined();
    expect(getPublisher("")).toBeUndefined();
  });

  it("lists exactly the registered channels (mock only in this layer)", () => {
    expect(listChannels()).toEqual(["mock"]);
  });
});

describe("mock adapter - the no-network proof adapter", () => {
  it("satisfies the PublisherAdapter contract", () => {
    const a: PublisherAdapter = mockAdapter;
    expect(a.displayName).toBeTruthy();
    expect(typeof a.validate).toBe("function");
    expect(typeof a.publish).toBe("function");
  });

  it("validate refuses oversize content BEFORE any approval exists", () => {
    const big = spec({ content: "x".repeat(PUBLISH_MOCK_MAX_CONTENT + 1) });
    expect(() => mockAdapter.validate(big)).toThrow(PublishValidationError);
  });

  it("validate refuses a wrong-channel spec (no cross-channel dispatch)", () => {
    expect(() => mockAdapter.validate(spec({ channel: "x" }))).toThrow(
      PublishValidationError,
    );
  });

  it("publish records EXACTLY the spec to the in-memory sink and returns a result", async () => {
    const s = spec();
    const result = await mockAdapter.publish(s, {});
    expect(mockSink.posts).toHaveLength(1);
    expect(mockSink.posts[0].content).toBe(s.content);
    expect(mockSink.posts[0].target).toBe(s.target);
    expect(result.platformPostId).toMatch(/^mock-/);
    // PublishResult must never leak creds or raw platform payloads
    expect(Object.keys(result).sort()).toEqual(["platformPostId", "url"]);
  });

  it("publish throws when the sink is armed to fail (failure-path testing hook)", async () => {
    mockSink.failWith = new Error("simulated platform outage");
    await expect(mockAdapter.publish(spec(), {})).rejects.toThrow(/outage/);
    expect(mockSink.posts).toHaveLength(0); // failed send recorded nothing
  });
});
