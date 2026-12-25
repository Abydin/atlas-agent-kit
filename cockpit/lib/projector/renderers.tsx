import type { Slide } from "@/lib/projector/types";
import { TaskSlide } from "./renderers/TaskSlide";
import { TextSlide } from "./renderers/TextSlide";
import { CodeSlide } from "./renderers/CodeSlide";
import { ImageSlide } from "./renderers/ImageSlide";
import { LinkSlide } from "./renderers/LinkSlide";
import { PdfSlide } from "./renderers/PdfSlide";
import { MediaSlide } from "./renderers/MediaSlide";

export interface SlideRenderer { label: string; color: string; Renderer: React.FC<{ slide: Slide }>; }

function UnsupportedSlide({ slide }: { slide: Slide }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="text-[22px] opacity-20">◌</span>
      <p className="font-mono text-[10px]" style={{ color: "var(--muted)" }}>{slide.title}</p>
      <p className="font-mono text-[9px]" style={{ color: "var(--muted)", opacity: 0.6 }}>
        Unsupported slide type: {slide.type}
      </p>
    </div>
  );
}

export const RENDERERS: Record<string, SlideRenderer> = {
  task:     { label: "TASK",   color: "#22d3ee", Renderer: TaskSlide },
  markdown: { label: "NOTE",   color: "var(--accent)", Renderer: TextSlide },
  plan:     { label: "PLAN",   color: "var(--accent)", Renderer: TextSlide },
  text:     { label: "TEXT",   color: "var(--accent)", Renderer: TextSlide },
  code:     { label: "CODE",   color: "#4ade80", Renderer: CodeSlide },
  diff:     { label: "DIFF",   color: "#f59e0b", Renderer: CodeSlide },
  image:    { label: "IMAGE",  color: "#f472b6", Renderer: ImageSlide },
  link:     { label: "LINK",   color: "#38bdf8", Renderer: LinkSlide },
  pdf:      { label: "PDF",    color: "#fb7185", Renderer: PdfSlide },
  video:    { label: "VIDEO",  color: "#a78bfa", Renderer: MediaSlide },
  audio:    { label: "AUDIO",  color: "#a78bfa", Renderer: MediaSlide },
};

export function getRenderer(type: string): SlideRenderer {
  return RENDERERS[type] ?? { label: "unsupported", color: "var(--muted)", Renderer: UnsupportedSlide };
}

export function SlideBody({ slide }: { slide: Slide }) {
  const { Renderer } = getRenderer(slide.type);
  return <Renderer slide={slide} />;
}
