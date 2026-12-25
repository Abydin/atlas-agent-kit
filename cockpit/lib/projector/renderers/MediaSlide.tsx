import type { Slide } from "@/lib/projector/types";
import { resolveAssetSrc } from "./ImageSlide";

export interface NormalizedMedia {
  url: string;
  transcript?: string;
  frames: string[];
  kind: "video" | "audio";
}

export function normalizeMediaSnapshot(s: unknown): NormalizedMedia {
  const o = (s ?? {}) as { url?: string; transcript?: string; frames?: string[] };
  const url = o.url ?? "";
  const kind = /\.(mp3|wav|m4a|ogg)(\?|$)/i.test(url) ? "audio" : "video";
  return { url, transcript: o.transcript, frames: Array.isArray(o.frames) ? o.frames : [], kind };
}

export function MediaSlide({ slide }: { slide: Slide }) {
  const { url, transcript, frames, kind } = normalizeMediaSnapshot(slide.snapshot);
  const isYouTube = /youtube\.com|youtu\.be/i.test(url);

  return (
    <div className="flex flex-col gap-3 p-3">
      {kind === "audio" ? (
        <audio src={url} controls className="w-full" />
      ) : isYouTube ? (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded bg-black/40 p-4 text-center">
          <span className="text-[22px] opacity-40">▶</span>
          <p className="font-mono text-[10px] text-[var(--muted)]">YouTube link · not auto-embedded</p>
          <a
            href={url}
            target="_blank"
            rel="noreferrer noopener"
            className="break-all font-mono text-[10px] underline"
            style={{ color: "var(--accent)" }}
          >
            {url}
          </a>
        </div>
      ) : url ? (
        <video src={url} controls className="max-h-[45%] w-full rounded" />
      ) : (
        <div className="p-4 text-center font-mono text-[10px] text-[var(--muted)]">no media url</div>
      )}

      {frames.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto">
          {frames.map((f, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={resolveAssetSrc(f)} alt={`frame ${i}`} className="h-14 rounded" />
          ))}
        </div>
      )}

      {transcript && (
        <div className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--muted)]">
          {transcript}
        </div>
      )}

      {!transcript && frames.length === 0 && (
        <p className="font-mono text-[9px] text-[var(--muted)]">
          transcript pending · the room sees the derived text once fetched
        </p>
      )}
    </div>
  );
}
