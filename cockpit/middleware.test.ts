import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

async function load(env: Record<string, string | undefined> = {}) {
  vi.resetModules();
  vi.stubEnv("COCKPIT_PORT", env.COCKPIT_PORT ?? "");
  vi.stubEnv("COCKPIT_EXTRA_ORIGINS", env.COCKPIT_EXTRA_ORIGINS ?? "");
  return import("./middleware");
}

function req(method: string, headers: Record<string, string>) {
  return new NextRequest("http://127.0.0.1:8444/api/tasks", { method, headers });
}

describe("middleware host guard", () => {
  beforeEach(() => vi.unstubAllEnvs());

  it("allows 127.0.0.1:8444 and localhost:8444", async () => {
    const { hostAllowed } = await load();
    expect(hostAllowed("127.0.0.1:8444")).toBe(true);
    expect(hostAllowed("localhost:8444")).toBe(true);
  });

  it("follows COCKPIT_PORT", async () => {
    const { hostAllowed } = await load({ COCKPIT_PORT: "8499" });
    expect(hostAllowed("127.0.0.1:8499")).toBe(true);
    expect(hostAllowed("127.0.0.1:8444")).toBe(false);
  });

  it("rejects other hosts (DNS rebinding)", async () => {
    const { hostAllowed } = await load();
    expect(hostAllowed("evil.example:8444")).toBe(false);
    expect(hostAllowed("127.0.0.1.evil.example:8444")).toBe(false);
    expect(hostAllowed("127.0.0.1")).toBe(false);
  });

  it("allows the host of a COCKPIT_EXTRA_ORIGINS entry", async () => {
    const { hostAllowed } = await load({ COCKPIT_EXTRA_ORIGINS: "https://cockpit.example.net" });
    expect(hostAllowed("cockpit.example.net")).toBe(true);
    expect(hostAllowed("other.example.net")).toBe(false);
  });

  it("middleware returns 403 for a bad Host on a GET", async () => {
    const { middleware } = await load();
    const res = middleware(req("GET", { host: "evil.example" }));
    expect(res.status).toBe(403);
  });

  it("middleware still 403s a cross-origin POST and passes a plain POST", async () => {
    const { middleware } = await load();
    expect(middleware(req("POST", { host: "127.0.0.1:8444", origin: "http://evil.example" })).status).toBe(403);
    expect(middleware(req("POST", { host: "127.0.0.1:8444" })).status).toBe(200);
  });
});
