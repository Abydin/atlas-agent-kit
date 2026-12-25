"use client";

import type { ReactNode, PointerEvent } from "react";
import { useNavBadges } from "@/lib/navBadges";
import { useResizableRail } from "@/hooks/useResizableRail";

export type ViewId =
  | "overview" | "roundtable" | "fleet" | "projects" | "research"
  | "knowledge" | "models" | "config" | "schedules" | "teams" | "about"
  | "learning" | "reports" | "terminal" | "approvals" | "tasks" | "agentbuilder"
  | "conversations";

type ViewGroup = "work" | "agents" | "system" | "knowledge";

type ViewMeta = { id: ViewId; label: string; mobile: "tab" | "more" | false; group: ViewGroup };

// Grouped for the desktop rail (Aphrodite UX finding #2): Work stays pinned
// at the top since it carries the live badges (tasks/approvals/reports/overview),
// then Agents, System, Knowledge. Mobile tab/more assignment is unchanged.
export const VIEWS: ViewMeta[] = [
  // Work - daily-driver views, live badges
  { id: "overview",   label: "Overview",    mobile: "tab",  group: "work" },
  { id: "tasks",      label: "Tasks",       mobile: "more", group: "work" },
  { id: "approvals",  label: "Approvals",   mobile: "more", group: "work" },
  { id: "reports",    label: "Reports",     mobile: "tab",  group: "work" },
  // Agents - the pantheon
  { id: "roundtable", label: "Round Table", mobile: "tab",  group: "agents" },
  { id: "fleet",      label: "Fleet",       mobile: "tab",  group: "agents" },
  { id: "conversations", label: "Conversations", mobile: "more", group: "agents" },
  { id: "agentbuilder", label: "Agent Builder", mobile: false,  group: "agents" },
  { id: "about",      label: "Owner",     mobile: "more", group: "agents" },
  // System - infra/ops
  { id: "models",     label: "Models",      mobile: false,  group: "system" },
  { id: "config",     label: "Config",      mobile: false,  group: "system" },
  { id: "teams",      label: "Teams",       mobile: false,  group: "system" },
  { id: "terminal",   label: "Terminal",    mobile: false,  group: "system" },
  { id: "schedules",  label: "Schedules",   mobile: "more", group: "system" },
  // Knowledge - research/reference
  { id: "research",   label: "Research",    mobile: "more", group: "knowledge" },
  { id: "learning",   label: "Learning",    mobile: false,  group: "knowledge" },
  { id: "knowledge",  label: "Knowledge",   mobile: false,  group: "knowledge" },
  { id: "projects",   label: "Projects",    mobile: "more", group: "knowledge" },
];

const GROUP_LABELS: Record<ViewGroup, string> = {
  work: "Work",
  agents: "Agents",
  system: "System",
  knowledge: "Knowledge",
};

const GROUPED_VIEWS = (Object.keys(GROUP_LABELS) as ViewGroup[])
  .map((key) => ({ key, label: GROUP_LABELS[key], items: VIEWS.filter((v) => v.group === key) }))
  .filter((g) => g.items.length > 0);

