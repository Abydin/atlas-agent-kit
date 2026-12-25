import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Origin guard for state-changing API requests.
 *
 * The cockpit is meant to bind to localhost or a private network (no separate auth layer - see docs/SAFETY-MODEL.md),
 * so this exists to stop a malicious page loaded in the same browser from
 * silently POSTing to the cockpit's own API (CSRF-style). It is NOT meant to
 * gate the local automation that talks to the API directly (reconcile_loops.py,
 * curl, agents dispatching tasks) - those requests carry no Origin/Referer at
 * all and MUST keep working.
 *
 * Host guard (DNS-rebinding defence): every /api request whose Host header is not
 * 127.0.0.1:PORT, localhost:PORT or the host of a COCKPIT_EXTRA_ORIGINS entry is rejected.
 *
 * Rule: reject only when a same-origin browser signal is present and wrong.
 *  - Sec-Fetch-Site: cross-site        -> reject (browser fetch metadata says so)
 *  - Origin present and not allowed    -> reject
 *  - Referer present and not allowed   -> reject
 *  - neither Origin nor Referer present -> pass (plain HTTP client, e.g. curl/python)
 */

// Extra allowed origins (for example a reverse proxy or VPN hostname) come from
// COCKPIT_EXTRA_ORIGINS, a comma-separated list such as "https://cockpit.example.net".
const PORT = process.env.COCKPIT_PORT || "8444";
const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  ...(process.env.COCKPIT_EXTRA_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
]);

const ALLOWED_HOSTS = new Set(
  [...ALLOWED_ORIGINS].map((o) => {
    try {
      return new URL(o).host.toLowerCase();
    } catch {
      return o.toLowerCase();
    }
  }),
);

/** True when the Host header names this cockpit. A missing header is allowed (HTTP/1.0 clients). */
export function hostAllowed(host: string | null): boolean {
  if (host === null) return true;
  return ALLOWED_HOSTS.has(host.trim().toLowerCase());
}

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function middleware(req: NextRequest) {
  if (!hostAllowed(req.headers.get("host"))) {
    return NextResponse.json({ error: "host not allowed" }, { status: 403 });
  }
  if (!MUTATING_METHODS.has(req.method)) return NextResponse.next();

  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite === "cross-site") {
    return NextResponse.json({ error: "cross-origin request rejected" }, { status: 403 });
  }

  const origin = req.headers.get("origin");
  if (origin) {
    if (!ALLOWED_ORIGINS.has(originOf(origin) ?? origin)) {
      return NextResponse.json({ error: "cross-origin request rejected" }, { status: 403 });
    }
    return NextResponse.next();
  }

  const referer = req.headers.get("referer");
  if (referer) {
    const refOrigin = originOf(referer);
    if (!refOrigin || !ALLOWED_ORIGINS.has(refOrigin)) {
      return NextResponse.json({ error: "cross-origin request rejected" }, { status: 403 });
    }
    return NextResponse.next();
  }

  // No Origin, no Referer: plain HTTP client (curl, reconcile_loops.py, etc). Allow.
  return NextResponse.next();
}

export const config = {
  matcher: "/api/:path*",
};
