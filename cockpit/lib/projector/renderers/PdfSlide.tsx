import { useEffect, useRef, useState } from "react";
import type { Slide } from "@/lib/projector/types";
import { resolveAssetSrc } from "./ImageSlide";

interface PdfSnapshot {
  src?: string;
  page?: number;
}

export function PdfSlide({ slide }: { slide: Slide }) {
  const snap = (slide.snapshot ?? {}) as PdfSnapshot;
  const src = snap.src ? resolveAssetSrc(snap.src) : "";

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState(snap.page ?? 1);
  const [numPages, setNumPages] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPage(snap.page ?? 1);
  }, [snap.page, src]);

  useEffect(() => {
    if (!src) return;
    let alive = true;

    // Lazy-import pdfjs so it never runs during SSR (it touches DOM/worker
    // globals that don't exist on the server).
    import("pdfjs-dist").then(async (pdfjs) => {
      if (!alive) return;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url
      ).toString();

      try {
        const doc = await pdfjs.getDocument(src).promise;
        if (!alive) return;
        setNumPages(doc.numPages);

        const clampedPage = Math.min(Math.max(1, page), doc.numPages);
        const pdfPage = await doc.getPage(clampedPage);
        if (!alive) return;

        const viewport = pdfPage.getViewport({ scale: 1.5 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        await pdfPage.render({ canvasContext: ctx, viewport }).promise;
      } catch {
        if (alive) setError("could not render pdf");
      }
    }).catch(() => {
      if (alive) setError("could not load pdf renderer");
    });

    return () => {
      alive = false;
    };
  }, [src, page]);

  if (!src) {
    return <div className="p-8 text-center font-mono text-[10px] text-[var(--muted)]">no pdf</div>;
  }

  return (
    <div className="flex h-full flex-col items-center gap-2 p-3">
      <div className="flex-1 overflow-auto">
        <canvas ref={canvasRef} className="rounded" />
      </div>
      {error && <p className="font-mono text-[9px] text-[var(--muted)]">{error}</p>}
      <div className="flex items-center gap-2 font-mono text-[10px]">
        <button
          type="button"
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          disabled={page <= 1}
          className="rounded border px-2 py-1 disabled:opacity-30"
          style={{ borderColor: "var(--muted)" }}
        >
          prev
        </button>
        <span style={{ color: "var(--muted)" }}>
          page {page}
          {numPages ? ` / ${numPages}` : ""}
        </span>
        <button
          type="button"
          onClick={() => setPage((p) => (numPages ? Math.min(numPages, p + 1) : p + 1))}
          disabled={numPages !== null && page >= numPages}
          className="rounded border px-2 py-1 disabled:opacity-30"
          style={{ borderColor: "var(--muted)" }}
        >
          next
        </button>
      </div>
    </div>
  );
}