function Icon({ id, className = "", size = 20 }: { id: ViewId; className?: string; size?: number }) {
  const common = {
    className,
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (id) {
    case "overview":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="7" />
          <rect x="14" y="3" width="7" height="7" />
          <rect x="3" y="14" width="7" height="7" />
          <rect x="14" y="14" width="7" height="7" />
        </svg>
      );
    case "roundtable":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="4" r="1.5" fill="currentColor" />
          <circle cx="20" cy="12" r="1.5" fill="currentColor" />
          <circle cx="12" cy="20" r="1.5" fill="currentColor" />
          <circle cx="4" cy="12" r="1.5" fill="currentColor" />
        </svg>
      );
    case "fleet":
      return (
        <svg {...common}>
          <circle cx="12" cy="5" r="2" />
          <circle cx="5" cy="18" r="2" />
          <circle cx="19" cy="18" r="2" />
          <path d="M12 7v4m0 0-5 5m5-5 5 5" />
        </svg>
      );
    case "projects":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 9h18M8 5v4" />
        </svg>
      );
    case "research":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.35-4.35" />
        </svg>
      );
    case "knowledge":
      return (
        <svg {...common}>
          <circle cx="6" cy="12" r="2" />
          <circle cx="18" cy="6" r="2" />
          <circle cx="18" cy="18" r="2" />
          <path d="M8 12h6M16.5 7.5l-7 3.5M16.5 16.5l-7-3.5" />
        </svg>
      );
    case "models":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <rect x="9" y="9" width="6" height="6" />
          <path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2" />
        </svg>
      );
    case "config":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      );
    case "schedules":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
      );
    case "teams":
      return (
        <svg {...common}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "about":
      return (
        <svg {...common}>
          <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
        </svg>
      );
    case "learning":
      return (
        <svg {...common}>
          <path d="M12 3 3 8l9 5 9-5-9-5Z" />
          <path d="M7 10.5V15c0 1.5 2.5 3 5 3s5-1.5 5-3v-4.5M21 8v5" />
        </svg>
      );
    case "reports":
      return (
        <svg {...common}>
          <path d="M6 3h8l4 4v14H6z" />
          <path d="M14 3v4h4M9 12h6M9 16h6" />
        </svg>
      );
    case "terminal":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m7 9 3 3-3 3M13 15h4" />
        </svg>
      );
    case "approvals":
      return (
        <svg {...common}>
          <path d="M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "tasks":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M7 9h10M7 13h6" />
        </svg>
      );
    case "agentbuilder":
      return (
        <svg {...common}>
          <circle cx="12" cy="7" r="3" />
          <path d="M12 10v4M9 21v-3a3 3 0 0 1 6 0v3M5 14l2 1M19 14l-2 1" />
        </svg>
      );
    case "conversations":
      return (
        <svg {...common}>
          <path d="M4 5h13a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" />
        </svg>
      );
  }
}

/* ---- badge helpers ------------------------------------------------------ */

