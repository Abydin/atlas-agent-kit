import { useEffect, useState } from "react";
import { codeToHtml } from "shiki";
import type { Slide } from "@/lib/projector/types";

export function normalizeCodeSnapshot(s: unknown): { lang: string; code: string; isDiff: boolean } {
  if (typeof s === "string") return { lang: "text", code: s, isDiff: false };
  const o = (s ?? {}) as Record<string, unknown>;
  if (typeof o.diff === "string") return { lang: "diff", code: o.diff, isDiff: true };
  return { lang: typeof o.lang === "string" ? o.lang : "text", code: typeof o.content === "string" ? o.content : "", isDiff: false };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
}

export function CodeSlide({ slide }: { slide: Slide }) {
  const { lang, code } = normalizeCodeSnapshot(slide.snapshot);
  const [html, setHtml] = useState<string>("");
  useEffect(() => {
    let alive = true;
    codeToHtml(code, { lang, theme: "github-dark" })
      .then((h) => { if (alive) setHtml(h); })
      .catch(() => { if (alive) setHtml(`<pre>${escapeHtml(code)}</pre>`); });
    return () => { alive = false; };
  }, [code, lang]);
  return (
    <div
      className="p-3 text-[12px] overflow-auto [&_pre]:!bg-transparent"
      data-line-anchored
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
