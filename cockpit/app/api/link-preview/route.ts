export const runtime = "nodejs";

import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";

interface OgMeta {
  title?: string;
  description?: string;
  image?: string;
}

interface LinkPreview {
  url: string;
  og: OgMeta;
  framable: boolean;
}

/**
 * Pull `<meta property="og:*">` tags out of raw HTML. The HTML is treated
 * strictly as data to scan with a regex - never parsed as executable script,
 * never eval'd, never rendered.
 */
function parseOg(html: string): OgMeta {
  const og: OgMeta = {};
  const re = /<meta[^>]+property=["']og:(title|description|image)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const tag = match[0];
    const contentMatch = /content=["']([^"']*)["']/i.exec(tag);
    if (!contentMatch) continue;
    const key = match[1] as "title" | "description" | "image";
    og[key] = contentMatch[1];
  }
  return og;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((p) => Number(p));
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inRangeV4(n: number, baseIp: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (n & mask) === (ipv4ToInt(baseIp) & mask);
}

/** Expand a (possibly compressed) IPv6 literal into a 128-bit integer. */
function ipv6ToBigInt(ip: string): bigint {
  // Dotted-quad tail (e.g. ::ffff:10.0.0.1) becomes two hextets.
  const tail = ip.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v4 = ipv4ToInt(tail[2]);
    ip = `${tail[1]}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  let hextets: string[];
  if (ip.includes("::")) {
    const [left, right] = ip.split("::");
    const leftParts = left ? left.split(":") : [];
    const rightParts = right ? right.split(":") : [];
    const missing = 8 - leftParts.length - rightParts.length;
    hextets = [...leftParts, ...Array(Math.max(missing, 0)).fill("0"), ...rightParts];
  } else {
    hextets = ip.split(":");
  }
  return hextets.reduce(
    (acc, h) => acc * BigInt(65536) + BigInt(parseInt(h || "0", 16) || 0),
    BigInt(0)
  );
}

function inRangeV6(n: bigint, baseIp: string, prefixLen: number): boolean {
  // Top `prefixLen` bits set, bottom `128 - prefixLen` bits zero.
  const hostBits = BigInt(128 - prefixLen);
  const full = (BigInt(1) << BigInt(128)) - BigInt(1);
  const mask = full - ((BigInt(1) << hostBits) - BigInt(1));
  return (n & mask) === (ipv6ToBigInt(baseIp) & mask);
}

/**
 * SSRF guard: is this resolved IP address loopback, private, link-local, or
 * otherwise non-public? Covers IPv4 + IPv6 ranges, including the cloud
 * metadata endpoint (169.254.169.254 falls in 169.254.0.0/16).
 */
export function isBlockedAddress(ip: string): boolean {
  if (isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return (
      inRangeV4(n, "127.0.0.0", 8) || // loopback
      inRangeV4(n, "10.0.0.0", 8) || // private
      inRangeV4(n, "172.16.0.0", 12) || // private
      inRangeV4(n, "192.168.0.0", 16) || // private
      inRangeV4(n, "169.254.0.0", 16) || // link-local / cloud metadata
      inRangeV4(n, "100.64.0.0", 10) || // carrier-grade NAT (shared address space)
      inRangeV4(n, "0.0.0.0", 8) || // "this network", includes unspecified
      inRangeV4(n, "192.0.0.0", 24) || // IETF protocol assignments
      inRangeV4(n, "198.18.0.0", 15) || // benchmarking
      inRangeV4(n, "224.0.0.0", 4) || // multicast
      inRangeV4(n, "240.0.0.0", 4) // reserved, includes broadcast
    );
  }
  if (isIPv6(ip)) {
    const n = ipv6ToBigInt(ip);
    // IPv4-mapped (::ffff:a.b.c.d): judge the embedded IPv4 address.
    if (n >> BigInt(32) === BigInt(0xffff)) {
      const v4 = Number(n & BigInt(0xffffffff));
      return isBlockedAddress(
        `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`,
      );
    }
    return (
      n === BigInt(1) || // ::1 loopback
      n === BigInt(0) || // :: unspecified
      inRangeV6(n, "fc00::", 7) || // unique-local
      inRangeV6(n, "fe80::", 10) || // link-local
      inRangeV6(n, "::", 96) || // IPv4-compatible (deprecated), includes ::/96
      inRangeV6(n, "2001::", 32) || // Teredo
      inRangeV6(n, "fec0::", 10) || // deprecated site-local
      inRangeV6(n, "ff00::", 8) || // multicast
      inRangeV6(n, "64:ff9b::", 96) || // NAT64: embeds an IPv4 address, blocked outright
      inRangeV6(n, "2002::", 16) // 6to4: embeds an IPv4 address, blocked outright
    );
  }
  // dns.lookup should always hand back a valid IP literal; if it somehow
  // didn't, fail closed rather than fetch an address we can't classify.
  return true;
}

/** Whether the page's response headers permit being embedded in an iframe. */
function isFramable(headers: Headers): boolean {
  const xfo = headers.get("x-frame-options");
  if (xfo && /deny|sameorigin/i.test(xfo)) return false;

  const csp = headers.get("content-security-policy");
  if (csp) {
    const match = /frame-ancestors\s+([^;]+)/i.exec(csp);
    if (match) {
      const value = match[1].trim();
      if (value === "'none'") return false;
      // 'self' or an explicit allowlist that isn't '*' is treated as non-framable
      // by a third-party viewer like ours.
      if (value !== "*") return false;
    }
  }

  return true;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const rawUrl = searchParams.get("url");
  if (!rawUrl) {
    return Response.json({ error: "missing url param" }, { status: 400 });
  }

  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return Response.json({ error: "malformed url" }, { status: 400 });
  }

  // SSRF guard: only ever fetch http(s) - no file:, data:, ftp:, gopher:, etc.
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return Response.json({ error: "only http(s) urls are allowed" }, { status: 400 });
  }

  const hostname = target.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return Response.json({ error: "blocked: non-public host" }, { status: 400 });
  }

  // SSRF guard: resolve the hostname and reject if any resolved address is
  // loopback/private/link-local/unspecified (e.g. cloud metadata, internal
  // services). NOTE: this is check-then-fetch, so there's a small TOCTOU
  // window where DNS could re-resolve to a different address between this
  // lookup and the fetch below. Acceptable for v1 - we deliberately do NOT
  // pin the resolved IP into the fetch call, since that would break TLS SNI
  // for https targets.
  let addresses;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    return Response.json({ error: "fetch failed" }, { status: 502 });
  }
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    return Response.json({ error: "blocked: non-public host" }, { status: 400 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(target.toString(), {
      method: "GET",
      // Do not auto-follow redirects: a public URL could 302 to an internal
      // one, bypassing the DNS check above. We only ever read the initial
      // response's OG data; a redirect response yields a no-op preview.
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { "user-agent": "atlas-cockpit-link-preview/1.0" },
    });
  } catch {
    return Response.json({ error: "fetch failed" }, { status: 502 });
  }

  // The fetched body is DATA, never executed - we only regex-scan it for
  // og: meta tags below, and never eval/require/import it.
  const html = await upstream.text().catch(() => "");
  const preview: LinkPreview = {
    url: target.toString(),
    og: parseOg(html),
    framable: isFramable(upstream.headers),
  };

  return Response.json(preview);
}
