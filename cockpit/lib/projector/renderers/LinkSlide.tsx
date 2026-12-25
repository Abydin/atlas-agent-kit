import { useEffect, useState } from "react";
import type { Slide } from "@/lib/projector/types";

interface LinkSnapshot {
  url?: string;
  og?: { title?: string; description?: string; image?: string };
  screenshot?: string;
}

interface PreviewResponse {
  og?: { title?: string; description?: string; image?: string };
  framable?: boolean;
}

/**
 * Live iframe embed. Sandbox deliberately omits `allow-same-origin` -
 * combining it with `allow-scripts` would let the framed page script its
 * way out of the sandbox and touch our own origin. `allow-scripts` alone
 * keeps the frame's scripts confined to a unique opaque origin.
 */
function LiveEmbed({ url }: { url: string }) {
  return (
    <iframe
      src={url}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="h-full min-h-[320px] w-full rounded border-0"
      title="live link"
    />
  );
}

function OgCard({
  url,
  og,
  onOpenLive,
  showOpenLive,
}: {
  url: string;
  og?: { title?: string; description?: string; image?: string };
  onOpenLive?: () => void;
  showOpenLive: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 p-4">
      {og?.image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={og.image} alt={og.title ?? url} className="max-h-48 w-full rounded object-cover" />
      )}
      <p className="font-mono text-[12px] font-semibold">{og?.title ?? url}</p>
      {og?.description && (
        <p className="text-[11px] leading-relaxed text-[var(--muted)]">{og.description}</p>
      )}
      <p className="break-all font-mono text-[9px] text-[var(--muted)]">{url}</p>
      <div className="flex gap-2 pt-1">
        {showOpenLive && onOpenLive && (
          <button
            type="button"
            onClick={onOpenLive}
            className="rounded border px-2 py-1 font-mono text-[9px]"
            style={{ borderColor: "var(--accent)", color: "var(--accent)" }}
          >
            Open live (sandboxed)
          </button>
        )}
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="rounded border px-2 py-1 font-mono text-[9px]"
          style={{ borderColor: "var(--muted)", color: "var(--muted)" }}
        >
          Open in new tab
        </a>
      </div>
    </div>
  );
}

export function LinkSlide({ slide }: { slide: Slide }) {
  const snap = (slide.snapshot ?? {}) as LinkSnapshot;
  const url = snap.url ?? "";
  const projectedByOwner = slide.projectedBy === "owner";

  const [preview, setPreview] = useState<PreviewResponse | null>(snap.og ? { og: snap.og } : null);
  const [openedLive, setOpenedLive] = useState(false);

  useEffect(() => {
    if (!url) return;
    let alive = true;
    fetch(`/api/link-preview?url=${encodeURIComponent(url)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: PreviewResponse | null) => {
        if (alive && data) setPreview(data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url]);

  if (!url) {
    return <div className="p-8 text-center font-mono text-[10px] text-[var(--muted)]">no link</div>;
  }

  const framable = preview?.framable !== false;

  // Security rule: an agent-projected link never auto-loads its live iframe.
  // The user must explicitly click "Open live" first.
  const shouldEmbedLive = framable && (projectedByOwner || openedLive);

  if (shouldEmbedLive) {
    return <LiveEmbed url={url} />;
  }

  return (
    <OgCard
      url={url}
      og={preview?.og ?? snap.og}
      showOpenLive={!projectedByOwner && framable}
      onOpenLive={() => setOpenedLive(true)}
    />
  );
}
