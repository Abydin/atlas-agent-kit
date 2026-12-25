// Resolves an agent annotation's line anchor (1-based line number) to a pixel
// box relative to the slide-body container that actually renders it (shiki's
// `.line` spans for code/diff slides). Pure DOM geometry, no React.

export function resolveLineBox(
  container: HTMLElement,
  line: number
): { x: number; y: number; w: number; h: number } | null {
  const lines = container.querySelectorAll<HTMLElement>(".line, [data-line]");
  const el = lines[line - 1];
  if (!el) return null;
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return { x: r.left - c.left, y: r.top - c.top, w: r.width || container.clientWidth, h: r.height || 18 };
}
