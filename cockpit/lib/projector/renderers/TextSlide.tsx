import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Slide } from "@/lib/projector/types";

export function TextSlide({ slide }: { slide: Slide }) {
  const body = typeof slide.snapshot === "string" ? slide.snapshot : slide.title;
  return (
    <div className="prose prose-invert prose-sm max-w-none p-4 text-[13px] leading-relaxed">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown>
    </div>
  );
}
