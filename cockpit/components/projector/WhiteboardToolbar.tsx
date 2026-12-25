"use client";

import type { Annotation } from "@/lib/projector/types";

export type WhiteboardTool = "laser" | Annotation["tool"];

interface ToolDef {
  tool: WhiteboardTool;
  label: string;
  icon: React.ReactNode;
}

/* Minimal 14x14 stroke icons, drawn inline so the toolbar has zero external
   icon-font dependency and stays crisp at any zoom. */
const ICONS: Record<WhiteboardTool | "eraser" | "clear", React.ReactNode> = {
  laser: (
    <>
      <circle cx="7" cy="7" r="2.4" fill="currentColor" stroke="none" />
      <circle cx="7" cy="7" r="5" opacity="0.35" />
    </>
  ),
  pen: <path d="M2.5 11.5 3 9l6.2-6.2a1.4 1.4 0 0 1 2 2L5 11l-2.5.5Z" />,
  arrow: <path d="M2.5 11.5 11 3M11 3H6.2M11 3v4.8" />,
  rect: <rect x="2.5" y="3.5" width="9" height="7" rx="1" />,
  ellipse: <ellipse cx="7" cy="7" rx="4.5" ry="3.5" />,
  highlight: <path d="M2.5 9.5h9M3.5 6.5 8 2l3.5 3.5-4.5 4.5H4l-1.5-1.5Z" />,
  text: <path d="M2.5 3h9M7 3v8M4.7 11h4.6" />,
  eraser: <path d="M4 9.5 9.5 4l2 2-5.5 5.5H4Zm0 0-1.5 1.5H6" />,
  clear: <path d="M3 3l8 8M11 3l-8 8" />,
};

const TOOLS: ToolDef[] = [
  { tool: "laser", label: "Laser pointer", icon: ICONS.laser },
  { tool: "pen", label: "Pen", icon: ICONS.pen },
  { tool: "arrow", label: "Arrow", icon: ICONS.arrow },
  { tool: "rect", label: "Box", icon: ICONS.rect },
  { tool: "ellipse", label: "Circle", icon: ICONS.ellipse },
  { tool: "highlight", label: "Highlighter", icon: ICONS.highlight },
  { tool: "text", label: "Text", icon: ICONS.text },
];

function ToolButton({
  active,
  label,
  onClick,
  children,
  danger,
}: {
  active?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className="group relative flex h-7 w-7 items-center justify-center rounded-md transition-colors"
      style={{
        background: active ? "var(--accent)22" : "transparent",
        color: active ? "var(--accent)" : danger ? "#f87171" : "var(--muted)",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
      <span
        role="tooltip"
        className="pointer-events-none absolute right-[calc(100%+6px)] top-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[9px] opacity-0 shadow-lg transition-opacity duration-100 group-hover:opacity-100"
        style={{ background: "var(--panel)", color: "var(--text)", border: "1px solid var(--line)" }}
      >
        {label}
      </span>
    </button>
  );
}

export function WhiteboardToolbar({
  activeTool,
  onSelectTool,
  onErase,
  onClear,
}: {
  activeTool: WhiteboardTool | null;
  onSelectTool: (tool: WhiteboardTool | null) => void;
  onErase: () => void;
  onClear: () => void;
}) {
  return (
    <div
      className="pointer-events-auto absolute right-2 top-2 z-10 flex flex-col items-center gap-0.5 rounded-xl p-1 glass"
      style={{ border: "1px solid var(--line)", boxShadow: "0 6px 24px -8px rgba(0,0,0,0.5)" }}
    >
      {TOOLS.map(({ tool, label, icon }) => (
        <ToolButton
          key={tool}
          label={label}
          active={activeTool === tool}
          onClick={() => onSelectTool(activeTool === tool ? null : tool)}
        >
          {icon}
        </ToolButton>
      ))}
      <div className="my-0.5 h-px w-5" style={{ background: "var(--line)" }} />
      <ToolButton label="Erase last stroke" onClick={onErase}>
        {ICONS.eraser}
      </ToolButton>
      <ToolButton label="Clear board" danger onClick={onClear}>
        {ICONS.clear}
      </ToolButton>
    </div>
  );
}
