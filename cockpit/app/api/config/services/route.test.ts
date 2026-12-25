import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock execFile to simulate launchctl success
vi.mock("node:child_process", () => ({
  execFile: vi.fn(
    (
      _cmd: string,
      _args: string[],
      _opts: unknown,
      cb: (err: Error | null, result: { stdout: string }) => void
    ) => {
      cb(null, { stdout: "" });
    }
  ),
}));

vi.mock("node:util", () => ({
  promisify:
    (fn: unknown) =>
    (...args: unknown[]) =>
      new Promise((resolve, reject) => {
        (fn as (...args: unknown[]) => void)(
          ...args,
          (err: Error | null, result: unknown) => {
            if (err) reject(err);
            else resolve(result);
          }
        );
      }),
}));

describe("POST /api/config/services", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("rejects unknown service label", async () => {
    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/config/services", {
      method: "POST",
      body: JSON.stringify({ label: "com.evil.service", action: "start" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/unknown/i);
  });

  it("rejects invalid action", async () => {
    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/config/services", {
      method: "POST",
      body: JSON.stringify({ label: "com.atlas.stt", action: "delete" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/action/i);
  });

  it("accepts start action for known service", async () => {
    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/config/services", {
      method: "POST",
      body: JSON.stringify({ label: "com.atlas.stt", action: "start" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.label).toBe("com.atlas.stt");
    expect(body.action).toBe("start");
  });

  it("accepts stop action for known service", async () => {
    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/config/services", {
      method: "POST",
      body: JSON.stringify({ label: "com.atlas.wakeword", action: "stop" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });

  it("returns 400 for non-JSON body", async () => {
    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/config/services", {
      method: "POST",
      body: "not json",
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});
