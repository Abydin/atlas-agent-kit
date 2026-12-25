import type { Slide } from "@/lib/projector/types";

export function resolveAssetSrc(src: string): string {
  if (/^(https?:|data:)/.test(src)) return src;
  return `/api/projector-assets/${src.replace(/^\/+/, "")}`;
}

export function ImageSlide({ slide }: { slide: Slide }) {
  const snap = (slide.snapshot ?? {}) as { src?: string; alt?: string };
  if (!snap.src) return <div className="p-8 text-center font-mono text-[10px] text-[var(--muted)]">no image</div>;
  return (
    <div className="grid place-items-center p-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={resolveAssetSrc(snap.src)} alt={snap.alt ?? slide.title} className="max-h-full max-w-full rounded" />
    </div>
  );
}