function CountBadge({ count }: { count: number }) {
  return (
    <span
      className="ml-auto min-w-[18px] rounded-full px-1 py-px text-center font-mono text-[9px] font-semibold leading-none"
      style={{
        background: "var(--accent-dim)",
        border: "1px solid color-mix(in srgb, var(--accent) 40%, transparent)",
        color: "var(--accent)",
      }}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

function ApprovalBadge({ count }: { count: number }) {
  return (
    <span
      className="ml-auto min-w-[18px] rounded-full px-1 py-px text-center font-mono text-[9px] font-semibold leading-none"
      style={{
        background: "#f59e0b22",
        border: "1px solid #f59e0b44",
        color: "#f59e0b",
      }}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

function LiveDot() {
  return (
    <span
      className="ml-auto h-1.5 w-1.5 rounded-full ping"
      style={{ background: "var(--accent)" }}
    />
  );
}

/* ---- desktop: left rail ------------------------------------------------- */
export function Rail({ active, onSelect }: { active: ViewId; onSelect: (v: ViewId) => void }) {
  const { tasksCount, approvalsCount, fleetBusy } = useNavBadges();
  const { width, collapsed, dragging, mounted, setCollapsed, startDrag } = useResizableRail({
    key: "cockpit:nav-rail",
    defaultWidth: 208, // 13rem = w-52
    minWidth: 176,
    maxWidth: 320,
    defaultCollapsed: false,
  });

  // Icon-only width when collapsed
  const COLLAPSED_W = 56;
  const displayW = collapsed ? COLLAPSED_W : (mounted ? width : 208);

  return (
    <nav
      className="hidden md:flex relative shrink-0 flex-col glass border-y-0 border-l-0 z-10 overflow-visible"
      style={{
        width: displayW,
        // Transition only on collapse/expand, not during drag
        transition: dragging ? "none" : "width 200ms ease",
      }}
    >
      {/* scrollable content */}
      <div className="flex flex-col gap-1 p-3 min-h-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin scrollbar-thumb-[var(--line-strong)] scrollbar-track-transparent">
        {/* Wordmark / compact logo */}
        {collapsed ? (
          <div className="flex justify-center px-1 py-0.5">
            <CockpitMark size={28} />
          </div>
        ) : (
          <Wordmark />
        )}

        <div className="mt-4 flex flex-col">
          {GROUPED_VIEWS.map(({ key, label, items }, idx) => (
            <div key={key} className={`flex flex-col gap-1 ${idx > 0 ? "mt-3" : ""}`}>
              {!collapsed && (
                <div className="readout !text-[0.55rem] px-3 pb-1">{label}</div>
              )}
              {items.map((v) => {
                const on = active === v.id;

                let trailingIndicator: ReactNode = null;
                if (!collapsed) {
                  if (v.id === "tasks" && tasksCount > 0) {
                    trailingIndicator = <CountBadge count={tasksCount} />;
                  } else if (v.id === "approvals" && approvalsCount > 0) {
                    trailingIndicator = <ApprovalBadge count={approvalsCount} />;
                  } else if (v.id === "fleet" && fleetBusy) {
                    trailingIndicator = <LiveDot />;
                  } else if (on) {
                    trailingIndicator = (
                      <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[var(--accent)] ping" />
                    );
                  }
                }

                return (
                  <button
                    key={v.id}
                    onClick={() => onSelect(v.id)}
                    title={collapsed ? v.label : undefined}
                    className={`group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-all ${
                      collapsed ? "justify-center px-2" : ""
                    } ${
                      on
                        ? "bg-[var(--accent-dim)] text-[var(--text)] shadow-[inset_0_0_0_1px_var(--line-strong)]"
                        : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-white/[0.03]"
                    }`}
                  >
                    <span className={`grid h-7 w-7 shrink-0 place-items-center ${on ? "text-[var(--accent)]" : "text-current"}`}>
                      <Icon id={v.id} />
                    </span>
                    {!collapsed && (
                      <span className="font-display tracking-wide whitespace-nowrap overflow-hidden text-ellipsis">{v.label}</span>
                    )}
                    {trailingIndicator}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* Drag + collapse handle - right edge */}
      <RailHandle
        side="right"
        collapsed={collapsed}
        dragging={dragging}
        onStartDrag={(e) => startDrag(e, "right")}
        onToggleCollapse={() => setCollapsed(!collapsed)}
      />
    </nav>
  );
}

/* ---- shared drag/collapse handle ---------------------------------------- */
export function RailHandle({
  side,
  collapsed,
  dragging,
  onStartDrag,
  onToggleCollapse,
}: {
  side: "left" | "right";
  collapsed: boolean;
  dragging: boolean;
  onStartDrag: (e: PointerEvent<HTMLDivElement>) => void;
  onToggleCollapse: () => void;
}) {
  // chevron direction: NavRail (right side) - left when open, right when closed
  // RightRail (left side) - right when open, left when closed
  const showLeft = side === "right" ? !collapsed : collapsed;

  return (
    <div
      className="absolute top-0 bottom-0 group"
      style={{
        [side === "right" ? "right" : "left"]: -4,
        width: 16,
        zIndex: 20,
        cursor: "col-resize",
      }}
      onPointerDown={onStartDrag}
    >
      {/* the visible line */}
      <div
        className="absolute top-0 bottom-0 transition-all duration-150"
        style={{
          [side === "right" ? "right" : "left"]: 6,
          width: 2,
          background: dragging
            ? "var(--accent)"
            : "var(--line)",
          boxShadow: dragging ? "0 0 8px var(--accent)" : "none",
        }}
      >
        {/* hover brightener */}
        <div
          className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-150"
          style={{ background: "var(--line-strong)" }}
        />
      </div>

      {/* collapse toggle - centered vertically on the handle */}
      <button
        type="button"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        aria-expanded={!collapsed}
        onClick={(e) => {
          e.stopPropagation();
          onToggleCollapse();
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 flex items-center justify-center rounded cursor-pointer"
        style={{
          [side === "right" ? "right" : "left"]: -2,
          width: 16,
          height: 32,
          background: "var(--panel-solid)",
          border: "1px solid var(--line-strong)",
          color: "var(--muted)",
          zIndex: 30,
          boxShadow: "0 2px 8px rgba(0,0,0,0.4)",
        }}
      >
        <svg
          width={10}
          height={10}
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {showLeft ? (
            <polyline points="6,2 3,5 6,8" />
          ) : (
            <polyline points="4,2 7,5 4,8" />
          )}
        </svg>
      </button>
    </div>
  );
}

/* ---- mobile: bottom tab bar -------------------------------------------- */
export function BottomNav({ active, onSelect, onMore }: { active: ViewId; onSelect: (v: ViewId) => void; onMore: () => void }) {
  const tabViews = VIEWS.filter(v => v.mobile === "tab");
  const activeIsMore = VIEWS.find(v => v.id === active)?.mobile === "more";
  return (
    <nav className="md:hidden fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 glass border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)]">
      {tabViews.map((v) => {
        const on = active === v.id;
        return (
          <button
            key={v.id}
            onClick={() => onSelect(v.id)}
            className={`flex flex-col items-center gap-1 px-0.5 py-2 transition-colors ${
              on ? "text-[var(--accent)]" : "text-[var(--muted)]"
            }`}
          >
            <Icon id={v.id} size={18} />
            <span className="text-[0.56rem] leading-none font-display tracking-tight whitespace-nowrap">{v.label}</span>
            <span
              className={`h-0.5 w-5 rounded-full transition-all ${
                on ? "bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]" : "bg-transparent"
              }`}
            />
          </button>
        );
      })}
      {/* More button */}
      <button
        onClick={onMore}
        className={`flex flex-col items-center gap-1 px-0.5 py-2 transition-colors ${
          activeIsMore ? "text-[var(--accent)]" : "text-[var(--muted)]"
        }`}
      >
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
          <circle cx="5" cy="12" r="1.5" fill="currentColor" />
          <circle cx="12" cy="12" r="1.5" fill="currentColor" />
          <circle cx="19" cy="12" r="1.5" fill="currentColor" />
        </svg>
        <span className="text-[0.56rem] leading-none font-display tracking-tight whitespace-nowrap">More</span>
        <span
          className={`h-0.5 w-5 rounded-full transition-all ${
            activeIsMore ? "bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]" : "bg-transparent"
          }`}
        />
      </button>
    </nav>
  );
}

/* ---- mobile: more sheet ------------------------------------------------- */
export function MoreSheet({ open, active, onSelect, onClose }: {
  open: boolean; active: ViewId; onSelect: (v: ViewId) => void; onClose: () => void;
}) {
  if (!open) return null;
  const moreViews = VIEWS.filter(v => v.mobile === "more");
  return (
    <>
      <div className="md:hidden fixed inset-0 z-40 bg-black/50" onClick={onClose} />
      <div className="md:hidden fixed inset-x-0 bottom-[56px] z-50 glass border-x-0 border-b-0 rounded-t-2xl p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="readout !text-[0.55rem]">more rooms</span>
          <button onClick={onClose} className="text-[var(--muted)] text-xs">✕</button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {moreViews.map(v => (
            <button key={v.id} onClick={() => { onSelect(v.id); onClose(); }}
              className={`flex flex-col items-center gap-1.5 rounded-xl p-3 transition-colors ${
                active === v.id ? "bg-[var(--accent-dim)] text-[var(--accent)]" : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-white/[0.03]"
              }`}>
              <Icon id={v.id} size={20} />
              <span className="font-display text-[0.6rem] tracking-wide leading-none">{v.label}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/* ---- cockpit mark: sight-ring with accent diamond ---- */
function CockpitMark({ size = 28 }: { size?: number }) {
  const r = size / 2;
  const ring = r - 1.5;
  const tick = 4;
  const diamond = r * 0.32;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {/* outer ring */}
      <circle cx={r} cy={r} r={ring} stroke="var(--accent)" strokeWidth={1.2} opacity={0.55} />
      {/* cardinal tick marks */}
      <line x1={r} y1={1.5}       x2={r} y2={1.5 + tick}       stroke="var(--accent)" strokeWidth={1.2} strokeLinecap="round" opacity={0.7} />
      <line x1={r} y1={size - 1.5} x2={r} y2={size - 1.5 - tick} stroke="var(--accent)" strokeWidth={1.2} strokeLinecap="round" opacity={0.7} />
      <line x1={1.5}       y1={r} x2={1.5 + tick}       y2={r} stroke="var(--accent)" strokeWidth={1.2} strokeLinecap="round" opacity={0.7} />
      <line x1={size - 1.5} y1={r} x2={size - 1.5 - tick} y2={r} stroke="var(--accent)" strokeWidth={1.2} strokeLinecap="round" opacity={0.7} />
      {/* filled accent diamond */}
      <polygon
        points={`${r},${r - diamond} ${r + diamond},${r} ${r},${r + diamond} ${r - diamond},${r}`}
        fill="var(--accent)"
        opacity={0.9}
      />
    </svg>
  );
}

function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 px-1">
      <CockpitMark size={28} />
      <span className="font-display tracking-[0.28em] text-sm text-[var(--text)]">COCKPIT</span>
      {!compact && <span className="readout ml-auto !text-[0.5rem]">v1</span>}
    </div>
  );
}
