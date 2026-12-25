import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const lookupMock = vi.fn();
vi.mock("node:dns/promises", () => ({
  lookup: (...args: unknown[]) => lookupMock(...args),
}));

function mockFetchResponse(opts: {
  ok?: boolean;
  status?: number;
  headers?: Record<string, string>;
  html?: string;
}) {
  const headers = new Headers(opts.headers ?? {});
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    headers,
    text: () => Promise.resolve(opts.html ?? ""),
  };
}

describe("GET /api/link-preview", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.resetModules();
    lookupMock.mockReset();
    // Default: hostname resolves to an ordinary public IP, so tests that
    // don't care about DNS resolution behave as before.
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("requires a url param", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview"));
    expect(res.status).toBe(400);
  });

  it("rejects non-http(s) urls (SSRF guard)", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=file:///etc/passwd"));
    expect(res.status).toBe(400);
  });

  it("rejects malformed urls", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=not-a-url"));
    expect(res.status).toBe(400);
  });

  it("parses og:title/og:description/og:image and reports framable=true when no framing headers present", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockFetchResponse({
        headers: { "content-type": "text/html" },
        html: `<html><head>
          <meta property="og:title" content="Cool Page" />
          <meta property="og:description" content="A description" />
          <meta property="og:image" content="https://example.com/img.png" />
        </head><body></body></html>`,
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("https://example.com/page")));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.og).toEqual({
      title: "Cool Page",
      description: "A description",
      image: "https://example.com/img.png",
    });
    expect(body.framable).toBe(true);

    // fetched with our own server, single sanitized url param, GET, no forwarded creds
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe("https://example.com/page");
    expect(calledInit?.signal).toBeDefined();
  });

  it("reports framable=false when X-Frame-Options is set", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockFetchResponse({
        headers: { "x-frame-options": "DENY", "content-type": "text/html" },
        html: `<html><head></head><body></body></html>`,
      })
    ) as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("https://example.com/page")));
    const body = await res.json();
    expect(body.framable).toBe(false);
  });

  it("reports framable=false when CSP frame-ancestors is restrictive", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockFetchResponse({
        headers: { "content-security-policy": "frame-ancestors 'none'", "content-type": "text/html" },
        html: `<html><head></head><body></body></html>`,
      })
    ) as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("https://example.com/page")));
    const body = await res.json();
    expect(body.framable).toBe(false);
  });

  it("returns 502 when the upstream fetch fails", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("network down")) as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("https://example.com/page")));
    expect(res.status).toBe(502);
  });

  it("blocks a request to localhost without ever calling fetch (SSRF guard)", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("http://localhost/")));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("blocked: non-public host");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks a hostname that resolves to a private IP (SSRF guard)", async () => {
    lookupMock.mockResolvedValue([{ address: "10.1.2.3", family: 4 }]);
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(
      new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("http://internal.example.com/"))
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("blocked: non-public host");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks an IP-literal cloud metadata url (SSRF guard)", async () => {
    lookupMock.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(
      new Request(
        "http://localhost/api/link-preview?url=" + encodeURIComponent("http://169.254.169.254/latest/meta-data/")
      )
    );
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not follow redirects (prevents redirect-based SSRF bypass)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockFetchResponse({
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/link-preview?url=" + encodeURIComponent("https://example.com/page")));
    expect(res.status).toBe(200);

    const [, calledInit] = fetchMock.mock.calls[0];
    expect(calledInit?.redirect).toBe("manual");
  });
});

describe("isBlockedAddress: mapped IPv6, CGNAT, this-network", () => {
  it("unwraps IPv4-mapped IPv6 and judges the embedded address", async () => {
    const { isBlockedAddress } = await import("./route");
    expect(isBlockedAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedAddress("::ffff:10.0.0.5")).toBe(true);
    expect(isBlockedAddress("::ffff:169.254.169.254")).toBe(true);
    expect(isBlockedAddress("::ffff:7f00:1")).toBe(true);
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
  });

  it("blocks 100.64.0.0/10 and 0.0.0.0/8, not the edges outside them", async () => {
    const { isBlockedAddress } = await import("./route");
    expect(isBlockedAddress("100.64.0.1")).toBe(true);
    expect(isBlockedAddress("100.127.255.254")).toBe(true);
    expect(isBlockedAddress("100.128.0.1")).toBe(false);
    expect(isBlockedAddress("100.63.255.255")).toBe(false);
    expect(isBlockedAddress("0.1.2.3")).toBe(true);
    expect(isBlockedAddress("1.1.1.1")).toBe(false);
  });
});

describe("isBlockedAddress", () => {
  it("blocks loopback, private, and link-local addresses", async () => {
    const { isBlockedAddress } = await import("./route");
    expect(isBlockedAddress("127.0.0.1")).toBe(true);
    expect(isBlockedAddress("10.1.2.3")).toBe(true);
    expect(isBlockedAddress("192.168.1.1")).toBe(true);
    expect(isBlockedAddress("172.16.5.5")).toBe(true);
    expect(isBlockedAddress("169.254.169.254")).toBe(true);
    expect(isBlockedAddress("::1")).toBe(true);
    expect(isBlockedAddress("fe80::1")).toBe(true);
  });

  it("allows ordinary public addresses", async () => {
    const { isBlockedAddress } = await import("./route");
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("93.184.216.34")).toBe(false);
  });
});

describe("isBlockedAddress: transition, reserved and multicast ranges", () => {
  it("blocks NAT64, 6to4, site-local and IPv6 multicast", async () => {
    const { isBlockedAddress } = await import("./route");
    for (const ip of ["64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1", "2002:a9fe:a9fe::", "fec0::1", "ff02::1", "ff00::"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });
  it("blocks IPv4 protocol-assignment, benchmarking, multicast and reserved ranges", async () => {
    const { isBlockedAddress } = await import("./route");
    for (const ip of ["192.0.0.1", "198.18.0.1", "198.19.255.255", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });
  it("still allows ordinary public addresses", async () => {
    const { isBlockedAddress } = await import("./route");
    for (const ip of ["93.184.216.34", "8.8.8.8", "198.20.0.1", "2606:4700:4700::1111"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });
});

describe("isBlockedAddress: IPv4-compatible and Teredo IPv6", () => {
  it("blocks ::/96 and 2001::/32", async () => {
    const { isBlockedAddress } = await import("./route");
    for (const ip of ["::7f00:1", "::a9fe:a9fe", "::2", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001::1"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    expect(isBlockedAddress("2001:db8::1")).toBe(false);
  });
});
